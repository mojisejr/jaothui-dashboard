import assert from "node:assert/strict";
import test from "node:test";
import ts from "typescript";
import { authorizePatrol, patrolSpec } from "./night.mjs";
import { authorizeRelease, submitReview } from "./review.mjs";
function setup(lane, blue) {
  const job =
    lane === "oracle"
      ? { ...patrolSpec("2027-01-02", 1, 0), id: 15, source: lane, version: 2 }
      : {
          id: 15,
          system: "dashboard",
          source: lane,
          title: "ปรับการแสดงผล",
          note: "ข้อความล้นกรอบ",
        };
  const scope =
    lane === "oracle" ? authorizePatrol(job, "2027-01-02", 1, [15]) : undefined;
  const path = scope?.paths[0] ?? "src/components/Panel.tsx";
  const before = blue ? "whitespace-nowrap" : "อัพเดท",
    after = blue ? "whitespace-normal" : "อัปเดต";
  const text =
    'export const A=()=> <p className="whitespace-nowrap">อัพเดทข่าวสาร</p>';
  let count = 0;
  const params = {
    job,
    scope,
    files: new Map([[path, text]]),
    ts,
    changes: [{ path, content: text.replace(before, after) }],
    base: "a".repeat(40),
    plan: { edits: [{ path, before, after }] },
    visible: [{ path, text }],
    checks: ["next build"],
    save: () => {},
    config: { mode: "green-blue-v1", io: {} },
    reporting: {
      progress: () => {},
      watch: () => {},
      timeLeft: () => 550000,
      reviewBlue: async () => {
        count++;
        return true;
      },
    },
  };
  return { params, count: () => count };
}
test("same policy routes genuine patrol, owner and team; Blue needs a separate positive review", async () => {
  for (const source of ["team", "owner", "oracle"])
    for (const blue of [false, true]) {
      const { params, count } = setup(source, blue);
      const promotion = await authorizeRelease(params);
      assert.equal(promotion?.tier, blue ? "blue" : "green");
      assert.equal(count(), blue ? 1 : 0);
      params.reporting.reviewBlue = async () => false;
      if (blue) assert.ok(!(await authorizeRelease(params)));
      params.reporting.timeLeft = () => 60000;
      assert.ok(!(await authorizeRelease(params)));
    }
});
test("forged capability, reuse and edits after approval cannot publish", async () => {
  const { params } = setup("oracle", true);
  const promotion = await authorizeRelease(params);
  for (const p of [{ ...promotion }, promotion, promotion]) {
    await assert.rejects(
      submitReview({ ...params, promotion: p, changes: [] }),
      /invalid promotion/,
    );
  }
  assert.ok(
    !(await authorizeRelease({ ...params, scope: { ...params.scope } })),
  );
  assert.ok(!(await authorizeRelease({ ...params, config: false })));
});

import { harness } from "./simulate.mjs";
test("main merge intent freezes only this site's next release until confirmed", async () => {
  for (const ok of [false, true]) {
    const h = harness({
      continuous: true,
      weekly: true,
      progress: true,
      prepare: async () => ({
        fragments: [{}],
        clean() {},
        publish: async (_, guard, save) => {
          await guard();
          save("pr-intent", { id: 1 });
          save("merge-intent", { to: "main", pr: 99 });
          if (ok) save("production-verified", { id: 1 });
          return {
            state: ok ? "completed" : "paused",
            summary: "PR #99",
            checkpoint: "checked",
          };
        },
      }),
      inspect: async () => ({
        reason: "why",
        suggestion: "how",
        disposition: "patch",
        edits: [],
      }),
    });
    h.add({ source: "team", system: "dashboard", urgent: true });
    assert.equal(await h.run(4, 10), ok ? "completed" : "paused");
    const state = JSON.parse(JSON.stringify(h.ctx.state));
    assert.equal(state.releaseHolds?.dashboard?.pr, ok ? undefined : 99);
    assert.equal(state.releaseHolds?.event, undefined);
  }
});
