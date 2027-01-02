import test from "node:test";
import assert from "node:assert/strict";
import { monitor, provider } from "./release-health.mjs";

const old = "a".repeat(40),
  next = "b".repeat(40),
  other = "c".repeat(40);
const id = (sha) => "dpl_" + sha.slice(0, 26);
const owner = "team_PFECFGw4REYizJFHPCHjFLUg",
  project = "prj_iYpIxZpePrd7HyZIzzAmUjkCzup3";
function mock() {
  let live = old;
  const f = {
    log: [],
    writes: [],
    count: 0,
    get live() {
      return live;
    },
    advance() {
      live = next;
    },
    async get(path) {
      if (path.startsWith("/v9/projects/"))
        return {
          id: project,
          accountId: owner,
          targets: { production: { id: id(live) } },
          lastAliasRequest: { jobStatus: f.busy ? "pending" : "succeeded" },
        };
      if (path.startsWith("/v6/deployments"))
        return {
          deployments: [live, f.drift ? other : old].map((x) => ({
            uid: id(x),
            target: "production",
            readyState: "READY",
          })),
        };
      assert.equal(
        path,
        "/v13/deployments/dboard.jaothui.com?withGitRepoInfo=true",
      );
      return {
        ownerId: owner,
        projectId: project,
        id: id(live),
        readyState: "READY",
        target: "production",
        alias: [f.badAlias ? "unexpected" : "dboard.jaothui.com"],
        meta: {
          githubCommitOrg: "mojisejr",
          githubCommitRepo: "jaothui-dashboard",
          githubCommitRef: "main",
          githubCommitSha: live,
        },
      };
    },
    async rollback(to) {
      assert.equal(f.log.at(-1), "rollback-intent");
      f.writes.push(to);
      assert.equal(to, id(old));
      if (f.ackLost) throw Error();
      live = old;
    },
  };
  const request = async (url) => {
    const u = new URL(url),
      path = u.pathname;
    assert.equal(u.hostname, "dboard.jaothui.com");
    const chunk = path.startsWith("/_next/");
    if (live === next && path === "/dashboard/jobs") f.count++;
    if (live === next && (f.all || path.includes("/dashboard/jobs"))) {
      if (f.fault === "timeout") throw Error();
      if (f.fault === "asset" && chunk)
        return new Response("", { status: 404 });
      if (f.fault === "stale") return new Response("login");
      if (!chunk && typeof f.fault === "number" && (!f.once || f.count === 1))
        return new Response("", { status: f.fault });
    }
    if (live === old && f.broken) return new Response("", { status: 500 });
    if (chunk)
      return new Response("__NEXT_P.push([])", {
        headers: { "content-type": "application/javascript" },
      });
    const js = "/_next/static/chunks/pages" + path + "-abc.js?dpl=" + id(live);
    return new Response(
      '<html><script src="' +
        js +
        '"></script><script id="__NEXT_DATA__">' +
        JSON.stringify({ page: path, buildId: "ok" }) +
        "</script></html>",
      { headers: { "content-type": "text/html" } },
    );
  };
  f.gate = monitor({
    system: "dashboard",
    io: f,
    request,
    wait: async () => {},
    watch: async () => {
      if (f.lost) throw Error("lease");
    },
    save: (op) => f.log.push(op),
    ref: async () => f.head ?? next,
  });
  return f;
}
test("verified deployment and transient recovery require two good reads", async () => {
  for (const fault of [undefined, 500]) {
    const f = mock();
    await f.gate.baseline(old);
    f.advance();
    f.fault = fault;
    f.once = true;
    assert.equal((await f.gate.verify(next)).status, "healthy");
    assert.equal(f.count, fault ? 3 : 2);
    assert.equal(f.writes.length, 0);
  }
});
test("stable route or bundle regression restores exactly one predecessor and verifies", async () => {
  for (const fault of [500, 404, "asset"]) {
    const f = mock();
    await f.gate.baseline(old);
    f.advance();
    f.fault = fault;
    assert.equal((await f.gate.verify(next)).status, "restored");
    assert.equal(f.count, 3);
    assert.equal(f.live, old);
    assert.equal(f.log.at(-1), "rollback-verified");
    await assert.rejects(f.gate.verify(next));
    assert.deepEqual(f.writes, [id(old)]);
  }
});
test("rollback is never replayed after lost receipt or failed confirmation", async () => {
  for (const mode of ["ackLost", "broken"]) {
    const f = mock();
    await f.gate.baseline(old);
    f.advance();
    f.fault = 500;
    f[mode] = true;
    assert.equal((await f.gate.verify(next)).status, "uncertain");
    await assert.rejects(f.gate.verify(next));
    assert.equal(f.writes.length, 1);
  }
});
test("no mutation for unknown failures, broad outages, drift, alias jobs or expired lease", async () => {
  for (const scenario of [
    { fault: 429 },
    { fault: 503 },
    { fault: 302 },
    { fault: 401 },
    { fault: "stale" },
    { fault: "timeout" },
    { all: true },
    { busy: true },
    { badAlias: true },
    { drift: true },
    { head: other },
    { lost: true },
  ]) {
    const f = mock();
    await f.gate.baseline(old);
    f.advance();
    Object.assign(f, { fault: 500 }, scenario);
    await assert.rejects(f.gate.verify(next));
    assert.deepEqual(f.writes, []);
  }
});
test("unhealthy or unverified baseline cannot be promoted", async () => {
  const f = mock();
  f.broken = true;
  await assert.rejects(f.gate.baseline(old));
  f.advance();
  await assert.rejects(f.gate.verify(next));
  assert.throws(() => provider("vercel"));
  await assert.rejects(provider("/not-called").rollback("dpl_invalid;other"));
});
