import { permitted, evidenceFor } from "./night.mjs";
import { promote } from "./promote.mjs";
import { classify } from "./eligibility.mjs";
import { repairEventLinks } from "./review-deps.mjs";
// Ticket text and model output are data, never shell commands or repository selectors.
import { createRequire } from "node:module";
import {
  renameSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  lstatSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, posix } from "node:path";
import { run, runChecks } from "./review-checks.mjs";

const targets = new Map([
  ["dashboard", ["jaothui-dashboard", "jaothui-dashboard", "staging"]],
  ["event", ["jaothui-event", "jaothui-event", "staging"]],
  ["web", ["jaothui-front", "jaothui-frontend", "staging"]],
  ["mobile", ["jaothui-mobile", "jaothui-mobile", "main"]],
]);
const massMessaging =
  /broadcast|บอร์ดแคช|บรอดแคสต์|บรอดคาสต์|ส่งข้อความ.{0,24}(?:ทุกคน|ทั้งหมด|ผู้ใช้|user)/i;
const sensitive =
  /\b(auth\w*|role|access control|login|token|session|cookie|password|wallet|billing|pricing|price|payment|transfer|permissions?|prod(?:uction)?|deploy\w*|migrat\w*|database|sql|supabase|prisma|schema|blockchain|mint|contract|api key|secrets?|webhook|infra|release|system.wide|all (?:apps|systems)|delete|rollback|sso|security|policy|dns|cors)\b|ลบข้อมูล|ทั้งระบบ|ทุกระบบ|ฐานข้อมูล|สิทธิ์|กำหนดสิทธิ|รหัสผ่าน|โอนเงิน|จ่ายเงิน|ชำระ|ค่าบริการ|เปลี่ยนราคา|ปรับราคา|ค่าใช้จ่าย|กระเป๋า|ธุรกรรม|กติกา|เงื่อนไขการสมัคร|ยืนยันตัวตน|แก้ทะเบียน|เปลี่ยนเจ้าของ|เปลี่ยนเลขไมโครชิป|ต้องตัดสินใจ|ขออนุมัติ|รออนุมัติ|รอเคาะ|ดีพลอย|ขึ้นโปรด/i;
const unsafePath =
  /(?:^|\/)(?:__\w+__|api|admin|server|scripts|workers?|auth|context|providers?|work-center|middleware|_app|_document|layout|_layout|index\.d)(?:[./]|$)|auth|wallet|billing|payment|cookie|session|login|secret|contract|signer|supabase|mint|blockchain|transaction|migration|permission|\.test\.|\.spec\.|\.d\.ts/i;
const paths =
  /^(?:(?:src\/)?(?:components|features|hooks|lib|utils|pages|app|photos)\/)(?:[A-Za-z0-9_\[\]().-]+\/)*[A-Za-z0-9_\[\]().-]+\.[tj]sx?$/;
const sourcePath = (p) =>
  typeof p === "string" &&
  p.length < 180 &&
  !p.includes("..") &&
  !p.includes("/.") &&
  paths.test(p) &&
  !unsafePath.test(p);
const pii =
  /https?:|www\.|[\w.+-]+@[\w.-]+|(?:[\d๐-๙][ .-]?){8}|(?:sk-|ghp_|eyJ)[A-Za-z0-9_/-]{10}|(?:password|token|apiKey|secret)\s*[:=]\s*['"][^'"]+/i;
export function destination(job, scope) {
  const target = targets.get(job.system);
  if (
    !target ||
    (!["owner", "team"].includes(job.source) &&
      !(job.source === "oracle" && permitted(scope, job))) ||
    job.approval ||
    job.recovering ||
    !Number.isSafeInteger(job.id) ||
    job.id <= 0 ||
    !job.title?.trim() ||
    !job.note?.trim() ||
    job.note.length > 1800 ||
    massMessaging.test(job.title + " " + job.note) ||
    sensitive.test(job.title + " " + job.note)
  )
    return null;
  const [repo, site, base] = target;
  return { repo, site, base, branch: "work-center/jt-" + job.id };
}

export function selectContext(job, files, expanded = false) {
  const desc = (job.title + " " + job.note).toLowerCase();
  const terms = new Set(
    [...new Intl.Segmenter("th", { granularity: "word" }).segment(desc)]
      .filter((t) => t.isWordLike && t.segment.length >= 3)
      .map((t) => t.segment),
  );
  for (const [test, tag] of [
    [/ควาย/, "buffalo"],
    [/โหลด|ช้า|ค้าง|ลื่น/, "load"],
    [/รายการ|โหลดข้อมูลควาย/, "list"],
    [/ค้นหา/, "search"],
    [/ใบรับรอง/, "cert"],
    [/รูป/, "photo"],
    [/สมัคร/, "registration"],
    [/ส่งออก/, "export"],
    [/รางวัล/, "reward"],
    [/แข่งขัน/, "competition"],
    [/หน้าแรก/, "home"],
    [/ข่าว|บทความ/, "news"],
    [/เวอร์ชัน|เวอร์ชั่น|อัปเด[ตท]แอป/, "version"],
  ])
    if (test.test(desc)) terms.add(tag);
  const ranked = [];
  for (const [path, src] of files) {
    if (!sourcePath(path) || src.length > 100000) continue;
    const lower = src.toLowerCase(),
      name = path.toLowerCase();
    let score = 0,
      anchor = 0,
      weight = 0;
    for (const term of terms) {
      const pos = lower.indexOf(term);
      if (name.includes(term)) score += 9;
      if (pos >= 0) {
        score += Math.min(term.length, 7);
        if (term.length > weight) {
          weight = term.length;
          anchor = pos;
        }
      }
    }
    if (!score) continue;
    let flowMatch = false;
    if (
      job.system === "mobile" &&
      !/ใบรับรอง|โปรไฟล์|สมัคร|ประวัติ|หน้าแรก/.test(desc) &&
      /โหลด|ช้า|ค้าง/.test(desc) &&
      /ควาย/.test(desc) &&
      /buffalo.*list/.test(name)
    ) {
      flowMatch = true;
      const flow = src.search(
        /(?:function BuffaloListScreen|function useBuffaloList|<FlatList|useQuery\s*\()/,
      );
      if (flow >= 0) anchor = flow;
    }
    ranked.push({ path, anchor, score, flow: flowMatch });
  }
  ranked.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  // Discard weak matches to generic words when a feature has a clear match.
  const focus = ranked.filter((item) => item.flow);
  const candidates = focus.length
    ? focus
    : ranked.filter(
        (item) => item.score >= ranked[0].score * (expanded ? 0.5 : 0.65),
      );
  // Follow only local imports present in the already approved public source map.
  const chosen = new Map();
  const add = (item) => {
    if (!chosen.has(item.path)) chosen.set(item.path, item);
  };
  for (const item of candidates.slice(0, 2)) add(item);
  for (const item of candidates.slice(0, expanded ? 4 : 2)) {
    let linked = 0;
    const deps = files
      .get(item.path)
      .matchAll(/\bfrom\s*["'](\.{1,2}\/[^"']+|@\/[^"']+|~\/[^"']+)["']/g);
    const links = [];
    for (const [, specifier] of deps) {
      const stem = specifier.startsWith(".")
        ? posix.join(posix.dirname(item.path), specifier)
        : "src/" + specifier.slice(2);
      const target = [".ts", ".tsx", ".js", ".jsx", "/index.ts", "/index.tsx"]
        .map((ext) => stem + ext)
        .find(
          (p) => sourcePath(p) && files.has(p) && files.get(p).length <= 100000,
        );
      if (!target || chosen.has(target)) continue;
      const itemRank = ranked.find((x) => x.path === target) ?? {
        path: target,
        anchor: 0,
        score: 0,
      };
      links.push({
        itemRank,
        relevance: itemRank.score + (/\/use[A-Z]/.test(target) ? 20 : 0),
      });
    }
    for (const { itemRank } of links.sort(
      (a, b) => b.relevance - a.relevance,
    )) {
      add(itemRank);
      if (++linked >= (expanded ? 3 : 1)) break;
    }
  }
  for (const item of candidates) add(item);
  let remaining = expanded ? 36000 : 12000;
  const result = [];
  for (const { path, anchor } of chosen.values()) {
    if (remaining < 300 || result.length >= (expanded ? 9 : 5)) break;
    const src = files.get(path);
    const cap = Math.min(
      remaining,
      expanded
        ? result.length < 2
          ? 10000
          : 4800
        : result.length < 2
          ? 4300
          : 2000,
    );
    const begin =
      src.lastIndexOf(
        "\n",
        Math.max(0, Math.min(src.length - cap, anchor - Math.floor(cap * 0.4))),
      ) + 1;
    const text = src
      .slice(begin)
      .split("\n")
      .map((line) => (pii.test(line) ? "[omitted]" : line))
      .join("\n")
      .slice(0, cap);
    if (!text.trim()) continue;
    result.push({ path, text });
    remaining -= text.length;
  }
  return result;
}

const risky =
  /https?:|\/\/|\\|@ts-|eslint-|[\u0000-\u0008\u202a-\u202e\u2066-\u2069]|\b(?:eval|require|import|export|Function|constructor|fetch|open|globalThis|window|document|location|process|credentials|storage|localStorage|postMessage|token|authorization|password|cookie|secret|dangerouslySetInnerHTML|innerHTML|href|src|srcDoc|action|onSubmit|formAction|script|iframe|webview|styleSheet|javascript|data:|url\s*\(|redirect|mutate|delete|useMutation)\b/i;
function surface(ts, path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length) throw Error("syntax");
  const protectedNodes = [];
  // UI-only toggles may be proposed in a reviewed PR. Never permit arbitrary callback code.
  const toggles = new Set();
  function collect(n) {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isArrayBindingPattern(n.name) &&
      n.initializer &&
      ts.isCallExpression(n.initializer) &&
      n.initializer.expression.getText(source) === "useState" &&
      n.initializer.arguments.length === 1 &&
      /^(true|false)$/.test(n.initializer.arguments[0].getText(source))
    ) {
      const setter = n.name.elements[1]?.getText(source);
      if (setter && /^set[A-Z]\w*(Open|Visible|Expanded)$/.test(setter))
        toggles.add(setter);
    }
    ts.forEachChild(n, collect);
  }
  collect(source);
  function visit(n) {
    if (
      ts.isJsxAttribute(n) &&
      /^(onClick|onPress|onRequestClose)$/.test(n.name.getText(source)) &&
      n.initializer
    ) {
      const match =
        /^\{\s*\(\s*\)\s*=>\s*(set[A-Z]\w*)\((?:true|false)\)\s*\}$/.exec(
          n.initializer.getText(source),
        );
      if (match && toggles.has(match[1])) return;
    }
    if (
      ts.isImportDeclaration(n) ||
      ts.isExportDeclaration(n) ||
      ts.isNewExpression(n) ||
      ts.isTaggedTemplateExpression(n) ||
      ts.isAwaitExpression(n) ||
      ts.isThrowStatement(n) ||
      ts.isDeleteExpression(n) ||
      (ts.isCallExpression(n) &&
        !/^(?:useState|useMemo|useCallback|useEffect|useRef|useReducer|useContext|useRouter|useId)$/.test(
          n.expression.getText(source),
        )) ||
      (ts.isJsxAttribute(n) &&
        /^(on[A-Z]|dangerously|href|src|action|formAction)/.test(
          n.name.getText(source),
        )) ||
      (ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
    )
      protectedNodes.push(n.getText(source));
    ts.forEachChild(n, visit);
  }
  visit(source);
  return JSON.stringify(protectedNodes);
}
export function changesFor(
  files,
  context,
  plan,
  ts = createRequire(import.meta.url)("typescript"),
) {
  if (
    plan.disposition !== "patch" ||
    !Array.isArray(plan.edits) ||
    plan.edits.length < 1 ||
    plan.edits.length > 8
  )
    throw Error("proposal");
  const changed = new Map();
  let chars = 0;
  for (const { path, before, after } of plan.edits) {
    const original = files.get(path);
    if (
      !sourcePath(path) ||
      !original ||
      typeof before !== "string" ||
      typeof after !== "string" ||
      !before.trim() ||
      before === after ||
      !context.some((f) => f.path === path && f.text.includes(before)) ||
      original.split(before).length !== 2 ||
      after.includes("[omitted]") ||
      pii.test(after) ||
      risky.test(after) ||
      risky.test(before) ||
      sensitive.test(after)
    )
      throw Error("out of scope");
    chars += before.length + after.length;
    const current = changed.get(path) ?? original;
    if (chars > 5000 || current.split(before).length !== 2)
      throw Error("ambiguous");
    changed.set(
      path,
      current.replace(before, () => after),
    );
  }
  if (changed.size > 3) throw Error("too broad");
  return Array.from(changed, ([path, content]) => {
    const original = files.get(path);
    if (
      content === original ||
      !content.trim() ||
      surface(ts, path, original) !== surface(ts, path, content)
    )
      throw Error("protected boundary");
    return { path, content };
  });
}
const owner = "mojisejr";
const label = (id) => "JT-" + String(id).padStart(5, "0");
const sha = (x) => {
  if (!/^[a-f0-9]{40}$/.test(x)) throw Error("unverified commit");
  return x;
};
const safeEnv = {
  PATH: "/usr/bin:/bin",
  LANG: "en_US.UTF-8",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
function github(target, signal) {
  const gh = "/opt/homebrew/bin/gh";
  return async (route, body, method = "POST") => {
    const args = [
      "api",
      "--hostname",
      "github.com",
      "repos/" + owner + "/" + target.repo + "/" + route,
    ];
    if (body) args.push("--method", method, "--input", "-");
    const raw = await run(gh, args, {
      cwd: "/",
      env: {
        PATH: safeEnv.PATH,
        HOME: process.env.HOME,
        GH_PROMPT_DISABLED: "1",
        GH_NO_UPDATE_NOTIFIER: "1",
      },
      input: body ? JSON.stringify(body) : "",
      signal,
      limit: 4000000,
    });
    return JSON.parse(raw);
  };
}
async function baseFor(api, t) {
  const branch = await api("branches/" + t.base);
  if (branch.name !== t.base) throw Error("wrong branch");
  return sha(branch.commit.sha);
}
async function exists(api, t) {
  const refs = await api("git/matching-refs/heads/" + t.branch);
  const prs = await api(
    "pulls?state=all&head=" + owner + "%3A" + encodeURIComponent(t.branch),
  );
  if (!Array.isArray(refs) || !Array.isArray(prs))
    throw Error("unknown history");
  return refs.some((r) => r.ref === "refs/heads/" + t.branch) || prs.length > 0;
}
// A ticket cannot supply a release tier. Bind privilege to this invocation's
// validated job, files and tests, and consume the authorization only once.
const grants = new WeakMap();
export async function authorizeRelease({
  job,
  scope,
  files,
  changes,
  ts,
  reporting,
  config,
  plan,
  base,
  checks,
  visible,
  save,
}) {
  if (
    config?.mode !== "green-blue-v1" ||
    !config.io ||
    !reporting?.watch ||
    !reporting?.progress ||
    !(reporting.timeLeft?.() >= 420000)
  )
    return;
  const tier = classify(job, files, changes, ts, scope);
  if (!tier) return;
  const approved =
    tier === "green" ||
    (await reporting.reviewBlue?.({
      base,
      edits: plan.edits,
      checks,
      context: visible,
    })) === true;
  save("release-policy", { id: job.id, tier, approved, base });
  if (!approved || reporting.timeLeft() < 420000) return;
  const promotion = { ...reporting, tier, io: config.io };
  grants.set(promotion, {
    job,
    scope,
    base,
    changes: JSON.stringify(changes),
    checks: JSON.stringify(checks),
  });
  return Object.freeze(promotion);
}
export async function submitReview({
  job,
  target: t,
  base,
  changes,
  checks,
  api,
  guard,
  save,
  promotion,
  scope,
}) {
  const expected = destination(job, scope);
  if (promotion) {
    const permit = grants.get(promotion);
    grants.delete(promotion);
    if (
      !permit ||
      permit.job !== job ||
      permit.scope !== scope ||
      permit.base !== base ||
      permit.changes !== JSON.stringify(changes) ||
      permit.checks !== JSON.stringify(checks)
    )
      throw Error("invalid promotion");
  }
  if (
    !expected ||
    (scope &&
      (!permitted(scope, job) ||
        changes.some((c) => !scope.paths.includes(c.path)))) ||
    Object.keys(expected).some((k) => t[k] !== expected[k]) ||
    !checks.length ||
    !changes.length
  )
    throw Error("invalid route");
  await guard();
  if ((await exists(api, t)) || (await baseFor(api, t)) !== base)
    throw Error("base changed or already published");
  const parent = await api("git/commits/" + sha(base));
  if (parent.sha !== base) throw Error("parent mismatch");
  const tree = await api("git/trees", {
    base_tree: sha(parent.tree.sha),
    tree: changes.map(({ path, content }) => ({
      path,
      mode: "100644",
      type: "blob",
      content,
    })),
  });
  const code = label(job.id);
  const commit = await api("git/commits", {
    message: "Review " + code + " (" + job.system + ")",
    tree: sha(tree.sha),
    parents: [base],
  });
  const head = sha(commit.sha);
  if (
    commit.tree.sha !== tree.sha ||
    commit.parents.length !== 1 ||
    commit.parents[0].sha !== base
  )
    throw Error("commit mismatch");
  await guard();
  if ((await baseFor(api, t)) !== base) throw Error("base moved");
  save("pr-intent", { id: job.id, repo: t.repo, branch: t.branch, base, head });
  const ref = await api("git/refs", {
    ref: "refs/heads/" + t.branch,
    sha: head,
  });
  if (ref.ref !== "refs/heads/" + t.branch || ref.object.sha !== head)
    throw Error("branch unknown");
  await guard();
  if ((await baseFor(api, t)) !== base) throw Error("base moved");
  const link = await api("pulls", {
    title:
      "[" +
      code +
      "] " +
      job.system +
      " · review " +
      changes
        .map((f) => f.path.split("/").pop())
        .join(", ")
        .slice(0, 130),
    body: [
      "งาน " +
        code +
        (promotion
          ? " · ตรวจเพื่อปล่อยอัตโนมัติ " + promotion.tier
          : " รอเจ้าของรีวิว"),
      ...(scope
        ? [
            "ตรวจพบระหว่างกะกลางคืน • " + scope.label,
            "ตรวจรายละเอียดและเหตุผลใน Dashboard",
          ]
        : []),
      "",
      ...changes.map((f) => "- `" + f.path + "`"),
      "",
      "ทดสอบผ่านในสำเนาแยก",
      ...checks.map((name) => "- `" + name + "`"),
      "",
      promotion
        ? "ระบบจะตรวจ PR และ Production เพิ่มก่อนยืนยันผล"
        : "ตรวจเทียบรายละเอียดใน Dashboard ก่อนรวมโค้ด",
    ].join("\n"),
    head: t.branch,
    base: t.base,
    maintainer_can_modify: false,
  });
  if (
    !Number.isSafeInteger(link.number) ||
    link.number <= 0 ||
    link.base.sha !== base ||
    link.head.sha !== head ||
    link.base.ref !== t.base ||
    link.html_url !==
      "https://github.com/" + owner + "/" + t.repo + "/pull/" + link.number
  )
    throw Error("PR unknown");
  save("pr-created", { id: job.id, head, url: link.html_url });
  if (promotion)
    return promote({
      job,
      t,
      base,
      head,
      tree: tree.sha,
      pr: link.number,
      api,
      guard,
      save,
      progress: promotion.progress,
      watch: promotion.watch,
      tier: promotion.tier,
      io: promotion.io,
      timeLeft: promotion.timeLeft,
    });
  return {
    state: "paused",
    summary: "รอรีวิว PR #" + link.number + " · ยังไม่ได้รวมโค้ด",
    checkpoint: link.html_url + "\n" + head + "\n" + checks.join("\n"),
  };
}

export async function prepare(
  root,
  job,
  signal,
  allowPromotion = false,
  scope,
) {
  const target = destination(job, scope);
  if (!target) return null;
  const site = join(root, target.site);
  if (!root.startsWith("/") || realpathSync(site) !== resolve(site))
    throw Error("invalid projects root");
  const api = github(target, signal);
  const base = await baseFor(api, target);
  if (await exists(api, target)) throw Error("prior publication");
  const dir = mkdtempSync("/private/tmp/jt-review-");
  const work = join(dir, "work");
  const clean = () => rmSync(dir, { recursive: true, force: true });
  const git = (cwd, ...args) =>
    run(
      "/usr/bin/git",
      ["-C", cwd, "-c", "core.hooksPath=/dev/null", ...args],
      { cwd: dir, env: safeEnv, signal, limit: 5000000 },
    );
  try {
    if (
      (await git(site, "remote", "get-url", "origin")).trim() !==
      "https://github.com/" + owner + "/" + target.repo + ".git"
    )
      throw Error("wrong checkout");
    await git(
      site,
      "clone",
      "--quiet",
      "--no-checkout",
      "--shared",
      site,
      work,
    );
    // Fetch only public code. No checkout outside this temporary clone is changed.
    try {
      await git(work, "cat-file", "-e", base + "^{commit}");
    } catch {
      await git(
        work,
        "fetch",
        "--no-tags",
        "--depth=1",
        "https://github.com/" + owner + "/" + target.repo + ".git",
        target.base,
      );
    }
    await git(work, "checkout", "--quiet", "--detach", base);
    if ((await git(work, "rev-parse", "HEAD")).trim() !== base)
      throw Error("checkout drift");
    const paths = (await git(work, "ls-files", "--stage", "-z"))
      .split("\0")
      .filter(Boolean);
    const files = new Map();
    for (const line of paths) {
      const [meta, path] = line.split("\t");
      if (
        !/^100(644|755) /.test(meta) ||
        !path ||
        path.startsWith(".github/workflows/") ||
        /[\n\r]/.test(path) ||
        /(^|\/)\.env($|\.(?!.*example$))|\.(key|p12|p8)$/i.test(path)
      )
        throw Error("unsafe checkout");
      if (!meta.startsWith("100644") || !sourcePath(path)) continue;
      const file = join(work, path);
      if (lstatSync(file).size <= 120000)
        files.set(path, readFileSync(file, "utf8"));
    }
    const fragments = scope
      ? evidenceFor(scope, files, (line) => pii.test(line))
      : selectContext(job, files);
    if (!fragments.length) {
      clean();
      return null;
    }
    let visible = fragments;
    return {
      fragments,
      expand() {
        if (scope) return [];
        const more = selectContext(job, files, true);
        visible = more;
        return more;
      },
      base,
      clean,
      async publish(plan, guard, save, reporting) {
        const ts = createRequire(join(root, "jaothui-dashboard/package.json"))(
          "typescript",
        );
        const changes = changesFor(files, visible, plan, ts);
        if (scope) {
          if (changes.some((c) => !scope.paths.includes(c.path)))
            throw Error("scope drift");
          const open = await api(
            "pulls?state=open&base=" + target.base + "&per_page=10",
          );
          if (!Array.isArray(open) || open.length >= 10)
            throw Error("review overlap unknown");
          for (const pr of open) {
            if (!Number.isSafeInteger(pr.number)) throw Error("invalid PR");
            const other = await api(
              "pulls/" + pr.number + "/files?per_page=100",
            );
            if (
              other.length >= 100 ||
              other.some((f) =>
                changes.some(
                  (c) =>
                    c.path === f.filename || c.path === f.previous_filename,
                ),
              )
            )
              throw Error("review overlap");
          }
        }
        // Private reports are never PR text. Reject verbatim copies of long report fields in the diff too.
        for (const { after } of plan.edits)
          for (const field of [job.note, job.title, job.checkpoint]) {
            if (field?.trim().length >= 32 && after.includes(field.trim()))
              throw Error("private field");
          }
        await guard();
        for (const f of changes) writeFileSync(join(work, f.path), f.content);
        await git(work, "diff", "--check");
        renameSync(join(work, ".git"), join(dir, "git"));
        // Dependencies are cloned on the same APFS volume. Never install or run lifecycle hooks.
        const modules = join(site, "node_modules");
        if (!lstatSync(modules).isDirectory())
          throw Error("dependencies missing");
        await run("/bin/cp", ["-cR", modules, join(work, "node_modules")], {
          cwd: dir,
          env: safeEnv,
          signal,
          timeout: 90000,
        });
        if (job.system === "event") await repairEventLinks(work, signal);
        const checks = await runChecks(dir, job.system, guard, signal);
        for (const f of changes) {
          const file = join(work, f.path);
          if (
            !lstatSync(file).isFile() ||
            readFileSync(file, "utf8") !== f.content
          )
            throw Error("changed during tests");
        }
        const promotion = await authorizeRelease({
          job,
          scope,
          files,
          changes,
          ts,
          reporting,
          config: allowPromotion,
          plan,
          base,
          checks,
          visible,
          save,
        });
        return submitReview({
          scope,
          promotion,
          job,
          target,
          base,
          changes,
          checks,
          api,
          guard,
          save,
        });
      },
    };
  } catch (e) {
    clean();
    throw e;
  }
}
