// Only known display labels and first-party destinations. No free text from jobs.
export const repos = {
  dashboard: "dashboard",
  mobile: "mobile",
  web: "front",
  event: "event",
};
const systems = {
  dashboard: "Dashboard",
  web: "Web",
  mobile: "Mobile",
  event: "Event",
  other: "อื่น ๆ",
};
const topics = {
  profile: "รูปและข้อมูลควาย",
  list: "การ์ดรายชื่อควาย",
  events: "รายการแข่งขัน",
  applications: "รายการใบสมัคร",
  carousel: "งานหน้าแรก",
  history: "ประวัติสมัคร",
  feedback: "สถานะการบันทึก",
  entryDetails: "รายละเอียดงานที่สมัคร",
  announcements: "ข่าวและประกาศ",
  news: "อ่านข่าวฉบับเต็ม",
  upgrade: "แจ้งอัปเดตแอป",
  performance: "ความเร็วในการโหลด",
  broadcast: "ประกาศในแอป",
  cert: "ใบรับรอง",
  chip: "ไมโครชิป",
  export: "ส่งออกข้อมูล",
  entry: "สมัครแข่งขัน",
  photo: "รูปภาพ",
  login: "เข้าสู่ระบบ",
  pedigree: "ข้อมูลพ่อแม่พันธุ์",
  notification: "การแจ้งเตือน",
  search: "ค้นหาควาย",
  registry: "ทะเบียนควาย",
  feature: "เพิ่มฟีเจอร์",
  bug: "แก้ปัญหาการใช้งาน",
  other: "งานทั่วไป",
};
const blue = 0x519cfc,
  green = 0x39be89,
  red = 0xeb5965,
  gold = 0xf0ae41,
  gray = 0x9199ab;
const actors = {
  team: "ทีมธุรกิจ",
  owner: "คุณนนท์",
  business: "Business Team",
  night: "Night Team",
  chat: "Oracle ในแชต",
};
const phases = {
  submitted: [
    "📥",
    "รับเรื่องแล้ว",
    blue,
    "เข้าคิวแล้ว",
    "รอทีมรับงาน ไม่ต้องส่งซ้ำ",
  ],
  claimed: [
    "🔵",
    "เริ่มตรวจแล้ว",
    blue,
    "กำลังหาสาเหตุจากโค้ด",
    "ทีมตรวจต่อเอง",
  ],
  testing: [
    "🧪",
    "กำลังทดสอบ",
    blue,
    "ทดลองแก้ในสำเนาแยก",
    "ทีมตรวจผลก่อนเปิด PR",
  ],
  preview: [
    "🔵",
    "เปิด PR แล้ว",
    blue,
    "ตรวจโค้ดก่อนรวมเข้า staging",
    "ทีมตรวจต่อเอง",
  ],
  promote: [
    "🔵",
    "ผ่าน staging แล้ว",
    blue,
    "เปิด PR เข้า main แล้ว",
    "ทีมตรวจอีกครั้งก่อนรวม",
  ],
  deploying: [
    "🔵",
    "กำลังตรวจระบบจริง",
    blue,
    "รวมเข้า main แล้ว ยังรอยืนยันผล",
    "ทีมตรวจรุ่นและหน้าเว็บต่อเอง",
  ],
  recovery: [
    "🔵",
    "กำลังตรวจงานเดิม",
    blue,
    "ผลรอบก่อนยังไม่ยืนยัน",
    "รอทีมตรวจ ห้ามสั่งซ้ำ",
  ],
  chat_start: ["🔵", "กำลังทำ", blue, "รับช่วงทำในแชตแล้ว", "รอผลในแชตเดิม"],
  decision: [
    "🟠",
    "รอคุณนนท์ตัดสินใจ",
    gold,
    "มีข้อเสนอให้ตรวจต่อ ยังไม่ได้แก้ระบบ",
    "เปิดใบงาน เลือกอนุมัติให้ตรวจต่อ ขอแก้ หรือปฏิเสธ",
  ],
  chat_decision: [
    "🟠",
    "รอคุณนนท์ตัดสินใจ",
    gold,
    "ทีมต้องการคำตอบก่อนทำต่อ",
    "ตอบในแชตเดิม",
  ],
  completed: [
    "✅",
    "ปิดงานแล้ว",
    green,
    "บันทึกผลแล้ว สถานะนี้ไม่ได้ยืนยันการเผยแพร่",
    "ไม่ต้องดำเนินการเพิ่ม",
  ],
  failed: [
    "🔴",
    "ทำไม่สำเร็จ",
    red,
    "ยังไม่มีสาเหตุที่ยืนยันได้",
    "คุณนนท์เปิดใบงานตรวจจุดที่ติดก่อนเริ่มใหม่",
  ],
  paused: [
    "⏸️",
    "พักงาน",
    gold,
    "ยังยืนยันผลไม่ได้",
    "คุณนนท์ตรวจบันทึกในใบงานก่อนสั่งต่อ",
  ],
  approve: [
    "🟢",
    "อนุมัติแล้ว",
    green,
    "อนุมัติให้ตรวจตามข้อเสนอ",
    "รอทีมรับช่วงตรวจ",
  ],
  reject: ["⚪", "ปฏิเสธแล้ว", gray, "ปิดข้อเสนอแล้ว", "ไม่ต้องทำอะไรเพิ่ม"],
  revise: [
    "🔵",
    "ขอแก้เพิ่มเติม",
    blue,
    "ส่งกลับเข้าคิวแล้ว",
    "รอทีมปรับข้อเสนอ",
  ],
  cancel: ["⚪", "ยกเลิกแล้ว", gray, "หยุดงานในคิวแล้ว", "ไม่ต้องทำอะไรเพิ่ม"],
  resume: ["🔵", "กลับเข้าคิวแล้ว", blue, "พร้อมตรวจงานเดิม", "รอทีมรับงาน"],
  prioritize: [
    "🟠",
    "เลื่อนคิวขึ้นแล้ว",
    gold,
    "รับก่อนงานทั่วไปเมื่อคิวว่าง",
    "รอทีมรับงาน",
  ],
  pause: [
    "⏸️",
    "พักตามคำสั่ง",
    gray,
    "งานยังไม่เดินต่อ",
    "คุณนนท์เลือกทำต่อในใบงานเมื่อพร้อม",
  ],
  restored: [
    "↩️",
    "ย้อนรุ่นแล้ว",
    gold,
    "รุ่นใหม่ไม่ผ่าน รุ่นเดิมกลับมาและตรวจผ่านแล้ว",
    "คุณนนท์ตรวจ main ก่อนปลดพักการปล่อย",
  ],
  uncertain: [
    "🔴",
    "ยังยืนยันการย้อนรุ่นไม่ได้",
    red,
    "ระบบหยุดปล่อยเพื่อกันสั่งซ้ำ",
    "คุณนนท์ตรวจรุ่นบน Vercel ทันที ห้ามสั่งซ้ำ",
  ],
  review: [
    "🟠",
    "รอคุณนนท์รีวิว",
    gold,
    "โค้ดยังไม่รวม ต้องให้เจ้าของตรวจ",
    "เปิด PR ดูโค้ด แล้วเลือก merge หรือขอแก้",
  ],
  clear: [
    "✅",
    "ตรวจเสร็จแล้ว",
    green,
    "ไม่พบปัญหาในส่วนที่ตรวจ จึงไม่ได้แก้โค้ด",
    "คุณนนท์ไม่ต้องทำอะไร",
  ],
  green: [
    "✅",
    "ขึ้นระบบจริงแล้ว",
    green,
    "Green · ตรวจหน้าเว็บหลังปล่อยผ่านแล้ว",
    "คุณนนท์ไม่ต้องทำอะไร",
  ],
  blue: [
    "✅",
    "ขึ้นระบบจริงแล้ว",
    green,
    "Blue · ตรวจโค้ดอีกรอบและตรวจหน้าเว็บหลังปล่อยผ่านแล้ว",
    "คุณนนท์ไม่ต้องทำอะไร",
  ],
};
const stops = {
  tests: ["ทดสอบไม่ผ่าน ยังไม่ได้เปิด PR", "ตรวจผลทดสอบก่อนแก้ต่อ"],
  meter: ["อ่านโควตาไม่ได้", "ตรวจโควตาก่อนเปิดงานต่อ"],
  reserve: ["หยุดเพื่อเก็บโควตาไว้ 50%", "รอโควตากลับมาก่อนทำต่อ"],
  window: ["เวลา งบ หรือสิทธิ์ไม่พอให้ทำต่อ", "ตรวจคิวและโควตาก่อนเริ่มใหม่"],
  prUnknown: ["ยังยืนยันการเปิด PR ไม่ได้", "ตรวจ GitHub ก่อน ห้ามเปิดซ้ำ"],
  previous: ["ต้องยืนยันผลจากรอบก่อน", "ตรวจประวัติงานก่อน ห้ามสั่งซ้ำ"],
  changed: ["โค้ดหรือสิทธิ์เปลี่ยนระหว่างทำ", "ตรวจรุ่นและสิทธิ์ล่าสุด"],
  handoff: [
    "ตรวจตามข้อเสนอแล้ว ยังไม่ได้ลงมือแก้",
    "เปิดผลตรวจเพื่อรับช่วงแก้",
  ],
  scope: [
    "ยังยืนยันขอบเขตหรือความพร้อมของโค้ดไม่ได้",
    "ตรวจขอบเขตและสิทธิ์ในใบงาน",
  ],
  incomplete: ["ตรวจได้ไม่ครบ ยังสรุปสาเหตุไม่ได้", "เปิดใบงานดูสิ่งที่ยังขาด"],
  preMerge: ["ติดที่การตรวจ PR เข้า staging", "ตรวจผลเช็กใน PR"],
  baseline: [
    "ยังยืนยันรุ่นเดิมบนระบบจริงไม่ได้",
    "ตรวจรุ่นที่ออนไลน์ก่อนรวมโค้ด",
  ],
  stageMerge: ["ยังยืนยันการรวมเข้า staging ไม่ได้", "ตรวจ PR ก่อน ห้ามรวมซ้ำ"],
  stageCheck: ["อยู่ระหว่าง staging กับ main", "ตรวจสองสาขาก่อนเปิด PR ซ้ำ"],
  mainMerge: [
    "ยังยืนยันการรวมเข้า main ไม่ได้",
    "ตรวจ PR และ main ก่อน ห้ามรวมซ้ำ",
  ],
  deployCheck: [
    "รวม main แล้ว แต่ยังยืนยันการปล่อยไม่ได้",
    "ตรวจรุ่นบน Vercel ก่อนปล่อยซ้ำ",
  ],
  siteCheck: [
    "ยังยืนยันรุ่นหรือหน้าเว็บหลังปล่อยไม่ได้",
    "ตรวจ Vercel และหน้าเว็บก่อนปล่อยซ้ำ",
  ],
};
const board = "https://dboard.jaothui.com/dashboard/jobs";
const code = (id) => "JT-" + String(id).padStart(5, "0");
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const known = (map, key) => typeof key === "string" && Object.hasOwn(map, key);
const linkFor = ({ system, pr }) =>
  known(repos, system) && positive(pr) && pr <= 999999999
    ? "https://github.com/mojisejr/jaothui-" + repos[system] + "/pull/" + pr
    : null;
const card = (content, color, title, description, footer, url) => ({
  content,
  embeds: [{ color, title, description, footer: { text: footer }, url }],
  allowed_mentions: { parse: [] },
});
function describe(item) {
  const { kind, reason, rollback, actor } = item;
  const who = known(actors, actor) ? actors[actor] : "JAOTHUI";
  let phase = kind;
  if (kind === "paused") {
    if (["restored", "uncertain"].includes(rollback)) phase = rollback;
    else if (["restored", "uncertain"].includes(reason)) phase = reason;
    else if (known(stops, reason))
      return [
        who,
        "⏸️",
        "พักงาน",
        gold,
        stops[reason][0],
        "คุณนนท์" + stops[reason][1],
      ];
    else if (
      (item.review === true ||
        reason === "review" ||
        (!reason && item.review == null)) &&
      linkFor(item)
    )
      phase = "review";
  }
  if (kind === "completed" && reason === "clear") phase = "clear";
  if (
    kind === "completed" &&
    ["green", "blue"].includes(reason) &&
    item.system !== "mobile" &&
    linkFor(item)
  )
    phase = reason;
  const labels = known(phases, phase)
    ? phases[phase]
    : [
        "🔵",
        "อัปเดตสถานะ",
        blue,
        "ยังไม่มีรายละเอียดที่ยืนยันได้",
        "ตรวจสถานะล่าสุดในใบงาน",
      ];
  return [who, ...labels];
}
export function jobCard(item) {
  const { job, urgent, system, topic, pr, historical } = item;
  if (!positive(job) || !known(systems, system))
    throw Error("invalid envelope");
  const [who, icon, status, color, why, next] = describe(item);
  const priority =
    urgent && !["completed", "reject", "cancel"].includes(item.kind);
  const name = known(topics, topic) ? topics[topic] : topics.other;
  const url = board + "#" + code(job),
    link = linkFor(item);
  const links =
    (link
      ? "[เปิด PR #" +
        pr +
        "](" +
        link +
        ") · [ดูโค้ดที่แก้](" +
        link +
        "/files)"
      : "ยังไม่มี PR") +
    " · [ดูใบงาน](" +
    url +
    ")";
  const payload = card(
    icon + " **" + (priority ? "ด่วน · " : "") + who + " · " + status + "**",
    color,
    code(job) + " · " + systems[system] + " · " + name,
    [
      historical ? "ประวัติของงานนี้" : why,
      historical ? null : "**ต่อไป** " + next,
      links,
    ]
      .filter(Boolean)
      .join("\n"),
    code(job) + "   •   JAOTHUI",
    link ?? url,
  );
  if (
    typeof item.occurredAt === "string" &&
    Number.isFinite(Date.parse(item.occurredAt))
  ) {
    payload.embeds[0].timestamp = new Date(item.occurredAt).toISOString();
    payload.embeds[0].footer.text = "JAOTHUI · อัปเดต";
  }
  return payload;
}

export function shiftCard({
  day,
  main,
  errors,
  audits,
  decisions = 0,
  reserved = false,
  blocked = false,
  prs = [],
  probes = 0,
  issues = 0,
  results = [],
  checks = [],
  holds = [],
  date,
}) {
  const home = "https://dboard.jaothui.com/dashboard#night-report";
  if (
    !positive(day) ||
    ![errors, probes, issues, decisions, audits ?? 0].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    issues > probes
  )
    throw Error("invalid report");
  const footer =
    "JAOTHUI · กะที่ " +
    day +
    (typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date)
      ? " · " + date
      : "");
  if (audits == null) {
    return card(
      errors
        ? "🟠 **Night Team · ตรวจไม่สำเร็จ " + errors + " ครั้ง**"
        : "🌙 **Night Team · จบกะ**",
      errors ? gold : green,
      positive(main) ? "งานหลักของคืนนี้" : "คืนนี้ไม่มีงานหลัก",
      (positive(main)
        ? "[" + code(main) + "](" + board + "#" + code(main) + ") · "
        : "") +
        "[ดูรายงาน](" +
        home +
        ")",
      footer,
      home,
    );
  }
  const rows = results.filter(
    (x) => x && positive(x.job) && known(systems, x.system),
  );
  const needs = (x) =>
    ["paused", "failed", "decision", "chat_decision"].includes(x.kind);
  const attention =
    holds.length ||
    blocked ||
    errors ||
    issues ||
    decisions ||
    rows.some(needs);
  const alert = attention || reserved || !probes || !audits;
  const action = holds.length
    ? "ตรวจรุ่นบน Vercel และ main ก่อนปล่อยต่อ"
    : blocked
      ? "ตรวจรายการที่ยังยืนยันผลไม่ได้ก่อนสั่งซ้ำ"
      : issues
        ? "ตรวจจุดที่ไม่ผ่านในรายงาน"
        : decisions || rows.some(needs)
          ? "เปิดใบงานหรือ PR ที่รอตรวจด้านล่าง"
          : errors
            ? "ตรวจสาเหตุในรายงาน"
            : reserved
              ? "รอโควตากลับมา ระบบหยุดเพื่อสำรอง 50%"
              : !probes || !audits
                ? "ตรวจว่ากะนี้ขาดผลส่วนไหน"
                : "ไม่ต้องดำเนินการเพิ่ม";
  const lines = ["**ต่อไป** " + action];
  if (blocked) lines.push("มีงานหยุดรอตรวจสอบ");
  if (reserved) lines.push("พัก AI เพื่อสำรองโควตา 50%");
  for (const h of holds
    .filter((h) => h && positive(h.job) && linkFor(h))
    .slice(0, 4))
    lines.push(
      "พักการปล่อย " +
        systems[h.system] +
        " · [" +
        code(h.job) +
        " PR #" +
        h.pr +
        "](" +
        linkFor(h) +
        ")",
    );
  if (decisions) lines.push("รอตัดสินใจ " + decisions + " งาน");
  if (errors) lines.push("ตรวจไม่สำเร็จ " + errors + " ครั้ง");
  const failed = [
    "หน้าเว็บ",
    "หน้า Dashboard",
    "หน้างาน",
    "ข่าวในแอป",
    "เวอร์ชันสโตร์",
  ].filter((name) =>
    checks.some(
      (v) => typeof v === "string" && v.startsWith(name + " · ตรวจไม่ผ่าน"),
    ),
  );
  if (failed.length) lines.push("ตรวจไม่ผ่าน · " + failed.join(" / "));
  const seen = new Set();
  const ordered = rows.sort((a, b) => Number(needs(b)) - Number(needs(a)));
  for (const r of ordered.slice(0, 8)) {
    const [who, icon, status, , why] = describe(r);
    const url = linkFor(r);
    const id = code(r.job);
    const label = known(topics, r.topic) ? " · " + topics[r.topic] : "";
    lines.push(
      icon +
        " [" +
        id +
        "](" +
        board +
        "#" +
        id +
        ") " +
        who +
        " · " +
        systems[r.system] +
        label +
        " · " +
        (known(stops, r.reason) ? why : status) +
        (url ? " · [PR #" + r.pr + "](" + url + "/files)" : ""),
    );
    if (url) seen.add(url);
  }
  if (rows.length > 8) lines.push("อีก " + (rows.length - 8) + " งานในรายงาน");
  for (const x of prs.filter((x) => x && linkFor(x)).slice(0, 10)) {
    const url = linkFor(x);
    if (!seen.has(url) && lines.join("\n").length < 3650)
      lines.push(
        "[" + systems[x.system] + " #" + x.pr + "](" + url + "/files)",
      );
    seen.add(url);
  }
  lines.push("[เปิดรายงานบน Dashboard](" + home + ")");
  return card(
    alert
      ? "🟠 **Night Team · มีจุดต้องดูต่อ**"
      : "🌙 **Night Team · จบกะแล้ว**",
    alert ? gold : green,
    "ตรวจโค้ด " +
      audits +
      " รอบ · " +
      (probes
        ? "เว็บและ API ผ่าน " + (probes - issues) + "/" + probes + " จุด"
        : "ยังไม่ได้ตรวจเว็บและ API"),
    lines.join("\n"),
    footer,
    home,
  );
}
