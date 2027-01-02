import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./simulate.mjs";
import { codexArgs, promptFor } from "./runtime.mjs";

const path = "src/components/List.tsx";
const edit = {
  path,
  before: "<p>ไม่มีข้อมูล</p>",
  after: "<p>ยังไม่มีข้อมูล</p>",
};
const evidence = {
  base: "a".repeat(40),
  edits: [edit],
  checks: [
    "next lint",
    "tsc --noEmit",
    "jest --runInBand --no-cache",
    "next build (offline font fixture)",
  ],
  context: [
    { path, text: "// user@example.test\nconst Empty = () => " + edit.before },
  ],
};
function fixture({
  source = "team",
  input = structuredClone(evidence),
  second = false,
  inspect,
  beforeReview,
} = {}) {
  const calls = [],
    decisions = [];
  const h = harness({
    weekly: true,
    continuous: true,
    progress: true,
    prepare: async () => ({
      base: evidence.base,
      fragments: evidence.context,
      expand: () => [{ path, text: evidence.context[0].text + ";" }],
      clean() {},
      async publish(plan, guard, save, report) {
        beforeReview?.(h);
        const approved = await report.reviewBlue(input);
        const replay = await report.reviewBlue(input);
        await guard();
        decisions.push({ approved, replay });
        return { state: "paused", summary: "PR #1", checkpoint: "" };
      },
    }),
    inspect: async (role, job, deadline, beat, lead, context) => {
      calls.push({
        role,
        job,
        deadline,
        lead,
        context,
        pending: h.ctx.state.pendingAnalysis,
      });
      if (role === "Developer") {
        const expand = second && calls.length === 1;
        return {
          reason: "AUTHOR_ONLY",
          suggestion: "DO_NOT_SEND",
          disposition: expand ? "context" : "patch",
          edits: expand ? [] : [edit],
        };
      }
      if (inspect) return inspect({ h, beat, context, input });
      await beat();
      return { verdict: "approve", binding: context.binding };
    },
  });
  const clock = h.ctx.now;
  h.ctx.now = () => clock() + (h.elapsed ?? 0);
  h.add({ source, note: "REPORT_ONLY", urgent: true });
  return {
    h,
    calls,
    decisions,
    run: () => h.run(1, source === "team" ? 11 : 1),
  };
}

test("Blue is a single isolated and metered pass on the verified patch in either queue", async () => {
  for (const source of ["team", "owner"]) {
    const { h, calls, decisions, run } = fixture({ source, second: true });
    await run();
    assert.deepEqual(
      calls.map((x) => x.role),
      ["Developer", "Developer", "Blue"],
    );
    const review = calls.at(-1);
    assert.equal(review.deadline, calls[0].deadline);
    assert.equal(review.pending.role, "Blue");
    assert.equal(review.lead, undefined);
    assert.match(review.context.binding, /^[a-f0-9]{64}$/);
    assert.deepEqual(review.context.edits, evidence.edits);
    assert.deepEqual(review.context.checks, evidence.checks);
    const prompt = promptFor(
      "Blue",
      review.job,
      { reason: "AUTHOR_ONLY" },
      review.context,
    );
    assert.doesNotMatch(
      prompt,
      /REPORT_ONLY|AUTHOR_ONLY|DO_NOT_SEND|user@example/,
    );
    assert.match(prompt, /deny/);
    const args = codexArgs("blue");
    assert.ok(args.includes("--ephemeral") && args.includes("read-only"));
    assert.match(
      args[args.indexOf("--output-schema") + 1],
      /blue\.schema\.json$/,
    );
    assert.equal(h.ctx.state.calls, 3);
    assert.equal(h.ctx.state.pendingAnalysis, null);
    assert.deepEqual(decisions, [{ approved: true, replay: false }]);
  }
});
test("denials, incomplete or stale replies and CLI failure allow PR only", async () => {
  for (const inspect of [
    ({ context }) => ({ verdict: "deny", binding: context.binding }),
    ({ context }) => ({
      verdict: "approve",
      binding: context.binding,
      edits: [],
    }),
    () => ({ verdict: "approve", binding: "f".repeat(64) }),
    () => ({ verdict: "approve" }),
    () => {
      throw Error("CLI failed");
    },
  ]) {
    const { h, calls, decisions, run } = fixture({ inspect });
    await run();
    assert.equal(calls.length, 2);
    assert.deepEqual(decisions, [{ approved: false, replay: false }]);
    assert.equal(h.ctx.state.pendingAnalysis, null);
  }
});
test("invalid, oversized or unrelated evidence cannot spend Blue quota", async () => {
  for (const invalid of [
    { base: "c".repeat(40) },
    { checks: [] },
    { context: [] },
    { edits: [{ ...edit, after: "different" }] },
    { context: [{ path, text: "x".repeat(50000) + edit.before }] },
  ]) {
    const { calls, decisions, run } = fixture({
      input: { ...evidence, ...invalid },
    });
    await run();
    assert.equal(calls.length, 1);
    assert.deepEqual(decisions, [{ approved: false, replay: false }]);
  }
});
test("no PR after lost lease, cancellation, time limit, unavailable meter or reserve floor", async () => {
  for (const fail of ["lease", "cancel", "time", "unknown", "floor", "short"]) {
    const { h, calls, decisions, run } = fixture({
      inspect: async ({ h, beat, context }) => {
        const meter = h.ctx.meter,
          post = h.ctx.post;
        if (fail === "lease")
          h.ctx.post = (p) =>
            p.action === "heartbeat" ? Promise.reject(Error("lease")) : post(p);
        if (fail === "cancel") h.ctx.cancelled = () => true;
        if (fail === "time") h.elapsed = 11 * 60000;
        if (fail === "unknown") h.ctx.meter = async () => null;
        if (fail === "floor")
          h.ctx.meter = async () => ({
            ...(await meter()),
            used: 50,
            minFree: 50,
          });
        if (fail === "short")
          h.ctx.meter = async () => ({ ...(await meter()), minFree: 0 });
        try {
          await beat();
        } finally {
          h.ctx.post = post;
          h.ctx.meter = meter;
        }
        return { verdict: "approve", binding: context.binding };
      },
    });
    assert.equal(await run(), "paused");
    assert.equal(calls.length, 2);
    assert.deepEqual(decisions, [], fail);
    if (fail === "floor") assert.equal(h.ctx.state.reserveStop, true);
    assert.ok(!h.ctx.state.pendingAnalysis);
  }
});
test("quota before Blue and unresolved previous analysis block new work", async () => {
  const { h, calls, decisions, run } = fixture({
    beforeReview: (h) => {
      h.ctx.meter = async () => null;
    },
  });
  await run();
  assert.equal(calls.length, 1);
  assert.deepEqual(decisions, []);
  const other = fixture();
  other.h.ctx.state.pendingAnalysis = { day: 1, role: "Blue", id: 7 };
  assert.equal(await other.run(), "hold");
  assert.deepEqual(other.calls, []);
});
