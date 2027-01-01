import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  CheckCircle,
  FloppyDisk,
  ImageSquare,
  PaperPlaneTilt,
  Trash,
  WarningCircle,
} from "@phosphor-icons/react";
import Link from "next/link";
import { submitJob, uploadImage } from "~/work-center/client";
import type { Intake } from "~/work-center/types";
import {
  code,
  input,
  intakeTitle,
  manualNotice,
  kinds,
  Picture,
  primary,
  secondary,
  systems,
} from "~/components/work-center/Common";
import { useWork } from "~/components/work-center/WorkProvider";
import { JobPage } from "~/components/work-center/JobPage";
import { prepareImage } from "~/components/work-center/images";
type Photo = { blob: Blob; url: string; receipt?: string; slot: number };
function Choices<T extends string>({
  name,
  options,
  value,
  choose,
}: {
  name: string;
  options: Record<T, string>;
  value: T;
  choose: (key: T) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {(Object.keys(options) as T[]).map((key) => (
        <label key={key} className="cursor-pointer">
          <input
            type="radio"
            className="peer sr-only"
            name={name}
            checked={value === key}
            onChange={() => choose(key)}
          />
          <span className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/15 bg-black/20 px-3 text-white peer-checked:border-primary-orange peer-checked:bg-primary-orange/10 peer-checked:text-orange-300 peer-focus-visible:outline peer-focus-visible:outline-white">
            {options[key]}
          </span>
        </label>
      ))}
    </div>
  );
}
export default function NewJob() {
  const work = useWork();
  const initialOwner = useRef<boolean>();
  useEffect(() => {
    if (initialOwner.current === undefined && work?.feed)
      initialOwner.current = work.feed.owner;
  }, [work?.feed]);
  const identityChanged =
    initialOwner.current !== undefined &&
    !!work?.feed &&
    initialOwner.current !== work.feed.owner;
  const [kind, setKind] = useState<Intake["kind"]>("bug");
  const [system, setSystem] = useState<Intake["system"]>("dashboard");
  const [urgent, setUrgent] = useState(false);
  const [photos, setPhotos] = useState<Photo[]>([]);
  const urls = useRef(new Set<string>());
  const [preview, setPreview] = useState("");
  const manual = work?.feed?.dispatchEnabled === false;
  const closed = work?.feed?.intakeEnabled === false;
  const [receipt, setReceipt] = useState<{ id: number; manual: boolean }>();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(false);
  const key = useRef("");
  const submitted = useRef<Intake>();
  useEffect(() => {
    const active = urls.current;
    return () => active.forEach((url) => URL.revokeObjectURL(url));
  }, []);
  async function add(files: File[]) {
    setError("");
    if (files.length + photos.length > 3) {
      setError("แนบได้สูงสุด 3 รูป กรุณาเลือกใหม่");
      return;
    }
    const next = [...photos];
    setProgress("กำลังเตรียมรูป");
    try {
      for (const file of files) {
        const blob = await prepareImage(file);
        const url = URL.createObjectURL(blob);
        urls.current.add(url);
        const slot = [0, 1, 2].find((n) => !next.some((p) => p.slot === n))!;
        next.push({ url, blob, slot });
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "เตรียมรูปไม่สำเร็จ กรุณาเลือกรูปใหม่",
      );
    } finally {
      setPhotos(next);
      setProgress("");
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (progress || !work?.feed || closed || identityChanged) return;
    const checkActor = () => {
      if (initialOwner.current !== !!sessionStorage.getItem("jt-owner-proof"))
        throw new Error("สิทธิ์มีการเปลี่ยนแปลง กรุณาตรวจสอบบัญชีก่อนส่งงาน");
    };
    const form = new FormData(e.currentTarget);
    const title = String(form.get("title") ?? "").trim();
    const note = String(form.get("note") ?? "").trim();
    if ((!title || !note) && !submitted.current) {
      setError("กรอกเรื่องและรายละเอียดก่อนส่งงาน");
      return;
    }
    try {
      setError("");
      setProgress(manual ? "กำลังบันทึกเรื่อง" : "กำลังส่งงาน");
      key.current ||= crypto.randomUUID();
      const images: string[] = [];
      for (const [i, p] of photos.entries()) {
        if (!p.receipt) {
          setProgress("กำลังส่งรูปที่ " + (i + 1) + " จาก " + photos.length);
          checkActor();
          p.receipt = await uploadImage(p.blob, key.current, p.slot);
        }
        images.push(p.receipt);
      }
      submitted.current ??= {
        key: key.current,
        title,
        note,
        kind,
        system,
        urgent,
        images,
      };
      setProgress(manual ? "กำลังบันทึกเรื่อง" : "กำลังบันทึกงาน");
      checkActor();
      const result = await submitJob(submitted.current);
      setReceipt({ id: result.id, manual });
      void work?.reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "ยังยืนยันการบันทึกไม่ได้");
      setRetry(true);
    } finally {
      setProgress("");
    }
  }
  if (receipt)
    return (
      <JobPage title="แจ้งงาน">
        <div role="status" className="glass-card rounded-3xl p-8 text-center">
          <CheckCircle className="mx-auto text-green-300" size={52} />
          <h3 className="mt-4 text-2xl font-medium">
            {receipt.manual ? "บันทึกเรื่องแล้ว" : "รับงานแล้ว"}
          </h3>
          <p className="my-3 text-xl text-orange-300">{code(receipt.id)}</p>
          <p className="mb-6 text-zinc-300">
            {receipt.manual
              ? manualNotice
              : "ติดตามสถานะได้ที่รายการงาน โดยใช้เลขงานด้านบน"}
          </p>
          <Link className={primary} href="/dashboard/jobs">
            ดูรายการงาน
          </Link>
        </div>
      </JobPage>
    );
  if (closed)
    return (
      <JobPage title="แจ้งงาน">
        <p role="status">ปิดรับงานชั่วคราว</p>
        <Link className={secondary + " mt-4 w-full"} href="/dashboard/jobs">
          ดูรายการงาน
        </Link>
      </JobPage>
    );
  return (
    <JobPage title={intakeTitle(work?.feed)}>
      {manual && <p className="mb-4 text-zinc-300">{manualNotice}</p>}
      {identityChanged && (
        <p role="alert" className="mb-3 text-rose-200">
          บัญชีเปลี่ยนไปแล้ว กลับหน้าหลักเพื่อยืนยันตัวตนก่อนส่งงาน
        </p>
      )}
      {work?.stale && (
        <button
          className={secondary + " mb-3"}
          onClick={() => void work.reload()}
        >
          การเชื่อมต่อขัดข้อง แตะเพื่อตรวจอีกครั้ง
        </button>
      )}
      <form onSubmit={submit} className="glass-card rounded-3xl p-5 sm:p-7">
        <fieldset
          disabled={!!progress || !!submitted.current}
          className="min-w-0 space-y-6"
        >
          <label className="block">
            เรื่อง
            <input
              className={input + " mt-2"}
              placeholder="เช่น เพิ่มข้อมูลควายไม่ได้"
              required
              maxLength={120}
              name="title"
            />
          </label>
          <fieldset>
            <legend className="mb-2">ประเภทงาน</legend>
            <Choices
              name="kind"
              options={kinds}
              value={kind}
              choose={setKind}
            />
          </fieldset>
          <fieldset>
            <legend className="mb-2">ระบบที่เกี่ยวข้อง</legend>
            <Choices
              name="system"
              options={systems}
              value={system}
              choose={setSystem}
            />
          </fieldset>
          <label className="block">
            รายละเอียด
            <textarea
              className={input + " mt-2"}
              name="note"
              maxLength={6000}
              rows={5}
              placeholder="เกิดอะไรขึ้น หรือต้องการให้ทีมช่วยทำอะไร"
              required
            />
          </label>
          <fieldset>
            <legend>
              แนบรูปภาพ{" "}
              <span className="text-sm text-zinc-300">
                {" "}
                · ไม่บังคับ {photos.length}/3
              </span>
            </legend>
            <div className="mt-3 grid grid-cols-3 gap-3">
              {photos.map((p, i) => (
                <div key={p.url} className="min-w-0">
                  <button
                    className="block aspect-square w-full overflow-hidden rounded-xl border border-glass-border bg-black/40"
                    type="button"
                    onClick={() => setPreview(p.url)}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      className="h-full w-full object-contain"
                      src={p.url}
                      alt={"ดูรูปที่ " + (i + 1)}
                    />
                  </button>
                  <button
                    aria-label={"ลบรูปที่ " + (i + 1)}
                    className="flex min-h-11 w-full items-center justify-center gap-1 text-sm text-rose-200"
                    type="button"
                    onClick={() => {
                      URL.revokeObjectURL(p.url);
                      urls.current.delete(p.url);
                      setPhotos(photos.filter((x) => x !== p));
                    }}
                  >
                    <Trash /> ลบ
                  </button>
                </div>
              ))}
              {photos.length < 3 && (
                <label className="relative flex aspect-square cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-orange-300/60 bg-orange-400/5 text-sm text-orange-300 focus-within:outline">
                  <ImageSquare size={28} /> เพิ่มรูป
                  <input
                    type="file"
                    aria-label="เลือกรูปภาพ"
                    className="absolute inset-0 w-full cursor-pointer opacity-0"
                    accept="image/*"
                    multiple
                    onChange={(ev) => {
                      const files = Array.from(ev.target.files ?? []);
                      ev.target.value = "";
                      void add(files);
                    }}
                  />
                </label>
              )}
            </div>
            <p className="mt-2 text-sm text-zinc-300">
              แตะรูปเพื่อตรวจความชัดก่อนส่ง กรุณาปิดบังข้อมูลส่วนตัว
            </p>
          </fieldset>
          <fieldset>
            <legend className="mb-2">ความเร่งด่วน</legend>
            <Choices
              name="urgency"
              options={{ normal: "ไม่ด่วน", urgent: "ด่วน" }}
              value={urgent ? "urgent" : "normal"}
              choose={(v) => setUrgent(v === "urgent")}
            />
            {urgent && (
              <p className="mt-2 text-sm text-orange-200">
                ใช้สำหรับปัญหาที่ทำให้งานหยุดชะงัก
              </p>
            )}
          </fieldset>
        </fieldset>
        {error && (
          <div
            role="alert"
            className="mt-5 rounded-xl border border-rose-400/30 bg-rose-500/10 p-4 text-rose-100"
          >
            <WarningCircle className="mr-1 inline" />
            {error}
            {submitted.current && (
              <p className="mt-2 text-sm">
                ลองอีกครั้งเพื่อตรวจผล ระบบจะใช้เลขคำขอเดิม
              </p>
            )}
          </div>
        )}
        <button
          type="submit"
          disabled={!!progress || !work?.feed || identityChanged}
          className={primary + " mt-7 w-full"}
        >
          {manual ? <FloppyDisk size={20} /> : <PaperPlaneTilt size={20} />}
          {progress ||
            (manual
              ? retry
                ? "ลองบันทึกอีกครั้ง"
                : "บันทึกเรื่อง"
              : retry
                ? "ลองส่งอีกครั้ง"
                : "ส่งงาน")}
        </button>
      </form>
      <Link className={secondary + " mt-4 w-full"} href="/dashboard/jobs">
        ดูรายการงาน
      </Link>
      {preview && <Picture url={preview} close={() => setPreview("")} />}
    </JobPage>
  );
}
