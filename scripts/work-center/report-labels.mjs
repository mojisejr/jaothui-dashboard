// Shared by the server and the night worker. Only fixed keys leave this boundary.
const patrolTopics = new Map([
  ["หน้าส่งออกใบสมัคร", "export"],
  ["รูปและข้อมูลควาย", "profile"],
  ["การ์ดรายชื่อควาย", "list"],
  ["รายการแข่งขัน", "events"],
  ["ค้นหาและโหลดรายชื่อควาย", "search"],
  ["ค้นหาและแสดงใบสมัคร", "applications"],
  ["แสดงงานหน้าแรก", "carousel"],
  ["ตัวกรองและประวัติสมัคร", "history"],
  ["สถานะและคำแนะนำระหว่างบันทึก", "feedback"],
  ["แสดงรายละเอียดงานที่สมัคร", "entryDetails"],
  ["อ่านข่าวและประกาศ", "announcements"],
  ["แสดงรูปควายและรายละเอียด", "profile"],
]);
/** @param {string} title */
export function patrolTopic(title) {
  const prefix = "ตรวจคุณภาพ · ";
  return title.startsWith(prefix)
    ? patrolTopics.get(title.slice(prefix.length))
    : undefined;
}
const stops = new Map([
  ["ทดสอบไม่ผ่าน ยังไม่เปิด PR", "tests"],
  ["ตรวจโควตาไม่สำเร็จ พักรายการนี้ไว้ก่อน", "meter"],
  ["หยุด AI ตามเกณฑ์โควตา 50%", "reserve"],
  ["ยังยืนยัน PR ไม่ได้ ให้ตรวจ GitHub ก่อนทำต่อ", "prUnknown"],
  ["ต้องตรวจข้อมูลเดิมก่อนทำต่อ", "previous"],
  ["รุ่นงานหรือสิทธิ์เปลี่ยน ต้องตรวจใหม่", "changed"],
  ["ตรวจตามที่อนุมัติแล้ว รอผู้ดูแลรับช่วงแก้ไข", "handoff"],
  ["ต้องตรวจขอบเขตหรือความพร้อมของโค้ดก่อนเปิด PR", "scope"],
  ["ตรวจได้ไม่ครบ ต้องทบทวนก่อนทำต่อ", "incomplete"],
  ["พักการตรวจเพื่อรักษางบหรือเวลาของกะ", "window"],
  ["หยุดก่อนเปิด PR เพื่อรักษางบหรือสิทธิ์งาน", "window"],
]);
const releaseSteps = new Map([
  ["ตรวจ PR ก่อนรวมเข้า staging", "preMerge"],
  ["ตรวจรุ่นเดิมและหน้า Production ก่อนรวม", "baseline"],
  ["ตรวจผลการรวมเข้า staging", "stageMerge"],
  ["ตรวจ staging ก่อนเปิด PR เข้า main", "stageCheck"],
  ["ตรวจผลการรวมเข้า main", "mainMerge"],
  ["ตรวจผล Production", "deployCheck"],
  ["ยืนยันรุ่นและตรวจหน้าเว็บหลังปล่อย", "siteCheck"],
]);
/** @param {string} kind @param {string} summary */
export function reportReason(kind, summary) {
  if (kind === "completed") {
    const verified =
      /^ขึ้น Production และตรวจหน้าเว็บผ่านแล้ว · PR #[1-9]\d{0,8} · (green|blue)$/.exec(
        summary,
      );
    if (verified) return verified[1];
    if (
      summary.startsWith("ตรวจ") &&
      summary.endsWith("แล้ว · ไม่พบปัญหาที่มีหลักฐานในส่วนที่ตรวจ")
    )
      return "clear";
  }
  if (kind !== "paused") return;
  const step = /^รอตรวจสอบ · (.+) · PR #[1-9]\d{0,8}$/.exec(summary)?.[1];
  if (step) return releaseSteps.get(step);
  if (/^รอรีวิว PR #[1-9]\d{0,8} · ยังไม่ได้รวมโค้ด$/.test(summary))
    return "review";
  if (summary.startsWith("ย้อนกลับรุ่นเดิมและตรวจผ่านแล้ว")) return "restored";
  if (summary.startsWith("ยังยืนยันการย้อนรุ่นไม่ได้")) return "uncertain";
  return stops.get(summary);
}
