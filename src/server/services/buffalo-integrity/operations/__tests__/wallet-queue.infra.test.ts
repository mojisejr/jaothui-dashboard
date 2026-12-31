/** @jest-environment node */
import { randomUUID, randomBytes } from "crypto";
import { PrismaClient } from "@prisma/client";
import { OperationEngine } from "../engine";
import { PostgresOperationRepository } from "../postgres";
import { intent, plan, fakeChain } from "../testing-fixtures";

const url = process.env.BUFFALO_QUEUE_TEST_DATABASE_URL;
(url ? describe : describe.skip)("disposable PostgreSQL wallet queue", () => {
  let db: PrismaClient;
  let repo: PostgresOperationRepository;
  beforeAll(() => {
    const target = new URL(url!);
    if (
      target.hostname !== "127.0.0.1" ||
      target.pathname !== "/integrity_queue" ||
      target.search
    )
      throw Error("DISPOSABLE_DATABASE_REQUIRED");
    db = new PrismaClient({ datasources: { db: { url } } });
    repo = new PostgresOperationRepository(db);
  });
  afterAll(async () => db?.$disconnect());
  async function reserve(sender: string, chainId = 96) {
    const owner = randomUUID();
    const domain = { ...plan.domain, chainId };
    const approved = { ...plan, domain, sender };
    const op = await repo.create(
      owner,
      randomUUID(),
      {
        ...intent,
        buffalo: {
          ...intent.buffalo,
          microchip:
            "998" + String(Math.floor(Math.random() * 1e12)).padStart(12, "0"),
        },
      },
      domain,
    );
    const claim = (await repo.claim(op.id, owner, randomUUID()))!;
    await repo.ready(claim, approved);
    const step = await repo.reserveStep(
      claim,
      (await fakeChain().nextStep(op, []))!,
      0,
      approved,
    );
    return { claim, step, op };
  }
  type Request = Awaited<ReturnType<typeof reserve>>;
  async function wait(job: Request) {
    expect(await repo.wallet(job.claim, job.step)).toBeNull();
    await repo.setState(job.claim, "READY", "WALLET_QUEUE_BUSY");
  }
  const address = () => "0x" + randomBytes(20).toString("hex");
  test("five competing requests have one winner; retries, cancellation and stale re-entry preserve FIFO across clients", async () => {
    const sender = address();
    const [a, b, c, d, e] = await Promise.all([
      reserve(sender),
      reserve(sender),
      reserve(sender),
      reserve(sender),
      reserve(sender),
    ]);
    expect(await repo.wallet(a.claim, a.step)).not.toBeNull();
    for (const request of [b, c, d, e]) await wait(request);
    const restarted = new PostgresOperationRepository(db);
    expect(
      await Promise.all([b, c, d, e].map((r) => restarted.queueAhead(r.step))),
    ).toEqual([1, 2, 3, 4]);
    expect(await restarted.queueAhead(b.step, b.claim)).toBe(1);
    await repo.releaseWallet(a.claim, a.step);
    expect(
      await Promise.all(
        [c, d, e].map((r) => restarted.wallet(r.claim, r.step)),
      ),
    ).toEqual([null, null, null]);
    expect(await restarted.queueAhead(b.step)).toBe(0);
    await repo.cancel(b.claim);
    await db.$executeRaw`UPDATE buffalo_integrity.step SET updated_at=clock_timestamp()-interval '1 hour' WHERE id=${c.step.id}::uuid`;
    expect(await restarted.queueAhead(c.step, c.claim)).toBeUndefined();
    await wait(c);
    expect(await restarted.queueAhead(c.step)).toBe(2);
    expect(await restarted.wallet(d.claim, d.step)).not.toBeNull();
    expect(await restarted.wallet(e.claim, e.step)).toBeNull();
    const isolated = await reserve(sender, 97);
    expect(
      await restarted.wallet(isolated.claim, isolated.step),
    ).not.toBeNull();
  });
  test("competing acquisitions serialize; both leases must expire and a signed owner can never be displaced", async () => {
    const sender = address();
    const requests = await Promise.all([reserve(sender), reserve(sender)]);
    const results = await Promise.all(
      requests.map((r) => repo.wallet(r.claim, r.step)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
    const first = requests[results.findIndex(Boolean)]!;
    const next = requests[results.findIndex((r) => !r)]!;
    await db.$executeRaw`UPDATE buffalo_integrity.wallet_lease SET lease_until=clock_timestamp()-interval '1 hour' WHERE sender=${sender}`;
    expect(await repo.wallet(next.claim, next.step)).toBeNull();
    await repo.release(first.claim);
    const lease = await repo.wallet(next.claim, next.step);
    expect(lease).not.toBeNull();
    const signed = await fakeChain().sign(
      next.op,
      next.step,
      randomBytes(4).readUInt32BE(),
    );
    await repo.journal(next.claim, lease!, next.step, signed);
    await repo.release(next.claim);
    await db.$executeRaw`UPDATE buffalo_integrity.wallet_lease SET lease_until=clock_timestamp()-interval '1 hour' WHERE sender=${sender}`;
    const claim = (await repo.claim(
      first.op.id,
      first.op.owner,
      randomUUID(),
    ))!;
    expect(await repo.wallet(claim, first.step)).toBeNull();
    await expect(
      repo.journal(claim, results.find(Boolean)!, first.step, signed),
    ).rejects.toThrow("STALE_WALLET_LEASE");
  });

  test("rechecking a confirmed mint releases a crashed wallet without duplicating evidence and rejects a conflicting reservation", async () => {
    const sender = address();
    const { claim, step, op } = await reserve(sender);
    const lease = (await repo.wallet(claim, step))!;
    const chain = fakeChain();
    const token = randomBytes(6).readUIntBE(0, 6).toString();
    const proof = { actualToken: token, details: { verified: true } };
    const signed = await chain.sign(op, step, randomBytes(4).readUInt32BE());
    await repo.journal(claim, lease, step, signed);
    const receipt = {
      transactionHash: signed.hash,
      blockHash: "0x" + "aa".repeat(32),
      blockNumber: "100",
      status: "success" as const,
    };
    await repo.markStep(claim, step, "CONFIRMED", receipt, proof);
    await repo.release(claim); // process exited before releasing the wallet
    chain.verifyEffects.mockResolvedValue(proof);
    const engine = new OperationEngine(repo, chain);
    expect((await engine.advance(op.id, op.owner, "resume")).state).toBe(
      "AWAITING_METADATA_ACTION",
    );
    const evidence = await db.$queryRaw<
      { id: bigint }[]
    >`SELECT id FROM buffalo_integrity.event WHERE operation_id=${op.id}::uuid AND kind='STEP_CONFIRMED'`;
    expect(evidence).toHaveLength(1);
    const second = await reserve(sender);
    expect(await repo.wallet(second.claim, second.step)).not.toBeNull();
    const key = `96:${plan.domain.nft}:token:${token}`;
    await db.$executeRaw`UPDATE buffalo_integrity.reservation SET operation_id=${second.op.id}::uuid WHERE key=${key}`;
    expect((await engine.advance(op.id, op.owner, "metadata")).state).toBe(
      "NEEDS_REVIEW",
    );
    expect(chain.sign).toHaveBeenCalledTimes(1);
    expect(chain.broadcast).not.toHaveBeenCalled();
  });

  test("durable dispatch marker excludes automatic and repeated operator sends after process loss", async () => {
    const { op, claim, step } = await reserve(address());
    const lease = (await repo.wallet(claim, step))!;
    const signed = await fakeChain().sign(
      op,
      step,
      randomBytes(4).readUInt32BE(),
    );
    await repo.journal(claim, lease, step, signed);
    const first = (await repo.steps(op.id))[0]!;
    expect(first.neverSent).toBe(true);
    await repo.assertBroadcast(claim, first);
    await repo.release(claim);
    const after = new PostgresOperationRepository(db);
    const live = (await after.claim(op.id, op.owner, randomUUID()))!;
    const current = (await after.steps(op.id))[0]!;
    expect(current.neverSent).toBe(false);
    await expect(after.assertBroadcast(live, current)).rejects.toThrow(
      "STALE_BROADCAST_LEASE",
    );
    const permit = {
      operator: "fixture",
      version: (await after.get(op.id, op.owner)).version,
    };
    await expect(after.assertBroadcast(live, current, permit)).rejects.toThrow(
      "INSUFFICIENT_RECOVERY_EVIDENCE",
    );
    for (const age of [160, 120, 80, 10]) {
      await db.$executeRaw`INSERT INTO buffalo_integrity.event(operation_id,step_id,kind,detail,created_at) VALUES (${op.id}::uuid,${step.id}::uuid,'SIGNED_HASH_MISSING',${JSON.stringify({ hash: signed.hash })}::jsonb,clock_timestamp()-${age}::int * interval '1 second')`;
    }
    await after.assertBroadcast(live, current, permit);
    await after.release(live);
    const again = (await repo.claim(op.id, op.owner, randomUUID()))!;
    await expect(repo.assertBroadcast(again, current, permit)).rejects.toThrow(
      "INVALID_OPERATION_STAGE",
    );
    await repo.release(again);
  });
  test("five concurrent mints drain in queue order with one signature and three confirmations per operation", async () => {
    const chain = fakeChain();
    const engine = new OperationEngine(repo, chain);
    let nonce = randomBytes(4).readUInt32BE();
    chain.nonce.mockImplementation(async () => ({
      latest: nonce,
      pending: nonce++,
    }));
    chain.verifyEffects.mockImplementation(async (_op, step) => ({
      actualToken: String(Number(step.nonce) + 1),
      details: { verified: true },
    }));
    const jobs = await Promise.all(
      Array.from({ length: 5 }, async () => {
        const request = await reserve(plan.sender);
        await repo.release(request.claim);
        return request.op;
      }),
    );
    const status = () =>
      Promise.all(jobs.map((j) => engine.status(j.id, j.owner)));
    const advance = async (action: "mint" | "resume") => {
      await Promise.all(
        jobs.map((j) => engine.advanceOnly(j.id, j.owner, action)),
      );
    };
    await advance("mint");
    const initial = await status();
    const ordered = [...initial].sort(
      (a, b) => (a.queueAhead ?? 0) - (b.queueAhead ?? 0),
    );
    expect(ordered.map((j) => j.queueAhead)).toEqual([undefined, 1, 2, 3, 4]);
    for (let index = 0; index < ordered.length; index++) {
      if (index) {
        const waiting = (await status())
          .filter((j) => j.state === "READY")
          .reverse();
        await Promise.all(
          waiting.map((j) =>
            engine.advanceOnly(
              j.id,
              jobs.find((op) => op.id === j.id)!.owner,
              "resume",
              j.version,
            ),
          ),
        );
      }
      const pending = (await status()).filter(
        (j) => j.state === "CHAIN_PENDING",
      );
      expect(pending.map((j) => j.id)).toEqual([ordered[index]!.id]);
      const job = jobs.find((op) => op.id === pending[0]!.id)!;
      expect(
        (
          await engine.advance(
            job.id,
            job.owner,
            "resume",
            pending[0]!.version,
            async () => "autoReconcile",
          )
        ).state,
      ).toBe("AWAITING_METADATA_ACTION");
    }
    expect(chain.sign).toHaveBeenCalledTimes(5);
    expect(chain.broadcast).toHaveBeenCalledTimes(5);
    expect(chain.observe).toHaveBeenCalledTimes(5);
    expect(chain.verifyEffects).toHaveBeenCalledTimes(5);
  }, 15000);
});
