import test from "node:test";
import assert from "node:assert/strict";
import { promote } from "./promote.mjs";
import { classify } from "./eligibility.mjs";
const releaseCandidate = (...args) => classify(...args) === "green";
import { createRequire } from "node:module";
const ts = createRequire(import.meta.url)("typescript");
const path = "src/components/Welcome.tsx";
const before = "export const Welcome = () => <p>อัพเดทข่าวสาร</p>";
const after = before.replace("อัพเดท", "อัปเดต");
const job = {
  id: 71,
  source: "team",
  system: "dashboard",
  title: "แก้คำผิด",
  note: "ตัวสะกด",
  urgent: true,
};
const t = {
  repo: "jaothui-dashboard",
  base: "staging",
  branch: "work-center/jt-71",
};
function eligible(p = path, text = before, updated = after, extra = {}) {
  return releaseCandidate(
    { ...job, ...extra },
    new Map([[p, text]]),
    [{ path: p, content: updated }],
    ts,
  );
}
test("only narrow visible copy fixes may ship. Priority never changes risk", () => {
  assert.ok(eligible());
  assert.ok(eligible(path, before, after, { urgent: false }));
  for (const p of [
    "src/pages/api/info.tsx",
    "src/components/AuthGate.tsx",
    "src/components/Payment.tsx",
    "src/pages/register.tsx",
    "src/pages/admin/settings.tsx",
    "src/components/work-center/Order.tsx",
  ])
    assert.equal(eligible(p), false);
  for (const next of [
    after + "\nfn()",
    after.replace("ข่าวสาร", "ราคา"),
    after.replace("อัปเดต", "ห้าม"),
    before,
  ])
    assert.equal(eligible(path, before, next), false);
  for (const tag of ["button", "a", "script", "style", "input", "Link"]) {
    const s = before.replaceAll("p>", tag + ">");
    assert.equal(eligible(path, s, s.replace("อัพเดท", "อัปเดต")), false);
  }
  assert.equal(eligible(path, before, after, { system: "mobile" }), false);
  assert.equal(eligible(path, before, after, { recovering: true }), false);
});
const sha = (n) => String(n).repeat(40);
function fixture(fail = "") {
  const writes = [],
    progress = [],
    log = [];
  const heads = { staging: sha(1), main: sha(2) };
  const owner = "mojisejr/" + t.repo;
  const pull = (num) => ({
    number: num,
    state: "open",
    draft: false,
    mergeable: true,
    mergeable_state: "clean",
    user: { login: "mojisejr" },
    base: {
      ref: num === 12 ? "main" : "staging",
      sha: heads[num === 12 ? "main" : "staging"],
      repo: { full_name: owner },
    },
    head: {
      ref: num === 12 ? "staging" : t.branch,
      sha: fail === "head" ? sha(8) : num === 12 ? sha(4) : sha(3),
      repo: { full_name: owner },
    },
    html_url: "https://github.com/" + owner + "/pull/" + num,
  });
  const api = async (route, body, method) => {
    if (body) writes.push([route, body, method]);
    if (route.startsWith("branches/"))
      return { commit: { sha: heads[route.split("/")[1]] } };
    if (route.startsWith("git/commits/")) {
      const s = route.split("/")[2];
      return {
        sha: s,
        tree: {
          sha:
            s === sha(1) || s === sha(2)
              ? fail === "base" && s === sha(2)
                ? sha(9)
                : sha(6)
              : fail === "tree" && s === sha(4)
                ? sha(8)
                : sha(7),
        },
      };
    }
    if (route.endsWith("/status"))
      return {
        state: fail === "ci" ? "failure" : "success",
        statuses: [{ context: "Vercel", state: "success" }],
      };
    if (route.includes("check-runs")) return { total_count: 0, check_runs: [] };
    if (route.endsWith("/reviews"))
      return fail === "review" ? [{ state: "CHANGES_REQUESTED" }] : [];
    if (route.endsWith("/merge")) {
      const first = route.startsWith("pulls/11/");
      assert.equal(method, "PUT");
      assert.equal(body.sha, first ? sha(3) : sha(4));
      const commit = first ? sha(4) : sha(5);
      heads[first ? "staging" : "main"] = commit;
      return { merged: true, sha: commit };
    }
    if (route.startsWith("pulls?"))
      return fail === "other" ? [{ number: 31 }] : [];
    if (route === "pulls") return pull(12);
    if (route.startsWith("pulls/")) return pull(Number(route.split("/")[1]));
    if (route.startsWith("deployments/"))
      return [{ creator: { login: "vercel[bot]" }, state: "success" }];
    if (route.startsWith("deployments?"))
      return [
        {
          creator: { login: "vercel[bot]" },
          sha: fail === "deploy" ? sha(9) : sha(5),
          environment: "Production",
          id: 34,
        },
      ];
    throw Error(route);
  };
  const opts = {
    job,
    t,
    base: sha(1),
    head: sha(3),
    tree: sha(7),
    pr: 11,
    api,
    guard: async () => {
      if (fail === "lease") throw Error("expired");
    },
    progress: async (phase, pr) => progress.push([phase, pr]),
    save: (op, data) => log.push([op, data]),
    wait: async () => {},
    io: {},
    tier: "green",
    timeLeft: () => 450000,
    makeMonitor: () => ({
      baseline: async () => {
        if (fail === "baseline") throw Error("unverified");
      },
      verify: async () => {
        if (fail === "http") throw Error("http");
        return { status: "healthy", id: "ok" };
      },
    }),
  };
  return { writes, progress, log, opts };
}
test("promotion requires tested tree, both exact PRs and verified prod", async () => {
  const f = fixture();
  const result = await promote(f.opts);
  assert.equal(result.state, "completed");
  assert.match(result.checkpoint, /pull\/12/);
  assert.deepEqual(
    f.writes.map((a) => a[0]),
    ["pulls/11/merge", "pulls", "pulls/12/merge"],
  );
  assert.deepEqual(f.progress, [
    ["preview", 11],
    ["promote", 12],
    ["deploying", 12],
  ]);
});
test("failed evidence, drift, ambiguous replies, expired lease and failed smoke freeze at the last known PR", async () => {
  for (const err of [
    "base",
    "ci",
    "head",
    "lease",
    "review",
    "other",
    "tree",
    "deploy",
    "http",
  ]) {
    const f = fixture(err);
    const result = await promote(f.opts);
    assert.equal(result.state, "paused", err);
    assert.match(result.checkpoint, /pull\/11/);
    if (["base", "ci", "head", "lease", "review", "other"].includes(err))
      assert.equal(f.writes.length, 0, err);
    if (err === "tree") assert.equal(f.writes.length, 1);
  }
});

test("both merge steps check the live site and preserve rollback evidence for the owner", async () => {
  for (const scenario of [
    "baseline",
    "expired",
    "late",
    "changed",
    "restored",
    "uncertain",
  ]) {
    const f = fixture();
    let count = 0;
    f.opts.timeLeft = () =>
      scenario === "expired" || (scenario === "late" && f.writes.length > 0)
        ? 90000
        : 450000;
    f.opts.makeMonitor = () => ({
      baseline: async (s) => {
        assert.equal(s, sha(2));
        count++;
        if (scenario === "baseline" || (scenario === "changed" && count === 2))
          throw Error("bad");
      },
      verify: async (s) => {
        assert.equal(s, sha(5));
        return { status: scenario, id: "new", target: "old" };
      },
    });
    const out = await promote(f.opts);
    assert.equal(out.state, "paused");
    assert.equal(
      f.writes.length,
      ["baseline", "expired"].includes(scenario)
        ? 0
        : ["late", "changed"].includes(scenario)
          ? 2
          : 3,
    );
    if (scenario === "restored") assert.match(out.summary, /ย้อนกลับรุ่นเดิม/);
    if (scenario === "uncertain") assert.match(out.summary, /ห้ามสั่งซ้ำ/);
  }
});
