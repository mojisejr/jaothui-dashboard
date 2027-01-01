// Fixed, non-privileged diagnostics. No title, note, image or instruction selects a command.
import { createHash } from "node:crypto";
import { enqueue } from "./delegate.mjs";

const tasks = [
  "วัดเวลารับงานจากคิวทดสอบ",
  "วัดการแปลงภาพตัวอย่างในเครื่อง",
  "ทดสอบการหยุดเมื่ออ่านโควตาไม่ได้",
];
export function baseline(start, day) {
  const title = tasks[day - 1];
  if (!title) throw Error("invalid day");
  const key = createHash("sha256")
    .update("jt-diagnostics:" + start + ":" + day)
    .digest("hex")
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-5$3-a$4-$5");
  return {
    key,
    system: "dashboard",
    kind: "other",
    urgent: false,
    title,
    note:
      "Oracle • " +
      start +
      " • " +
      day +
      "/3 • ทดสอบแบบอ่านอย่างเดียวด้วยข้อมูลจำลอง",
    images: [],
  };
}
export function schedule(env) {
  return async (data) =>
    enqueue(data, {
      WORK_CENTER_ORIGIN: env.WORK_CENTER_ORIGIN,
      WORK_CENTER_INBOX_TOKEN: env.WORK_CENTER_ORACLE_INBOX_TOKEN,
    });
}
export async function diagnose(day, elapsed) {
  if (day === 1)
    return (
      "รอบขอรับงานใช้เวลา " +
      Math.round(elapsed) +
      " มิลลิวินาที วัดที่ตัวรับงาน 1 ครั้ง"
    );
  if (day === 2) {
    const { default: sharp } = await import("sharp");
    const src = await sharp({
      create: { width: 1440, height: 3200, channels: 3, background: "#ef8200" },
    })
      .png()
      .toBuffer();
    const t = performance.now();
    const { data, info } = await sharp(src)
      .resize({ height: 2048 })
      .webp({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    if (info.height !== 2048 || info.format !== "webp" || data.length > 2097152)
      throw Error("format");
    return (
      "จำลองภาพสีเดียว 1440 × 3200 เป็น WebP สูง 2048 พิกเซล ใช้ " +
      Math.round(performance.now() - t) +
      " มิลลิวินาที ยังไม่รวมเวลาอัปโหลด"
    );
  }
  if (day !== 3) throw Error("invalid day");
  const { sampleFrom } = await import("./runtime.mjs");
  let denied = 0;
  for (const bad of [
    undefined,
    { error: { code: 429 } },
    { rateLimits: { spendControlReached: true } },
  ]) {
    try {
      sampleFrom(bad, Date.now());
    } catch {
      denied++;
    }
  }
  if (denied !== 3) throw Error("unsafe meter");
  return "ทดสอบตัวอ่านโควตา หยุดครบ 3 กรณีเมื่อไม่ได้ข้อมูล ได้ 429 จำลอง หรือถึงวงเงิน";
}
