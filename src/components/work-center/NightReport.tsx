import { ArrowSquareOut, MoonStars } from "@phosphor-icons/react";
import type { Feed, Job } from "~/work-center/types";
import { code, date, systems } from "./Common";
import { reviewLink, reviewNumber } from "./Order";

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
  });

export function NightReport({
  feed,
  select,
}: {
  feed: Feed;
  select: (job: Job) => void;
}) {
  if (!feed.owner) return null;
  const report = feed.notices.find((n) => n.kind === "report");
  const live = feed.jobs.filter(
    (j) =>
      j.source === "oracle" && (j.state === "active" || j.state === "queued"),
  );
  if (!report && !live.length) return null;
  const lines = report?.text.split("\n") ?? [];
  const stats = lines.find((s) => s.startsWith("ตรวจโค้ด "));
  const calls = lines.find((s) => s.startsWith("เรียก AI "))?.split(" • ")[0];
  const checks = lines.filter((s) => / · (ผ่าน|ตรวจไม่ผ่าน)( · | |$)/.test(s));
  const failed = checks.filter((s) => s.includes("ตรวจไม่ผ่าน"));
  const work = lines.filter((s) => /^JT-\d+ · /.test(s));
  const legacy = lines.filter(
    (s) => /^JT-\d+ • /.test(s) && !s.includes("token เข้า"),
  );
  const alerts = lines.filter((s) =>
    /^(หยุด|มีรายการที่ยัง|คืน \d+ ขาด|เริ่มกะล่าช้า|[1-9]\d* ครั้งที่ตรวจไม่สำเร็จ)/.test(
      s,
    ),
  );
  const results = work.length ? work : legacy;
  const oldTest = legacy.some((s) => s.includes("รอบขอรับงานใช้เวลา"));
  const caption =
    stats ??
    (oldTest
      ? "วัดเวลารับงาน 1 ครั้ง · ไม่มีการแก้โค้ด"
      : !results.length
        ? lines.find(
            (s) => !s.startsWith("กะ ") && !s.startsWith("กลางวันก่อนหน้า"),
          )
        : null);
  return (
    <section
      id="night-report"
      aria-label="รายงานกะกลางคืน"
      className="mb-5 scroll-mt-24 rounded-2xl border border-violet-300/25 bg-violet-400/[0.07] p-4 [overflow-wrap:anywhere] sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-lg font-semibold text-violet-100">
          <MoonStars size={23} weight="duotone" />
          รายงานกะล่าสุด
        </h3>
        {report && (
          <time
            dateTime={report.created}
            className="text-sm tabular-nums text-zinc-300"
          >
            {date(report.created)} น.
          </time>
        )}
      </div>
      {live.map((j) => (
        <button
          type="button"
          className="mt-3 block min-h-11 text-left text-orange-200"
          key={j.id}
          onClick={() => select(j)}
        >
          {j.state === "active" ? "กำลังตรวจ" : "รอตรวจ"} · {systems[j.system]}{" "}
          · {j.title} →
        </button>
      ))}
      {report && (
        <>
          {caption && <p className="mt-3 font-medium text-white">{caption}</p>}
          <div className="mt-2 flex flex-wrap gap-3 text-sm">
            {!!checks.length && (
              <span
                className={
                  failed.length ? "text-amber-200" : "text-emerald-300"
                }
              >
                เว็บและ API ผ่าน {checks.length - failed.length}/{checks.length}{" "}
                จุด
              </span>
            )}
            {calls && <span className="text-zinc-200">{calls}</span>}
          </div>
          {[...failed, ...alerts].map((v, i) => (
            <p className="mt-2 text-amber-200" key={i}>
              {v}
            </p>
          ))}
          <ul className="mt-2 divide-y divide-white/10">
            {results.map((line, i) => {
              const id = Number(/^JT-(\d+)/.exec(line)?.[1]);
              const job = feed.jobs.find((j) => j.id === id);
              const url = job && reviewLink(job);
              const text = line.replace(/^JT-\d+ [•·] /, "");
              return (
                <li
                  key={i}
                  className="py-2 text-sm leading-relaxed text-zinc-200"
                >
                  {job ? (
                    <button
                      type="button"
                      className="block min-h-11 w-full text-left hover:text-white"
                      onClick={() => select(job)}
                    >
                      <span className="mr-2 font-medium text-orange-300">
                        {code(id)} →
                      </span>
                      {text}
                    </button>
                  ) : (
                    text
                  )}
                  {url && job && (
                    <a
                      href={url + "/files"}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex min-h-11 items-center gap-1 font-medium text-orange-300 underline underline-offset-4"
                    >
                      ดูโค้ด PR #{reviewNumber(job)}{" "}
                      <ArrowSquareOut size={16} />
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          {report.text !== caption && (
            <details className="mt-1 border-t border-white/10">
              <summary className="min-h-11 cursor-pointer pt-3 text-sm text-violet-200">
                ดูบันทึกฉบับเต็ม · {time(report.created)} น.
              </summary>
              <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-300">
                {report.text}
              </p>
            </details>
          )}
        </>
      )}
    </section>
  );
}

export function NightDigest({ feed }: { feed: Feed }) {
  const report = feed.shiftDigest;
  if (feed.owner || (!report && !feed.activeInspections)) return null;
  return (
    <section
      id="night-report"
      aria-label="สรุปกะกลางคืน"
      className="mb-4 rounded-2xl border border-violet-300/25 bg-violet-400/[0.07] p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-lg font-semibold text-violet-100">
          <MoonStars size={23} weight="duotone" />
          รายงานกะล่าสุด
        </h3>
        {report && (
          <time className="text-sm text-zinc-300" dateTime={report.created}>
            {date(report.created)} น.
          </time>
        )}
      </div>
      {!!feed.activeInspections && (
        <p className="mt-2 text-orange-200" role="status">
          กำลังตรวจระบบ {feed.activeInspections} งาน
        </p>
      )}
      {report && (
        <>
          <p className="mt-3 font-medium text-white">
            {report.audits !== undefined ? (
              <>
                ตรวจโค้ด {report.audits} รอบ · เปิด PR {report.prs} รายการ ·
                รอตัดสินใจ {report.decisions} งาน
              </>
            ) : report.latency !== undefined ? (
              <>
                ทดสอบรับงาน 1 ครั้ง ใช้เวลา {(report.latency / 1000).toFixed(2)}{" "}
                วินาที{report.calls === 0 && " · ไม่มีการแก้โค้ด"}
              </>
            ) : (
              "บันทึกรายงานแล้ว"
            )}
          </p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-zinc-200">
            <span>คืนที่ {report.day}/3</span>
            {!!report.checked && (
              <span
                className={
                  report.passed === report.checked
                    ? "text-emerald-300"
                    : "text-amber-200"
                }
              >
                เว็บและ API ผ่าน {report.passed}/{report.checked} จุด
              </span>
            )}
            {report.calls !== undefined && (
              <span>เรียก AI {report.calls} ครั้ง</span>
            )}
            {!!report.errors && (
              <span className="text-amber-200">
                ตรวจไม่สำเร็จ {report.errors} ครั้ง
              </span>
            )}
          </div>
          {report.reserved && (
            <p className="mt-2 text-amber-200">
              หยุดเพื่อสำรองโควตารายสัปดาห์ 50%
            </p>
          )}
          {report.blocked && (
            <p className="mt-2 text-amber-200">มีรายการที่ยังยืนยันผลไม่ได้</p>
          )}
        </>
      )}
    </section>
  );
}
