import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  writeFileSync,
  readFileSync,
  appendFileSync,
  renameSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { schedule, diagnose } from "./baseline.mjs";
import { provider } from "./release-health.mjs";
import { probe } from "./night.mjs";
import { mirror } from "./discord.mjs";
import { tick, windowAt } from "./controller.mjs";
import { publicConfig, transport, meter, inspect } from "./runtime.mjs";

function revision() {
  const head = execFileSync(
    "/usr/bin/git",
    [
      "-C",
      fileURLToPath(new URL("../../", import.meta.url)),
      "rev-parse",
      "--verify",
      "HEAD",
    ],
    { encoding: "utf8", timeout: 4000, env: { PATH: "/usr/bin:/bin" } },
  ).trim();
  if (!/^[a-f0-9]{40,64}$/.test(head)) throw Error("missing commit");
  return head;
}
function checkPrivate(dir) {
  const meta = lstatSync(dir);
  if (!meta.isDirectory() || meta.uid !== process.getuid() || meta.mode & 0o077)
    throw Error("expected private directory");
}

// PID left behind by an unclean exit blocks restart until an operator reconciles the last intent.
export function acquire(cfg) {
  checkPrivate(cfg.dir);
  checkPrivate(cfg.home);
  const isolated = join(cfg.dir, "empty");
  mkdirSync(isolated, { mode: 0o700, recursive: true });
  checkPrivate(isolated);
  if (readdirSync(isolated).length) throw Error("sandbox must be empty");
  const lock = join(cfg.dir, "worker.pid");
  writeFileSync(lock, process.pid + "\n", { mode: 0o600, flag: "wx" });
  return () => unlinkSync(lock);
}
export function journal(dir, start) {
  const path = join(dir, start + ".state.json");
  const log = join(dir, start + ".journal.jsonl");
  let state;
  try {
    state = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    writeFileSync(log, "", { flag: "wx", mode: 0o600 });
    state = { start };
  }
  if (!lstatSync(log).isFile()) throw Error("journal missing");
  return {
    state,
    save: (op, data) => {
      const line = { at: new Date().toISOString(), op, ...data };
      appendFileSync(log, JSON.stringify(line) + "\n", {
        flush: true,
        mode: 0o600,
      });
      writeFileSync(path + ".next", JSON.stringify(state), {
        flush: true,
        mode: 0o600,
      });
      renameSync(path + ".next", path);
    },
  };
}
export async function serve(env) {
  const abort = new AbortController();
  const cfg = { ...publicConfig(env), signal: abort.signal };
  if (windowAt(cfg.start, Date.now(), cfg.continuous).mode === "closed") return;
  const unlock = acquire(cfg);
  let disconnect;
  let waiting,
    stopping = false,
    pending = false;
  function wake() {
    pending = true;
    waiting?.();
  }
  function stop() {
    stopping = true;
    abort.abort();
    wake();
  }
  process.on("SIGUSR2", wake);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const { save, state } = journal(cfg.dir, cfg.start);
    const ctx = {
      ...cfg,
      save,
      state,
      now: Date.now,
      revision,
      cancelled: () => stopping,
      post: transport(cfg.endpoint, env.WORK_CENTER_WORKER_TOKEN),
      businessPost: cfg.dayEnabled
        ? transport(cfg.endpoint, env.WORK_CENTER_BUSINESS_TOKEN)
        : undefined,
      mirror:
        env.WORK_CENTER_DISCORD === "shift-summary" &&
        env.WORK_CENTER_DISCORD_FILE
          ? mirror(env.WORK_CENTER_DISCORD_FILE)
          : undefined,
      progress: true,
      meter: () => meter(cfg),
      enqueue:
        env.WORK_CENTER_BASELINE === "1" && env.WORK_CENTER_ORACLE_INBOX_TOKEN
          ? schedule(env)
          : undefined,
      diagnose,
      patrol:
        env.WORK_CENTER_NIGHT === "quality-v1" &&
        cfg.weekly &&
        env.WORK_CENTER_REVIEW === "pull-request-only" &&
        env.WORK_CENTER_BASELINE === "1" &&
        !!env.WORK_CENTER_ORACLE_INBOX_TOKEN,
      probe,
      inspect: (...args) => inspect(cfg, ...args),
    };
    if (env.WORK_CENTER_REVIEW === "pull-request-only") {
      const { prepare } = await import("./review.mjs");
      const enabled =
        cfg.weekly &&
        cfg.continuous &&
        env.WORK_CENTER_PROMOTE === "green-blue-v1" &&
        !!env.WORK_CENTER_VERCEL;
      const holds = (state.releaseHolds ??= {});
      ctx.releaseMode = enabled ? "green-blue-v1" : "pr-only";
      ctx.prepare = (job, signal, scope) =>
        prepare(
          env.WORK_CENTER_PROJECTS,
          job,
          signal,
          enabled && !holds[job.system]
            ? {
                io: provider(env.WORK_CENTER_VERCEL, signal),
                mode: ctx.releaseMode,
              }
            : false,
          scope,
        );
    }
    if (ctx.businessPost) {
      ctx.hasBusiness = async () => {
        const response = await ctx.businessPost({ action: "waiting" });
        if (typeof response.waiting !== "boolean") throw Error("unknown queue");
        return response.waiting;
      };
    }
    save("start", {
      pilot: cfg.start,
      releaseMode: ctx.releaseMode ?? "pr-only",
      continuous: cfg.continuous,
      sha: revision(),
    });
    if (env.WORK_CENTER_LISTEN_URL) {
      try {
        const { connectWake } = await import("./notify/listen.mjs");
        disconnect = await connectWake(env.WORK_CENTER_LISTEN_URL, wake, () =>
          save("poll-fallback", { reason: "connection lost" }),
        );
      } catch {
        save("poll-fallback", { reason: "listener unavailable" });
      }
    }
    while (!stopping) {
      pending = false;
      const wait = 60000;
      const w = windowAt(cfg.start, Date.now(), cfg.continuous);
      if (w.mode === "closed") break;
      try {
        await tick(ctx);
      } catch {
        const s = state.shifts?.[w.day];
        if (s) s.errors++;
        save("fault", {
          day: w.day,
          message: "ตรวจสอบไม่สำเร็จ ตรวจ journal และ lease ก่อนเริ่มงานใหม่",
        });
        // An uncertain finish fences future claims. Keep the reporting path alive.
      }
      if (
        stopping ||
        windowAt(cfg.start, Date.now(), cfg.continuous).mode === "closed"
      )
        break;
      // Coalesce simultaneous wakes, and protect the API if many opaque notifications arrive.
      await new Promise((resolve) => {
        const timer = setTimeout(done, pending ? 2000 : wait);
        function done() {
          clearTimeout(timer);
          waiting = undefined;
          resolve();
        }
        if (!pending) waiting = done;
      });
    }
    save("stopped", {
      reason: stopping ? "operator" : state.incident ? "review" : "pilot ended",
    });
  } finally {
    await disconnect?.().catch(() => {});
    process.off("SIGUSR2", wake);
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    unlock();
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (
    !["continuous-v1", "three-night-pilot"].includes(
      process.env.WORK_CENTER_PILOT,
    )
  )
    console.log("Work Center disabled");
  else
    serve(process.env).catch(() => {
      console.error(
        "Worker halted. Review local configuration, journal and lease.",
      );
      process.exitCode = 1;
    });
}
