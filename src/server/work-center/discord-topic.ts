// Only return a fixed category key. The worker never receives the title.
const categories = [
  [/อัปเด[ตท].{0,12}แอป|เวอร์ชัน|เวอร์ชั่น/i, "upgrade"],
  [/ข่าวสาร|บทความ|อ่านข่าว/i, "news"],
  [/ประกาศ|บรอดแคส|บอร์ดแคช|broadcast/i, "broadcast"],
  [/ใบรับรอง|ใบพันธุ์ประวัติ/, "cert"],
  [/ส่งออก|export|excel|docx/i, "export"],
  [/สมัคร|ลงแข่ง/, "entry"],
  [/ไมโครชิ[ปพ]|microchip/i, "chip"],
  [/แจ้งเตือน|notification/i, "notification"],
  [/เข้าสู่ระบบ|ล็อกอิน|login/i, "login"],
  [/พ่อพันธุ์|แม่พันธุ์|พ่อแม่|สายพันธุ์/, "pedigree"],
  [/ช้า|ความเร็ว|ล่าช้า|performance/i, "performance"],
  [/รูปภาพ|รูปควาย|ภาพควาย|อัปโหลดรูป/, "photo"],
  [/ค้นหาควาย|ค้นหากระบือ/, "search"],
  [/ทะเบียนควาย|เพิ่มควาย|แก้ไขควาย/, "registry"],
] as const;
export function topic(title: string, kind: string) {
  return (
    categories.find(([pattern]) => pattern.test(title))?.[1] ??
    (kind === "feature" || kind === "bug" ? kind : "other")
  );
}
