/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { submit, claim, feed, finish, progress } from "../store";
import { reserve, settle, chat, change } from "../delivery";
jest.mock("~/server/db", () => ({
  get db() {
    return mockDb;
  },
}));
let mockDb: PrismaClient;
const url = process.env.WORK_CENTER_TEST_DATABASE_URL;
const add = () =>
  submit("team", {
    title: "private title",
    kind: "other",
    system: "mobile",
    note: "private",
    images: [],
    key: randomUUID(),
    urgent: true,
  });
(url ? describe : describe.skip)("work-center relay", () => {
  beforeAll(() => {
    if (
      url !==
      "postgresql://wcdev@localhost:57660/spec?host=" +
        process.cwd() +
        "/.tmp/jtd"
    )
      throw Error("local database required");
    mockDb = new PrismaClient({ datasources: { db: { url } } });
  });
  beforeEach(async () => {
    await mockDb.$executeRaw`TRUNCATE work_center.delivery,work_center.event,work_center.job RESTART IDENTITY`;
  });
  afterAll(async () => {
    await mockDb?.$disconnect();
  });
  it("one concurrent delivery, a retry with a new receipt, idempotent acknowledgement", async () => {
    const { id } = await add();
    const pair = await Promise.all([reserve(), reserve()]);
    expect(pair.filter(Boolean)).toHaveLength(1);
    const first = pair.find(Boolean)!;
    expect(JSON.stringify(first)).not.toContain("private");
    await settle({
      action: "settle",
      receipt: first.receipt,
      result: "retry",
      delay: 10,
    });
    expect(await reserve()).toBeNull();
    await mockDb.$executeRaw`UPDATE work_center.delivery SET due=now()`;
    const second = (await reserve())!;
    expect(second.receipt).not.toBe(first.receipt);
    const ack = {
      action: "settle",
      receipt: second.receipt,
      result: "sent",
      message: "123456789012345678",
    } as const;
    await settle(ack);
    await settle(ack);
    expect(await reserve()).toBeNull();
    expect((await feed(false)).jobs[0]?.id).toBe(id);
  });
  it("tracks chat work once and won't reopen a completed job or rewrite another revision", async () => {
    const { id } = await add();
    const cmd = { id, version: 1, phase: "started", system: "mobile" } as const;
    await chat(cmd);
    await chat(cmd);
    await expect(chat({ ...cmd, phase: "completed" })).rejects.toThrow(
      "CONFLICT",
    );
    await chat({ ...cmd, version: 2, phase: "review", pr: 42 });
    await chat({ ...cmd, version: 3, phase: "completed" });
    expect((await feed(false)).jobs[0]).toMatchObject({
      state: "completed",
      version: 4,
    });
    await expect(chat({ ...cmd, version: 4 })).rejects.toThrow("CONFLICT");
    expect((await feed(true)).notices.map((n) => n.kind)).toEqual([
      "completed",
      "paused",
      "chat_start",
      "submitted",
    ]);
    for (let i = 0; i < 4; i++) {
      const entry = (await reserve())!;
      expect(entry.pr).toEqual(i < 2 ? null : 42);
      if (i === 2) expect(entry.history).toHaveLength(2);
      expect(JSON.stringify(entry)).not.toContain("private");
      await settle({
        action: "settle",
        receipt: entry.receipt,
        result: "sent",
        message: "12345678901234567" + i,
      });
    }
    expect(() => change.parse({ ...cmd, note: "something" })).toThrow();
  });
  it("keeps a valid worker lease through tests and production and retains both PR numbers", async () => {
    const { id } = await add();
    const { lease } = (await claim(false, "test"))!;
    await expect(progress(id, "invalid", "testing")).rejects.toThrow(
      "CONFLICT",
    );
    await progress(id, lease, "testing");
    await progress(id, lease, "preview", 23);
    await progress(id, lease, "promote", 24);
    await progress(id, lease, "deploying", 24);
    await finish({
      id,
      lease,
      summary: "verified",
      checkpoint: "ok",
      state: "completed",
    });
    await expect(progress(id, lease, "testing")).rejects.toThrow("CONFLICT");
    let i = 0;
    for (const pr of [null, null, null, 23, 24, 24, 24]) {
      const item = (await reserve())!;
      expect(item.pr).toBe(pr);
      if (i === 3) expect(item.history.length).toBe(3);
      await settle({
        action: "settle",
        result: "sent",
        receipt: item.receipt,
        message: "22345678901234567" + i++,
      });
    }
    expect(await reserve()).toBeNull();
  });
  it("does not steal leases, and fences uncertain sends with an owner notice", async () => {
    const { id } = await add();
    const job = await claim(false, "test");
    expect(job).toBeTruthy();
    await expect(
      chat({ id, version: 2, phase: "completed", system: "mobile" }),
    ).rejects.toThrow("CONFLICT");
    await finish({
      id,
      lease: job!.lease,
      summary: "รอรีวิว PR #42 · ยังไม่ได้รวมโค้ด",
      checkpoint: "private",
      state: "paused",
    });
    const first = (await reserve())!;
    await settle({
      action: "settle",
      receipt: first.receipt,
      result: "unknown",
    });
    expect((await feed(true)).notices[0]?.kind).toBe("delivery_review");
    const next = (await reserve())!;
    expect(next.kind).toBe("claimed");
    await mockDb.$executeRaw`UPDATE work_center.delivery SET due=now() WHERE status='sending'`;
    expect(await reserve()).toMatchObject({ kind: "paused", pr: 42 });
    expect(
      (await feed(true)).notices.filter((n) => n.kind === "delivery_review"),
    ).toHaveLength(2);
  });
});
