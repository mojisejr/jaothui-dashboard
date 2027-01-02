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
const phases = {
  submitted: ["📥", "รับงานแล้ว", blue, "รอทีมเริ่มงาน"],
  claimed: ["🔵", "กำลังตรวจโค้ด", blue, "เริ่มตรวจแล้ว"],
  testing: ["🧪", "กำลังทดสอบโค้ด", blue, "รอผลทดสอบ"],
  preview: ["🔵", "ตรวจ PR ก่อนรวมโค้ด", blue, "รอผลตรวจ"],
  promote: ["🔵", "ผ่าน staging แล้ว", blue, "ตรวจ PR เข้า main"],
  deploying: ["🔵", "กำลังตรวจ Production", blue, "รอยืนยันผลจริง"],
  recovery: ["🔵", "กำลังตรวจงานเดิม", blue, "รอผลตรวจ"],
  chat_start: ["🔵", "กำลังทำใน Chat", blue, "รอทีมอัปเดตผล"],
  decision: ["🟠", "รอคุณนนท์ตัดสินใจ", gold, "ดูข้อเสนอ"],
  chat_decision: ["🟠", "รอคุณนนท์ตัดสินใจ", gold, "ตอบใน Chat เดิม"],
  completed: ["✅", "เสร็จแล้ว", green, "ดูผลงาน"],
  failed: ["🔴", "ทำไม่สำเร็จ", red, "ตรวจสาเหตุ"],
  paused: ["⏸️", "งานหยุดชั่วคราว", gold, "ตรวจจุดที่ติด"],
  approve: ["🟢", "อนุมัติแล้ว", green, "รอทีมดำเนินการ"],
  reject: ["⚪", "ไม่อนุมัติ", gray, "ปิดข้อเสนอแล้ว"],
  revise: ["🔵", "ขอแก้เพิ่มเติม", blue, "รอทีมแก้ไข"],
  cancel: ["⚪", "ยกเลิกแล้ว", gray, "ดูประวัติ"],
  resume: ["🔵", "กลับเข้าคิวแล้ว", blue, "รอทีมทำต่อ"],
  prioritize: ["🟠", "เลื่อนคิวขึ้นแล้ว", gold, "รอทีมเริ่มงาน"],
  pause: ["⏸️", "พักงานแล้ว", gray, "ดูงานที่พักไว้"],
  restored: ["↩️", "ย้อนรุ่นและตรวจผ่านแล้ว", gold, "ตรวจ main ก่อนปล่อยต่อ"],
  uncertain: [
    "🔴",
    "ยังยืนยันการย้อนรุ่นไม่ได้",
    red,
    "ตรวจ Vercel ก่อน ห้ามสั่งซ้ำ",
  ],
  review: ["🟠", "รอคุณนนท์รีวิว", gold, "เปิด PR"],
};
const board = "https://dboard.jaothui.com/dashboard/jobs";
const code = (id) => "JT-" + String(id).padStart(5, "0");
function card(content, color, title, description, footer) {
  return {
    content,
    embeds: [{ color, title, description, footer: { text: footer } }],
    allowed_mentions: { parse: [] },
  };
}
export function jobCard({
  job,
  kind,
  system,
  pr,
  urgent,
  topic,
  review: needsReview = true,
  rollback,
  historical = false,
}) {
  if (!Number.isSafeInteger(job) || job < 1 || !Object.hasOwn(systems, system))
    throw Error("invalid envelope");
  const linked =
    Number.isSafeInteger(pr) &&
    pr > 0 &&
    pr <= 999999999 &&
    Object.hasOwn(repos, system);
  const review = kind === "paused" && !rollback && needsReview && linked;
  const recovery =
    kind === "paused" && ["restored", "uncertain"].includes(rollback);
  const phase = recovery ? rollback : review ? "review" : kind;
  const [icon, label, color, next] = Object.hasOwn(phases, phase)
    ? phases[phase]
    : ["🔵", "อัปเดตสถานะ", blue, "ดูรายละเอียด"];
  const priority = urgent && !["completed", "reject", "cancel"].includes(phase);
  const name = Object.hasOwn(topics, topic) ? topics[topic] : topics.other;
  const url = board + "#" + code(job);
  const link = linked
    ? "https://github.com/mojisejr/jaothui-" + repos[system] + "/pull/" + pr
    : null;
  const action =
    (link
      ? "[เปิด PR #" +
        pr +
        "](" +
        link +
        ") · [ดูโค้ดที่แก้](" +
        link +
        "/files)"
      : "ยังไม่มี PR") +
    " · [ดูงาน](" +
    url +
    ")" +
    (historical ? "" : "\n" + (review ? "ตรวจโค้ดก่อนรวม" : next));
  const result = card(
    icon + " **" + (priority ? "ด่วน · " : "") + label + "**",
    color,
    systems[system] + "  ·  " + name,
    action,
    code(job) + "   •   JAOTHUI",
  );
  result.embeds[0].url = link ?? url;
  return result;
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
}) {
  const home = "https://dboard.jaothui.com/dashboard#night-report";
  if (
    [audits, probes, issues, decisions].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    Array.isArray(prs)
  ) {
    const links = prs
      .filter(
        (x) =>
          Object.hasOwn(repos, x.system) &&
          Number.isSafeInteger(x.pr) &&
          x.pr > 0,
      )
      .map(
        (x) =>
          "[" +
          systems[x.system] +
          " #" +
          x.pr +
          "](https://github.com/mojisejr/jaothui-" +
          repos[x.system] +
          "/pull/" +
          x.pr +
          "/files)",
      );
    const alert =
      errors || issues || decisions || reserved || blocked || !probes;
    return card(
      alert ? "🟠 **จบกะ · มีจุดต้องตรวจต่อ**" : "🌙 **สรุปกะกลางคืน**",
      alert ? gold : green,
      "ตรวจโค้ด " + audits + " รอบ · เปิด PR " + links.length + " รายการ",
      [
        ...(reserved ? ["หยุด AI เพื่อสำรองโควตารายสัปดาห์ 50%"] : []),
        ...(blocked ? ["มีงานหยุดรอตรวจสอบ"] : []),
        ...(decisions ? ["รอตัดสินใจ " + decisions + " งาน"] : []),
        (probes
          ? "เว็บและ API ผ่าน " + (probes - issues) + "/" + probes + " จุด"
          : "ยังไม่ได้ตรวจเว็บและ API") +
          " · ข้อผิดพลาด " +
          errors +
          " ครั้ง",
        ...links.slice(0, 10),
        "[เปิดรายงานบน Dashboard](" + home + ")",
      ].join("\n"),
      "JAOTHUI   •   คืนที่ " + day,
    );
  }
  const ref = main ? code(main) : null;
  return card(
    errors ? "🟠 **ตรวจไม่สำเร็จ " + errors + " ครั้ง**" : "🌙 **จบกะกลางคืน**",
    errors ? gold : green,
    ref ? "งานหลักของคืนนี้" : "คืนนี้ไม่มีงานหลัก",
    (ref ? "[" + ref + "](" + board + "#" + ref + ")  ·  " : "") +
      "[ดูรายงาน](" +
      home +
      ")",
    "JAOTHUI   •   คืนที่ " + day,
  );
}
