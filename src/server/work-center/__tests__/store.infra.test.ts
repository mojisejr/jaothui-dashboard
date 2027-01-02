/** @jest-environment node */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { Intake, Proposal } from "~/work-center/types";
import {
  businessWaiting,
  submit,
  feed,
  readNotices,
  claim,
  leaseForLane,
  heartbeat,
  finish,
  decide,
  report,
  getImage,
  putEvidence,
  readEvidence,
} from "../store";
jest.mock("~/server/db", () => ({
  get db() {
    return mockDb;
  },
}));
let mockDb: PrismaClient;
const url = process.env.WORK_CENTER_TEST_DATABASE_URL;
const draft = (): Intake => ({
  title: "note",
  system: "dashboard",
  kind: "bug",
  note: "private",
  key: randomUUID(),
  urgent: false,
  images: ["private/a"],
});
const proposal: Proposal = {
  reason: "need review",
  suggestion: "optimize",
  impact: "impact",
  cost: "0",
  risk: "yellow",
  scope: "preview only",
  sha: "a".repeat(40),
};
(url ? describe : describe.skip)(
  "Work Center PostgreSQL in disposable DB",
  () => {
    beforeAll(() => {
      const target = new URL(url!);
      if (
        target.hostname !== "localhost" ||
        target.pathname !== "/spec" ||
        !target.searchParams
          .get("host")
          ?.startsWith(process.cwd() + "/.tmp/") ||
        target.searchParams.size !== 1 ||
        target.username !== "wcdev"
      )
        throw Error("DISPOSABLE_DATABASE_REQUIRED");
      mockDb = new PrismaClient({ datasources: { db: { url } } });
    });
    beforeEach(async () => {
      await mockDb.$executeRaw`TRUNCATE work_center.evidence,work_center.event,work_center.job RESTART IDENTITY CASCADE`;
    });
    afterAll(async () => {
      await mockDb?.$disconnect();
    });
    it("projects only numeric shift results to authenticated staff", async () => {
      await report(
        "กะ 1/3 · 2027-01-02 · private-owner\nJT-8 • รอบขอรับงานใช้เวลา 1707 มิลลิวินาที วัดที่ตัวรับงาน 1 ครั้ง\nเรียก AI 0 ครั้ง • รวม 6 ครั้ง",
      );
      expect((await feed(false)).shiftDigest).toMatchObject({
        day: 1,
        latency: 1707,
        calls: 0,
      });
      await report(
        "กะ 2/3 · 2027-01-03\nตรวจโค้ด 4 รอบ · เปิด PR 1 รายการ · รอตัดสินใจ 1 งาน\nหน้าเว็บ · ผ่าน · 93 ms\nหน้างาน · ตรวจไม่ผ่าน private-owner\nJT-90 · private-owner\nหยุดเพื่อสำรองโควตา 50%",
      );
      const publicFeed = await feed(false);
      expect(publicFeed.shiftDigest).toMatchObject({
        audits: 4,
        prs: 1,
        decisions: 1,
        checked: 2,
        passed: 1,
        reserved: true,
      });
      expect(JSON.stringify(publicFeed)).not.toContain("private-owner");
      expect(publicFeed.notices).toEqual([]);
      await report("กะ 365 · 2028-01-01\nเรียก AI 2 ครั้ง • รวม 365 ครั้ง");
      expect((await feed(false)).shiftDigest).toMatchObject({
        day: 365,
        calls: 2,
      });
    });
    it("keeps the last read night report visible only to owners after more than 100 events", async () => {
      await report("private shift summary");
      await readNotices((await feed(true)).notices.map((n) => n.id));
      await mockDb.$executeRaw`INSERT INTO work_center.event(actor,kind,text) SELECT 'worker','coverage','fixture' FROM generate_series(1,105)`;
      expect(
        (await feed(true)).notices.some((n) => n.kind === "report" && n.read),
      ).toBe(true);
      expect((await feed(false)).notices).toEqual([]);
    });
    it("only wakes for ready business jobs", async () => {
      expect(await businessWaiting()).toBe(false);
      await submit("owner", { ...draft(), urgent: true });
      expect(await businessWaiting()).toBe(false);
      await submit("team", draft());
      expect(await businessWaiting()).toBe(true);
      await submit("team", draft());
      expect(await businessWaiting()).toBe(true);
    });
    it("deduplicates submissions and protects private content", async () => {
      const data = draft();
      const submitted = await Promise.all(
        Array.from({ length: 4 }, () => submit("team", data)),
      );
      expect(new Set(submitted.map((r) => r.id)).size).toBe(1);
      await expect(
        submit("team", { ...data, note: "different" }),
      ).rejects.toThrow("CONFLICT");
      await submit("owner", { ...draft(), title: "owner-private" });
      await report("private report");
      const team = await feed(false);
      expect(team.jobs).toHaveLength(1);
      expect(team.notices).toEqual([]);
      expect(JSON.stringify(team)).not.toContain("private");
      expect(await getImage(submitted[0]!.id, 0)).toBe(data.images[0]);
      const owner = await feed(true);
      expect(owner.jobs).toHaveLength(2);
      expect(owner.notices).toHaveLength(3);
      await readNotices(owner.notices.map((n) => n.id));
      expect((await feed(true)).notices.every((n) => n.read)).toBe(true);
    });
    it("deduplicates private evidence and rejects replacements of a receipted path", async () => {
      const path = "private/a";
      const bytes = Buffer.from([0, 1, 128, 255]);
      await Promise.all([putEvidence(path, bytes), putEvidence(path, bytes)]);
      await expect(putEvidence(path, Buffer.from("other"))).rejects.toThrow(
        "CONFLICT",
      );
      await expect(readEvidence("missing")).rejects.toThrow("CONFLICT");
      const { id } = await submit("team", draft());
      expect(await readEvidence(await getImage(id, 0))).toEqual(bytes);
      expect((await feed(false)).jobs[0]).not.toHaveProperty("images");
    });
    it("serializes evidence writes at 100 MiB without rejecting exact retries", async () => {
      await mockDb.$executeRaw`INSERT INTO work_center.evidence(path, bytes)
        SELECT 'seed/' || i, repeat('x', CASE WHEN i=50 THEN 2097151 ELSE 2097152 END)::bytea FROM generate_series(1, 50) i`;
      const bytes = Buffer.from("a");
      const paths = ["private/a", "private/b"];
      const attempts = await Promise.allSettled(
        paths.map((path) => putEvidence(path, bytes)),
      );
      expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
      const winner =
        paths[attempts.findIndex((a) => a.status === "fulfilled")]!;
      await putEvidence(winner, bytes);
      await expect(putEvidence("private/overflow", bytes)).rejects.toThrow(
        "CONFLICT",
      );
      expect(await readEvidence(winner)).toEqual(bytes);
    });
    it("separates workers by source even for urgent jobs and expired leases", async () => {
      const { id: owner } = await submit("owner", { ...draft(), urgent: true });
      const { id: oracle } = await submit("oracle", {
        ...draft(),
        urgent: true,
        system: "mobile",
      });
      expect(await claim(false, "business")).toBeNull();
      const { id: team } = await submit("team", { ...draft(), urgent: true });
      const business = (await claim(false, "business"))!;
      const night = (await claim(true, "night"))!;
      expect(business.job.id).toBe(team);
      expect(night.job.id).toBe(oracle);
      expect(await leaseForLane(oracle, night.lease, true)).toBe(true);
      expect(await leaseForLane(oracle, night.lease, false)).toBe(false);
      expect(await leaseForLane(team, business.lease, false)).toBe(true);
      expect(await leaseForLane(team, business.lease, true)).toBe(false);
      expect(await leaseForLane(team, night.lease, false)).toBe(false);
      expect(await claim(true, "night")).toBeNull();
      await mockDb.$executeRaw`UPDATE work_center.job SET lease_until=now()-interval '1 second' WHERE id=${team}`;
      expect(await leaseForLane(team, business.lease, false)).toBe(false);
      expect(await claim(true, "night")).toBeNull();
      const recovered = (await claim(false, "business"))!;
      expect(recovered.job.id).toBe(team);
      await finish({
        id: team,
        lease: recovered.lease,
        state: "completed",
        summary: "done",
        checkpoint: "done",
      });
      expect((await claim(true, "night"))?.job.id).toBe(owner);
    });
    it("counts only queued team jobs and permits recovery after the batch shrinks", async () => {
      const { id } = await submit("team", draft());
      await submit("owner", draft());
      expect(await businessWaiting()).toBe(true);
      const second = await submit("team", draft());
      expect((await claim(false, "business"))?.job.id).toBe(id);
      await decide({ id: second.id, version: 1, choice: "pause", comment: "" });
      await mockDb.$executeRaw`UPDATE work_center.job SET lease_until=now()-interval '1 second' WHERE id=${id}`;
      expect((await claim(false, "business"))?.job.recovering).toBe(true);
    });
    it("starts one ordinary job immediately and takes urgent work first", async () => {
      const { id } = await submit("team", draft());
      const urgent = await submit("team", {
        ...draft(),
        system: "event",
        urgent: true,
      });
      expect((await claim(false, "business"))?.job.id).toBe(urgent.id);
      expect((await claim(false, "business"))?.job.id).toBe(id);
      const priority = await submit("team", { ...draft(), system: "mobile" });
      await decide({
        id: priority.id,
        version: 1,
        choice: "prioritize",
        comment: "",
      });
      expect((await claim(false, "business"))?.job.id).toBe(priority.id);
    });
    it.each([false, true])(
      "only passes through a valid approval (expired=%s)",
      async (expired) => {
        const { id } = await submit("team", draft());
        const expiry = new Date(
          Date.now() + (expired ? -60000 : 60000),
        ).toISOString();
        await mockDb.$executeRaw`UPDATE work_center.job SET approval=${JSON.stringify({ expires: expiry, version: 1, scope: "review" })}::jsonb WHERE id=${id}`;
        expect(await claim(true, "night")).toBeNull();
        const job = (await claim(false, "business"))?.job;
        if (expired) expect(job?.approval).toBeUndefined();
        else expect(job?.approval?.expires).toBe(expiry);
      },
    );
    it("serializes competing work on the same repository and fences stale leases", async () => {
      await submit("team", draft());
      expect(await businessWaiting()).toBe(true);
      const { id } = await submit("team", { ...draft(), urgent: true });
      const claims = (
        await Promise.all(["a", "b", "c"].map((w) => claim(false, w)))
      ).filter((c) => c !== null);
      expect(claims).toHaveLength(1);
      const lease = claims[0]!.lease;
      expect(claims[0]!.job.id).toBe(id);
      await heartbeat(id, lease);
      await expect(heartbeat(id, randomUUID())).rejects.toThrow("CONFLICT");
      await mockDb.$executeRaw`UPDATE work_center.job SET lease_until=now()-interval '2 minutes' WHERE id=${id}`;
      await expect(heartbeat(id, lease)).rejects.toThrow("CONFLICT");
      const second = (await claim(false, "recovery"))!;
      expect(second.job.id).toBe(id);
      expect(second.job.recovering).toBe(true);
      expect(second.lease).not.toBe(lease);
      const done = {
        id,
        state: "completed" as const,
        summary: "checked",
        checkpoint: "verified",
      };
      await expect(finish({ ...done, lease })).rejects.toThrow("CONFLICT");
      await finish({ ...done, lease: second.lease });
      expect((await feed(false)).jobs.find((j) => j.id === id)?.state).toEqual(
        "completed",
      );
    });
    it("pins decisions regardless of reads and accepts the requested revision once", async () => {
      const { id } = await submit("owner", { ...draft(), urgent: true });
      const c = (await claim(true, "night"))!;
      await finish({
        id,
        lease: c.lease,
        state: "decision",
        summary: "decision",
        checkpoint: "held",
        proposal,
      });
      const request = await feed(true);
      await readNotices(request.notices.map((n) => n.id));
      const job = (await feed(true)).jobs[0]!;
      expect(job.state).toBe("decision");
      const action = {
        id,
        version: job.version,
        choice: "approve" as const,
        comment: "yes",
      };
      await expect(
        decide({ ...action, version: c.job.version }),
      ).rejects.toThrow("CONFLICT");
      const attempts = await Promise.allSettled([
        decide(action),
        decide(action),
      ]);
      expect(attempts.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      expect(await claim(false, "day")).toBeNull();
      const approved = (await claim(true, "next"))!;
      expect(approved.job.checkpoint).toContain("held");
      expect(approved.job.approval).toMatchObject({
        version: job.version,
        sha: proposal.sha,
        scope: proposal.scope,
      });
    });
    it("does not approve an expired decision", async () => {
      const { id } = await submit("owner", draft());
      const c = (await claim(true, "night"))!;
      await finish({
        id,
        lease: c.lease,
        state: "decision",
        summary: "decision",
        checkpoint: "parked",
        proposal,
      });
      await mockDb.$executeRaw`UPDATE work_center.job SET decision_until=now()-interval '1 second' WHERE id=${id}`;
      await expect(
        decide({
          id,
          version: c.job.version + 1,
          choice: "approve",
          comment: "",
        }),
      ).rejects.toThrow("CONFLICT");
      expect(await claim(true, "next")).toBeNull();
    });
    it("isolates independent jobs with identical titles and resumes only on command", async () => {
      const first = await submit("team", { ...draft(), images: [] });
      const next = await submit("team", { ...draft(), images: [] });
      expect(first.id).not.toEqual(next.id);
      const d = { id: next.id, comment: "owner-private", version: 1 };
      await decide({ ...d, choice: "prioritize" });
      const c = (await claim(false, "business"))!;
      expect(c.job.id).toBe(next.id);
      await expect(
        decide({ ...d, version: c.job.version, choice: "cancel" }),
      ).rejects.toThrow("CONFLICT");
      await finish({
        id: next.id,
        lease: c.lease,
        state: "paused",
        summary: "พัก",
        checkpoint: "log-private",
      });
      await decide({
        id: first.id,
        version: 1,
        choice: "pause",
        comment: "private",
      });
      expect(await claim(false, "business")).toBeNull();
      await decide({ ...d, version: c.job.version + 1, choice: "resume" });
      expect((await claim(false, "next"))?.job.checkpoint).toContain(
        "log-private",
      );
      expect(JSON.stringify(await feed(false))).not.toContain("private");
    });
    it("rejects forged proposals, cancellation replays and rejects once", async () => {
      const { id } = await submit("team", { ...draft(), urgent: true });
      const c = (await claim(false, "business"))!;
      const end = {
        id,
        lease: c.lease,
        summary: "pending",
        checkpoint: "private",
      };
      await expect(finish({ ...end, state: "decision" })).rejects.toThrow(
        "CONFLICT",
      );
      await expect(
        finish({ ...end, state: "completed", proposal }),
      ).rejects.toThrow("CONFLICT");
      await finish({ ...end, state: "decision", proposal });
      expect(JSON.stringify(await feed(false))).not.toContain(proposal.sha);
      const no = {
        id,
        version: c.job.version + 1,
        choice: "reject" as const,
        comment: "stop",
      };
      await decide(no);
      await expect(decide(no)).rejects.toThrow("CONFLICT");
      expect(await claim(false, "same")).toBeNull();
      const rows = await mockDb.$queryRaw<
        { kind: string }[]
      >`SELECT kind FROM work_center.event WHERE job_id=${id} ORDER BY version`;
      expect(rows.map((x) => x.kind)).toEqual([
        "submitted",
        "claimed",
        "decision",
        "reject",
      ]);
    });
    it("denies implicit database client access and stores the lease as a digest only", async () => {
      const rows = await mockDb.$queryRaw<
        { rls: boolean; open: boolean }[]
      >`SELECT relrowsecurity AS rls,
 EXISTS (SELECT FROM aclexplode(coalesce(relacl,acldefault('r',relowner))) WHERE grantee=0) AS open FROM pg_class WHERE relnamespace='work_center'::regnamespace AND relkind='r'`;
      expect(rows.length).toBeGreaterThanOrEqual(4);
      expect(rows.every((r) => r.rls && !r.open)).toBe(true);
      await submit("team", { ...draft(), urgent: true });
      const c = (await claim(false, "mac"))!;
      const [row] = await mockDb.$queryRaw<
        { lease_digest: string }[]
      >`SELECT lease_digest FROM work_center.job WHERE id=${c.job.id}`;
      expect(row?.lease_digest).toBeTruthy();
      expect(row?.lease_digest).not.toBe(c.lease);
    });
  },
);
