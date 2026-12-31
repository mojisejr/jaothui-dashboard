import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { custom, http, type Transport } from "viem";
import { diagnosticContext } from "~/server/diagnostics/reporter";
import { IntegrityError } from "./hash";
import { type StepKind } from "./types";

type Priority = "signed" | "write" | "lookup";
export interface RpcBudget {
  claim(
    methods: number,
    priority: Priority,
  ): Promise<{ waitMs: number; probe?: string; reserved?: boolean }>;
  recheck?(): Promise<number>;
  cooldown(delayMs: number): Promise<void>;
  healthy(probe: string): Promise<void>;
}
interface Context {
  operationId?: string;
  deadline?: number;
  version?: number;
  step?: StepKind;
  priority?: Priority;
  requestId?: string;
}
const scope = new AsyncLocalStorage<Context>();
export function currentRpcContext(): Readonly<Context> | undefined {
  return scope.getStore();
}
export function withRpcContext<T>(context: Context, run: () => T): T {
  return scope.run(
    {
      requestId: diagnosticContext()?.requestId ?? randomUUID(),
      ...scope.getStore(),
      ...context,
    },
    run,
  );
}
export interface RpcOptions {
  optimized?: boolean;
  budget?: RpcBudget;
  timeout?: number;
  priority?: Priority;
}
export function rpcFlags() {
  return {
    optimized: process.env.BUFFALO_RPC_OPTIMIZED === "1",
    shared: process.env.BUFFALO_RPC_SHARED_BUDGET === "1",
    metrics: process.env.BUFFALO_RPC_METRICS === "1",
  };
}

export class RateLimited extends IntegrityError {
  constructor(readonly retryAt: number) {
    super("RPC_RATE_LIMITED");
  }
}
export function rpcRetryAt(error: unknown): number | undefined {
  // viem wraps errors in a different class for each public action.
  for (let i = 0; i < 12 && error instanceof Error; i++) {
    if (error instanceof RateLimited) return error.retryAt;
    error = error.cause;
  }
}
export function retryAfterMs(
  header: string | null,
  attempt: number,
  now = Date.now(),
) {
  if (header) {
    const value = header.trim();
    if (/^\d+$/.test(value))
      return Math.min(8640000000000000 - now, Number(value) * 1000);
    if (/[A-Za-z]{3}/.test(value)) {
      const at = Date.parse(value);
      if (Number.isFinite(at)) return Math.max(0, at - now);
    }
  }
  return Math.min(8000, Math.round((250 + Math.random() * 150) * 2 ** attempt));
}

const allowed = new Set([
  "eth_chainId",
  "eth_blockNumber",
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_getTransactionCount",
  "eth_getTransactionReceipt",
  "eth_getTransactionByHash",
  "eth_getBalance",
  "eth_call",
  "eth_estimateGas",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
]);
const send = "eth_sendRawTransaction";
interface Call {
  method: string;
  params?: unknown;
}
interface Pending extends Call {
  id: number;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}
interface Reply {
  jsonrpc: string;
  id: number;
  result?: unknown;
  error?: { code: number; message: string };
}
function invalid(): never {
  throw new IntegrityError("RPC_INVALID_RESPONSE");
}
function validate(value: unknown, calls: Pending[]) {
  const rows = (calls.length === 1 ? [value] : value) as Reply[];
  if (!Array.isArray(rows) || rows.length !== calls.length) invalid();
  const byId = new Map<number, Reply>();
  for (const row of rows) {
    if (
      !row ||
      row.jsonrpc !== "2.0" ||
      !Number.isInteger(row.id) ||
      byId.has(row.id) ||
      Object.hasOwn(row, "result") === Object.hasOwn(row, "error") ||
      ("error" in row &&
        (!Number.isInteger(row.error?.code) ||
          typeof row.error?.message !== "string"))
    )
      invalid();
    byId.set(row.id, row);
  }
  return calls.map(({ id, method }) => {
    const row = byId.get(id);
    if (!row) invalid();
    if (
      !row.error &&
      [
        "eth_chainId",
        "eth_blockNumber",
        "eth_getTransactionCount",
        "eth_getBalance",
        "eth_estimateGas",
        "eth_gasPrice",
        "eth_maxPriorityFeePerGas",
      ].includes(method) &&
      (typeof row.result !== "string" || !/^0x[0-9a-f]+$/i.test(row.result))
    )
      invalid();
    // Only an explicit null from a valid transaction lookup means absent.
    if (
      !row.error &&
      (method === "eth_getTransactionReceipt" ||
        method === "eth_getTransactionByHash") &&
      row.result !== null &&
      (!row.result ||
        typeof row.result !== "object" ||
        Array.isArray(row.result))
    )
      invalid();
    return row;
  });
}
function limited(row: Reply) {
  return row.error?.code === 429 || row.error?.code === -32005;
}
function rpcError(message: string) {
  // Preserve the exact condition needed by receipt reconciliation, never upstream content.
  return new IntegrityError(
    /missing trie node|historical state (?:is )?(?:pruned|unavailable)|state is not available|no state available/i.test(
      message,
    )
      ? "historical state unavailable"
      : "RPC_UNAVAILABLE",
  );
}
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function provider(endpoint: string, options: RpcOptions, broadcast: boolean) {
  let sequence = 0;
  let failures = 0;
  let blockedUntil = 0;
  const { budget, optimized } = options;
  const groups = new Map<Context | undefined, Pending[]>();

  async function flush(
    calls: Pending[],
    context?: Context,
    reservedProbe?: string,
  ) {
    const priority = context?.priority ?? options.priority ?? "write";
    const requestId =
      context?.requestId ?? diagnosticContext()?.requestId ?? randomUUID();
    const methods = calls.map((c) => c.method);
    const payload = calls.map(({ method, id, params }) => ({
      jsonrpc: "2.0",
      method,
      id,
      params: params ?? [],
    }));
    const body = JSON.stringify(calls.length === 1 ? payload[0] : payload);
    const deadline = Math.min(
      context?.deadline ?? Infinity,
      Date.now() + (options.timeout ?? 8000),
    );
    const started = Date.now();
    let block: string | undefined;
    let status = 0;
    let httpCount = 0;
    let networkMs = 0;
    let outcome = "RPC_UNAVAILABLE";
    let delayMs: number | undefined;
    try {
      let probe = reservedProbe;
      // A permit covers one HTTP request and all of its methods. Never sleep
      // inside a DB transaction or stretch a guard across a long cooldown.
      for (let checks = 0; ; checks++) {
        if (Date.now() >= deadline) throw new IntegrityError("RPC_TIMEOUT");
        if (blockedUntil > Date.now()) throw new RateLimited(blockedUntil);
        if (!budget || reservedProbe) break;
        const permit = await budget.claim(calls.length, priority);
        if (permit.waitMs === 0) {
          // The first permit after a cooldown must only probe with a read.
          // A raw transaction requires a separate fresh permit afterwards.
          if (broadcast && permit.probe) {
            if (checks >= 4) throw new RateLimited(Date.now() + 500);
            await new Promise<void>((resolve, reject) => {
              void flush(
                [
                  {
                    method: "eth_chainId",
                    id: ++sequence,
                    resolve: () => resolve(),
                    reject,
                  },
                ],
                { ...context, deadline, requestId },
                permit.probe,
              ).catch(reject);
            });
            continue;
          }
          probe = permit.probe;
          break;
        }
        if (
          permit.reserved &&
          budget.recheck &&
          permit.waitMs <= 3000 &&
          Date.now() + permit.waitMs < deadline
        ) {
          await sleep(permit.waitMs);
          const pause = await budget.recheck();
          if (pause > 0) throw new RateLimited(Date.now() + pause);
          if (blockedUntil > Date.now()) throw new RateLimited(blockedUntil);
          break;
        }
        if (
          checks >= 4 ||
          permit.waitMs > 500 ||
          Date.now() + permit.waitMs >= deadline
        )
          throw new RateLimited(Date.now() + permit.waitMs);
        await sleep(permit.waitMs);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new IntegrityError("RPC_TIMEOUT");
      const signal = AbortSignal.timeout(remaining);
      const sent = Date.now();
      let rows: Reply[] = [];
      let retryAfter: string | null = null;
      try {
        httpCount = 1;
        const result = await fetch(endpoint, {
          method: "POST",
          body,
          headers: { "content-type": "application/json" },
          cache: "no-store",
          redirect: "error",
          signal,
        });
        status = result.status;
        retryAfter = result.headers.get("Retry-After");
        if (result.ok) {
          const raw = (await result.json()) as unknown;
          rows = validate(raw, calls);
          const head = rows[methods.indexOf("eth_getBlockByNumber")]?.result as
            | { number?: unknown }
            | undefined;
          if (
            typeof head?.number === "string" &&
            /^0x[0-9a-f]{1,16}$/i.test(head.number)
          )
            block = head.number;
        } else if (status !== 429) throw new IntegrityError("RPC_UNAVAILABLE");
      } catch (error) {
        if (signal.aborted) throw new IntegrityError("RPC_TIMEOUT");
        if (error instanceof IntegrityError) throw error;
        if (error instanceof SyntaxError) invalid();
        throw new IntegrityError("RPC_UNAVAILABLE");
      } finally {
        networkMs = Date.now() - sent;
      }
      // The engine owns retries, including for partial 429s. Never replay a
      // whole batch, cache a pending lookup, or resubmit a signed payload here.
      let limit: RateLimited | undefined;
      if (status === 429 || rows.some(limited)) {
        delayMs = retryAfterMs(retryAfter, failures++);
        blockedUntil = Math.max(blockedUntil, Date.now() + delayMs);
        limit = new RateLimited(blockedUntil);
        await budget?.cooldown(delayMs);
        if (status === 429) throw limit;
      } else {
        failures = 0;
        if (probe && !rows.some((row) => row.error))
          await budget?.healthy(probe);
      }
      outcome = limit
        ? "RPC_RATE_LIMITED"
        : rows.some((r) => r.error)
          ? "RPC_ERROR"
          : "OK";
      rows.forEach((row, i) => {
        const call = calls[i]!;
        if (row.error)
          call.reject(limited(row) ? limit : rpcError(row.error.message));
        else call.resolve(row.result);
      });
    } catch (error) {
      if (error instanceof IntegrityError) outcome = error.code;
      throw error;
    } finally {
      if (process.env.BUFFALO_RPC_METRICS === "1") {
        console.info(
          JSON.stringify({
            source: "buffalo_rpc",
            provider: "kub",
            priority,
            requestId,
            operationId: context?.operationId,
            version: context?.version,
            step: context?.step,
            methods,
            block,
            status,
            outcome,
            http: httpCount,
            elapsedMs: Date.now() - started,
            networkMs,
            retryAfterMs: delayMs,
          }),
        );
      }
    }
  }
  function dispatch(group: Pending[], context?: Context) {
    void flush(group, context).catch((error: unknown) =>
      group.forEach((call) => call.reject(error)),
    );
  }
  return {
    async request({ method, params }: Call): Promise<unknown> {
      if (broadcast ? method !== send : !allowed.has(method))
        throw new IntegrityError("RPC_METHOD_NOT_ALLOWED");
      const context = scope.getStore();
      return new Promise((resolve, reject) => {
        const call = { method, params, id: ++sequence, resolve, reject };
        if (broadcast || !optimized) return dispatch([call], context);
        const current = groups.get(context);
        if (current && current.length < 8) {
          current.push(call);
          return;
        }
        const group = [call];
        groups.set(context, group);
        setTimeout(() => {
          if (groups.get(context) === group) groups.delete(context);
          dispatch(group, context);
        }, 0);
      });
    },
  };
}

export function rpcProvider(endpoint: string, options: RpcOptions) {
  return provider(endpoint, options, false);
}
function transport(
  endpoint: string,
  options: RpcOptions,
  broadcast: boolean,
): Transport {
  if (!options.optimized && !options.budget && !rpcFlags().metrics)
    return http(endpoint, { timeout: options.timeout ?? 8000, retryCount: 0 });
  return custom(provider(endpoint, options, broadcast), { retryCount: 0 });
}
export function rpcReadTransport(endpoint: string, options: RpcOptions) {
  return transport(endpoint, options, false);
}
export function rpcBroadcastTransport(endpoint: string, options: RpcOptions) {
  return transport(endpoint, options, true);
}
