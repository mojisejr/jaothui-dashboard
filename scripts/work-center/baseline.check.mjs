import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./simulate.mjs";
import { diagnose, baseline } from "./baseline.mjs";
test("3 quiet shifts run the pre-defined diagnostics once each, no AI and no fourth shift", async () => {
  const jobs = [];
  const h = harness({
    sha: "f".repeat(40),
    diagnose,
    enqueue: async (spec) => {
      jobs.push(spec);
      h.add({ ...spec, source: "oracle" });
      return jobs.length;
    },
  });
  for (let day = 1; day <= 3; day++) {
    await h.run(day, 1, 14);
    assert.equal(jobs.length, day - 1);
    await h.run(day, 1, 15);
    assert.deepEqual(jobs[day - 1], baseline(h.ctx.start, day));
    assert.match(
      jobs[day - 1].key,
      /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/,
    );
    assert.equal(await h.run(day, 1, 16), "completed");
    await h.run(day, 1, 30);
    await h.run(day, 2, 55);
  }
  await h.run(4, 1, 15);
  assert.equal(h.trace.roles.length, 0);
  assert.equal(h.trace.finishes.length, 3);
  assert.equal(h.trace.reports.length, 3);
  assert.equal(new Set(jobs.map((j) => j.key)).size, 3);
});
test("a real ticket beats idle research and is never marked fixed by a matching title", async () => {
  let calls = 0;
  const h = harness({ diagnose, enqueue: async () => calls++ });
  h.add({ ...baseline(h.ctx.start, 1), source: "team" });
  assert.equal(await h.run(1, 1, 16), "decision");
  assert.equal(calls, 0);
});
