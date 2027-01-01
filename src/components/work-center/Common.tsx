import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { X, MagnifyingGlassPlus } from "@phosphor-icons/react";
import type { Feed, Job } from "~/work-center/types";

export const manualNotice =
  "ระบบบันทึกเรื่องไว้ให้ทีมตรวจสอบเอง โดยไม่ส่งงานให้ AI";
export function intakeTitle(feed?: Feed) {
  return feed?.owner && feed.dispatchEnabled !== false
    ? "มอบหมายงาน"
    : "แจ้งงาน";
}
export const systems = {
  dashboard: "Dashboard",
  web: "Web",
  mobile: "Mobile",
  event: "Event",
  other: "อื่น ๆ",
};
export const kinds = {
  bug: "แจ้งปัญหา",
  feature: "ขอฟีเจอร์",
  other: "อื่น ๆ",
};
export const sources = { team: "ทีมงาน", owner: "คุณนนท์", oracle: "Oracle" };
export const code = (id: number) => "JT-" + String(id).padStart(5, "0");
export const date = (iso: string) =>
  new Date(iso).toLocaleString("th-TH", {
    timeZone: "Asia/Bangkok",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
export const primary =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary-orange px-4 py-2 font-medium text-black hover:bg-orange-400 disabled:cursor-not-allowed disabled:opacity-60";
export const secondary =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-white/20 px-4 py-2 text-white hover:bg-white/10 disabled:opacity-50";
export const input =
  "w-full rounded-xl border border-white/20 bg-black/40 px-4 py-3 text-base text-white placeholder:text-zinc-400 focus:border-primary-orange";
export function Status({
  state,
  manual,
}: {
  state: Job["state"];
  manual?: boolean;
}) {
  const [label, style] = (
    {
      queued: [
        manual ? "บันทึกแล้ว" : "รับงานแล้ว",
        "bg-sky-500/10 text-sky-200",
      ],
      paused: [manual ? "พักงาน" : "รับงานแล้ว", "bg-sky-500/10 text-sky-200"],
      active: ["กำลังดำเนินการ", "bg-orange-500/10 text-orange-300"],
      decision: ["รอตัดสินใจ", "bg-purple-500/15 text-purple-200"],
      completed: ["เสร็จแล้ว", "bg-green-500/10 text-green-200"],
      failed: ["ไม่สำเร็จ", "bg-rose-500/10 text-rose-200"],
      cancelled: ["ไม่สำเร็จ", "bg-rose-500/10 text-rose-200"],
    } as const
  )[state];
  return (
    <span className={`whitespace-nowrap rounded-lg px-2 py-1 text-sm ${style}`}>
      {label}
    </span>
  );
}
export function Panel({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const element = ref.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(event) => {
        event.stopPropagation();
        close();
      }}
      className="fixed inset-0 mx-auto mb-0 mt-auto max-h-[90dvh] w-full max-w-xl overflow-y-auto overscroll-contain rounded-t-3xl border border-glass-border bg-[#18181c] px-5 pb-8 text-white shadow-2xl backdrop:bg-black/75 sm:my-auto sm:rounded-3xl"
    >
      <div className="sticky top-0 z-10 mb-4 flex items-center justify-between gap-2 border-b border-glass-border bg-[#18181c] py-3">
        <h2 id={id} className="text-xl font-medium">
          {title}
        </h2>
        <button
          type="button"
          onClick={close}
          className="grid h-11 w-11 place-content-center rounded-full bg-white/10"
          aria-label={"ปิด" + title}
        >
          <X size={20} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Picture({ url, close }: { url: string; close: () => void }) {
  const [zoom, setZoom] = useState(false);
  return (
    <Panel title="รูปแนบ" close={close}>
      <button
        type="button"
        className={secondary + " mb-3"}
        onClick={() => setZoom(!zoom)}
      >
        <MagnifyingGlassPlus />
        {zoom ? "พอดีหน้าจอ" : "ขยายภาพ"}
      </button>
      <div className="overflow-auto">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          alt="ภาพประกอบงาน"
          src={url}
          referrerPolicy="no-referrer"
          className={zoom ? "max-w-none" : "w-full"}
        />
      </div>
    </Panel>
  );
}
