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
  historical = false,
}) {
  if (!Number.isSafeInteger(job) || job < 1 || !Object.hasOwn(systems, system))
    throw Error("invalid envelope");
  const linked =
    Number.isSafeInteger(pr) &&
    pr > 0 &&
    pr <= 999999999 &&
    Object.hasOwn(repos, system);
  const review = kind === "paused" && needsReview && linked;
  const phase = review ? "review" : kind;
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
export function shiftCard({ day, main, errors }) {
  const ref = main ? code(main) : null;
  return card(
    errors ? "🟠 **ตรวจไม่สำเร็จ " + errors + " ครั้ง**" : "🌙 **จบกะกลางคืน**",
    errors ? gold : green,
    ref ? "งานหลักของคืนนี้" : "คืนนี้ไม่มีงานหลัก",
    (ref ? "[" + ref + "](" + board + "#" + ref + ")  ·  " : "") +
      "[ดูรายงาน](" +
      board +
      ")",
    "JAOTHUI   •   คืนที่ " + day + "/3",
  );
}
