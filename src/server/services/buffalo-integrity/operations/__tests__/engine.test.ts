/** @jest-environment node */
import { type Observation } from "../types";
import { OperationEngine } from "../engine";
import { IntegrityError } from "../hash";
import { assertLoopbackUrl } from "../loopback";
import { productOperationRuntime } from "../runtime";
import {
  memoryRepository,
  fakeChain,
  intent,
  domain,
} from "../testing-fixtures";

async function setup() {
  const memory = memoryRepository(),
    chain = fakeChain();
  const engine = new OperationEngine(memory.repo, chain);
  const operation = await engine.create(
    "shared:operator",
    "request-1",
    intent,
    domain,
  );
  await engine.prepare(operation.id, operation.owner, 0);
  return { ...memory, chain, engine, id: operation.id, owner: operation.owner };
}
async function mintConfirmed(context: Awaited<ReturnType<typeof setup>>) {
  await context.engine.advance(context.id, context.owner, "mint");
  await context.engine.advance(context.id, context.owner, "resume");
}
async function reviewableReceipt() {
  const c = await setup();
  await c.engine.advance(c.id, c.owner, "mint");
  c.allSteps.get(c.id)![0]!.kind = "batch";
  const row = c.rows.get(c.id)!;
  row.state = "NEEDS_REVIEW";
  row.reason = "RECEIPT_TRANSACTION_MISMATCH";
  c.chain.sign.mockClear();
  c.chain.broadcast.mockClear();
  c.chain.nextStep.mockClear();
  return c;
}
test("receipt review verifies the existing canonical transaction without signing, broadcast or projection", async () => {
  const c = await reviewableReceipt();
  const version = c.rows.get(c.id)!.version;
  expect((await c.engine.reviewReceipt(c.id, c.owner, version)).state).toBe(
    "CHAIN_STEPS",
  );
  expect((await c.repo.steps(c.id))[0]!.state).toBe("CONFIRMED");
  expect(c.chain.verifyEffects).toHaveBeenCalledTimes(1);
  expect(c.chain.sign).not.toHaveBeenCalled();
  expect(c.chain.broadcast).not.toHaveBeenCalled();
  expect(c.chain.nextStep).not.toHaveBeenCalled();
  expect(c.chain.project).not.toHaveBeenCalled();
});
test.each(["missing", "pending", "reverted", "noncanonical", "unconfirmed"])(
  "receipt review keeps the stop for %s evidence",
  async (variant) => {
    const c = await reviewableReceipt();
    const s = (await c.repo.steps(c.id))[0]!;
    c.chain.observe.mockResolvedValue(
      variant === "missing"
        ? { state: "missing", latestNonce: 0, pendingNonce: 0 }
        : variant === "pending"
          ? { state: "pending" }
          : {
              state: "receipt",
              canonical: variant !== "noncanonical",
              confirmations: variant === "unconfirmed" ? 1 : 3,
              receipt: {
                transactionHash: s.hash!,
                blockHash: `0x${"aa".repeat(32)}`,
                blockNumber: "100",
                status: variant === "reverted" ? "reverted" : "success",
              },
            },
    );
    expect(
      (await c.engine.reviewReceipt(c.id, c.owner, c.rows.get(c.id)!.version))
        .state,
    ).toBe("NEEDS_REVIEW");
    expect(c.chain.verifyEffects).not.toHaveBeenCalled();
    expect(c.chain.sign).not.toHaveBeenCalled();
    expect(c.chain.broadcast).not.toHaveBeenCalled();
  },
);
test("receipt review rejects stale versions, unrelated review reasons and failed effect proofs", async () => {
  const c = await reviewableReceipt();
  const row = c.rows.get(c.id)!;
  await expect(
    c.engine.reviewReceipt(c.id, c.owner, row.version + 1),
  ).rejects.toThrow("STALE_OPERATION_REVISION");
  row.reason = "OTHER_REASON";
  await expect(
    c.engine.reviewReceipt(c.id, c.owner, row.version),
  ).rejects.toThrow("INVALID_OPERATION_STAGE");
  row.reason = "RECEIPT_TRANSACTION_MISMATCH";
  c.chain.verifyEffects.mockRejectedValue(
    new IntegrityError("RECEIPT_TRANSACTION_MISMATCH"),
  );
  await expect(
    c.engine.reviewReceipt(c.id, c.owner, row.version),
  ).rejects.toThrow("RECEIPT_TRANSACTION_MISMATCH");
  expect(row.state).toBe("NEEDS_REVIEW");
  expect(c.chain.broadcast).not.toHaveBeenCalled();
});

test("hash is pending, signed journal exists before broadcast, metadata needs explicit action", async () => {
  const c = await setup();
  c.chain.broadcast.mockImplementation(async (bytes) => {
    const step = (await c.repo.steps(c.id))[0]!;
    expect(step.signedBytes === bytes).toBe(true);
    expect(step.hash).not.toBeNull();
    expect(step.nonce).toBe("0");
    return step.hash!;
  });
  expect((await c.engine.advance(c.id, c.owner, "mint")).state).toBe(
    "CHAIN_PENDING",
  );
  expect(c.chain.project).not.toHaveBeenCalled();
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "AWAITING_METADATA_ACTION",
  );
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "AWAITING_METADATA_ACTION",
  );
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
});
test("double submit/two engine instances create one step and one mint", async () => {
  const c = await setup();
  const other = new OperationEngine(c.repo, c.chain);
  await Promise.all([
    c.engine.advance(c.id, c.owner, "mint"),
    other.advance(c.id, c.owner, "mint"),
  ]);
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
  expect(await c.repo.steps(c.id)).toHaveLength(1);
});
test("same key resumes, changed payload conflicts; owner cannot inspect arbitrary operation", async () => {
  const c = await setup();
  expect((await c.engine.create(c.owner, "request-1", intent, domain)).id).toBe(
    c.id,
  );
  await expect(
    c.engine.create(
      c.owner,
      "request-1",
      { ...intent, buffalo: { ...intent.buffalo, name: "changed" } },
      domain,
    ),
  ).rejects.toThrow("IDEMPOTENCY_PAYLOAD_CONFLICT");
  await expect(c.engine.status(c.id, "other")).rejects.toThrow(
    "OPERATION_NOT_FOUND",
  );
});
test("out-of-order API stage rejects without consuming a nonce or signing", async () => {
  const c = await setup();
  const draft = await c.engine.create(
    c.owner,
    "draft-2",
    { ...intent, buffalo: { ...intent.buffalo, microchip: "999000000000002" } },
    domain,
  );
  await expect(c.engine.advance(draft.id, c.owner, "metadata")).rejects.toThrow(
    "INVALID_OPERATION_STAGE",
  );
  await expect(c.engine.advance(c.id, c.owner, "metadata")).rejects.toThrow(
    "EXPLICIT_MINT_ACTION_REQUIRED",
  );
  expect(c.chain.sign).not.toHaveBeenCalled();
  expect(c.chain.nonce).not.toHaveBeenCalled();
});
test("unknown send never rebroadcasts on restart even without a recovery callback", async () => {
  const c = await setup();
  c.chain.broadcast.mockRejectedValueOnce(new Error("network lost"));
  expect((await c.engine.advance(c.id, c.owner, "mint")).state).toBe(
    "BROADCAST_UNKNOWN",
  );
  c.chain.observe.mockResolvedValueOnce({
    state: "missing",
    latestNonce: 0,
    pendingNonce: 0,
  });
  const restarted = new OperationEngine(c.repo, c.chain);
  expect((await restarted.advance(c.id, c.owner, "resume")).state).toBe(
    "BROADCAST_UNKNOWN",
  );
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
});
test("crash after send/response lost reconciles known receipt without remint", async () => {
  const c = await setup();
  c.chain.broadcast.mockRejectedValueOnce(
    new Error("response lost after submission"),
  );
  await c.engine.advance(c.id, c.owner, "mint");
  await c.engine.advance(c.id, c.owner, "resume");
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
  expect((await c.engine.status(c.id, c.owner)).actualToken).toBe("2000");
});
test("journal failure prevents broadcast; stale worker cannot act", async () => {
  const c = await setup();
  c.repo.journal = jest.fn(async () => {
    throw new IntegrityError("STALE_OPERATION_LEASE");
  });
  await c.engine.advance(c.id, c.owner, "mint");
  expect(c.chain.broadcast).not.toHaveBeenCalled();
});
test.each([
  ["pending", { state: "pending" as const }, "CHAIN_PENDING"],
  [
    "replaced",
    { state: "missing" as const, latestNonce: 1, pendingNonce: 1 },
    "NEEDS_REVIEW",
  ],
  [
    "reverted",
    {
      state: "receipt" as const,
      receipt: {
        transactionHash: "replace",
        blockHash: "0xaa",
        blockNumber: "100",
        status: "reverted" as const,
      },
      canonical: true,
      confirmations: 3,
    },
    "NEEDS_REVIEW",
  ],
  [
    "reorg",
    {
      state: "receipt" as const,
      receipt: {
        transactionHash: "replace",
        blockHash: "0xaa",
        blockNumber: "100",
        status: "success" as const,
      },
      canonical: false,
      confirmations: 3,
    },
    "RECOVERY_REQUIRED",
  ],
  [
    "insufficient confirmations",
    {
      state: "receipt" as const,
      receipt: {
        transactionHash: "replace",
        blockHash: "0xaa",
        blockNumber: "100",
        status: "success" as const,
      },
      canonical: true,
      confirmations: 2,
    },
    "CHAIN_PENDING",
  ],
])(
  "%s stays non-complete, no second mint",
  async (_name, observation, state) => {
    const c = await setup();
    await c.engine.advance(c.id, c.owner, "mint");
    const step = (await c.repo.steps(c.id))[0]!;
    const observed: Observation =
      observation.state === "receipt"
        ? {
            ...observation,
            receipt: { ...observation.receipt, transactionHash: step.hash! },
          }
        : observation;
    c.chain.observe.mockResolvedValueOnce(observed);
    expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(state);
    expect(c.chain.sign).toHaveBeenCalledTimes(1);
    expect(c.chain.project).not.toHaveBeenCalled();
  },
);
test("wrong receiver/URI/field effect proof prevents confirmation", async () => {
  const c = await setup();
  await c.engine.advance(c.id, c.owner, "mint");
  c.chain.verifyEffects.mockRejectedValueOnce(
    new IntegrityError("MINT_RECEIVER_MISMATCH"),
  );
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "NEEDS_REVIEW",
  );
  expect(c.chain.project).not.toHaveBeenCalled();
});
test("unmanaged pending nonce blocks signing; expiry never licenses another wallet step", async () => {
  const c = await setup();
  c.chain.nonce.mockResolvedValueOnce({ latest: 0, pending: 1 });
  expect((await c.engine.advance(c.id, c.owner, "mint")).state).toBe(
    "RECOVERY_REQUIRED",
  );
  expect(c.chain.sign).not.toHaveBeenCalled();
  const second = await c.engine.create(
    c.owner,
    "request-2",
    { ...intent, buffalo: { ...intent.buffalo, microchip: "999000000000002" } },
    domain,
  );
  await c.engine.prepare(second.id, c.owner, 0);
  expect((await c.engine.advance(second.id, c.owner, "mint")).reason).toBe(
    "WALLET_QUEUE_BUSY",
  );
});
test("projection outage recovers forward and prior confirmed receipt reorg blocks completion", async () => {
  const c = await setup();
  await mintConfirmed(c);
  await c.engine.advance(c.id, c.owner, "metadata");
  await c.engine.advance(c.id, c.owner, "resume");
  c.chain.project.mockRejectedValueOnce(new Error("DB outage"));
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "RECOVERY_REQUIRED",
  );
  expect(c.chain.sign).toHaveBeenCalledTimes(2);
  c.chain.observe.mockImplementationOnce(async (step) => ({
    state: "receipt",
    receipt: {
      transactionHash: step.hash!,
      blockHash: "0xbb",
      blockNumber: "101",
      status: "success",
    },
    canonical: false,
    confirmations: 3,
  }));
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "RECOVERY_REQUIRED",
  );
  expect(c.chain.project).toHaveBeenCalledTimes(1);
});
test("publication readback keeps its precise recovery reason and retry never signs again", async () => {
  const c = await setup();
  await mintConfirmed(c);
  await c.engine.advance(c.id, c.owner, "metadata");
  await c.engine.advance(c.id, c.owner, "resume");
  c.chain.project.mockRejectedValueOnce(
    new IntegrityError("PUBLIC_ASSET_READBACK_PENDING"),
  );
  const pending = await c.engine.advance(c.id, c.owner, "resume");
  expect(pending.state).toBe("RECOVERY_REQUIRED");
  expect(pending.reason).toBe("PUBLIC_ASSET_READBACK_PENDING");
  expect(pending.diagnostic?.stage).toBe("publication");
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "COMPLETED",
  );
  expect(c.chain.sign).toHaveBeenCalledTimes(2);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(2);
});
test("verified completion requires all chain effects and publication proof; DTO contains no signed bytes", async () => {
  const c = await setup();
  await mintConfirmed(c);
  await c.engine.advance(c.id, c.owner, "metadata");
  await c.engine.advance(c.id, c.owner, "resume");
  c.chain.verifyPublication.mockResolvedValueOnce(false);
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "NEEDS_REVIEW",
  );
  const status = await c.engine.status(c.id, c.owner);
  const data = JSON.stringify(status);
  expect(data).not.toContain("signedBytes");
  expect(data).not.toContain("calldata");
  expect(data).not.toContain("envelope");
});
test("fully verified path completes without a repeated mint", async () => {
  const c = await setup();
  await mintConfirmed(c);
  await c.engine.advance(c.id, c.owner, "metadata");
  await c.engine.advance(c.id, c.owner, "resume");
  expect((await c.engine.advance(c.id, c.owner, "resume")).state).toBe(
    "COMPLETED",
  );
  expect(c.chain.sign).toHaveBeenCalledTimes(2);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(2);
  expect((await c.engine.advance(c.id, c.owner, "mint")).state).toBe(
    "COMPLETED",
  );
  expect(c.chain.sign).toHaveBeenCalledTimes(2);
  await expect(c.engine.cancel(c.id, c.owner)).rejects.toThrow(
    "CANNOT_CANCEL_SIGNED_OPERATION",
  );
});
test("live feature cannot be enabled with an env toggle and non-loopback transports reject", () => {
  expect(() => productOperationRuntime()).toThrow("INTEGRITY_FEATURE_DISABLED");
  expect(() => assertLoopbackUrl("https://rpc.bitkubchain.io")).toThrow(
    "LOOPBACK_ONLY",
  );
  expect(() => assertLoopbackUrl("http://localhost:18549")).toThrow(
    "LOOPBACK_ONLY",
  );
  expect(assertLoopbackUrl("http://127.0.0.1:18549")).toBe(
    "http://127.0.0.1:18549/",
  );
});

test("deadline expires after signing computation: checkpoint prevents journal and broadcast", async () => {
  const c = await setup();
  let now = 0;
  const sign = c.chain.sign;
  c.chain.sign = jest.fn(async (...args) => {
    const result = await sign(...args);
    now = 11;
    return result;
  });
  const bounded = new OperationEngine(c.repo, c.chain, {
    milliseconds: 10,
    now: () => now,
  });
  expect((await bounded.advance(c.id, c.owner, "mint")).state).toBe(
    "RETRYABLE",
  );
  expect((await c.repo.steps(c.id))[0]!.hash).toBeNull();
  expect(c.chain.broadcast).not.toHaveBeenCalled();
});

test.each([true, false])(
  "crash before the durable send marker rechecks guard, changed=%s",
  async (changed) => {
    const c = await setup();
    const guard = jest.fn(async () => undefined);
    c.chain.beforeBroadcast = guard;
    guard.mockRejectedValueOnce(new Error("rpc read failed"));
    await c.engine.advance(c.id, c.owner, "mint");
    const signed = (await c.repo.steps(c.id))[0]!;
    expect(c.chain.broadcast).not.toHaveBeenCalled();
    expect(c.rows.get(c.id)!.state).toBe("SIGNING");
    if (changed)
      guard.mockRejectedValueOnce(
        new IntegrityError("EXTERNAL_CHAIN_BASELINE_CHANGED"),
      );
    c.chain.observe.mockResolvedValueOnce({
      state: "missing",
      latestNonce: 0,
      pendingNonce: 0,
    });
    const restarted = new OperationEngine(c.repo, c.chain);
    await restarted.advance(
      c.id,
      c.owner,
      "resume",
      undefined,
      async () => "autoReconcile",
    );
    expect(c.rows.get(c.id)!.state).toBe(
      changed ? "NEEDS_REVIEW" : "CHAIN_PENDING",
    );
    expect(c.chain.broadcast.mock.calls).toEqual(
      changed ? [] : [[signed.signedBytes]],
    );
    expect(c.chain.sign).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledTimes(2);
  },
);
test.each(["SIGNED", "PENDING"] as const)(
  "legacy SIGNING with %s has no evidence of non-submission",
  async (state) => {
    const c = await setup();
    await c.engine.advance(c.id, c.owner, "mint");
    Object.assign(c.allSteps.get(c.id)![0]!, { state, neverSent: undefined });
    c.rows.get(c.id)!.state = "SIGNING";
    c.chain.observe.mockResolvedValueOnce({
      state: "missing",
      latestNonce: 0,
      pendingNonce: 0,
    });
    await c.engine.advance(c.id, c.owner, "resume");
    expect(c.rows.get(c.id)!.state).toBe("BROADCAST_UNKNOWN");
    expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
  },
);
test("crash after proof but before release rechecks receipt and closes mint without metadata approval", async () => {
  const c = await setup();
  await mintConfirmed(c);
  c.rows.get(c.id)!.state = "CHAIN_PENDING";
  const release = jest.spyOn(c.repo, "releaseWallet");
  await c.engine.advance(
    c.id,
    c.owner,
    "resume",
    undefined,
    async () => "autoReconcile",
  );
  expect(c.rows.get(c.id)!.state).toBe("AWAITING_METADATA_ACTION");
  expect(release).toHaveBeenCalledTimes(1);
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
});
test("planned drain before signing releases unsigned reservation and unpauses the same operation", async () => {
  const c = await setup();
  c.chain.sign.mockRejectedValueOnce(
    new IntegrityError("INTEGRITY_WRITES_PAUSED"),
  );
  const paused = await c.engine.advance(c.id, c.owner, "mint");
  expect(paused.state).toBe("READY");
  expect(paused.reason).toBe("INTEGRITY_WRITES_PAUSED");
  expect(c.chain.broadcast).not.toHaveBeenCalled();
  expect((await c.repo.steps(c.id))[0]!.signedBytes).toBeNull();
  expect((await c.engine.advance(c.id, c.owner, "mint")).id).toBe(c.id);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
});

async function gasStoppedMint() {
  const c = await setup();
  c.chain.sign.mockRejectedValueOnce(new IntegrityError("GAS_BUDGET_EXCEEDED"));
  const release = jest.spyOn(c.repo, "releaseWallet");
  const state = await c.engine.advance(c.id, c.owner, "mint");
  expect(state.state).toBe("NEEDS_REVIEW");
  expect(state.reason).toBe("GAS_BUDGET_EXCEEDED");
  expect(c.chain.broadcast).not.toHaveBeenCalled();
  return { ...c, release, version: state.version };
}
test("fee rejection frees the wallet and only an explicit retry of this revision may sign the same mint", async () => {
  const c = await gasStoppedMint();
  expect(c.release).toHaveBeenCalledTimes(1);
  const step = c.allSteps.get(c.id)![0]!;
  await c.engine.advance(c.id, c.owner, "resume", c.version);
  await c.engine.advance(c.id, c.owner, "mint");
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
  await expect(
    c.engine.advance(c.id, c.owner, "mint", c.version - 1),
  ).rejects.toThrow("STALE_OPERATION_REVISION");
  await c.engine.advance(c.id, c.owner, "mint", c.version);
  expect(c.allSteps.get(c.id)).toHaveLength(1);
  expect(c.allSteps.get(c.id)![0]!.id).toBe(step.id);
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
  await c.engine.advance(c.id, c.owner, "resume");
  expect(c.rows.get(c.id)?.state).toBe("AWAITING_METADATA_ACTION");
  expect(c.chain.sign).toHaveBeenCalledTimes(2);
});
test.each([
  "nonce",
  "hash",
  "signedBytes",
  "expected",
  "other reason",
  "actual token",
])("no fee retry with %s", async (field) => {
  const c = await gasStoppedMint();
  const s = c.allSteps.get(c.id)![0]!;
  if (field === "expected") s.expected.data = "0xabcd";
  else if (field === "other reason")
    c.rows.get(c.id)!.reason = "UNAPPROVED_SIGNER";
  else if (field === "actual token") c.rows.get(c.id)!.actualToken = "123";
  else Object.assign(s, { [field]: "0x12" });
  await c.engine.advance(c.id, c.owner, "mint", c.version);
  expect(c.chain.sign).toHaveBeenCalledTimes(1);
  expect(c.chain.broadcast).not.toHaveBeenCalled();
});

async function lostMint() {
  const c = await setup();
  c.chain.broadcast.mockRejectedValueOnce(new Error("timeout"));
  const v = await c.engine.advance(c.id, c.owner, "mint");
  expect(v.state).toBe("BROADCAST_UNKNOWN");
  const step = c.allSteps.get(c.id)![0]!;
  const authorize = jest.fn(async () => true);
  const run = () =>
    c.engine.recoverSignedMint(c.id, c.owner, v.version, authorize);
  c.chain.sign.mockClear();
  c.chain.broadcast.mockClear();
  return { ...c, step, run, authorize };
}
test("explicit recovery broadcasts identical signed mint only when missing and nonce free", async () => {
  const c = await lostMint();
  c.chain.observe.mockResolvedValueOnce({
    state: "missing",
    latestNonce: 0,
    pendingNonce: 0,
  });
  await Promise.all([c.run(), c.run()]);
  expect(c.chain.sign).not.toHaveBeenCalled();
  expect(c.chain.broadcast.mock.calls).toEqual([[c.step.signedBytes]]);
  expect(c.allSteps.get(c.id)).toHaveLength(1);
  await expect(c.run()).rejects.toThrow("STALE_OPERATION_REVISION");
  await c.engine.advance(
    c.id,
    c.owner,
    "resume",
    undefined,
    async () => "autoReconcile",
  );
  expect(c.rows.get(c.id)!.state).toBe("AWAITING_METADATA_ACTION");
  expect(c.chain.broadcast).toHaveBeenCalledTimes(1);
});
test("late receipt stops at registration confirmation and pending never resends", async () => {
  for (const pending of [true, false]) {
    const c = await lostMint();
    if (pending) c.chain.observe.mockResolvedValueOnce({ state: "pending" });
    await c.run();
    expect(c.rows.get(c.id)!.state).toBe(
      pending ? "CHAIN_PENDING" : "AWAITING_METADATA_ACTION",
    );
    expect(c.chain.sign).not.toHaveBeenCalled();
    expect(c.chain.broadcast).not.toHaveBeenCalled();
  }
});
test.each([
  "pending nonce",
  "used nonce",
  "nonce gap",
  "wrong call",
  "altered bytes",
  "not allowed",
  "token",
  "other step",
])("manual mint recovery fails closed for %s", async (problem) => {
  const c = await lostMint();
  if (problem === "wrong call") c.step.expected.data = "0x123456";
  if (problem === "altered bytes") c.step.hash = "0x" + "55".repeat(32);
  if (problem === "not allowed") c.authorize.mockResolvedValue(false);
  if (problem === "token") c.rows.get(c.id)!.actualToken = "1234";
  if (problem === "other step") c.step.kind = "uri";
  const nonce = problem === "used nonce" ? 1 : problem === "nonce gap" ? -1 : 0;
  c.chain.observe.mockResolvedValueOnce({
    state: "missing",
    latestNonce: nonce,
    pendingNonce: problem === "pending nonce" ? 1 : nonce,
  });
  await c
    .run()
    .catch((error: unknown) => expect(error).toBeInstanceOf(IntegrityError));
  expect(c.chain.sign).not.toHaveBeenCalled();
  expect(c.chain.broadcast).not.toHaveBeenCalled();
});

test("confirmed prerequisites are checked again without journaling the same evidence", async () => {
  const c = await setup();
  await mintConfirmed(c);
  const mark = jest.spyOn(c.repo, "markStep");
  const release = jest.spyOn(c.repo, "releaseWallet");
  c.chain.observe.mockClear();
  c.chain.verifyEffects.mockClear();
  await c.engine.advance(c.id, c.owner, "metadata");
  const mint = (await c.repo.steps(c.id))[0]!;
  expect(c.chain.observe).toHaveBeenCalledWith(mint);
  expect(c.chain.verifyEffects).toHaveBeenCalledWith(
    expect.anything(),
    mint,
    mint.receipt,
  );
  expect(mark.mock.calls.map((call) => call[2])).toEqual(["PENDING"]);
  // A previous process could have stopped after markStep and before releasing.
  expect(release).toHaveBeenCalledWith(expect.anything(), mint);
});

test("queue retries stay on one revision and do no RPC until the wallet is available", async () => {
  const c = await setup();
  await mintConfirmed(c);
  const wallet = jest.spyOn(c.repo, "wallet").mockResolvedValueOnce(null);
  c.repo.queueAhead = jest.fn(async () => 2);
  const queued = await c.engine.advance(c.id, c.owner, "metadata");
  expect(queued).toMatchObject({
    state: "READY",
    reason: "WALLET_QUEUE_BUSY",
    queueAhead: 2,
  });
  c.chain.observe.mockClear();
  c.chain.nonce.mockClear();
  const stillQueued = await c.engine.advance(
    c.id,
    c.owner,
    "resume",
    queued.version,
  );
  expect(stillQueued).toMatchObject({
    state: queued.state,
    version: queued.version,
    queueAhead: 2,
    steps: queued.steps,
  });
  expect(wallet).toHaveBeenCalledTimes(1);
  expect(c.chain.observe).not.toHaveBeenCalled();
  expect(c.chain.nonce).not.toHaveBeenCalled();
  c.repo.queueAhead = jest.fn(async () => 0);
  const pending = await c.engine.advance(
    c.id,
    c.owner,
    "resume",
    queued.version,
  );
  expect(pending.state).toBe("CHAIN_PENDING");
  expect(pending).not.toHaveProperty("queueAhead");
  expect(c.chain.observe).toHaveBeenCalledTimes(1);
  expect(c.chain.sign).toHaveBeenCalledTimes(2);
});

test("mutation-only and known status reads avoid redundant reads and never trust a different owner or ID", async () => {
  const c = await setup();
  const status = jest.spyOn(c.engine, "status");
  await c.engine.advanceOnly(c.id, c.owner, "mint");
  expect(status).not.toHaveBeenCalled();
  const known = await c.repo.get(c.id, c.owner);
  const get = jest.spyOn(c.repo, "get");
  expect((await c.engine.status(c.id, c.owner, known)).state).toBe(
    "CHAIN_PENDING",
  );
  expect(get).not.toHaveBeenCalled();
  await expect(c.engine.status(c.id, "other", known)).rejects.toThrow(
    "OPERATION_NOT_FOUND",
  );
  await expect(c.engine.status("other", c.owner, known)).rejects.toThrow(
    "OPERATION_NOT_FOUND",
  );
});
