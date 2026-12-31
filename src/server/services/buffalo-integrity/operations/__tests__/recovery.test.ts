/** @jest-environment node */
import { createHash, randomBytes } from "node:crypto";
import { OperationEngine } from "../engine";
import { IntegrityError } from "../hash";
import { RateLimited } from "../rpc-transport";
import { hasMissingEvidence, journalRetry, type JournalEvent } from "../retry";
import {
  domain,
  intent,
  fakeChain,
  memoryRepository,
} from "../testing-fixtures";
import type { StepKind } from "../types";

const token = randomBytes(32).toString("base64url");
const env = process.env;
beforeEach(() => {
  process.env = {
    ...env,
    BUFFALO_RECOVERY_ENABLED: "1",
    BUFFALO_RECOVERY_OPERATOR: "test-operator",
    BUFFALO_RECOVERY_TOKEN_SHA256: createHash("sha256")
      .update(token)
      .digest("hex"),
    VERCEL_ENV: undefined,
  };
});
afterEach(() => {
  process.env = env;
});

async function setup(kind: StepKind = "metadata") {
  const mem = memoryRepository(),
    chain = fakeChain();
  const restart = () => new OperationEngine(mem.repo, chain);
  const create = ["mint", "uri", "metadata"].includes(kind);
  const op = await restart().create(
    "shared:operator",
    "recovery",
    create
      ? intent
      : {
          kind: "edit",
          tokenId: "19",
          microchip: "123",
          patch: { dna: "new" },
        },
    domain,
  );
  const sequence: StepKind[] =
    kind === "metadata"
      ? ["mint", "uri", "metadata"]
      : kind === "uri"
        ? ["mint", "uri"]
        : kind === "dna_restore"
          ? ["batch", "dna_restore"]
          : [kind];
  const base = (await chain.nextStep(op, []))!;
  chain.nextStep.mockImplementation(async (_op, steps) => {
    const action = sequence[steps.length];
    if (!action) return null;
    return {
      kind: action,
      call: {
        ...base.call,
        to: ["mint", "uri"].includes(action) ? domain.nft : domain.manager,
        data: "0x123" + steps.length,
      },
    };
  });
  await restart().prepareOnly(op.id, op.owner, 0);
  const advance = (action: "mint" | "metadata" | "resume" = "resume") =>
    restart().advanceOnly(op.id, op.owner, action);
  for (const previous of sequence.slice(0, -1)) {
    await advance(previous === "mint" ? "mint" : "metadata");
    await advance();
  }
  const start = () => advance(kind === "mint" ? "mint" : "metadata");
  chain.sign.mockClear();
  chain.broadcast.mockClear();
  const row = mem.rows.get(op.id)!;
  const current = () => mem.allSteps.get(op.id)!.at(-1)!;
  return { ...mem, chain, restart, op, advance, start, row, current };
}

test("unsigned RPC throttling releases only a fully empty reservation and requires mint approval", async () => {
  const c = await setup("mint");
  const release = jest.spyOn(c.repo, "releaseWallet");
  c.chain.nonce.mockRejectedValueOnce(new RateLimited(Date.now() + 10_000));
  await c.start();
  expect(c.row).toMatchObject({
    state: "RETRYABLE",
    reason: "RPC_RATE_LIMITED",
  });
  expect(release).toHaveBeenCalledTimes(1);
  await expect(c.advance()).rejects.toThrow("EXPLICIT_MINT_ACTION_REQUIRED");
  expect(c.chain.sign).not.toHaveBeenCalled();
});

test("#1401 synthetic metadata: 429 before dispatch saves signed bytes and cooldown, then sends only once", async () => {
  const c = await setup();
  const at = Date.now() + 8_000;
  const mark = jest.spyOn(c.repo, "assertBroadcast");
  const save = jest.spyOn(c.repo, "setState");
  c.chain.beforeBroadcast = jest
    .fn(async () => undefined)
    .mockRejectedValueOnce(
      new Error("wrapped", { cause: new RateLimited(at) }),
    );
  await c.start();
  expect(mark).not.toHaveBeenCalled();
  expect(c.row).toMatchObject({
    state: "SIGNING",
    reason: "SIGNED_AWAITING_BROADCAST",
  });
  expect(save.mock.calls.at(-1)?.[4]).toEqual({
    nextAttemptAt: new Date(at).toISOString(),
  });
  const bytes = c.current().signedBytes;
  c.row.nextAttemptAt = new Date(at).toISOString();
  await c.advance();
  expect(mark).not.toHaveBeenCalled();
  c.row.nextAttemptAt = null;
  c.chain.observe.mockResolvedValueOnce({
    state: "missing",
    latestNonce: 0,
    pendingNonce: 0,
  });
  await c
    .restart()
    .advanceOnly(
      c.row.id,
      c.row.owner,
      "resume",
      undefined,
      async () => "autoReconcile",
    );
  expect(mark).toHaveBeenCalledTimes(1);
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
  expect(c.chain.broadcast.mock.calls).toEqual([[bytes]]);
  expect(c.row.state).toBe("CHAIN_PENDING");
});

async function lost(kind: StepKind) {
  const c = await setup(kind);
  c.chain.broadcast.mockRejectedValueOnce(new RateLimited(Date.now() + 5000));
  await c.start();
  expect(c.row.state).toBe("BROADCAST_UNKNOWN");
  const step = c.current();
  const observe = c.chain.observe.getMockImplementation()!;
  c.chain.observe.mockImplementation(async (target) =>
    target.id === step.id
      ? { state: "missing", latestNonce: 0, pendingNonce: 0 }
      : observe(target),
  );
  const request = {
    version: c.row.version,
    stepId: step.id,
    hash: step.hash!,
    observeOnly: false,
  };
  const run = (credential = token) =>
    c.restart().recoverSignedStep(c.row.id, c.row.owner, request, credential);
  return { ...c, step, request, run };
}
test.each<StepKind>([
  "mint",
  "uri",
  "metadata",
  "parents",
  "batch",
  "setter",
  "dna_restore",
])(
  "%s ambiguous dispatch cannot auto-replay and operator retries exact bytes after restart",
  async (kind) => {
    const c = await lost(kind);
    await c.advance();
    expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
    await expect(c.run("invalid")).rejects.toThrow(
      "RECOVERY_OPERATOR_REQUIRED",
    );
    await c.run();
    expect(c.chain.broadcast.mock.calls).toEqual([
      [c.step.signedBytes],
      [c.step.signedBytes],
    ]);
    expect(c.chain.assertRecoveryFunds).toHaveBeenCalledTimes(1);
    expect(c.chain.sign).toHaveBeenCalledTimes(1);
    await expect(c.run()).rejects.toThrow("STALE_OPERATION_REVISION");
  },
);

test.each([
  "stale hash",
  "wrong step",
  "altered intent",
  "bad calldata",
  "wallet changed",
  "budget",
  "current guard",
  "nonce moved",
  "nonce conflict",
  "disabled",
  "missing proof",
])("operator recovery stops for %s", async (problem) => {
  const c = await lost("metadata");
  if (problem === "stale hash") c.request.hash = "invalid";
  if (problem === "wrong step") c.request.stepId = "bad";
  if (problem === "altered intent") c.row.intentHash = "altered";
  if (problem === "bad calldata") c.step.expected.data = "0x0000";
  if (problem === "wallet changed")
    jest
      .spyOn(c.repo, "assertBroadcast")
      .mockRejectedValueOnce(new IntegrityError("STALE_BROADCAST_LEASE"));
  if (problem === "budget") c.step.envelope!.gasPrice = "1000000000000";
  if (problem === "current guard")
    c.chain.beforeBroadcast = jest.fn(async () => {
      throw new IntegrityError("BASELINE_CHANGED");
    });
  if (problem === "nonce moved")
    c.chain.nonce.mockResolvedValueOnce({ latest: 0, pending: 1 });
  if (problem === "nonce conflict")
    c.chain.observe.mockResolvedValueOnce({
      state: "missing",
      latestNonce: 1,
      pendingNonce: 1,
    });
  if (problem === "disabled") process.env.BUFFALO_RECOVERY_ENABLED = "0";
  if (problem === "missing proof") c.allSteps.get(c.row.id)![0]!.proof = null;
  await expect(c.run()).rejects.toThrow();
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
});
test("a timeout is not negative lookup evidence and the cooldown survives a reload", () => {
  const row = (kind: string, ms: number): JournalEvent => ({
    kind,
    reason: null,
    step_id: "metadata",
    created_at: new Date(ms),
  });
  const rows = [
    row("SIGNED_BEFORE_BROADCAST", 0),
    {
      ...row("BROADCAST_UNKNOWN", 100),
      next_attempt_at: new Date(17000).toISOString(),
    },
  ];
  expect(journalRetry(rows, "autoReconcile", 1000, "CREATE")?.nextAt).toBe(
    new Date(17000).toISOString(),
  );
  for (let i = 0; i < 4; i++)
    rows.push(row("CREATE_RECONCILE_ATTEMPT", i + 1000));
  expect(hasMissingEvidence(rows)).toBe(false);
  for (const at of [20000, 40000, 80000, 150000])
    rows.push(row("SIGNED_HASH_MISSING", at));
  expect(hasMissingEvidence(rows)).toBe(true);
  rows.push(row("CHAIN_PENDING", 160000));
  expect(hasMissingEvidence(rows)).toBe(false);
});
