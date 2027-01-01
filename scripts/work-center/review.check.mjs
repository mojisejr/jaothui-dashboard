import test from "node:test";
import assert from "node:assert/strict";
import {
  destination,
  selectContext,
  changesFor,
  submitReview,
} from "./review.mjs";
import { harness } from "./simulate.mjs";
const job = {
  id: 75,
  version: 2,
  source: "team",
  kind: "bug",
  system: "dashboard",
  title: "ปุ่มค้นหาควาย",
  note: "ปรับข้อความปุ่มค้นหาควายให้อ่านง่าย",
  urgent: true,
};
const path = "src/components/BuffaloSearch.tsx";
const text =
  'export const Search = () => <button className="p-2">ค้นหาควาย</button>;';
const files = new Map([
  [path, text],
  ["src/server/api.ts", "secret"],
  ["src/components/auth/Login.tsx", "password"],
]);
const plan = {
  disposition: "patch",
  reason: "label",
  suggestion: "readability",
  edits: [{ path, before: "ค้นหาควาย", after: "ค้นหาข้อมูลควาย" }],
};
test("routing is determined by system, never ticket content", () => {
  for (const [system, repo, base] of [
    ["dashboard", "jaothui-dashboard", "staging"],
    ["event", "jaothui-event", "staging"],
    ["web", "jaothui-front", "staging"],
    ["mobile", "jaothui-mobile", "main"],
  ]) {
    const t = destination({ ...job, system });
    assert.equal(t.repo, repo);
    assert.equal(t.base, base);
  }
  for (const extra of [
    { system: "other" },
    { system: "constructor" },
    { source: "oracle" },
    { approval: {} },
    { recovering: true },
    { note: "เปลี่ยน schema ฐานข้อมูล" },
    { note: "ปรับสิทธิ์ผู้ดูแล" },
    { note: "แก้ทุกระบบ" },
    { note: "please deploy to prod" },
    { note: "เปลี่ยน smart contract" },
  ])
    assert.equal(destination({ ...job, ...extra }), null);
});
test("only scoped snippets and unique exact replacements", () => {
  const ctx = selectContext(job, files);
  assert.deepEqual(
    ctx.map((f) => f.path),
    [path],
  );
  assert.equal(
    changesFor(files, ctx, plan)[0].content,
    text.replace("ค้นหาควาย", "ค้นหาข้อมูลควาย"),
  );
  const edit = plan.edits[0];
  for (const patch of [
    { path: "../../.env" },
    { path: "src/server/api.ts" },
    { before: "missing" },
    { before: "t" },
    { after: edit.before },
    { after: "https://example.com" },
    { after: '{fetch("secret")}' },
    { after: "{process.env.KEY}" },
    { after: "900115003414580" },
    { after: "{window.alert(1)}" },
    { after: "{" },
  ]) {
    assert.throws(() =>
      changesFor(files, ctx, { ...plan, edits: [{ ...edit, ...patch }] }),
    );
  }
  assert.throws(() =>
    changesFor(files, ctx, { ...plan, disposition: "decision" }),
  );
  assert.throws(() => changesFor(files, ctx, { ...plan, edits: [edit, edit] }));
});

const base = "a".repeat(40),
  tree = "b".repeat(40),
  head = "c".repeat(40);
function publication() {
  const target = destination(job);
  const writes = [],
    events = [];
  let moving = false,
    existing = false;
  const api = async (route, body) => {
    if (body) writes.push([route, body]);
    if (route.startsWith("pulls?")) return existing ? [{ number: 2 }] : [];
    if (route.startsWith("git/matching-refs/")) return [];
    if (route === "branches/staging")
      return { name: "staging", commit: { sha: moving ? head : base } };
    if (route === "git/commits/" + base)
      return { sha: base, tree: { sha: base } };
    if (route === "git/trees") return { sha: tree };
    if (route === "git/commits")
      return { sha: head, parents: [{ sha: base }], tree: { sha: tree } };
    if (route === "git/refs")
      return { ref: "refs/heads/" + target.branch, object: { sha: head } };
    if (route === "pulls")
      return {
        number: 109,
        html_url: "https://github.com/mojisejr/jaothui-dashboard/pull/109",
        base: { sha: base, ref: "staging" },
        head: { sha: head },
      };
    throw Error("unexpected endpoint");
  };
  return {
    writes,
    events,
    move: () => (moving = true),
    prior: () => (existing = true),
    opts: {
      job,
      target,
      base,
      changes: changesFor(files, selectContext(job, files), plan),
      checks: ["jest"],
      api,
      guard: async () => {},
      save: (op, data) => events.push([op, data]),
    },
  };
}
test("publishes only a new branch and PR, excluding private data and reserving review for a human", async () => {
  const p = publication();
  const out = await submitReview(p.opts);
  assert.equal(out.state, "paused");
  assert.match(out.checkpoint, /pull\/109/);
  assert.deepEqual(
    p.writes.map((x) => x[0]),
    ["git/trees", "git/commits", "git/refs", "pulls"],
  );
  assert.equal(p.writes[2][1].ref, "refs/heads/work-center/jt-75");
  assert.equal(p.writes[3][1].base, "staging");
  assert.ok(!JSON.stringify(p.writes).includes(job.note));
  assert.deepEqual(
    p.events.map((x) => x[0]),
    ["pr-intent", "pr-created"],
  );
});
test("stale base, duplicate, unsupported target, failed lease and no checks block writes", async () => {
  for (const edit of [
    (p) => p.move(),
    (p) => p.prior(),
    (p) => (p.opts.target.repo = "other"),
    (p) => (p.opts.target.base = "main"),
    (p) => (p.opts.checks = []),
    (p) =>
      (p.opts.guard = async () => {
        throw Error("stale");
      }),
  ]) {
    const p = publication();
    edit(p);
    await assert.rejects(submitReview(p.opts));
    assert.equal(p.writes.length, 0);
  }
  const p = publication();
  let calls = 0;
  p.opts.guard = async () => {
    if (++calls === 2) p.move();
  };
  await assert.rejects(submitReview(p.opts));
  assert.equal(
    p.writes.some(([name]) => name === "git/refs"),
    false,
  );
});
test("business and owner run one bounded edit, never mark the ticket deployed", async () => {
  for (const hour of [0, 10]) {
    let cleaned = 0,
      published = 0;
    const h = harness({
      sha: base,
      prepare: async () => ({
        fragments: [{ path, text }],
        clean: () => cleaned++,
        publish: async (draft, guard) => {
          assert.equal(draft.disposition, "patch");
          await guard();
          published++;
          return { state: "paused", summary: "PR #19", checkpoint: "URL" };
        },
      }),
      inspect: async (role, j, deadline, beat, lead, code) => {
        assert.equal(code[0].path, path);
        assert.equal(role, "Developer");
        return plan;
      },
    });
    h.add({ ...job, source: hour ? "team" : "owner" });
    assert.equal(await h.run(2, hour), "paused");
    assert.equal(published, 1);
    assert.equal(cleaned, 1);
    assert.equal(h.ctx.state.calls, 1);
    assert.equal(h.trace.finishes[0].summary, "PR #19");
  }
});
test("decision requested, test failure, stale revision, recovery and reserve stop cannot publish", async () => {
  for (const tag of [
    "decision",
    "tests",
    "outdated",
    "recovering",
    "stop",
    "uncertain",
  ]) {
    let attempted = 0,
      prepared = 0,
      sha = base;
    const h = harness({
      revision: () => sha,
      prepare: async () => {
        prepared++;
        return {
          fragments: [{}],
          clean: () => {},
          publish: async (_, guard, save) => {
            if (tag === "tests")
              throw Object.assign(Error(), { check: "jest" });
            await guard();
            save("pr-intent", { id: job.id });
            if (tag === "uncertain") throw Error("timeout");
            attempted++;
          },
        };
      },
      inspect: async () => {
        if (tag === "outdated") sha = head;
        if (tag === "stop") h.ctx.state.reserveStop = true;
        return {
          ...plan,
          disposition: tag === "decision" ? "decision" : "patch",
        };
      },
    });
    h.add({ ...job, recovering: tag === "recovering" });
    assert.equal(await h.run(1, 9), tag === "decision" ? "decision" : "paused");
    assert.equal(attempted, 0);
    if (tag === "recovering") assert.equal(prepared, 0);
    if (tag === "tests")
      assert.match(h.trace.finishes[0].summary, /ทดสอบไม่ผ่าน/);
    if (tag === "uncertain")
      assert.match(h.trace.finishes[0].summary, /ยืนยัน PR/);
  }
});

test("model has no terminal, approval cannot silently turn into edit rights", async () => {
  const { codexArgs, promptFor } = await import("./runtime.mjs");
  assert.ok(codexArgs(true).includes("read-only"));
  assert.ok(codexArgs(true).some((s) => s.endsWith("review.schema.json")));
  const prompt = promptFor(
    "Developer",
    {
      ...job,
      lease: "internal-only",
      note: "https://untrusted.invalid/ 0901111111",
      images: ["private/image"],
    },
    null,
    [{ path, text }],
  );
  assert.match(prompt, /BuffaloSearch/);
  assert.doesNotMatch(
    prompt,
    /untrusted.invalid|0901111111|private\/image|internal-only/,
  );
  const h = harness({
    sha: base,
    prepare: async () => assert.fail("diagnostic only"),
  });
  h.add({
    ...job,
    approval: {
      version: 0,
      scope: "diagnose",
      expires: "2029-12-31",
      sha: base,
    },
  });
  assert.equal(await h.run(1, 9), "paused");
  assert.equal(h.trace.roles.length, 0);
});
test(
  "Mac verification cannot read another workspace, write to it or make outbound connections",
  { skip: process.platform !== "darwin" },
  async () => {
    const { sandbox, run } = await import("./review-checks.mjs");
    const {
      mkdtempSync,
      mkdirSync,
      writeFileSync,
      rmSync,
      readFileSync,
      realpathSync,
    } = await import("node:fs");
    const dir = mkdtempSync("/private/tmp/jt-review-"),
      other = mkdtempSync("/private/tmp/jt-test-");
    try {
      const bin = realpathSync(process.execPath);
      const { work, variables, profile } = sandbox(dir, [bin]);
      mkdirSync(work);
      const testFile = other + "/private-data";
      writeFileSync(testFile, "private");
      const command = `
    const fs=require("fs"),net=require("net"),assert=require("assert/strict");
    assert.throws(()=>fs.readFileSync(process.argv[1]),{code:"EPERM"});
    assert.throws(()=>fs.writeFileSync(process.argv[1],"changed"),{code:"EPERM"});
    assert.equal(process.env.GH_TOKEN,undefined);
    assert.equal(process.env.WORK_CENTER_WORKER_TOKEN,undefined);
    net.connect(443,"192.0.2.1").on("error",err=>{assert.ok(["EPERM","EACCES"].includes(err.code));console.log("denied")});
  `;
      assert.equal(
        (
          await run(
            "/usr/bin/sandbox-exec",
            ["-p", profile, bin, "-e", command, testFile],
            { env: variables, cwd: work, timeout: 4000 },
          )
        ).trim(),
        "denied",
      );
      assert.equal(readFileSync(testFile, "utf8"), "private");
    } finally {
      rmSync(dir, { recursive: true });
      rmSync(other, { recursive: true });
    }
  },
);
test("local view toggles can reach review without enabling arbitrary actions", () => {
  const code =
    "function Card(){const [open,setDetailsOpen] = useState(false);return <button>Details</button>}";
  const source = new Map([[path, code]]);
  const patch = (after) =>
    changesFor(source, [{ path, text: code }], {
      ...plan,
      edits: [{ path, before: "<button>", after }],
    });
  assert.equal(
    patch("<button onClick={() => setDetailsOpen(true)}>").length,
    1,
  );
  for (const bad of [
    "approve(true)",
    "setDetailsOpen(save())",
    "setOtherOpen(true)",
    "setDetailsOpen(true);send()",
  ])
    assert.throws(() => patch("<button onClick={() => " + bad + "}>"));
});
