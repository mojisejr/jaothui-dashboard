/** @jest-environment node */
import { diagnosticFor } from "~/server/diagnostics/reporter";
import { createPublicClient } from "viem";
import {
  rpcBroadcastTransport,
  rpcProvider,
  rpcReadTransport,
  rpcRetryAt,
  retryAfterMs,
  withRpcContext,
  type RpcBudget,
} from "../rpc-transport";

const endpoint = "https://example.test/secret-endpoint";
const first = { method: "eth_chainId" };
const second = { method: "eth_blockNumber" };
const response = (id: number, result: unknown) => ({
  jsonrpc: "2.0",
  id,
  result,
});
const permit = () =>
  ({
    claim: jest.fn(async () => ({ waitMs: 0 })),
    cooldown: jest.fn(async () => undefined),
    healthy: jest.fn(async () => undefined),
  }) satisfies RpcBudget;
afterEach(() => jest.restoreAllMocks());

test("batches by id while redacting RPC payloads, URL and account", async () => {
  const previous = process.env.BUFFALO_RPC_METRICS;
  process.env.BUFFALO_RPC_METRICS = "1";
  const log = jest.spyOn(console, "info").mockImplementation(() => undefined);
  try {
    const network = jest
      .spyOn(global, "fetch")
      .mockResolvedValue(
        Response.json([response(2, "0x34"), response(1, "0x60")]),
      );
    const budget = permit();
    const p = rpcProvider(endpoint, { optimized: true, budget });
    await expect(
      Promise.all([
        p.request(first),
        p.request({ ...second, params: ["secret-param"] }),
      ]),
    ).resolves.toEqual(["0x60", "0x34"]);
    expect(network).toHaveBeenCalledTimes(1);
    expect(budget.claim).toHaveBeenCalledWith(2, "write");
    const metric = JSON.stringify(log.mock.calls);
    expect(metric).toContain("eth_chainId");
    expect(metric).toContain("eth_blockNumber");
    expect(metric).not.toMatch(/secret|0x34|0x60/);
  } finally {
    if (previous === undefined) delete process.env.BUFFALO_RPC_METRICS;
    else process.env.BUFFALO_RPC_METRICS = previous;
  }
});
test.each([
  [response(1, "0x1")],
  [response(1, "0x1"), response(1, "0x2")],
  [response(1, "0x1"), response(3, "0x2")],
  [response(1, "0x1"), { id: 2, jsonrpc: "2.0" }],
])("rejects a structurally invalid batch %#", async (...rows) => {
  jest.spyOn(global, "fetch").mockResolvedValue(Response.json(rows));
  const p = rpcProvider(endpoint, { optimized: true });
  const results = await Promise.allSettled([
    p.request(first),
    p.request(second),
  ]);
  expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
});
test("an individual RPC error cannot poison its successful sibling or become a missing receipt", async () => {
  jest
    .spyOn(global, "fetch")
    .mockResolvedValue(
      Response.json([
        response(1, "0x60"),
        { id: 2, jsonrpc: "2.0", error: { code: -32000, message: "secret" } },
      ]),
    );
  const p = rpcProvider(endpoint, { optimized: true });
  const results = await Promise.allSettled([
    p.request(first),
    p.request({ method: "eth_getTransactionReceipt" }),
  ]);
  expect(results).toMatchObject([
    { status: "fulfilled", value: "0x60" },
    { status: "rejected", reason: { message: "RPC_UNAVAILABLE" } },
  ]);
});
test("viem wrapping preserves cooldown, shared budget sees 429 and no early retry", async () => {
  const network = jest
    .spyOn(global, "fetch")
    .mockResolvedValue(
      new Response("", { status: 429, headers: { "Retry-After": "12" } }),
    );
  const budget = permit();
  const client = createPublicClient({
    transport: rpcReadTransport(endpoint, { optimized: true, budget }),
  });
  const start = Date.now();
  const error: unknown = await client
    .getChainId()
    .catch((cause: unknown) => cause);
  expect(rpcRetryAt(error)).toBeGreaterThanOrEqual(start + 12000);
  expect(budget.cooldown).toHaveBeenCalledWith(12000);
  expect(network).toHaveBeenCalledTimes(1);
});
test("cooldown from another worker and expired deadline stop before HTTP", async () => {
  const network = jest.spyOn(global, "fetch");
  const budget = permit();
  budget.claim.mockResolvedValue({ waitMs: 5000 });
  const p = rpcProvider(endpoint, { optimized: true, budget });
  await expect(p.request(first)).rejects.toThrow("RPC_RATE_LIMITED");
  await expect(
    withRpcContext({ deadline: Date.now() - 1 }, () => p.request(second)),
  ).rejects.toThrow("RPC_TIMEOUT");
  expect(network).not.toHaveBeenCalled();
});
test("never permits arbitrary methods or signing on the read transport", async () => {
  const network = jest.spyOn(global, "fetch");
  const p = rpcProvider(endpoint, { optimized: true });
  for (const method of [
    "eth_sendRawTransaction",
    "eth_sendTransaction",
    "personal_sign",
    "anvil_metadata",
  ])
    await expect(p.request({ method })).rejects.toThrow(
      "RPC_METHOD_NOT_ALLOWED",
    );
  expect(network).not.toHaveBeenCalled();
});
test("Retry-After respects HTTP dates, integer seconds and bounded jitter fallback", () => {
  expect(retryAfterMs("Thu, 01 Jan 1970 00:00:09 GMT", 0, 1000)).toBe(8000);
  expect(retryAfterMs("7", 0, 0)).toBe(7000);
  expect(retryAfterMs(null, 0, 0)).toBeGreaterThanOrEqual(250);
  expect(retryAfterMs("bad", 20, 0)).toBeLessThanOrEqual(8000);
});
test("a broadcast can never be the first probe after cooldown", async () => {
  const budget = permit();
  const probe = { waitMs: 0, probe: "token" };
  budget.claim.mockResolvedValueOnce(probe);
  const methods: string[] = [];
  jest.spyOn(global, "fetch").mockImplementation(async (_, init) => {
    const req = JSON.parse(String(init?.body)) as {
      method: string;
      id: number;
    };
    methods.push(req.method);
    return Response.json(
      response(req.id, req.method === "eth_chainId" ? "0x60" : "0x1234"),
    );
  });
  const client = createPublicClient({
    transport: rpcBroadcastTransport(endpoint, { optimized: true, budget }),
  });
  await withRpcContext({ priority: "signed" }, () =>
    client.sendRawTransaction({ serializedTransaction: "0xdead" }),
  );
  expect(methods).toEqual(["eth_chainId", "eth_sendRawTransaction"]);
  expect(budget.claim).toHaveBeenCalledTimes(2);
  expect(budget.healthy).toHaveBeenCalledWith("token");
});
test("partial JSON-RPC quota error keeps sibling result, shared cooldown and retry time", async () => {
  const network = jest.spyOn(global, "fetch").mockResolvedValue(
    Response.json(
      [
        response(1, "0x60"),
        {
          jsonrpc: "2.0",
          id: 2,
          error: { code: -32005, message: "sensitive" },
        },
      ],
      { headers: { "retry-after": "8" } },
    ),
  );
  const budget = permit();
  const p = rpcProvider(endpoint, { optimized: true, budget });
  const [good, error] = await Promise.all([
    p.request(first),
    p.request(second).catch((cause: unknown) => cause),
  ]);
  expect(good).toBe("0x60");
  expect(rpcRetryAt(error)).toBeGreaterThan(Date.now());
  expect(budget.cooldown).toHaveBeenCalledWith(8000);
  await expect(p.request(second)).rejects.toThrow("RPC_RATE_LIMITED");
  expect(network).toHaveBeenCalledTimes(1);
});
test("a healthy read probe unlocks its own token, never combines work across claims", async () => {
  const budget = permit();
  const probe = { waitMs: 0, probe: "token" };
  budget.claim.mockResolvedValueOnce(probe);
  const network = jest
    .spyOn(global, "fetch")
    .mockImplementation(async (_, init) => {
      const row = JSON.parse(String(init?.body)) as { id: number };
      return Response.json(response(row.id, "0x60"));
    });
  const p = rpcProvider(endpoint, { optimized: true, budget });
  await Promise.all([
    withRpcContext({ priority: "lookup" }, () => p.request(first)),
    withRpcContext({ priority: "signed" }, () => p.request(first)),
  ]);
  expect(network).toHaveBeenCalledTimes(2);
  expect(budget.claim).toHaveBeenCalledWith(1, "lookup");
  expect(budget.claim).toHaveBeenCalledWith(1, "signed");
  expect(budget.healthy).toHaveBeenCalledWith("token");
});

test("one queued request gets a slot without racing again; a later shared cooldown cancels the slot", async () => {
  const network = jest
    .spyOn(global, "fetch")
    .mockResolvedValue(Response.json(response(1, "0x60")));
  const recheck = jest
    .fn()
    .mockResolvedValueOnce(0)
    .mockResolvedValueOnce(6000);
  const budget = {
    ...permit(),
    claim: jest.fn(async () => ({ waitMs: 1, reserved: true })),
    recheck,
  };
  const p = rpcProvider(endpoint, { optimized: true, budget });
  await expect(p.request(first)).resolves.toEqual("0x60");
  const error: unknown = await p.request(second).catch((e: unknown) => e);
  expect(rpcRetryAt(error)).toBeGreaterThan(Date.now() + 4000);
  expect(
    diagnosticFor(new Error("private transport", { cause: error })).code,
  ).toBe("RPC_RATE_LIMITED");
  expect(network).toHaveBeenCalledTimes(1);
  expect(budget.claim).toHaveBeenCalledTimes(2);
  expect(recheck).toHaveBeenCalledTimes(2);
});
