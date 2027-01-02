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
