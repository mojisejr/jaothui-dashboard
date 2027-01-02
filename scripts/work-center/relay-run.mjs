// Independent of the AI pilot. One launchd process with two narrow credentials.
import { execFileSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  statSync,
  existsSync,
  readdirSync,
  lstatSync,
} from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { secret } from "./discord.mjs";
import {
  updateLinks,
  drain,
  projects,
  pull,
  repos,
  send,
  snapshot,
} from "./relay.mjs";

process.umask(0o077);
const dir = join(homedir(), ".local/share/jaothui-relay");
const path = (name) => join(dir, name);
const read = (name, initial) =>
  existsSync(path(name))
    ? JSON.parse(readFileSync(path(name), "utf8"))
    : initial;
function write(name, data) {
  writeFileSync(path(name + ".tmp"), JSON.stringify(data), {
    mode: 0o600,
    flush: true,
  });
  renameSync(path(name + ".tmp"), path(name));
}
const cfg = read("config.json");
if (
  !cfg?.since ||
  !cfg.root ||
  !cfg.chat ||
  !cfg.relay ||
  cfg.chat === cfg.relay ||
  statSync(dir).mode & 0o077
)
  throw Error("relay config");
const api = async (action, body) => {
  const response = await fetch(
    "https://dboard.jaothui.com/api/work-center/" + action,
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + (action === "relay" ? cfg.relay : cfg.chat),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!response.ok) throw Error(String(response.status));
  return response.json();
};
async function sync(change, at, ownVersion) {
  const job = await api("ticket", { id: change.id });
  if (
    !job?.system ||
    (change.system && job.system !== change.system) ||
    (job.version !== ownVersion && Date.parse(job.updated) > at) ||
    !["decision", "queued", "paused"].includes(job.state)
  )
    return "unchanged";
  return api("chat", { ...change, system: job.system, version: job.version });
}
const journal = {
  read: () => read("receipt.json", null),
  put: (value) => write("receipt.json", value),
  done: () => write("receipt.json", null),
};
async function flush() {
  const url = secret(cfg.file);
  const backlog = read("links.json", []);
  const count = await drain(
    (cmd) => api("relay", cmd),
    async (item) => {
      if (item.pr && item.history?.length) {
        for (const { message, kind, actor, reason } of item.history) {
          if (!backlog.some((x) => x.message === message))
            backlog.push({
              message,
              kind,
              actor,
              reason,
              pr: item.pr,
              topic: item.topic,
              system: item.system,
              urgent: item.urgent,
              job: item.job,
            });
        }
        write("links.json", backlog);
      }
      return send(item, url);
    },
    journal,
  );
  if (backlog.length) {
    const remaining = await updateLinks(backlog, url);
    write("links.json", remaining);
    if (remaining.length) throw Error("link updates pending");
  }
  return count;
}
const run = (program, args) =>
  execFileSync(program, args, {
    encoding: "utf8",
    timeout: 12000,
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 8 * 1024 * 1024,
  });
const now = Date.now();
const state = read("cursor.json", {
  last: cfg.since,
  git: cfg.since,
  branches: {},
});
function local(changes) {
  for (const [project, system] of Object.entries(projects)) {
    const repo = join(cfg.root, "projects", project);
    if (!existsSync(join(repo, ".git", "HEAD"))) continue;
    const branch = run("/usr/bin/git", [
      "-C",
      repo,
      "branch",
      "--show-current",
    ]).trim();
    const match = /^(?:feature|fix|hotfix|chore)\/jt-(\d{5,9})(?:-|$)/i.exec(
      branch,
    );
    if (match && branch !== state.branches[project]) {
      const stamp = statSync(join(repo, ".git", "HEAD")).mtimeMs;
      if (stamp > cfg.since)
        changes.push({
          at: stamp,
          data: { id: Number(match[1]), phase: "started", system },
        });
    }
    state.branches[project] = branch;
  }
  for (const project of [...Object.keys(projects), "oracle"]) {
    const logs = join(cfg.root, "ψ/memory/logs", project);
    if (!existsSync(logs)) continue;
    for (const name of readdirSync(logs)) {
      if (!/^\d{4}-\d\d-\d\d_.+\.md$/.test(name)) continue;
      const file = join(logs, name);
      const info = lstatSync(file);
      if (
        !info.isFile() ||
        info.birthtimeMs <= cfg.since ||
        info.mtimeMs <= state.last ||
        info.mtimeMs > now - 1500 ||
        info.size > 256 * 1024
      )
        continue;
      const text = readFileSync(file, "utf8");
      if (!text.split("\n").includes("project: " + project)) continue;
      const data = snapshot(text);
      if (data) changes.push({ at: info.mtimeMs, data });
    }
  }
}
function github(changes) {
  if (now - state.git < 60000) return;
  for (const [system, repo] of Object.entries(repos)) {
    const result = run(cfg.gh, [
      "api",
      "repos/mojisejr/jaothui-" +
        repo +
        "/pulls?state=open&sort=updated&direction=desc&per_page=50",
      "--jq",
      "map({title,number,state,draft,user:{login:.user.login},head:{repo:{full_name:.head.repo.full_name}},created_at})",
    ]);
    for (const pr of JSON.parse(result)) {
      const at = Date.parse(pr.created_at);
      if (!Number.isFinite(at) || at <= cfg.since || at <= state.git - 2000)
        continue;
      for (const data of pull(pr, system)) changes.push({ at, data });
    }
  }
  state.git = now;
}
async function tick() {
  const changes = [];
  local(changes);
  let githubOK = true;
  try {
    github(changes);
  } catch {
    githubOK = false;
  }
  const outcomes = [];
  const applied = new Map();
  for (const { data, at } of changes.sort((a, b) => a.at - b.at)) {
    try {
      const result = await sync(data, at, applied.get(data.id));
      if (result.version) applied.set(data.id, result.version);
      outcomes.push([data.id, data.phase, result]);
    } catch (err) {
      if (err.message !== "409") throw err;
      outcomes.push([data.id, data.phase, "conflict"]);
    }
  }
  state.last = now - 1500;
  if (outcomes.length)
    state.recent = [...(state.recent || []), ...outcomes].slice(-30);
  write("cursor.json", state);
  return githubOK;
}
try {
  if (process.argv[2] === "chat") {
    const [, , , code, phase, num] = process.argv;
    if (
      !/^JT-\d{5,9}$/.test(code) ||
      !["started", "review", "blocked", "completed", "failed"].includes(phase)
    )
      throw Error("usage");
    console.log(
      await sync(
        {
          id: Number(code.slice(3)),
          phase,
          ...(num ? { pr: Number(num) } : {}),
        },
        now,
      ),
    );
  } else {
    const health = { at: new Date(now).toISOString() };
    try {
      health.github = await tick();
      health.chat = true;
    } catch {
      health.chat = false;
    }
    try {
      health.count = await flush();
      health.relay = true;
    } catch {
      health.relay = false;
    }
    write("health.json", health);
    if (!health.chat || !health.relay) process.exitCode = 1;
  }
} catch {
  console.error("Chat sync failed. Check ticket version and relay health.");
  process.exitCode = 1;
}
