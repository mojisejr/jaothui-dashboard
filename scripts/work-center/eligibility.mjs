import { permitted } from "./night.mjs";

// Only whole, equivalent labels may be reworded. A length limit or a blacklist
// alone cannot distinguish editorial copy from a false success or payment notice.
const editorial = [
  ["ข่าว", "ข่าวสาร"],
  ["ข่าวล่าสุด", "ข่าวสารล่าสุด"],
  ["รายละเอียด", "รายละเอียดเพิ่มเติม"],
  ["รูปภาพ", "ภาพถ่าย"],
  ["รายชื่อควาย", "รายการควาย"],
  ["รายการแข่งขัน", "รายการประกวด"],
];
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
const fallback = [
  ["ไม่มีข้อมูล", "ยังไม่มีข้อมูล", "ไม่มีข้อมูลในขณะนี้"],
  ["ไม่พบข้อมูล", "ไม่พบข้อมูลที่ค้นหา"],
  ["ไม่มีรายการ", "ยังไม่มีรายการ"],
  ["ไม่มีภาพ", "ยังไม่มีภาพ", "ไม่มีรูปภาพ"],
  ["โหลดภาพไม่ได้", "โหลดภาพไม่สำเร็จ"],
  ["โหลดข้อมูลไม่ได้", "โหลดข้อมูลไม่สำเร็จ"],
];
const descriptions = [
  ["รูปควาย", "ภาพควาย", "รูปภาพควาย"],
  ["รูปงานประกวด", "ภาพงานประกวด"],
  ["รูปข่าว", "ภาพประกอบข่าว"],
];
const within = (groups, a, b) =>
  groups.some((group) => group.includes(a) && group.includes(b));
const sensitive =
  /รหัส|โอน|สิทธิ|ชำระ|เครดิต|ราคา|ยืนยัน|อนุมัติ|บัญชี|กระเป๋า|ส่วนตัว|รางวัล|เบอร์โทร|อีเมล|ธุรกรรม|password|secret|token|payment|wallet|account|credit|credential|private|address|phone|email|apiKey|cardNumber|balance|price|passport|identity|billing|consent|refund|login|\bPIN\b|(?:[0-9๐-๙][ .-]?){8}|@/i;
function copy(a, b, status) {
  if (
    a.length > 180 ||
    b.length > 180 ||
    !a.trim() ||
    b !== a.replace(a.trim(), () => b.trim())
  )
    return null;
  a = a.trim();
  b = b.trim();
  if (a === b) return null;
  const loading =
    /^กำลังโหลด(ข้อมูล|รายการ|ภาพ|งานประกวด|ใบสมัคร)?(?:\.\.\.|…)?$/u;
  const first = loading.exec(a),
    next = loading.exec(b);
  if (first && next && (first[1] ?? "ข้อมูล") === (next[1] ?? "ข้อมูล"))
    return "blue";
  if (within(fallback, a, b)) return "blue";
  if (status || !/^[ ก-๎A-Za-z]+$/u.test(a) || sensitive.test(a)) return null;
  return within(editorial, a, b) ||
    spelling.some(([from, to]) => a.includes(from) && a.replace(from, to) === b)
    ? "green"
    : null;
}

// Keep the breakpoint, spacing axis, and every unrelated utility unchanged.
function style(a, b, system) {
  const simple = /^[a-zA-Z0-9:-]+(?: [a-zA-Z0-9:-]+)*$/;
  if (
    !a ||
    !b ||
    a.length > 300 ||
    b.length > 300 ||
    !simple.test(a) ||
    !simple.test(b)
  )
    return null;
  const old = a.split(" "),
    next = b.split(" ");
  const i = next.findIndex((token, index) => token !== old[index]);
  if (i < 0 || new Set(next).size !== next.length) return null;
  const sameTail = (skip) =>
    old.slice(i + skip).join(" ") === next.slice(i + 1).join(" ");
  if (
    next.length === old.length + 1 &&
    sameTail(0) &&
    /^(break-words|min-w-0)$/.test(next[i]) &&
    !/truncate|line-clamp|whitespace-nowrap|break-|min-w-|overflow-hidden/.test(
      a,
    )
  )
    return "blue";
  if (next.length !== old.length || !sameTail(1)) return null;
  const from = old[i],
    to = next[i];
  if (
    (from === "whitespace-nowrap" && to === "whitespace-normal") ||
    (from === "break-normal" && to === "break-words") ||
    (from === "truncate" && to === "break-words")
  )
    return "blue";
  if (
    system === "dashboard" &&
    from === "text-text-muted" &&
    to === "text-text-main"
  )
    return "green";
  const spacing =
    /^((?:(?:sm|md|lg|xl):)?(?:[mp][tblrxy]?|gap(?:-[xy])?)-)([1-6])$/;
  const x = spacing.exec(from),
    y = spacing.exec(to);
  return x && y && x[1] === y[1] && Math.abs(+x[2] - +y[2]) === 1
    ? "green"
    : null;
}

const leaf = /^(p|span|h[1-6]|small|li|div|figcaption|td|th)$/;
const container =
  /^(section|main|header|footer|article|aside|figure|ul|ol|table|thead|tbody|tr)$/;
const unsafePath =
  /__|auth|admin|server|api|work-center|wallet|pay|policy|checkout|permission|legal|consent|register|registration|login|security|transaction|billing|settings|mint|contract|identity|role|secret|token|layout|_app|_document|middleware|account|price|pricing|session|cookie|signer|supabase|blockchain|migration|password|transfer|payment|refund|privacy|terms|form|order/i;

// Locate the single JSX leaf spanning the first differing byte in each parse.
// Walk through conditional rendering as well as explicit JSX parents.
function locate(source, offset, ts) {
  function visit(n) {
    if (offset < n.pos || offset > n.end) return;
    if (ts.isJsxText(n) && ts.isJsxElement(n.parent))
      return { kind: "text", start: n.pos, end: n.end, element: n.parent };
    if (
      ts.isJsxAttribute(n) &&
      n.initializer &&
      ts.isStringLiteral(n.initializer)
    ) {
      const kind = n.name.getText(source);
      if (kind === "className" || kind === "alt")
        return {
          kind,
          start: n.initializer.getStart(source) + 1,
          end: n.initializer.end - 1,
          element: n.parent.parent,
        };
    }
    return ts.forEachChild(n, visit);
  }
  const slot = visit(source);
  if (!slot || offset < slot.start || offset > slot.end) return null;
  let status = false;
  for (let n = slot.element; n; n = n.parent) {
    if (ts.isJsxAttribute(n) || ts.isCallExpression(n) || ts.isNewExpression(n))
      return null;
    if (
      !ts.isJsxElement(n) &&
      !ts.isJsxSelfClosingElement(n) &&
      !ts.isJsxOpeningElement(n)
    )
      continue;
    const open = ts.isJsxElement(n) ? n.openingElement : n;
    const tag = open.tagName.getText(source);
    const image =
      n === slot.element &&
      (slot.kind === "alt" ||
        (slot.kind === "className" &&
          tag === "img" &&
          ts.isJsxSelfClosingElement(n)));
    if (image && slot.kind === "className") slot.kind = "photo";
    if (
      image
        ? tag !== "img"
        : !leaf.test(tag) && (n === slot.element || !container.test(tag))
    )
      return null;
    const seen = new Set();
    for (const attr of open.attributes.properties) {
      if (!ts.isJsxAttribute(attr)) return null;
      const key = attr.name.getText(source);
      if (
        key === "className" &&
        (!attr.initializer ||
          !ts.isStringLiteral(attr.initializer) ||
          /(?:^|[ :])(?:hidden|sr-only|invisible|opacity-0|pointer-events-none|text-transparent)(?:$| )/.test(
            attr.initializer.text,
          ))
      )
        return null;
      if (seen.has(key)) return null;
      seen.add(key);
      if (
        key === "role" &&
        attr.initializer &&
        ts.isStringLiteral(attr.initializer) &&
        attr.initializer.text === "status"
      )
        status = true;
      else if (
        !["className", "key"].includes(key) &&
        !(image && ["src", "alt", "width", "height", "loading"].includes(key))
      )
        return null;
    }
  }
  if (slot.kind === "className") {
    const parent = slot.element.parent;
    if (
      !ts.isJsxElement(parent) ||
      !parent.children.length ||
      sensitive.test(parent.getText(source)) ||
      /\b(?:children|slot|actions|controls|buttons|input|link|button|form)\b/i.test(
        parent.getText(source),
      ) ||
      parent.children.some(
        (child) =>
          !ts.isJsxText(child) &&
          !(
            ts.isJsxExpression(child) &&
            child.expression &&
            (ts.isIdentifier(child.expression) ||
              ts.isPropertyAccessExpression(child.expression))
          ),
      )
    )
      return null;
  }
  return { ...slot, status };
}

export function classify(job, files, changes, ts, scope) {
  if (
    !["dashboard", "web", "event"].includes(job?.system) ||
    job.approval ||
    job.recovering ||
    !Array.isArray(changes) ||
    changes.length !== 1
  )
    return null;
  const { path, content } = changes[0] ?? {};
  if (
    job.source === "oracle"
      ? !permitted(scope, job) || !scope.paths.includes(path)
      : scope || !["team", "owner"].includes(job.source)
  )
    return null;
  if (
    typeof path !== "string" ||
    path.length >= 180 ||
    !/^(?:src\/)?(?:components|features|pages)\/(?:[\w-]+\/)*[\w-]+\.tsx$/.test(
      path,
    ) ||
    unsafePath.test(path)
  )
    return null;
  const before = files?.get(path);
  if (
    typeof before !== "string" ||
    !before ||
    typeof content !== "string" ||
    before === content ||
    Math.max(before.length, content.length) > 120000
  )
    return null;
  let offset = 0;
  while (before[offset] === content[offset]) offset++;
  const parse = (text) => {
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    return source.parseDiagnostics.length ? null : locate(source, offset, ts);
  };
  const a = parse(before),
    b = parse(content);
  if (
    !a ||
    !b ||
    a.kind !== b.kind ||
    a.start !== b.start ||
    before.slice(a.end) !== content.slice(b.end)
  )
    return null;
  const old = before.slice(a.start, a.end),
    next = content.slice(b.start, b.end);
  if (a.kind === "photo") {
    return old.length <= 240 &&
      /^[a-z0-9:-]+(?: [a-z0-9:-]+)*$/.test(old) &&
      old.split(" ").includes("object-cover") &&
      old.split(" ").filter((x) => x.includes("object-")).length === 1 &&
      old.replace(/\bobject-cover\b/, "object-contain") === next
      ? "blue"
      : null;
  }
  if (a.kind === "text") return copy(old, next, a.status);
  if (a.kind === "alt") return within(descriptions, old, next) ? "blue" : null;
  return style(old, next, job.system);
}
