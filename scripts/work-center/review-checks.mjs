// This process never inherits the pilot environment. Only the Mac runner can start it.
import { spawn } from "node:child_process";
import { writeFileSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { join, dirname } from "node:path";

export function run(
  bin,
  args,
  { cwd, env, signal, timeout = 30000, input = "", limit = 1 << 20 },
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Error("cancelled"));
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    const stop = () => {
      if (child.pid)
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {}
    };
    let output = "",
      err = "",
      failed = false;
    const abort = () => {
      failed = true;
      stop();
    };
    const timer = setTimeout(abort, timeout);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > limit) abort();
    });
    child.stderr.on("data", (chunk) => {
      err = (err + chunk).slice(-900);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.on("error", () => {
      failed = true;
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (code !== 0 || failed) {
        stop();
        // Local diagnosis only. The caller never forwards raw logs to the job, model or PR.
        const error = Error("command failed");
        error.diagnostic = err + output.slice(-800);
        reject(error);
      } else resolve(output);
    });
  });
}

const node = realpathSync(process.execPath);
export function checkCommands(system) {
  const next = [
    ["next", "lint"],
    ["tsc", "--noEmit"],
  ];
  const build = ["next", "build"];
  const jest = ["jest", "--runInBand", "--no-cache"];
  switch (system) {
    case "dashboard":
      return [...next, jest, build];
    case "event":
      return [
        ...next,
        ["vitest", "run", "--maxWorkers=2", "--minWorkers=1"],
        build,
      ];
    case "mobile":
      return [
        ["eslint", "src", "app"],
        ["tsc", "--noEmit"],
        jest,
        ["expo", "export", "--platform", "all", "--max-workers", "2"],
      ];
    case "web":
      return [
        ...next,
        ["bun", "scripts/home-stats-contract-smoke.mjs"],
        ["bun", "scripts/web-events-contract-smoke.mjs"],
        ["bun", "scripts/buffalo-photo-contract-smoke.mjs"],
        build,
      ];
    default:
      throw Error("unknown target");
  }
}
export function sandbox(root, tools) {
  if (
    process.platform !== "darwin" ||
    !/^\/private\/tmp\/jt-review-[A-Za-z0-9]+$/.test(root)
  )
    throw Error("isolation unavailable");
  const work = join(root, "work"),
    data = join(root, "scratch");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  // No network, other checkouts, SSH agent, login keychain, private state or credentials.
  const variables = {
    HOME: data,
    TMPDIR: data,
    PATH:
      join(work, "node_modules/.bin") + ":" + dirname(node) + ":/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    CI: "1",
    CIRCLE_NODE_TOTAL: "3",
    EXPO_OFFLINE: "1",
    NEXT_PUBLIC_supabase_url: "https://example.invalid",
    NEXT_PUBLIC_supabase_key: "offline-test",
    SANITY_PROJECT_ID: "offline",
    SANITY_DATASET: "test",
    NEXT_PUBLIC_SANITY_PROJECT_ID: "offline",
    NEXT_PUBLIC_SANITY_DATASET: "test",
    EXPO_NO_TELEMETRY: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_WORK_CENTER: "1",
    DATABASE_URL: "postgresql://localhost:1/unused",
    NODE_OPTIONS: "--max-old-space-size=4096",
  };
  const literals = tools
    .map((tool) => "(literal " + JSON.stringify(tool) + ")")
    .join(" ");
  const profile = `(version 1)
 (deny default) (import "system.sb") (deny network*)
 (allow process-fork sysctl-read) (allow signal (target same-sandbox))
 (allow process-exec ${literals} (subpath "/usr/bin") (subpath "/bin") (subpath "${work}/node_modules"))
 (allow file-read-metadata)
 (allow file-read* ${literals} (subpath "/System") (subpath "/usr") (subpath "/bin") (subpath "/Library/Apple") (subpath "/dev") (subpath "/private/etc") (subpath "${work}") (subpath "${data}"))

 (allow file-write* (literal "/dev/null") (subpath "${data}") (subpath "${work}"))
 (deny file-write* (subpath "${work}/.git"))`;
  return { work, variables, profile };
}

export async function runChecks(root, system, guard, signal) {
  const tools = [node];
  if (system === "web")
    tools.push(realpathSync(join(process.env.HOME, ".bun/bin/bun")));
  const { work, variables, profile } = sandbox(root, tools);
  // A test-only font response keeps untrusted builds off the network. Never ship these artifacts.
  if (system === "dashboard") {
    const fixture = join(root, "scratch/fonts.json");
    const css =
      "/* latin */\n@font-face {\n  font-family: 'Kanit';\n  src: url(" +
      work +
      "/scripts/book-publish/assets/fonts/Kanit-Regular.ttf) format('truetype');\n}";
    writeFileSync(
      fixture,
      JSON.stringify({
        "https://fonts.googleapis.com/css2?family=Kanit:wght@300;400;500;600&display=swap":
          css,
        "https://fonts.googleapis.com/css2?family=Inter:wght@400;600&display=swap":
          css.replace("family: 'Kanit'", "family: 'Inter'"),
      }),
    );
    variables.NEXT_FONT_GOOGLE_MOCKED_RESPONSES = fixture;
  }
  const checks = [];
  for (const [tool, ...args] of checkCommands(system)) {
    await guard();
    const name = [tool, ...args].join(" ");
    const rules =
      tool === "jest" && system === "dashboard"
        ? profile +
          ' (allow network-bind network-inbound (local ip "localhost:*")) (allow network-outbound (remote ip "localhost:*"))'
        : profile;
    const bin =
      tool === "bun" ? tools[1] : join(work, "node_modules/.bin", tool);
    if (!statSync(bin).isFile()) throw Error("missing tool");
    try {
      await run("/usr/bin/sandbox-exec", ["-p", rules, bin, ...args], {
        env: variables,
        cwd: work,
        signal,
        timeout: 210000,
        limit: 8000000,
      });
    } catch (e) {
      e.check = name;
      throw e;
    }
    checks.push(
      system === "dashboard" && name === "next build"
        ? name + " (offline font fixture)"
        : name,
    );
  }
  return checks;
}
