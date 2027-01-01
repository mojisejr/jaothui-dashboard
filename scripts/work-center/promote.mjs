// Only the trusted worker calls this module. Never accept a release tier or repository from a model.
import { setTimeout as delay } from "node:timers/promises";
const sites = new Map([
  [
    "dashboard",
    ["jaothui-dashboard", "https://dboard.jaothui.com/dashboard/jobs"],
  ],
  ["web", ["jaothui-front", "https://www.jaothui.com/v2"]],
  ["event", ["jaothui-event", "https://jaothui-events.vercel.app/"]],
]);
const spelling = [
  ["อัพเดท", "อัปเดต"],
  ["อัพเดต", "อัปเดต"],
  ["อัปเดท", "อัปเดต"],
  ["เวอร์ชั่น", "เวอร์ชัน"],
  ["แอพพลิเคชั่น", "แอปพลิเคชัน"],
  ["คลิ๊ก", "คลิก"],
  ["ดาวโหลด", "ดาวน์โหลด"],
  ["ลิ้งค์", "ลิงก์"],
  ["ลิงค์", "ลิงก์"],
  ["ค้นหาา", "ค้นหา"],
];
export function releaseCandidate(job, files, changes, ts) {
  if (
    !sites.has(job.system) ||
    !["team", "owner"].includes(job.source) ||
    job.approval ||
    job.recovering ||
    changes.length !== 1
  )
    return false;
  const [{ path, content }] = changes;
  if (
    !/^(src\/)?(components|features|pages)\/[\w/-]+\.tsx$/.test(path) ||
    /auth|admin|server|api|work-center|wallet|pay|policy|checkout|permission|legal|consent|register|registration|login|security|transaction|billing|settings|mint|contract|identity|role|secret|token|layout|_app|_document|middleware|account/i.test(
      path,
    )
  )
    return false;
  const text = files.get(path);
  if (!text || text === content) return false;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) return false;
  // Exactly one existing presentation node can differ. All executable bytes must match.
  function visit(n) {
    if (ts.isJsxText(n) && ts.isJsxElement(n.parent)) {
      const open = n.parent.openingElement;
      if (!/^(p|span|h[1-6]|small|li|div)$/.test(open.tagName.getText(source)))
        return false;
      for (let x = n.parent; x; x = x.parent) {
        if (!ts.isJsxElement(x)) continue;
        if (
          /^(script|style|form|a|label|button|option|Link|Pressable)$/i.test(
            x.openingElement.tagName.getText(source),
          ) ||
          x.openingElement.attributes.properties.some(
            (p) =>
              ts.isJsxSpreadAttribute(p) ||
              /^(on[A-Z]|role|contentEditable)/.test(p.name.getText(source)),
          )
        )
          return false;
      }
      const label = text.slice(n.pos, n.end);
      if (label.length > 180 || !/^[\sก-๛A-Za-z]+$/u.test(label)) return false;
      return spelling.some(
        ([from, to]) =>
          label.includes(from) &&
          content ===
            text.slice(0, n.pos) + label.replace(from, to) + text.slice(n.end),
      );
    }
    return ts.forEachChild(n, (child) => visit(child) || undefined) === true;
  }
  return visit(source);
}
const ensure = (value) => {
  if (!value) throw Error("release evidence missing");
};
const oid = (x) => {
  ensure(/^[a-f0-9]{40}$/.test(x));
  return x;
};
const checkNumber = (x) => Number.isSafeInteger(x) && x > 0 && x < 1e9;
async function siteReady(url) {
  const response = await fetch(url, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  return (
    response.status === 200 &&
    response.headers.get("content-type")?.includes("text/html") &&
    /<(?:html|HTML)\b/.test(await response.text())
  );
}
export async function promote({
  job,
  t,
  base,
  head,
  tree,
  pr,
  api,
  guard,
  save,
  progress,
  watch = guard,
  wait = () => delay(7000),
  smoke = siteReady,
}) {
  const site = sites.get(job.system);
  ensure(
    site &&
      site[0] === t.repo &&
      t.base === "staging" &&
      t.branch === "work-center/jt-" + job.id &&
      checkNumber(pr),
  );
  const repo = "mojisejr/" + t.repo;
  const link = (n) => "https://github.com/" + repo + "/pull/" + n;
  const ref = async (branch) =>
    oid((await api("branches/" + branch)).commit.sha);
  const treeOf = async (hash) => {
    const commit = await api("git/commits/" + oid(hash));
    ensure(commit.sha === hash);
    return oid(commit.tree.sha);
  };
  const retry = async (fn) => {
    for (let n = 0; n < 26; n++) {
      await watch();
      if (await fn()) return;
      if (n < 25) await wait();
    }
    throw Error("timeout");
  };
  const verifyPR = async (n, from, to, exact, old) => {
    const row = await api("pulls/" + n);
    ensure(
      row.state === "open" &&
        !row.draft &&
        row.user.login === "mojisejr" &&
        row.html_url === link(n) &&
        row.base.repo.full_name === repo &&
        row.head.repo.full_name === repo &&
        row.head.sha === exact &&
        row.base.sha === old &&
        row.base.ref === to &&
        row.head.ref === from,
    );
    return row;
  };
  const merge = async (n, from, to, exact, old) => {
    await retry(async () => {
      const status = await api("commits/" + exact + "/status");
      if (status.state === "pending") return false;
      ensure(
        status.state === "success" &&
          status.statuses.some(
            (s) => s.context === "Vercel" && s.state === "success",
          ),
      );
      const checks = await api("commits/" + exact + "/check-runs?per_page=100");
      ensure(checks.total_count === checks.check_runs.length);
      if (checks.check_runs.some((c) => c.status !== "completed")) return false;
      ensure(checks.check_runs.every((c) => c.conclusion === "success"));
      const row = await verifyPR(n, from, to, exact, old);
      if (row.mergeable == null || row.mergeable_state === "unstable")
        return false;
      ensure(row.mergeable === true && row.mergeable_state === "clean");
      return true;
    });
    const reviews = await api("pulls/" + n + "/reviews");
    ensure(
      reviews.length < 30 &&
        !reviews.some((r) => r.state === "CHANGES_REQUESTED"),
    );
    await guard();
    ensure((await ref(to)) === old);
    const final = await verifyPR(n, from, to, exact, old);
    ensure(final.mergeable === true && final.mergeable_state === "clean");
    save("merge-intent", { id: job.id, pr: n, to, old, exact });
    const result = await api(
      "pulls/" + n + "/merge",
      { sha: exact, merge_method: "merge" },
      "PUT",
    );
    ensure(
      result.merged === true &&
        (await ref(to)) === oid(result.sha) &&
        (await treeOf(result.sha)) === tree,
    );
    save("merge-verified", { id: job.id, pr: n, to, sha: result.sha });
    return result.sha;
  };
  let latest = pr,
    step = "ตรวจ PR ก่อนรวมเข้า staging",
    production;
  const proof = () =>
    [
      link(latest),
      ...(latest === pr ? [] : [link(pr)]),
      head,
      tree,
      ...(production ? [production] : []),
    ].join("\n");
  try {
    await progress("preview", pr);
    await guard();
    const main = await ref("main");
    ensure(
      (await ref("staging")) === base &&
        (await treeOf(base)) === (await treeOf(main)) &&
        (await treeOf(head)) === oid(tree),
    );
    const outstanding = () =>
      api("pulls?state=open&base=main&head=mojisejr%3Astaging");
    ensure(!(await outstanding()).length);
    step = "ตรวจผลการรวมเข้า staging";
    const stage = await merge(pr, t.branch, "staging", head, base);
    step = "ตรวจ staging ก่อนเปิด PR เข้า main";
    await guard();
    ensure(
      (await ref("main")) === main &&
        (await ref("staging")) === stage &&
        !(await outstanding()).length,
    );
    const tag = "JT-" + String(job.id).padStart(5, "0");
    const release = await api("pulls", {
      title: "[" + tag + "] ตรวจและเผยแพร่จาก staging",
      base: "main",
      head: "staging",
      body: "Source #" + pr + "\n\nTested tree `" + tree + "`",
      maintainer_can_modify: false,
    });
    ensure(
      checkNumber(release.number) &&
        release.html_url === link(release.number) &&
        release.base.sha === main &&
        release.head.sha === stage,
    );
    latest = release.number;
    save("promotion-created", { id: job.id, pr: latest, stage, main });
    await progress("promote", latest);
    step = "ตรวจผลการรวมเข้า main";
    production = await merge(latest, "staging", "main", stage, main);
    step = "ตรวจผล Production";
    await progress("deploying", latest);
    await retry(async () => {
      const list = await api("deployments?environment=Production&per_page=1");
      const d = list[0];
      if (!d || d.sha !== production) return false;
      ensure(
        d.creator.login === "vercel[bot]" &&
          Number.isSafeInteger(d.id) &&
          d.environment === "Production",
      );
      const [status] = await api("deployments/" + d.id + "/statuses");
      if (
        !status ||
        ["pending", "queued", "in_progress"].includes(status.state)
      )
        return false;
      ensure(
        status.creator.login === "vercel[bot]" && status.state === "success",
      );
      return true;
    });
    ensure((await smoke(site[1])) && (await ref("main")) === production);
    save("production-verified", { id: job.id, production, pr: latest });
    return {
      state: "completed",
      summary: "ขึ้น Production และตรวจหน้าเว็บผ่านแล้ว · PR #" + latest,
      checkpoint: proof(),
    };
  } catch {
    save("promotion-hold", { id: job.id, pr: latest, step });
    return {
      state: "paused",
      summary: "รอตรวจสอบ · " + step + " · PR #" + latest,
      checkpoint: proof() + "\n" + step + " · ตรวจผลเดิมก่อน ห้ามสั่งซ้ำ",
    };
  }
}
