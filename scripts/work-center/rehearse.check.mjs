import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { rehearse } from "./rehearse.mjs";

function fixture(t) {
  const dir = mkdtempSync(".tmp/jt-rehearsal-");
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const git = (...args) =>
    execFileSync(
      "/usr/bin/git",
      [
        "-C",
        dir,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        encoding: "utf8",
        input: "",
        env: { HOME: dir, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
      },
    ).trim();
  git("init", "--quiet", "--bare");
  const tree = git("mktree");
  const base = git("commit-tree", tree, "-m", "base #JT-WORK-CENTER-3");
  const sha = git(
    "commit-tree",
    tree,
    "-p",
    base,
    "-m",
    "proposal #JT-WORK-CENTER-3",
  );
  const ref = (name) => "refs/sandbox/" + name;
  for (const name of ["staging", "main", "candidate"])
    git("update-ref", ref(name), name === "candidate" ? sha : base);
  const events = [];
  const e = {
    sha,
    base,
    checked: sha,
    reviewed: sha,
    day: 2,
    system: "dashboard",
    risk: "green",
    writer: "w",
    reviewer: "q",
    approvals: true,
    checks: true,
    clean: true,
    rollback: true,
    monitor: true,
    quota: true,
    paths: ["docs/help.md"],
  };
  const sim = {
    clock: () => ({ mode: "night", day: 2, minute: 90 }),
    incident: () => false,
    signing: () => false,
    recorded: () => events.includes("main"),
    ref: (name) => git("rev-parse", ref(name)),
    advance: (name, id, old) => git("update-ref", ref(name), id, old),
    intent: (name) => events.push(name),
    verify: async () => true,
    restore: async (id) => id === base,
  };
  return { e, sim, events };
}
test("local refs only, stage then main once, refuse changed approval or risky paths", async (t) => {
  const { e, sim, events } = fixture(t);
  assert.equal(await rehearse({ ...e, checked: e.base }, sim), "blocked");
  assert.equal(
    await rehearse({ ...e, paths: ["src/auth.ts"] }, sim),
    "blocked",
  );
  assert.equal(await rehearse(e, sim), "verified");
  assert.deepEqual(events, ["stage", "main"]);
  assert.equal(await rehearse(e, sim), "blocked");
});
test("staging drift or pending signatures block main", async (t) => {
  const { e, sim, events } = fixture(t);
  sim.signing = () => events.includes("stage");
  assert.equal(await rehearse(e, sim), "recheck");
  assert.equal(sim.ref("main"), e.base);
});
test("failed monitoring restores the served version and preserves main", async (t) => {
  const { e, sim, events } = fixture(t);
  sim.verify = async () => false;
  assert.equal(await rehearse(e, sim), "rolled-back");
  assert.equal(sim.ref("main"), e.sha);
  assert.deepEqual(events, ["stage", "main", "restore"]);
});
