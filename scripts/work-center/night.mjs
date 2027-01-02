import { createHash } from "node:crypto";

// Only the scheduler issues a capability. Intake text, model output and replayed jobs cannot.
const issued = new WeakMap();
const rounds = [
  [
    [
      "dashboard",
      "หน้าส่งออกใบสมัคร",
      "src/components/competitions/ExportPlanPreview",
      "src/components/event-export/EventSelector",
    ],
    [
      "mobile",
      "รูปและข้อมูลควาย",
      "src/components/BuffaloPhoto",
      "src/components/BuffaloCard",
    ],
    [
      "web",
      "การ์ดรายชื่อควาย",
      "components/v2/BuffaloCard",
      "components/v2/BuffaloPhoto",
    ],
    [
      "event",
      "รายการแข่งขัน",
      "src/components/Events/Card",
      "src/pages/events/index",
    ],
  ],
  [
    [
      "mobile",
      "ค้นหาและโหลดรายชื่อควาย",
      "src/features/buffalos/BuffaloListScreen",
      "src/components/BuffaloCard",
    ],
    [
      "dashboard",
      "ค้นหาและแสดงใบสมัคร",
      "src/components/competitions/ApplicationsList",
      "src/components/competitions/ExportPlanPreview",
    ],
    [
      "web",
      "แสดงงานหน้าแรก",
      "components/v2/EventList",
      "components/v2/EventPreviewCard",
    ],
    [
      "event",
      "ตัวกรองและประวัติสมัคร",
      "src/components/MyEvents/FilterBar",
      "src/components/MyEvents/HistoryCard",
    ],
  ],
  [
    [
      "dashboard",
      "สถานะและคำแนะนำระหว่างบันทึก",
      "src/components/buffalo-feedback/FeedbackPanel",
      "src/components/buffalo-feedback/OperationProgress",
    ],
    [
      "event",
      "แสดงรายละเอียดงานที่สมัคร",
      "src/components/MyEvents/Card",
      "src/components/MyEvents/DetailTable",
    ],
    [
      "mobile",
      "อ่านข่าวและประกาศ",
      "src/features/home/NewsEventRail",
      "src/features/home/HomeAnnouncements",
    ],
    [
      "web",
      "แสดงรูปควายและรายละเอียด",
      "components/v2/BuffaloPhoto",
      "components/v2/BuffaloCard",
    ],
  ],
];
export const slots = [3, 38, 73, 108];
export function patrolSpec(start, day, slot) {
  const [system, label] = rounds[(day - 1) % rounds.length][slot];
  const key = createHash("sha256")
    .update("jt-qa-v1:" + start + ":" + day + ":" + slot)
    .digest("hex")
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-5$3-a$4-$5");
  return {
    key,
    system,
    kind: "other",
    urgent: false,
    images: [],
    title: "ตรวจคุณภาพ · " + label,
    note:
      "กะ " +
      day +
      " รอบ " +
      (slot + 1) +
      " • ตรวจจากโค้ดจริงเรื่องการแสดงผลเมื่อโหลดช้า ข้อมูลว่าง หรือเกิดข้อผิดพลาด และปุ่มที่ผู้ใช้กดไม่ได้ แก้เฉพาะจุดที่มีหลักฐาน",
  };
}
export function authorizePatrol(job, start, day, ids = []) {
  const i = ids.indexOf(job.id);
  if (
    i < 0 ||
    i >= slots.length ||
    job.source !== "oracle" ||
    job.version !== 2 ||
    job.approval ||
    job.recovering ||
    job.images?.length
  )
    return null;
  const spec = patrolSpec(start, day, i);
  if (
    ["title", "note", "urgent", "kind", "system"].some(
      (key) => job[key] !== spec[key],
    )
  )
    return null;
  const [, label, ...paths] = rounds[(day - 1) % rounds.length][i];
  const scope = Object.freeze({
    label,
    paths: Object.freeze(paths.map((s) => s + ".tsx")),
  });
  issued.set(scope, job);
  return scope;
}
export const permitted = (scope, job) => !!scope && issued.get(scope) === job;
export function evidenceFor(scope, files, omit) {
  if (!issued.has(scope)) throw Error("invalid inspection scope");
  const fragments = [];
  for (const path of scope.paths) {
    const source = files.get(path);
    if (!source) continue;
    const lines = source
      .split("\n")
      .map((line) => (omit(line) ? "[omitted]" : line));
    // Prefer actual recovery and display branches over large style sheets and imports.
    const index = lines.findIndex((l) =>
      /\.status === "error"|onError|\.length === 0|onRetry|\bloading\b|<Pressable|<button|<input/.test(
        l,
      ),
    );
    const text = lines
      .slice(Math.max(0, index - 34))
      .join("\n")
      .slice(0, 5500);
    if (text.trim()) fragments.push({ path, text });
  }
  return fragments;
}
const validVersion = (x) =>
  typeof x === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(x);
const probes = [
  ["หน้าเว็บ", "https://www.jaothui.com/v2", null],
  ["หน้า Dashboard", "https://dboard.jaothui.com/dashboard", null],
  ["หน้างาน", "https://jaothui-events.vercel.app/", null],
  [
    "ข่าวในแอป",
    "https://www.jaothui.com/api/mobile/v1/news-events",
    (d) =>
      Array.isArray(d?.items) &&
      d.items.every(
        (i) =>
          typeof i?.title === "string" &&
          typeof i.excerpt === "string" &&
          (i.body === null || typeof i.body === "string"),
      ),
  ],
  [
    "เวอร์ชันสโตร์",
    "https://www.jaothui.com/api/mobile/v1/store-versions",
    (d) => validVersion(d?.ios) && validVersion(d?.android),
  ],
];
export async function probe(request = fetch) {
  return Promise.all(
    probes.map(async ([name, url, validate]) => {
      const start = performance.now();
      try {
        const r = await request(url, {
          method: "GET",
          signal: AbortSignal.timeout(7500),
          redirect: "error",
          credentials: "omit",
        });
        if (r.status !== 200) return name + " · ตรวจไม่ผ่าน HTTP " + r.status;
        const data = validate ? await r.json() : await r.text();
        const ok = validate
          ? data?.ok === true && validate(data.data)
          : /text\/html/.test(r.headers.get("content-type")) &&
            /<html\b/i.test(data);
        return (
          name +
          " · " +
          (ok ? "ผ่าน" : "ตรวจไม่ผ่าน รูปแบบข้อมูล") +
          " · " +
          Math.round(performance.now() - start) +
          " ms"
        );
      } catch {
        return name + " · ตรวจไม่ผ่าน ติดต่อหรืออ่านข้อมูลไม่ได้";
      }
    }),
  );
}
