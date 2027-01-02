import test from "node:test";
import assert from "node:assert/strict";
import { send, drain, snapshot, pull } from "./relay.mjs";
const item = {
  id: 100,
  job: 55,
  kind: "paused",
  system: "mobile",
  pr: 41,
  receipt: "x",
  text: "private @everyone",
};
const url = "https://discord.com/api/webhooks/123/fake";
test("allowlisted message and confirmed receipt, no user text or mentions", async () => {
  const result = await send(item, url, async (to, init) => {
    assert.equal(to, url + "?wait=true");
    assert.deepEqual(JSON.parse(init.body).allowed_mentions.parse, []);
    assert.match(init.body, /JT-00055/);
    assert.match(init.body, /PR #41/);
    assert.doesNotMatch(init.body, /private|everyone/);
    assert.equal(init.redirect, "error");
    return Response.json({ id: "123456789012345678" });
  });
  assert.equal(result.result, "sent");
  assert.equal(result.message, "123456789012345678");
});
test("retry after throttling and known outages, uncertain results need review", async () => {
  assert.deepEqual(
    await send(item, url, async () =>
      Response.json({ retry_after: 66.5 }, { status: 429 }),
    ),
    { result: "retry", delay: 67 },
  );
  for (const status of [500, 502, 503])
    assert.equal(
      (await send(item, url, async () => new Response(null, { status })))
        .result,
      "retry",
    );
  assert.equal(
    (
      await send(item, url, async () => {
        throw Error("timeout");
      })
    ).result,
    "unknown",
  );
  assert.equal(
    (await send(item, url, async () => new Response(null, { status: 401 })))
      .result,
    "rejected",
  );
});
test("replay receipt after ack failure without repost", async () => {
  let saved,
    posts = 0,
    takes = 0;
  const journal = {
    read: () => saved,
    put: (x) => {
      saved = x;
    },
    done: () => {
      saved = null;
    },
  };
  const discord = async () => {
    posts++;
    return { result: "sent", message: "123456789012345678" };
  };
  await assert.rejects(
    drain(
      async (c) => {
        if (c.action === "take") return { item };
        throw Error("disconnect");
      },
      discord,
      journal,
    ),
  );
  await drain(
    async (c) => {
      if (c.action === "take") {
        takes++;
        return { item: null };
      }
      assert.equal(c.receipt, "x");
    },
    discord,
    journal,
  );
  assert.equal(posts, 1);
  assert.equal(takes, 1);
  assert.equal(saved, null);
});
test("chat sync requires exact linked task, valid scope and evidence; discussions are ignored", () => {
  const entry =
    '---\nproject: jaothui-mobile\ntask_id: "#JT-00055"\nstatus: completed\ntags: [snapshot, mobile]\n---\n## Evidence\n- PR #41 merged';
  assert.deepEqual(snapshot(entry), {
    id: 55,
    phase: "completed",
    system: "mobile",
  });
  for (const other of [
    entry.replace("#JT-00055", "unknown"),
    entry.replace("completed", "parked"),
    entry.replace("jaothui-mobile", "other"),
    entry.replace("## Evidence", "draft"),
    entry.replace("completed", "completed-old"),
  ])
    assert.equal(snapshot(other), null);
  const pr = {
    title: "[JT-00055] update",
    number: 41,
    user: { login: "mojisejr" },
    head: { repo: { full_name: "mojisejr/jaothui-mobile" } },
    state: "open",
  };
  assert.deepEqual(pull(pr, "mobile"), [
    { id: 55, system: "mobile", phase: "review", pr: 41 },
  ]);
  for (const alt of [
    { state: "closed" },
    { user: { login: "visitor" } },
    { draft: true },
    { title: "unlinked" },
  ])
    assert.deepEqual(pull({ ...pr, ...alt }, "mobile"), []);
});

test("launch agent links local branch, PR and completion to one job without sending memory text", async (t) => {
  const fs = await import("node:fs"),
    { resolve } = await import("node:path"),
    { execFileSync } = await import("node:child_process");
  fs.mkdirSync(".tmp", { recursive: true });
  const home = fs.mkdtempSync(resolve(".tmp/relay-spec-"));
  t.after(() => fs.rmSync(home, { recursive: true }));
  const dir = home + "/.local/share/jaothui-relay",
    logs = home + "/ψ/memory/logs/jaothui-mobile",
    repo = home + "/projects/jaothui-mobile";
  for (const d of [dir, logs, repo])
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  execFileSync("git", [
    "-C",
    repo,
    "init",
    "-q",
    "-b",
    "feature/jt-00055-search",
  ]);
  const stamp = Date.now() - 10000;
  fs.utimesSync(repo + "/.git/HEAD", new Date(stamp), new Date(stamp));
  fs.writeFileSync(
    home + "/hook",
    "https://discord.com/api/webhooks/" + "1".repeat(19) + "/" + "a".repeat(60),
    { mode: 0o600 },
  );
  fs.writeFileSync(
    dir + "/config.json",
    JSON.stringify({
      root: home,
      since: Date.now() - 100000,
      chat: "c",
      relay: "r",
      gh: home + "/gh",
      file: home + "/hook",
    }),
  );
  const pr = {
    title: "[JT-00055] speed",
    created_at: new Date(stamp + 3000).toISOString(),
    number: 41,
    user: { login: "mojisejr" },
    head: { repo: { full_name: "mojisejr/jaothui-mobile" } },
    state: "open",
  };
  fs.writeFileSync(
    home + "/gh",
    "#!/bin/sh\necho '" + JSON.stringify([pr]) + "'\n",
    { mode: 0o700 },
  );
  fs.writeFileSync(
    logs + "/2027-01-01_01-01_release.md",
    '---\nproject: jaothui-mobile\ntask_id: "#JT-00055"\nstatus: completed\ntags: [snapshot]\n---\n## Evidence\n- confidential',
  );
  const finish = new Date(stamp + 5000);
  fs.utimesSync(logs + "/2027-01-01_01-01_release.md", finish, finish);
  fs.writeFileSync(
    home + "/fake.mjs",
    `
 import fs from "node:fs";
 let version=3,updated=new Date(0);
 global.fetch=async(url,init)=>{
  if(init.body.includes("confidential"))throw Error();
  const cmd=JSON.parse(init.body);
  if(url.endsWith("/ticket"))return Response.json({system:"mobile",state:"paused",version,updated});
  if(url.endsWith("/chat")){
   if(cmd.version!==version)throw Error();
   fs.appendFileSync(process.env.HOME+"/sent",cmd.phase+"\\n");updated=new Date();return Response.json({version:++version});
  }
  if(cmd.action==="take")return Response.json({item:null});
  throw Error();
 };`,
  );
  const invoke = () =>
    execFileSync(
      process.execPath,
      ["--import", home + "/fake.mjs", "scripts/work-center/relay-run.mjs"],
      { env: { HOME: home, PATH: process.env.PATH } },
    );
  invoke();
  invoke();
  assert.equal(
    fs.readFileSync(home + "/sent", "utf8"),
    "started\nreview\ncompleted\n",
  );
});
test("edit previous cards by receipt only, retry failures without repost", async () => {
  const { updateLinks } = await import("./relay.mjs");
  const q = [{ ...item, kind: "submitted", message: "123456789012345678" }];
  assert.deepEqual(
    await updateLinks(q, url, async () => new Response(null, { status: 429 })),
    q,
  );
  assert.deepEqual(
    await updateLinks(q, url, async (to, init) => {
      assert.equal(init.method, "PATCH");
      assert.equal(to, url + "/messages/" + q[0].message);
      assert.ok(init.body.includes("/pull/41/files"));
      return Response.json({ id: q[0].message });
    }),
    [],
  );
});

test("one root per ticket, routine edits stay silent, escalation has one short link", async () => {
  const target = "123456789012345678",
    other = "323456789012345678",
    calls = [];
  async function fake(url, opts) {
    calls.push([url, opts.method, JSON.parse(opts.body)]);
    return Response.json({ id: opts.method === "PATCH" ? target : other });
  }
  assert.deepEqual(await send({ ...item, mode: "grouped" }, url, fake), {
    result: "grouped",
  });
  assert.equal(calls.length, 0);
  assert.deepEqual(await send({ ...item, mode: "edit", target }, url, fake), {
    result: "edited",
    target,
  });
  assert.equal(calls[0][0], url + "/messages/" + target);
  assert.deepEqual(await send({ ...item, mode: "alert", target }, url, fake), {
    result: "sent",
    message: other,
    target,
  });
  assert.deepEqual(
    calls.map((x) => x[1]),
    ["PATCH", "PATCH", "POST"],
  );
  assert.deepEqual(calls[2][2].allowed_mentions.parse, []);
  assert.match(calls[2][2].content, /JT-00055.*pull\/41/s);
  assert.doesNotMatch(JSON.stringify(calls), /private|everyone/);
  for (const target of ["oops", "https://example.org", ""])
    assert.equal(
      (await send({ ...item, mode: "edit", target }, url, fake)).result,
      "rejected",
    );
  assert.equal(calls.length, 3);
});
test("uncertain edit cannot turn into a duplicate post", async () => {
  const calls = [];
  for (const r of [
    Response.json({ id: "333333333333333333" }),
    new Response(null, { status: 404 }),
  ]) {
    const result = await send(
      { ...item, mode: "edit", target: "123456789012345678" },
      url,
      async (u, o) => {
        calls.push(o.method);
        return r;
      },
    );
    assert.ok(["unknown", "rejected"].includes(result.result));
  }
  assert.deepEqual(calls, ["PATCH", "PATCH"]);
});
test("compact posts do not repeat after uncertain outcomes, including alerts", async () => {
  const target = "123456789012345678";
  for (const mode of ["post", "alert", "edit"]) {
    const result = await send(
      { ...item, target, mode },
      url,
      async (u, opts) =>
        opts.method === "PATCH" && mode === "alert"
          ? Response.json({ id: target })
          : new Response(null, { status: 502 }),
    );
    assert.equal(result.result, mode === "edit" ? "retry" : "unknown");
  }
});
