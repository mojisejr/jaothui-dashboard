import test from "node:test";
import assert from "node:assert/strict";
import {
  writeFileSync,
  mkdtempSync,
  rmSync,
  chmodSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import { mirror } from "./discord.mjs";
import { harness } from "./simulate.mjs";
import { enqueue } from "./delegate.mjs";
test("private webhook, scrubbed summary, no redirects, no notifications on untrusted input", async (t) => {
  const folder = mkdtempSync(".tmp/mock-channel-");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const path = join(process.cwd(), folder, "secret");
  const url =
    "https://discord.com/api/webhooks/" + "0".repeat(19) + "/" + "X".repeat(62);
  writeFileSync(path, url, { mode: 0o600 });
  const calls = [];
  const send = async (u, opts) => {
    calls.push([u, opts]);
    return Response.json({ id: "42" });
  };
  const input = { day: 1, main: 3, errors: 0, note: "@everyone sensitive" };
  assert.equal(await mirror(path, send)(input), "confirmed");
  assert.equal(calls[0][0], url + "?wait=true");
  const opts = calls[0][1];
  assert.equal(opts.redirect, "error");
  const body = JSON.parse(opts.body);
  assert.deepEqual(body.allowed_mentions.parse, []);
  assert.match(body.embeds[0].description, /JT-00003/);
  assert.doesNotMatch(opts.body, /sensitive|@everyone/);
  assert.doesNotMatch(body.content, /sensitive|@|https/);
  assert.equal(
    await mirror(path, async () => Response.json({ id: "44" }))({
      ...input,
      day: 365,
    }),
    "confirmed",
  );
  assert.equal(await mirror(path, send)({ ...input, day: 0 }), "invalid");
  chmodSync(path, 0o644);
  assert.equal(await mirror(path, send)(input), "unknown");
  chmodSync(path, 0o600);
  symlinkSync(path, path + ".sym");
  assert.equal(await mirror(path + ".sym", send)(input), "unknown");
  writeFileSync(path, url.replace("discord.com", "invalid.test"));
  assert.equal(await mirror(path, send)(input), "unknown");
  assert.equal(calls.length, 1);
});
test("shift summaries follow confirmed Dashboard writes exactly once, including delivery failure", async () => {
  const calls = [];
  const h = harness({
    mirror: async (data) => {
      calls.push(data);
      assert.equal(h.trace.reports.length, data.day);
      throw Error("no receipt");
    },
  });
  for (let day = 1; day <= 3; day++) {
    h.add();
    await h.run(day, 0);
    await h.run(day, 2, 40);
    await h.run(day, 2, 55);
  }
  await h.run(4, 2, 45);
  assert.deepEqual(
    calls,
    [1, 2, 3].map((day) => ({ day, main: day, errors: 0 })),
  );
  assert.equal(
    h.trace.events.filter(
      (x) => x.op === "mirror-result" && x.status === "unknown",
    ).length,
    3,
  );
  assert.equal(h.trace.finishes.length, 3);
});
test("a failed Dashboard report cannot be mirrored", async () => {
  let calls = 0;
  const h = harness({
    mirror: async () => calls++,
    post: async () => {
      throw Error("offline");
    },
  });
  await assert.rejects(h.run(1, 2, 41));
  assert.equal(calls, 0);
});
test("owner inbox waits for a positive server-assigned id", async () => {
  const env = {
    WORK_CENTER_ORIGIN: "https://local.invalid",
    WORK_CENTER_INBOX_TOKEN: "x".repeat(40),
  };
  assert.equal(
    await enqueue({}, env, async () => Response.json({ id: 41 })),
    41,
  );
  await assert.rejects(
    enqueue({}, env, async () => Response.json({ id: false })),
  );
});
