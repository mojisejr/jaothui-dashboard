import test from "node:test";
import assert from "node:assert/strict";
import { jobCard, shiftCard } from "./cards.mjs";
const base = {
  job: 55,
  kind: "decision",
  system: "mobile",
  topic: "performance",
  urgent: false,
};
test("lead with the next action and label each job without exposing text", () => {
  for (const kind of [
    "submitted",
    "claimed",
    "chat_start",
    "recovery",
    "decision",
    "chat_decision",
    "completed",
    "failed",
    "paused",
    "approve",
    "reject",
    "revise",
    "resume",
    "cancel",
    "prioritize",
    "pause",
    "unknown",
  ]) {
    const p = jobCard({
      ...base,
      kind,
      note: "private",
      text: "test",
      title: "private",
      receipt: "private",
      job: 55,
    });
    assert.deepEqual(p.allowed_mentions, { parse: [] });
    assert.equal(p.embeds.length, 1);
    assert.match(p.embeds[0].footer.text, /JT-00055/);
    assert.match(p.embeds[0].description, /dashboard\/jobs#JT-00055/);
    assert.ok(p.content.length < 60 && p.embeds[0].description.length < 180);
    assert.doesNotMatch(JSON.stringify(p), /private|everyone|receipt/);
  }
  assert.match(jobCard(base).content, /ตัดสินใจ/);
  assert.match(
    jobCard({ ...base, kind: "failed", urgent: true }).content,
    /ด่วน/,
  );
  assert.doesNotMatch(
    jobCard({ ...base, kind: "completed", urgent: true }).content,
    /ด่วน/,
  );
  assert.notEqual(
    jobCard(base).embeds[0].color,
    jobCard({ ...base, kind: "completed" }).embeds[0].color,
  );
});
test("use only curated topics and trusted PR links", () => {
  const p = jobCard({ ...base, kind: "paused", pr: 41 });
  assert.match(
    p.embeds[0].description,
    /เปิด PR #41.*mojisejr\/jaothui-mobile\/pull\/41/,
  );
  assert.match(p.embeds[0].title, /ความเร็ว/);
  assert.doesNotMatch(
    JSON.stringify(jobCard({ ...base, topic: "@everyone", pr: 42 })),
    /everyone|private/,
  );
  assert.throws(() => jobCard({ ...base, system: "constructor" }));
  assert.throws(() => jobCard({ ...base, job: -1 }));
});
test("night summary is explicit about healthy vs failed checks", () => {
  const normal = shiftCard({ day: 1, main: 4, errors: 0 });
  assert.match(normal.embeds[0].description, /JT-00004/);
  assert.doesNotMatch(normal.content, /ล้มเหลว|ผิดพลาด/);
  const warning = shiftCard({ day: 2, main: null, errors: 2 });
  assert.match(warning.content, /2 ครั้ง/);
  assert.notEqual(normal.embeds[0].color, warning.embeds[0].color);
  assert.doesNotMatch(JSON.stringify(warning), /JT-0/);
});
test("all stages link to the exact diff when known, never invent a number", () => {
  for (const kind of [
    "submitted",
    "claimed",
    "testing",
    "preview",
    "promote",
    "deploying",
    "completed",
    "failed",
    "decision",
    "paused",
    "recovery",
    "chat_start",
  ]) {
    const first = jobCard({ ...base, kind }).embeds[0];
    assert.match(first.description, /ยังไม่มี PR/);
    assert.doesNotMatch(first.description, /github/);
    const linked = jobCard({ ...base, kind, pr: 54 }).embeds[0];
    assert.equal(
      linked.url,
      "https://github.com/mojisejr/jaothui-mobile/pull/54",
    );
    assert.ok(linked.description.includes(linked.url + "/files"));
  }
});
test("rollback notifications link to PR without printing untrusted text", () => {
  for (const rollback of ["restored", "uncertain"]) {
    const c = jobCard({
      ...base,
      kind: "paused",
      system: "web",
      pr: 31,
      review: false,
      rollback,
      text: "private",
    });
    assert.match(c.content, /ย้อนรุ่น/);
    assert.match(c.embeds[0].url, /pull\/31/);
    assert.doesNotMatch(JSON.stringify(c), /private/);
  }
});

test("identify who, where, reason and next owner without guessing production", () => {
  const baseJob = { ...base, actor: "business", kind: "completed", pr: 41 };
  const live = jobCard({ ...baseJob, system: "web", reason: "blue" });
  assert.match(live.content, /Business Team.*ระบบจริง/);
  assert.match(live.embeds[0].title, /JT-00055.*Web.*ความเร็ว/);
  assert.match(live.embeds[0].description, /Blue.*ตรวจ/);
  assert.match(live.embeds[0].description, /ไม่ต้อง/);
  for (const actor of ["chat", "night", "@everyone"]) {
    const out = JSON.stringify(
      jobCard({ ...baseJob, actor, reason: "constructor" }),
    );
    assert.doesNotMatch(out, /ขึ้นระบบจริง|เผยแพร่แล้ว|@everyone|constructor/);
  }
  const paused = jobCard({
    ...baseJob,
    kind: "paused",
    reason: "tests",
    review: false,
  });
  assert.match(paused.embeds[0].description, /ทดสอบไม่ผ่าน/);
  assert.doesNotMatch(paused.content, /รีวิว/);
  const past = jobCard({
    ...baseJob,
    kind: "claimed",
    actor: "night",
    historical: true,
  });
  assert.match(past.content, /Night Team/);
  assert.match(past.embeds[0].description, /ประวัติ/);
  assert.doesNotMatch(past.embeds[0].description, /คุณนนท์|รอทีม/);
});
test("night shows specific checks, outstanding work, deployment holds and only safe links", () => {
  const output = JSON.stringify(
    shiftCard({
      day: 5,
      audits: 3,
      probes: 5,
      issues: 1,
      errors: 0,
      decisions: 1,
      prs: [],
      checks: [
        "ข่าวในแอป · ตรวจไม่ผ่าน HTTP 500",
        "private · ตรวจไม่ผ่าน @everyone",
      ],
      holds: [{ system: "event", job: 95, pr: 18 }],
      results: [
        {
          actor: "night",
          system: "mobile",
          job: 7,
          kind: "decision",
          topic: "news",
          note: "private",
        },
        {
          actor: "business",
          system: "web",
          job: 8,
          kind: "completed",
          reason: "green",
          pr: 48,
        },
      ],
    }),
  );
  for (const pattern of [
    /Night Team/,
    /Business Team/,
    /ข่าวในแอป/,
    /JT-00007/,
    /รอตัดสินใจ/,
    /พักการปล่อย/,
    /pull\/18/,
    /pull\/48/,
    /JT-00008/,
  ])
    assert.match(output, pattern);
  assert.doesNotMatch(output, /private|@everyone/);
});
test("only a verified result gets a production label", async () => {
  const { reportReason } = await import("./report-labels.mjs");
  for (const tier of ["green", "blue"]) {
    const text = "ขึ้น Production และตรวจหน้าเว็บผ่านแล้ว · PR #42 · " + tier;
    assert.equal(reportReason("completed", text), tier);
    assert.equal(reportReason("paused", text), undefined);
    assert.equal(reportReason("completed", text + " @everyone"), undefined);
  }
  assert.equal(
    reportReason("paused", "รอตรวจสอบ · ตรวจผลการรวมเข้า main · PR #42"),
    "mainMerge",
  );
  assert.equal(reportReason("paused", "ทดสอบไม่ผ่าน ยังไม่เปิด PR"), "tests");
  assert.equal(
    reportReason(
      "completed",
      "ตรวจรูปและข้อมูลควายแล้ว · ไม่พบปัญหาที่มีหลักฐานในส่วนที่ตรวจ",
    ),
    "clear",
  );
});
test("show the actual event time on an edited card", () => {
  const occurredAt = "2027-01-02T10:55:00.000Z";
  const embed = jobCard({ ...base, occurredAt }).embeds[0];
  assert.equal(embed.timestamp, occurredAt);
  assert.match(embed.title, /JT-00055/);
  assert.equal(
    jobCard({ ...base, occurredAt: "private" }).embeds[0].timestamp,
    undefined,
  );
});
