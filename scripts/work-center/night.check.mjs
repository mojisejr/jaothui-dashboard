import test from "node:test";
import assert from "node:assert/strict";
import { harness } from "./simulate.mjs";
import { patrolSpec, authorizePatrol, probe, evidenceFor } from "./night.mjs";
import { shiftCard } from "./cards.mjs";
import { destination } from "./review.mjs";

function setup() {
  const jobs = [],
    drafts = [];
  const h = harness({
    weekly: true,
    patrol: true,
    sha: "a".repeat(40),
    probe: async () => ["หน้ารายการ · ผ่าน"],
    enqueue: async (spec) => {
      const id = jobs.push(spec);
      h.add({ ...spec, id, version: 2, source: "oracle" });
      return id;
    },
    prepare: async (job, signal, scope) => {
      drafts.push(scope);
      return {
        fragments: [{ path: scope.paths[0], text: "<div>ลอง</div>" }],
        base: "b".repeat(40),
        clean() {},
        publish: async () => ({
          state: "paused",
          summary: "รอรีวิว PR #87 · ยังไม่ได้รวมโค้ด",
          checkpoint: "checks passed",
        }),
      };
    },
    inspect: async (role, job) => ({
      disposition: job.system === "mobile" ? "patch" : "clear",
      edits: [],
      reason: "ผล",
      suggestion: "ตรวจแล้ว",
      usage: { input: 220, output: 30 },
    }),
  });
  return { ...h, jobs, drafts };
}
test("four real rounds survive restart, no repeated dispatch, progress and one report", async () => {
  const h = setup();
  for (const minute of [3, 38, 73, 108]) {
    await h.run(2, 0, minute);
    h.ctx.state = structuredClone(h.ctx.state);
    await h.run(2, 0, minute + 1);
    await h.run(2, 0, minute + 2);
  }
  assert.equal(new Set(h.jobs.map((j) => j.system)).size, 4);
  assert.equal(h.drafts.length, 4);
  assert.equal(h.trace.finishes.filter((x) => x.state === "paused").length, 1);
  assert.equal(
    h.trace.finishes.filter((x) => x.state === "completed").length,
    3,
  );
  await h.run(2, 2, 41);
  await h.run(2, 2, 47);
  assert.equal(h.trace.reports.length, 1);
  assert.match(h.trace.reports[0], /2030-06-02/);
  assert.match(h.trace.reports[0], /PR #87/);
  assert.match(h.trace.reports[0], /หน้ารายการ · ผ่าน/);
  assert.equal(h.ctx.state.calls, 4);
  assert.equal(await h.run(4, 0, 3), "closed");
});
test("a title is not a capability and off-scope changes are not eligible", () => {
  const spec = patrolSpec("2030-06-01", 2, 0);
  const job = { ...spec, id: 34, source: "oracle", version: 2 };
  assert.equal(destination(job), null);
  const scope = authorizePatrol(job, "2030-06-01", 2, [34]);
  assert.ok(scope.paths.length);
  assert.ok(destination(job, scope));
  assert.equal(destination(job, { ...scope }), null);
  for (const bad of [
    { id: 35 },
    { note: "edited" },
    { version: 3 },
    { source: "team" },
    { approval: {} },
    { recovering: true },
    { urgent: true },
  ])
    assert.ok(!authorizePatrol({ ...job, ...bad }, "2030-06-01", 2, [34]));
  const parts = evidenceFor(
    scope,
    new Map([
      [scope.paths[0], "<div>ok</div>"],
      ["src/pages/admin.tsx", "secret"],
    ]),
    () => false,
  );
  assert.deepEqual(
    parts.map((p) => p.path),
    [scope.paths[0]],
  );
});
test("owner jobs, urgent business and weekly reserve precede scheduled work", async () => {
  const h = setup();
  h.add({ source: "team", urgent: true, id: 90 });
  h.add({ source: "owner", id: 91 });
  await h.run(2, 0, 3);
  await h.run(2, 0, 4);
  assert.deepEqual(
    h.trace.finishes.map((x) => x.id),
    [90, 91],
  );
  h.ctx.meter = async () => ({
    used: 50,
    minFree: 50,
    reset: Date.UTC(2030, 5, 6),
    time: h.ctx.now(),
  });
  assert.equal(await h.run(2, 0, 5), "hold");
  assert.equal(h.jobs.length, 0);
  await h.run(2, 2, 44);
  assert.equal(h.trace.reports.length, 1);
});
test("read-only probes validate responses without disclosing payloads", async () => {
  const seen = [];
  const result = await probe(async (url, opts) => {
    seen.push(url);
    assert.equal(opts.redirect, "error");
    assert.equal(opts.method, "GET");
    return Response.json({
      ok: true,
      data: {
        items: [{ id: "private", title: "private", excerpt: "private" }],
      },
    });
  });
  assert.ok(seen.length >= 3);
  assert.doesNotMatch(JSON.stringify(result), /private/);
  assert.match(result.join(" "), /ตรวจไม่ผ่าน/);
});

test("Discord points to the home report, shows all trusted diff links, no raw note", () => {
  const output = JSON.stringify(
    shiftCard({
      day: 2,
      errors: 0,
      audits: 4,
      probes: 5,
      issues: 1,
      prs: [
        { system: "web", pr: 15 },
        { system: "mobile", pr: 23 },
        { system: "other", pr: 88 },
      ],
      note: "private",
    }),
  );
  assert.match(output, /dashboard#night-report/);
  assert.match(output, /jaothui-front\/pull\/15\/files/);
  assert.match(output, /jaothui-mobile\/pull\/23\/files/);
  assert.doesNotMatch(output, /private|88/);
});
test("read-only health accepts valid responses and detects missing app fields", async () => {
  const ok = await probe(async (url) =>
    url.endsWith("news-events")
      ? Response.json({
          ok: true,
          data: { items: [{ title: "a", excerpt: "a", body: null }] },
        })
      : url.endsWith("store-versions")
        ? Response.json({ ok: true, data: { ios: "1.0.9", android: "1.0.10" } })
        : new Response("<html></html>", {
            headers: { "content-type": "text/html" },
          }),
  );
  assert.equal(ok.length, 5);
  assert.ok(ok.every((s) => s.includes(" · ผ่าน · ")));
});
test("no fallback ticket from outside the night or after shutdown, no quota bypass", async () => {
  const h = setup();
  await h.run(2, 2, 20);
  await h.run(2, 6);
  await h.run(3, 6);
  assert.equal(h.jobs.length, 0);
  const z = setup();
  z.ctx.meter = async () => {
    throw Error("unknown");
  };
  assert.equal(await z.run(2, 0, 4), "hold");
  assert.equal(z.jobs.length, 0);
});
test("shift card surfaces the quota stop and decisions even when no check ran", () => {
  const card = JSON.stringify(
    shiftCard({ day: 2, errors: 0, audits: 0, reserved: true, decisions: 1 }),
  );
  assert.match(card, /50%/);
  assert.match(card, /รอตัดสินใจ 1 งาน/);
  assert.match(card, /ยังไม่ได้ตรวจเว็บ/);
  assert.doesNotMatch(card, /ผ่าน 0\/0/);
});

test("continuous patrol rotates after night three with unique keys, one summary per date", async () => {
  const h = setup();
  h.ctx.continuous = true;
  const sent = [];
  h.ctx.mirror = async (e) => {
    sent.push(e.day);
    return "confirmed";
  };
  h.ctx.meter = async () => {
    const time = h.ctx.now();
    return {
      time,
      reset:
        Date.UTC(2030, 5, 7) +
        Math.floor((time - Date.UTC(2030, 5, 0)) / 604800000) * 604800000,
      used: 14,
      minFree: 86,
    };
  };
  for (let day = 1; day <= 35; day++) {
    for (const m of [3, 4, 5]) await h.run(day, 0, m);
    await h.run(day, 2, 40);
    h.ctx.state = structuredClone(h.ctx.state);
    await h.run(day, 2, 45);
  }
  assert.equal(h.drafts.length, 35);
  assert.equal(h.jobs[0].title, h.jobs[3].title);
  assert.equal(new Set(h.jobs.map((j) => j.key)).size, 35);
  assert.equal(sent.length, 35);
  assert.equal(h.trace.reports.length, 35);
  assert.match(h.trace.reports.at(-1), /^กะ 35 · 2030-07-05/);
  assert.doesNotMatch(
    h.trace.reports.join("\n"),
    /\/3 ·|ปิดการทดลอง|สรุปทดลอง/,
  );
  assert.doesNotMatch(
    JSON.stringify(shiftCard({ day: 35, errors: 0 })),
    /35\/3/,
  );
});
test("night report distinguishes a clean inspection from an unmerged change", async () => {
  const h = setup();
  let card;
  h.ctx.mirror = async (input) => {
    card = shiftCard(input);
    return "confirmed";
  };
  for (const m of [3, 38, 73, 108]) {
    await h.run(2, 0, m);
    await h.run(2, 0, m + 1);
    await h.run(2, 0, m + 2);
  }
  await h.run(2, 2, 41);
  const report = card.embeds[0];
  assert.match(report.footer.text, /2030-06-02/);
  assert.match(
    report.description,
    /Night Team · Mobile.*รอคุณนนท์รีวิว.*pull\/87/,
  );
  assert.match(report.description, /Dashboard.*ตรวจเสร็จแล้ว/);
  assert.doesNotMatch(report.description, /ขึ้นระบบจริงแล้ว/);
});
