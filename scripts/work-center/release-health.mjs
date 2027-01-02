// Only constant public routes. Never interpolate a ticket, a model response or a customer id.
import { run } from "./review-checks.mjs";
import { isAbsolute, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const team = "team_PFECFGw4REYizJFHPCHjFLUg";
const scope = "nons-projects-2ee1d9ee";
const sites = {
  dashboard: {
    project: "prj_iYpIxZpePrd7HyZIzzAmUjkCzup3",
    repo: "jaothui-dashboard",
    host: "dboard.jaothui.com",
    paths: [
      "/dashboard/jobs",
      "/dashboard/competitions",
      "/dashboard/new-buffalo-info",
      "/dashboard/update-buffalo-info",
    ],
  },
  web: {
    project: "prj_9pGr6bPEKwcwzNE46T7QEyIU8cDX",
    repo: "jaothui-front",
    host: "www.jaothui.com",
    paths: ["/v2", "/v2/buffalo"],
  },
  event: {
    project: "prj_6fJsdCsyIapnal4WDCMHB5A0Tu2Y",
    repo: "jaothui-event",
    host: "jaothui-events.vercel.app",
    paths: ["/", "/events"],
  },
};
function requireProof(ok) {
  if (!ok) throw Error("production evidence incomplete");
}
const deploymentId = /^dpl_[a-zA-Z0-9]{16,48}$/;
export function provider(bin, signal) {
  requireProof(typeof bin === "string" && isAbsolute(bin));
  const cli = (args, timeout = 12500) => {
    requireProof(!signal?.aborted);
    return run(bin, [...args, "--scope", scope], {
      cwd: "/",
      signal,
      timeout,
      limit: 5000000,
      env: {
        HOME: process.env.HOME,
        PATH: dirname(process.execPath) + ":/usr/bin:/bin",
        CI: "1",
        VERCEL_TELEMETRY_DISABLED: "1",
        NO_COLOR: "1",
      },
    });
  };
  return {
    get: async (path) => JSON.parse(await cli(["api", path])),
    rollback: async (id) => {
      requireProof(deploymentId.test(id));
      await cli(["rollback", id, "--yes", "--timeout", "30s"], 40000);
    },
  };
}
export async function current(system, sha, io, { restored = false } = {}) {
  requireProof(Object.hasOwn(sites, system) && /^[0-9a-f]{40}$/.test(sha));
  const { host, project, repo } = sites[system];
  const [d, p] = await Promise.all([
    io.get("/v13/deployments/" + host + "?withGitRepoInfo=true"),
    io.get("/v9/projects/" + project + "?rollbackInfo=true"),
  ]);
  requireProof(
    d.ownerId === team &&
      d.projectId === project &&
      deploymentId.test(d.id) &&
      d.meta?.githubCommitOrg === "mojisejr" &&
      d.meta.githubCommitRepo === repo &&
      d.meta.githubCommitRef === "main" &&
      d.meta.githubCommitSha === sha &&
      d.readyState === "READY" &&
      d.target === "production" &&
      Array.isArray(d.alias) &&
      d.alias.includes(host) &&
      p.id === project &&
      p.accountId === team &&
      p.targets?.production?.id === d.id &&
      (restored || p.autoAssignCustomDomains !== false) &&
      (p.lastAliasRequest == null ||
        ["succeeded", "skipped"].includes(p.lastAliasRequest.jobStatus)),
  );
  return d.id;
}
async function latestPair(system, io, id, prior) {
  const rows = (
    await io.get(
      "/v6/deployments?projectId=" +
        sites[system].project +
        "&target=production&limit=2",
    )
  ).deployments;
  requireProof(
    rows?.[0]?.uid === id &&
      (!prior || rows[1]?.uid === prior) &&
      rows
        .slice(0, prior ? 2 : 1)
        .every((r) => r.target === "production" && r.readyState === "READY"),
  );
}
const read = (url) =>
  fetch(url, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(7000),
  });
async function page(host, path, id, request) {
  const origin = "https://" + host;
  try {
    const r = await request(origin + path);
    if ([404, 500].includes(r.status)) return "page-" + r.status;
    if (
      r.status !== 200 ||
      !r.headers.get("content-type")?.includes("text/html")
    )
      return "unknown";
    const html = await r.text();
    const data = JSON.parse(
      html.match(/<script id="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/)?.[1] ??
        "null",
    );
    if (
      !data?.buildId ||
      data.page !== path ||
      data.err ||
      data.props?.pageProps?.statusCode >= 400
    )
      return "unknown";
    const file = path === "/" ? "index" : path.slice(1);
    const asset = [
      ...html.matchAll(
        /<script\b[^>]*\bsrc="(\/_next\/static\/chunks\/pages\/[a-zA-Z0-9_/-]+\.js\?dpl=dpl_[a-zA-Z0-9]+)"/g,
      ),
    ]
      .map((m) => m[1])
      .find(
        (s) =>
          s.startsWith("/_next/static/chunks/pages/" + file + "-") &&
          s.endsWith("?dpl=" + id),
      );
    if (!asset) return "unknown";
    const js = await request(origin + asset);
    if ([404, 500].includes(js.status)) return "chunk-" + js.status;
    if (
      js.status !== 200 ||
      !js.headers.get("content-type")?.includes("javascript")
    )
      return "unknown";
    return (await js.text()).includes("__NEXT_P") ? "ok" : "unknown";
  } catch {
    return "unknown";
  }
}
export async function probeRelease(system, id, request = read) {
  const { host, paths } = sites[system];
  requireProof(deploymentId.test(id));
  return Promise.all(
    paths.map(async (path) => ({
      path,
      status: await page(host, path, id, request),
    })),
  );
}
const healthy = (rows) =>
  rows.length > 0 && rows.every((x) => x.status === "ok");
function signature(rows) {
  if (
    !rows.some((x) => x.status === "ok") ||
    rows.some((x) => x.status === "unknown")
  )
    return null;
  return rows
    .filter((x) => x.status !== "ok")
    .map((x) => x.path + ":" + x.status)
    .join(",");
}
// The rollback target is captured before the main merge, never supplied by the model.
export function monitor({
  system,
  io,
  save,
  watch,
  ref,
  request = read,
  wait = () => delay(4500),
}) {
  let old,
    attempted = false;
  const sample = async (id) => {
    const rows = await probeRelease(system, id, request);
    save("production-probe", { system, id, rows });
    return rows;
  };
  return {
    async baseline(sha) {
      await watch();
      const id = await current(system, sha, io);
      await latestPair(system, io, id);
      requireProof(healthy(await sample(id)));
      if (old) requireProof(old.id === id && old.sha === sha);
      old = { id, sha };
      save("production-baseline", { system, ...old });
    },
    async verify(sha) {
      requireProof(old && !attempted && sha !== old.sha);
      const id = await current(system, sha, io);
      requireProof(id !== old.id);
      const confirm = async () => {
        await watch();
        await latestPair(system, io, id, old.id);
        requireProof(
          (await ref("main")) === sha &&
            (await current(system, sha, io)) === id,
        );
      };
      const observations = [];
      for (let i = 0; i < 3; i++) {
        if (i) await wait();
        await watch();
        const rows = await sample(id);
        observations.push(signature(rows));
        if (i > 0 && healthy(rows) && observations.at(-2) === "") {
          await confirm();
          return { status: "healthy", id };
        }
      }
      // A stable failure on the new version with a working sibling page. No rollback
      // for shared outages, missing auth, redirects, rollout lag, 429s or network errors.
      requireProof(
        observations[0] && observations.every((x) => x === observations[0]),
      );
      await confirm();
      attempted = true;
      save("rollback-intent", {
        system,
        id,
        target: old.id,
        sha,
        failure: observations[0],
      });
      try {
        await io.rollback(old.id);
        requireProof(
          (await current(system, old.sha, io, { restored: true })) === old.id,
        );
        requireProof(
          healthy(await sample(old.id)) && (await ref("main")) === sha,
        );
        requireProof(
          (await current(system, old.sha, io, { restored: true })) === old.id,
        );
        save("rollback-verified", { system, id, target: old.id, sha });
        return { status: "restored", id, target: old.id };
      } catch {
        save("rollback-unconfirmed", { system, id, target: old.id, sha });
        return { status: "uncertain", id, target: old.id };
      }
    },
  };
}
