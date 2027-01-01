// Temporary DB with the real schema, worker controller and queue. No external services.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import jiti from "jiti";
import { harness } from "../simulate.mjs";
import { diagnose } from "../baseline.mjs";
const dir = process.cwd() + "/.tmp/jtwc3";
if (
  process.env.WORK_CENTER_SANDBOX !== "local" ||
  !existsSync(dir + "/.s.PGSQL.55438")
)
  throw Error("disposable cluster only");
process.env.DATABASE_URL =
  "postgresql://wcdev@localhost:55438/jobs5?host=" + dir;
const load = jiti(fileURLToPath(import.meta.url), {
  alias: { "~": process.cwd() + "/src" },
});
const store = load("~/server/work-center/store.ts");
const { db } = load("~/server/db.ts");
try {
  const day = 86400000;
  const start = new Date(Date.now() + 7 * 3600000 - day)
    .toISOString()
    .slice(0, 10);
  const offset =
    Date.parse(start + "T00:00:00+07:00") -
    Date.parse("2030-06-01T00:00:00+07:00");
  const mirror = [];
  const h = harness({
    start,
    state: { start },
    sha: "a".repeat(40),
    diagnose,
    enqueue: async (s) => (await store.submit("oracle", s)).id,
    mirror: async (d) => {
      mirror.push(d);
      return "confirmed";
    },
    post: async (data) => {
      if (data.action === "claim") return store.claim(data.night, data.worker);
      if (data.action === "heartbeat")
        return store.heartbeat(data.id, data.lease);
      if (data.action === "finish") return store.finish(data);
      if (data.action === "report") return store.report(data.text);
      throw Error("unknown verb");
    },
  });
  const raw = h.ctx.now;
  h.ctx.now = () => raw() + offset;
  h.ctx.meter = async () => ({
    used: 7,
    minFree: 93,
    time: h.ctx.now(),
    reset: Date.parse(start) + 5 * day,
  });
  assert.equal((await store.feed(true)).jobs.length, 0);
  const draft = {
    title: "ทดสอบคิว",
    note: "synthetic",
    key: randomUUID(),
    urgent: false,
    system: "dashboard",
    kind: "bug",
    images: [],
  };
  const first = await store.submit("owner", draft);
  assert.deepEqual(await store.submit("owner", draft), first);
  assert.equal(await h.run(1, 0, 10), "decision");
  await h.run(1, 2, 55);
  const job = (await store.feed(true)).jobs[0];
  await store.decide({
    id: first.id,
    version: job.version,
    choice: "approve",
    comment: "ตรวจเบื้องต้นเท่านั้น",
  });
  assert.equal(await h.run(1, 10), "idle");
  const urgent = await store.submit("team", {
    ...draft,
    key: randomUUID(),
    urgent: true,
  });
  assert.equal(await h.run(1, 11), "decision");
  assert.equal(h.trace.roles.at(-1).id, urgent.id);
  // A restart reads only durable state and claims the approved version.
  h.ctx.state = JSON.parse(JSON.stringify(h.ctx.state));
  assert.equal(await h.run(2, 0, 10), "paused");
  assert.equal(h.trace.roles.at(-1).id, first.id);
  const prior = (await store.feed(true)).jobs.find((j) => j.id === first.id);
  assert.match(prior.summary, /อนุมัติ/);
  await h.run(2, 2, 55);
  await h.run(3, 1, 15);
  assert.equal(await h.run(3, 1, 16), "completed");
  await h.run(3, 2, 55);
  assert.equal(await h.run(4, 0), "closed");
  const feed = await store.feed(true);
  assert.equal(feed.notices.filter((n) => n.kind === "report").length, 3);
  assert.equal(mirror.length, 3);
  assert.equal(feed.jobs.length, 3);
  assert.equal((await store.feed(false)).jobs.length, 1);
  console.log(
    "PostgreSQL • 3 nights • approval resumed with same ID • 3 reports • 3 mock mirrors • day 4 closed",
  );
  console.log(
    feed.jobs.map(({ id, state, version }) => ({ id, state, version })),
  );
} finally {
  await db.$disconnect();
}
