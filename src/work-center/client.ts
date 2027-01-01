import type { Decision, Feed, Intake } from "./types";
export const enabled = process.env.NEXT_PUBLIC_WORK_CENTER === "1";
const proofKey = "jt-owner-proof";
export function ownerLogout() {
  if (typeof window === "undefined") return;
  if (sessionStorage.getItem(proofKey)) {
    sessionStorage.removeItem(proofKey);
    localStorage.setItem("jt-owner-exit", String(Date.now()));
  }
}
const errors: Record<number, string> = {
  400: "ตรวจข้อมูลที่กรอกอีกครั้ง หากรูปหมดอายุให้แนบรูปใหม่",
  401: "กรุณาเข้าสู่ระบบ Dashboard อีกครั้ง",
  403: "ยืนยันสิทธิ์เจ้าของไม่สำเร็จ กรุณาเข้าสู่ระบบเจ้าของอีกครั้ง",
  404: "ยังไม่เปิดให้ใช้งานส่วนนี้",
  409: "ข้อมูลเปลี่ยนไปแล้ว กรุณาโหลดรายการล่าสุดก่อนทำต่อ",
  413: "ไฟล์ใหญ่เกินไป กรุณาเลือกรูปที่เล็กลง",
  415: "รูปนี้เปิดไม่ได้ กรุณาเลือกรูปใหม่",
  429: "ทำรายการบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่",
};
async function send<T>(route: string, data: unknown): Promise<T> {
  const token = localStorage.getItem("jaothui-jwt");
  const proof = sessionStorage.getItem(proofKey);
  if (!token || !enabled) throw new Error("กรุณาเข้าสู่ระบบก่อนแจ้งงาน");
  const blob = data instanceof Blob;
  const response = await fetch("/api/work-center/" + route, {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    headers: {
      "Content-Type": blob ? "image/webp" : "application/json",
      Authorization: "Bearer " + token,
      ...(proof ? { "X-Work-Owner": proof } : {}),
    },
    body: blob ? data : JSON.stringify(data),
  }).catch(() => null);
  if (!response)
    throw new Error("ติดต่อระบบไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง");
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) ownerLogout();
    throw new Error(
      errors[response.status] ??
        "ระบบยังยืนยันผลไม่ได้ กรุณาลองอีกครั้งในรายการเดิม",
    );
  }
  if (
    localStorage.getItem("jaothui-jwt") !== token ||
    proof !== sessionStorage.getItem(proofKey)
  )
    throw new Error("บัญชีมีการเปลี่ยนแปลง กรุณาเปิดหน้าใหม่");
  return (await response.json()) as T;
}
export async function ownerLogin(email: string, password: string) {
  const { proof } = await send<{ proof: string }>("login", { email, password });
  sessionStorage.setItem(proofKey, proof);
}
export async function getFeed() {
  const feed = await send<Feed>("feed", {});
  if (!feed.owner) ownerLogout();
  return feed;
}
export const submitJob = (data: Intake) => send<{ id: number }>("submit", data);
export async function uploadImage(file: Blob, key: string, slot: number) {
  return (
    await send<{ receipt: string }>(
      "upload?key=" + encodeURIComponent(key) + "&slot=" + slot,
      file,
    )
  ).receipt;
}
export async function markRead(ids: number[]) {
  await send("read", { ids });
}
export async function decideJob(d: Decision) {
  await send("decide", d);
}
export async function imageUrl(path: string) {
  return (await send<{ url: string }>("image", { path })).url;
}
