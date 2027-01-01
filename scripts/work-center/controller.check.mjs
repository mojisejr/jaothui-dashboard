import test from "node:test";
import assert from "node:assert/strict";
import { windowAt, charge, releaseAllowed, rolesFor } from "./controller.mjs";
import { exercise, harness } from "./simulate.mjs";
import { promptFor, codexArgs, publicConfig } from "./runtime.mjs";
const start = "2030-06-01";
const at = (date, hour = 0, min = 0) => Date.UTC(2030, 5, date, hour - 7, min);
test("Bangkok calendar boundaries, cutoff, daytime and day 4", () => {
  assert.equal(windowAt(start, at(0, 23, 59)).mode, "early");
  assert.equal(windowAt(start, at(1)).mode, "night");
  assert.equal(windowAt(start, at(2, 2, 29)).mode, "night");
  assert.equal(windowAt(start, at(2, 2, 30)).mode, "report");
  assert.equal(windowAt(start, at(1, 3)).mode, "urgent");
  assert.equal(windowAt(start, at(3, 3)).mode, "closed");
  assert.equal(windowAt(start, at(4)).mode, "closed");
  assert.throws(() => windowAt("2030-02-31", at(1)));
});
test("release vetoes first night and missing evidence", () => {
  const evidence = {
    system: "dashboard",
    risk: "green",
    writer: "a",
    reviewer: "b",
    approvals: true,
    checks: true,
    clean: true,
    rollback: true,
    monitor: true,
    quota: true,
  };
  assert.equal(releaseAllowed(windowAt(start, at(2)), evidence), true);
  for (const key of Object.keys(evidence))
    assert.equal(
      releaseAllowed(windowAt(start, at(2)), { ...evidence, [key]: null }),
      false,
      key,
    );
  assert.equal(
    releaseAllowed(windowAt(start, at(2)), { ...evidence, reviewer: "a" }),
    false,
  );
  for (const now of [at(1), at(2, 2), at(2, 5), at(4)])
    assert.equal(releaseAllowed(windowAt(start, now), evidence), false);
});
test("all three nights, duplicate wakes, urgent daytime, empty poll, and no fourth run", async () => {
  const trace = await exercise();
  assert.equal(trace.reports.length, 3);
  assert.equal(trace.finishes.length, 4);
  assert.ok(trace.finishes.every((x) => x.state === "decision"));
  assert.equal(trace.roles.length, 6);
  assert.equal(trace.claimsAfterClose, 0);
});
test("stale reads, reset or quota reserve stop admission", () => {
  const d = {};
  const now = at(1);
  const sample = { used: 10, minFree: 90, reset: at(6), time: now };
  for (const x of [
    null,
    { ...sample, time: now - 60001 },
    { ...sample, minFree: 50 },
    { ...sample, reset: now - 1 },
  ])
    assert.throws(() => charge({}, 1, x, now));
  const read = (day, used) =>
    charge(d, day, { ...sample, used, minFree: 100 - used }, now);
  assert.equal(read(1, 10), "go");
  assert.equal(read(1, 10.49), "go");
  assert.equal(read(1, 10.5), "warn");
  assert.equal(read(1, 11), "stop");
  assert.equal(read(2, 14), "go");
  assert.throws(() => charge(d, 2, { ...sample, reset: at(7) }, now));
  assert.equal(read(2, 15.5), "stop");
  assert.equal(read(3, 16), "warn");
  assert.equal(read(3, 16.5), "stop");
});
test("isolated prompt and explicit operational opt-in", () => {
  assert.throws(() => publicConfig({}));
  const text = promptFor("Quality", {
    id: 10,
    lease: "leaseSecret",
    title: "token 123456789012345",
    images: ["pathSecret"],
    note: "http://private.example?a=zzz",
    system: "mobile",
  });
  assert.doesNotMatch(
    text,
    /leaseSecret|pathSecret|123456789012345|private.example/,
  );
  const args = codexArgs();
  for (const f of [
    "read-only",
    "--ephemeral",
    "--ignore-user-config",
    "shell_tool",
    "multi_agent",
  ])
    assert.ok(args.includes(f));
});
test("uncertain recovery and expired approvals require a human and no AI", async () => {
  for (const patch of [
    { recovering: true },
    { approval: { expires: "2025-01-01", sha: "abc" } },
    { approval: { expires: "2099-01-01", sha: "bad" } },
  ]) {
    const h = harness();
    h.add({ source: "team", urgent: true, ...patch });
    await h.run(1, 7);
    assert.equal(h.trace.roles.length, 0);
    assert.equal(h.trace.finishes[0].state, "paused");
  }
});
test("only one urgent specialist, quality reviewer independent", () => {
  assert.deepEqual(rolesFor({ kind: "bug", urgent: true }, 2), ["Reliability"]);
  assert.deepEqual(rolesFor({ kind: "bug", urgent: false }, 2), [
    "Reliability",
    "Quality",
  ]);
});

test("business runs during night and day, owner waits for night, no credential crossover", async () => {
  const h = harness();
  const post = h.ctx.post;
  const log = [];
  const wrap = (lane) => async (req) => {
    log.push([lane, req.action, req.night ?? req.id]);
    return post(req);
  };
  h.ctx.businessPost = wrap("business");
  h.ctx.post = wrap("night");
  h.add({ source: "team", urgent: true });
  assert.equal(await h.run(1, 0), "decision");
  assert.equal(h.ctx.state.shifts[1].main, undefined);
  h.add({ source: "owner" });
  assert.equal(await h.run(1, 0, 1), "decision");
  assert.equal(h.ctx.state.shifts[1].main, 2);
  h.add({ source: "owner", urgent: true });
  h.add({ source: "team", urgent: false });
  assert.equal(await h.run(2, 8), "decision");
  assert.deepEqual(
    log.filter(([, action]) => action === "finish"),
    [
      ["business", "finish", 1],
      ["night", "finish", 2],
      ["business", "finish", 4],
    ],
  );
  for (const [lane, action, value] of log) {
    if (action === "claim") assert.equal(value, lane === "night");
    if (action === "heartbeat")
      assert.equal(lane, value === 2 ? "night" : "business");
  }
});

test("refuse wrong lane responses, including an unknown source", async () => {
  for (const [hour, source] of [
    [10, "owner"],
    [10, "oracle"],
    [0, "team"],
    [0, undefined],
  ]) {
    const h = harness({
      dayEnabled: hour !== 0,
      post: async (data) =>
        data.action === "claim"
          ? { job: { id: 1, source, version: 1, urgent: true }, lease: "mock" }
          : { ok: true },
    });
    assert.equal(await h.run(1, hour), "paused");
    assert.equal(h.trace.roles.length, 0);
  }
});

test("failed and missing analyses spend durable attempts across lanes, empty polls spend none", async () => {
  let calls = 0;
  const h = harness({
    inspect: async () => {
      if (++calls === 1) throw Error("analysis failed");
      return undefined;
    },
  });
  await h.run(1, 0);
  assert.equal(calls, 0);
  h.add({ source: "team", urgent: true });
  assert.equal(await h.run(1, 0, 1), "paused");
  h.ctx.state = JSON.parse(JSON.stringify(h.ctx.state));
  h.add({ source: "owner" });
  assert.equal(await h.run(1, 0, 2), "paused");
  h.add({ source: "team", urgent: true });
  assert.equal(await h.run(1, 11), "hold");
  assert.equal(calls, 2);
  assert.equal(h.trace.finishes.length, 2);
});

test("shared reserve and freshness deny calls on both lanes", async () => {
  for (const hour of [0, 10])
    for (const patch of [
      { minFree: 50 },
      { time: at(1, hour) - 60001 },
      { used: NaN },
    ]) {
      const h = harness();
      const sample = h.ctx.meter;
      h.ctx.meter = async () => ({ ...(await sample()), ...patch });
      h.add({ source: hour ? "team" : "owner", urgent: true });
      assert.equal(await h.run(1, hour), "hold");
      assert.equal(h.trace.roles.length, 0);
    }
});

test("idle polling ignores unrelated account spend, checks ready team batches at 30 minutes", async () => {
  const h = harness();
  assert.equal(await h.run(1, 9), "idle");
  const meter = h.ctx.meter;
  h.ctx.meter = async () => ({ ...(await meter()), used: 13, minFree: 87 });
  h.add({ source: "team" });
  assert.equal(await h.run(1, 9, 29), "idle");
  assert.equal(h.ctx.state.ledger.total, 0);
  assert.equal(h.trace.roles.length, 0);
  assert.equal(await h.run(1, 9, 30), "decision");
  assert.equal(h.trace.roles.length, 1);
});

test("an interrupted model attempt or exhausted pilot counter survives restarts", async () => {
  for (const saved of [
    { pendingAnalysis: { day: 1, id: 12, role: "Quality" } },
    { calls: 6 },
    { ledger: { day: 1, total: 2.5, current: 0.5 } },
  ]) {
    const h = harness({ state: { start, ...saved } });
    h.add({ source: "team", urgent: true });
    assert.equal(await h.run(2, 0), "hold");
    assert.equal(h.trace.roles.length, 0);
  }
});

test("half a point blocks the other lane and review before the daily hard limit", async () => {
  const h = harness();
  const inspect = h.ctx.inspect;
  const meter = h.ctx.meter;
  h.ctx.inspect = async (...args) => {
    h.ctx.meter = async () => ({
      ...(await meter()),
      used: 12.5,
      minFree: 87.5,
    });
    return inspect(...args);
  };
  h.add({ source: "owner" });
  assert.equal(await h.run(2, 0), "paused");
  h.add({ source: "team", urgent: true });
  assert.equal(await h.run(2, 10), "hold");
  assert.equal(h.trace.roles.length, 1);
  assert.equal(h.ctx.state.ledger.total, 0.5);
});

test("50% reserve is shared, persistent, and stops a running analysis at heartbeat", async () => {
  const h = harness();
  const read = h.ctx.meter;
  let free = 51;
  h.ctx.meter = async () => ({
    ...(await read()),
    used: 100 - free,
    minFree: free,
  });
  h.ctx.inspect = async (role, job, deadline, beat) => {
    free = 50;
    await beat();
    assert.fail("should halt");
  };
  h.add({ source: "team", urgent: true });
  assert.equal(await h.run(1, 8), "paused");
  assert.equal(h.ctx.state.reserveStop, true);
  h.ctx.state = JSON.parse(JSON.stringify(h.ctx.state));
  free = 99;
  h.add();
  assert.equal(await h.run(2, 0), "hold");
  assert.equal(h.ctx.state.calls, 1);
});
test("only Business can start before night one, idle checks need no model or meter", async () => {
  const h = harness({ earlyBusiness: true, hasBusiness: async () => false });
  h.add();
  assert.equal(await h.run(0, 2, 59), "early");
  assert.equal(await h.run(0, 9), "idle");
  assert.equal(h.ctx.state.ledger.last, undefined);
  h.ctx.hasBusiness = async () => true;
  h.add({ source: "team", urgent: true });
  assert.equal(await h.run(0, 9, 1), "decision");
  assert.equal(h.trace.reports.length, 0);
  assert.equal(await h.run(1, 0), "decision");
  assert.equal(h.trace.roles[0].id, 2);
  assert.equal(h.trace.roles[1].id, 1);
});

test("meter rounding jitter does not compound or hide a weekly reset", () => {
  const now = at(1),
    reset = at(6),
    ledger = {};
  const read = (offset) =>
    charge(
      ledger,
      1,
      { time: now, used: 2, minFree: 98, reset: reset + offset },
      now,
    );
  assert.equal(read(0), "go");
  assert.equal(read(1000), "go");
  assert.equal(read(-1000), "go");
  assert.equal(read(2000), "go");
  assert.throws(() => read(3000));
  assert.throws(() => read(604800000));
});
