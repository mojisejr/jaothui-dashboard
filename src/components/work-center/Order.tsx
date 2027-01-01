import { useState } from "react";
import { Paperclip } from "@phosphor-icons/react";
import type { Decision, Job } from "~/work-center/types";
import { decideJob, imageUrl } from "~/work-center/client";
import {
  code,
  date,
  input,
  kinds,
  Panel,
  Picture,
  primary,
  secondary,
  sources,
  Status,
  systems,
} from "./Common";
import { useWork } from "./WorkProvider";

type Choice = Decision["choice"];
const options: Record<Choice, string> = {
  approve: "อนุมัติตามข้อเสนอ",
  revise: "ขอแก้เพิ่ม",
  reject: "ไม่อนุมัติ",
  cancel: "ยกเลิกงาน",
  pause: "พักงาน",
  resume: "ทำต่อ",
  prioritize: "เลื่อนขึ้นคิวด่วน",
};

export function reviewNumber(job: Job) {
  if (job.state !== "paused") return;
  return /^รอรีวิว PR #([1-9][0-9]{0,8}) · ยังไม่ได้รวมโค้ด$/.exec(
    job.summary,
  )?.[1];
}
export function reviewLink(item: Job) {
  const number = reviewNumber(item);
  const repo = {
    dashboard: "jaothui-dashboard",
    web: "jaothui-front",
    mobile: "jaothui-mobile",
    event: "jaothui-event",
    other: "",
  }[item.system];
  if (!number || !repo) return;
  const url = "https://github.com/mojisejr/" + repo + "/pull/" + number;
  return item.checkpoint?.split("\n")[0] === url ? url : undefined;
}

export function JobSummary({ job }: { job: Job }) {
  const manual = useWork()?.feed?.dispatchEnabled === false;
  return (
    <div className="min-w-0 flex-1 space-y-1 text-left">
      <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-300">
        <span className="tabular-nums">{code(job.id)}</span>
        {job.urgent && <span className="text-rose-300">ด่วน</span>}
        {reviewNumber(job) ? (
          <span className="text-purple-200">รอรีวิวโค้ด</span>
        ) : job.state === "paused" &&
          job.summary === "กำลังดำเนินการผ่าน Chat" ? (
          <Status state="active" manual={manual} />
        ) : job.state === "paused" &&
          job.summary === "รอเจ้าของตัดสินใจใน Chat" ? (
          <Status state="decision" manual={manual} />
        ) : (
          <Status state={job.state} manual={manual} />
        )}
      </div>
      <p className="font-medium leading-snug text-white [overflow-wrap:anywhere]">
        {job.title}
      </p>
      <p className="text-sm text-zinc-300">
        {systems[job.system]} · {kinds[job.kind]} · {sources[job.source]} ·{" "}
        {date(job.created)}
      </p>
      {job.summary && (
        <p className="text-sm text-zinc-200 [overflow-wrap:anywhere]">
          {job.summary}
        </p>
      )}
    </div>
  );
}

export function Order({ item, close }: { item: Job; close: () => void }) {
  const work = useWork();
  const [choice, setChoice] = useState<Choice>();
  const [comment, setComment] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState("");
  if (!work?.feed?.owner) return null;
  const { proposal: p, state, id, version } = item;
  const current = work.feed.jobs.find((j) => j.id === id);
  const changed = current?.version !== version;
  const expired =
    item.decisionExpires &&
    Date.parse(item.decisionExpires) <= Date.parse(work.feed.now);
  const readOnly = work.feed.decisionsEnabled === false;
  const url = reviewLink(item);
  const allowed: Choice[] =
    readOnly ||
    item.recovering === true ||
    !!reviewNumber(item) ||
    (state === "paused" && item.summary === "กำลังดำเนินการผ่าน Chat")
      ? []
      : state === "decision" && p && !expired
        ? ["approve", "revise", "reject"]
        : state === "queued"
          ? item.urgent
            ? ["pause", "cancel"]
            : ["prioritize", "pause", "cancel"]
          : state === "paused" || state === "failed"
            ? ["resume", "cancel"]
            : [];
  const confirm = async () => {
    if (!choice || changed || busy || !allowed.includes(choice)) return;
    setBusy(true);
    setError("");
    try {
      await decideJob({ id, version, choice, comment: comment.trim() });
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "ไม่สามารถยืนยันรายการนี้ได้");
    } finally {
      setBusy(false);
      await work.reload();
    }
  };
  const openImage = async (path: string) => {
    setError("");
    try {
      setPreview(await imageUrl(path));
    } catch {
      setError("เปิดรูปไม่ได้ กรุณาตรวจสิทธิ์แล้วลองใหม่");
    }
  };
  return (
    <Panel title={code(id)} close={close}>
      <div className="space-y-4 [overflow-wrap:anywhere]">
        <JobSummary job={item} />
        {url && !changed && (
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={primary}
          >
            เปิด PR #{reviewNumber(item)} บน GitHub
          </a>
        )}
        {item.note && (
          <p className="whitespace-pre-wrap text-zinc-200">{item.note}</p>
        )}
        {!!item.images?.length && (
          <div className="flex flex-wrap gap-2">
            {item.images.map((path, i) => (
              <button
                type="button"
                key={path}
                onClick={() => void openImage(path)}
                className={secondary}
              >
                <Paperclip />
                ดูรูป {i + 1}
              </button>
            ))}
          </div>
        )}
        {p && (
          <section className="rounded-2xl border border-purple-400/25 bg-purple-400/5 p-4">
            <h3 className="mb-3 font-medium text-purple-200">
              ข้อเสนอเพื่อพิจารณา
            </h3>
            {p.scope.includes("ห้ามแก้") && (
              <p className="mb-3 text-sm text-amber-200">
                ปุ่มอนุมัติให้ตรวจเพิ่มเท่านั้น หากต้องการให้แก้โค้ด แจ้งเลข{" "}
                {code(id)} ในแชตพร้อมสิ่งที่ต้องการให้ทำ
              </p>
            )}
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
              <dt className="text-zinc-300">เหตุผล</dt>
              <dd>{p.reason}</dd>
              <dt className="text-zinc-300">แนวทาง</dt>
              <dd>{p.suggestion}</dd>
              <dt className="text-zinc-300">ผลกระทบ</dt>
              <dd>{p.impact}</dd>
              <dt className="text-zinc-300">ความเสี่ยง</dt>
              <dd>{p.risk}</dd>
              <dt className="text-zinc-300">ค่าใช้จ่าย</dt>
              <dd>{p.cost}</dd>
              <dt className="text-zinc-300">ขอบเขต</dt>
              <dd>{p.scope}</dd>
              {item.decisionExpires && (
                <>
                  <dt>พิจารณาก่อน</dt>
                  <dd>{date(item.decisionExpires)} น.</dd>
                </>
              )}
            </dl>
          </section>
        )}
        {(!!item.checkpoint || !!p?.sha) && (
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-orange-300">
              รายละเอียดและหลักฐาน
            </summary>
            {p?.sha && <p>รุ่น {p.sha}</p>}
            <p className="whitespace-pre-wrap">{item.checkpoint}</p>
          </details>
        )}
        {error && (
          <p className="text-rose-200" role="alert">
            {error}
          </p>
        )}
        {readOnly ? (
          <p className="text-sm text-zinc-300">ดูรายละเอียดได้เท่านั้น</p>
        ) : changed || (state === "decision" && expired) ? (
          <p role="alert" className="text-amber-200">
            {changed
              ? "รายการเปลี่ยนแล้ว กรุณาปิดและเปิดงานอีกครั้ง"
              : "ข้อเสนอนี้หมดเวลาแล้ว ต้องขอข้อเสนอใหม่"}
          </p>
        ) : choice ? (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            <p className="rounded-xl bg-white/5 p-3">
              ยืนยัน “{options[choice]}” สำหรับ {code(id)}{" "}
              {choice === "approve" && p ? " เฉพาะขอบเขต " + p.scope : ""}
            </p>
            <label className="block">
              หมายเหตุ{choice === "revise" ? " (จำเป็น)" : " (ไม่บังคับ)"}
              <textarea
                className={input + " mt-2"}
                maxLength={500}
                required={choice === "revise"}
                value={comment}
                onChange={(e) => setComment(e.target.value)}
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <button
                disabled={busy || (choice === "revise" && !comment.trim())}
                className={primary}
                type="submit"
              >
                {busy ? "กำลังยืนยัน" : "ยืนยันการตัดสินใจ"}
              </button>
              <button
                disabled={busy}
                className={secondary}
                type="button"
                onClick={() => setChoice(undefined)}
              >
                กลับ
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            {allowed.map((value) => (
              <button
                key={value}
                type="button"
                className={value === "approve" ? primary : secondary}
                onClick={() => setChoice(value)}
              >
                {options[value]}
              </button>
            ))}
          </div>
        )}
      </div>
      {preview && <Picture url={preview} close={() => setPreview("")} />}
    </Panel>
  );
}
