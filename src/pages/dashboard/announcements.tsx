import Link from "next/link";
import Head from "next/head";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Megaphone,
  Plus,
  EyeSlash,
  PencilSimpleLine,
} from "@phosphor-icons/react";
import { toast } from "react-hot-toast";
import { content, type Announcement } from "~/announcements/content";
import {
  Panel,
  date,
  primary,
  secondary,
  input,
} from "~/components/work-center/Common";
import AmbientOrbs from "~/components/ui/AmbientOrbs";
import Header from "~/components/ui/Header";

async function request<T>(body: unknown, signal?: AbortSignal): Promise<T> {
  const token = localStorage.getItem("jaothui-jwt");
  if (!token) throw Error("กรุณาเข้าสู่ระบบอีกครั้ง");
  const response = await fetch("/api/announcements", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
    cache: "no-store",
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    if (response.status === 409)
      throw Error(
        "มีการแก้ไขประกาศนี้แล้ว กรุณาปิดแล้วโหลดรายการล่าสุดก่อนแก้ไข",
      );
    if (response.status === 401 || response.status === 403)
      throw Error("กรุณาเข้าสู่ระบบอีกครั้ง");
    throw Error("ยังยืนยันผลไม่ได้ กรุณาโหลดรายการล่าสุดก่อนส่งซ้ำ");
  }
  return (await response.json()) as T;
}
const errorText = (e: unknown) =>
  e instanceof Error && /^[ก-๙]/.test(e.message)
    ? e.message
    : "ติดต่อระบบไม่ได้ กรุณาตรวจรายการล่าสุดอีกครั้ง";
type Draft = {
  id: string;
  version: number;
  title: string;
  body: string;
  link: string;
};
type Mode = "edit" | "preview" | "hide";
export default function Announcements() {
  const [list, setList] = useState<Announcement[]>([]);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [draft, setDraft] = useState<Draft>();
  const [mode, setMode] = useState<Mode>("edit");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  useEffect(() => {
    const c = new AbortController();
    setLoading(true);
    setFailure("");
    void request<Announcement[]>({ action: "list" }, c.signal)
      .then((rows) => {
        if (!c.signal.aborted) setList(rows);
      })
      .catch((e: unknown) => {
        if (!c.signal.aborted) setFailure(errorText(e));
      })
      .finally(() => {
        if (!c.signal.aborted) setLoading(false);
      });
    return () => c.abort();
  }, [refresh]);
  function start(item?: Announcement, action: Mode = "edit") {
    setDraft(
      item
        ? { ...item, link: item.link ?? "" }
        : {
            id: crypto.randomUUID(),
            version: 0,
            title: "",
            body: "",
            link: "",
          },
    );
    setMode(action);
    setError("");
  }
  function preview() {
    if (!draft) return;
    const parsed = content.safeParse(draft);
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.path[0] === "link"
          ? "ใช้ลิงก์ https:// ที่เปิดได้โดยไม่มีชื่อผู้ใช้หรือรหัสผ่าน"
          : "กรอกหัวข้อและข้อความให้ครบ",
      );
      return;
    }
    setError("");
    setMode("preview");
  }
  async function save() {
    if (!draft || mode === "edit" || lock.current) return;
    lock.current = true;
    setSaving(true);
    setError("");
    const { id, version, title, body, link } = draft;
    try {
      await request<Announcement>(
        mode === "hide"
          ? { action: "hide", id, version }
          : { action: "publish", id, version, title, body, link },
      );
      toast.success(
        mode === "hide" ? "ซ่อนประกาศแล้ว" : "เผยแพร่ประกาศในแอปแล้ว",
      );
      setDraft(undefined);
      setRefresh((n) => n + 1);
    } catch (e) {
      setError(errorText(e));
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }
  const close = () => {
    if (!lock.current) setDraft(undefined);
  };
  const count = list.filter((x) => x.publishedAt).length;
  return (
    <div className="relative min-h-screen bg-dark text-white">
      <Head>
        <title>ประกาศในแอป | JAOTHUI</title>
      </Head>
      <AmbientOrbs />
      <Header />
      <main className="relative mx-auto max-w-3xl px-4 pb-16 pt-10">
        <Link
          className="inline-flex min-h-11 items-center gap-2 text-zinc-300"
          href="/dashboard"
        >
          <ArrowLeft />
          หน้าหลัก
        </Link>
        <div className="mb-3 mt-4 flex flex-wrap items-center justify-between gap-3">
          <h1 className="flex items-center gap-3 text-3xl font-medium">
            <Megaphone className="text-primary-orange" />
            ประกาศในแอป
          </h1>
          <button
            className={primary}
            disabled={loading || !!failure}
            onClick={() => start()}
          >
            <Plus />
            สร้างประกาศ
          </button>
        </div>
        <p className="text-zinc-300">
          หน้าแรกของแอปจะแสดง 20 ประกาศล่าสุดให้ทุกคนอ่านเมื่อเปิดหน้า
          ไม่มีการส่ง Push
        </p>
        <div className="mb-3 mt-7 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl">
            {loading
              ? "กำลังโหลด…"
              : failure
                ? "รายการประกาศ"
                : "แสดงในแอป " + Math.min(count, 20) + " รายการ"}
          </h2>
          <button
            className={secondary}
            disabled={loading}
            onClick={() => setRefresh((n) => n + 1)}
          >
            โหลดรายการล่าสุด
          </button>
        </div>
        {failure ? (
          <p role="alert" className="text-red-300">
            {failure}
          </p>
        ) : !loading && !list.length ? (
          <p className="glass-card rounded-2xl p-8 text-center text-zinc-300">
            ยังไม่มีประกาศ กดสร้างประกาศเพื่อเริ่มต้น
          </p>
        ) : (
          <ul className="space-y-4">
            {list.map((item, i) => (
              <li
                key={item.id}
                className="glass-card rounded-2xl p-5 [overflow-wrap:anywhere]"
              >
                <div className="flex flex-wrap items-center gap-3 text-sm">
                  <span
                    className={
                      item.publishedAt && i < 20
                        ? "text-emerald-300"
                        : "text-zinc-400"
                    }
                  >
                    {!item.publishedAt
                      ? "ซ่อนอยู่"
                      : i < 20
                        ? "แสดงในแอป"
                        : "เกิน 20 รายการล่าสุด"}
                  </span>
                  <span className="text-zinc-400">{date(item.updatedAt)}</span>
                </div>
                <h3 className="mt-2 text-xl font-medium">{item.title}</h3>
                <p className="mt-1 line-clamp-3 whitespace-pre-line text-zinc-300">
                  {item.body}
                </p>
                {item.link && (
                  <p className="mt-2 text-sm text-orange-300">{item.link}</p>
                )}
                <div className="mt-4 flex flex-wrap gap-3">
                  <button
                    className={secondary}
                    disabled={loading}
                    onClick={() => start(item)}
                  >
                    <PencilSimpleLine />
                    {item.publishedAt ? "แก้ไข" : "แก้ไขและเผยแพร่อีกครั้ง"}
                  </button>
                  {item.publishedAt && (
                    <button
                      disabled={loading}
                      className="flex min-h-11 items-center gap-2 px-2 text-zinc-300"
                      onClick={() => start(item, "hide")}
                    >
                      <EyeSlash />
                      ซ่อนประกาศ
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {list.length >= 100 && (
          <p className="mt-5 text-zinc-400">
            แสดงรายการเผยแพร่ก่อน รวมไม่เกิน 100 รายการ
          </p>
        )}
      </main>
      {draft && (
        <Panel
          close={close}
          title={
            mode === "hide"
              ? "ซ่อนประกาศนี้หรือไม่"
              : mode === "preview"
                ? "ตัวอย่างในแอป"
                : draft.version
                  ? "แก้ไขประกาศ"
                  : "สร้างประกาศ"
          }
        >
          {mode === "edit" ? (
            <div className="space-y-4">
              <label className="block">
                หัวข้อ
                <input
                  type="text"
                  value={draft.title}
                  onChange={(e) =>
                    setDraft({ ...draft, title: e.target.value })
                  }
                  maxLength={100}
                  placeholder="หัวข้อสั้น ๆ ที่อยากให้ทุกคนเห็น"
                  className={input + " mt-2"}
                />
              </label>
              <label className="block">
                ข้อความ
                <textarea
                  rows={6}
                  maxLength={2000}
                  value={draft.body}
                  onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                  className={input + " mt-2"}
                />
                <span className="block text-right text-sm text-zinc-400">
                  {draft.body.length}/2000
                </span>
              </label>
              <label className="block">
                ลิงก์ (ถ้ามี)
                <input
                  type="url"
                  placeholder="https://"
                  value={draft.link}
                  onChange={(e) => setDraft({ ...draft, link: e.target.value })}
                  maxLength={2048}
                  className={input + " mt-2"}
                />
              </label>
            </div>
          ) : (
            <>
              <div className="rounded-2xl border border-[#d6b15f]/30 bg-[#121212] p-5 [overflow-wrap:anywhere]">
                <p className="text-sm text-[#d6b15f]">ประกาศจาก JAOTHUI</p>
                <p className="my-2 text-xl font-semibold">
                  {draft.title.trim()}
                </p>
                <p className="whitespace-pre-wrap text-zinc-200">
                  {draft.body.trim()}
                </p>
                {mode === "preview" && draft.link.trim() && (
                  <a
                    className="mt-4 block text-[#d6b15f] underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={draft.link.trim()}
                  >
                    เปิดลิงก์ · {new URL(draft.link.trim()).hostname} ↗
                  </a>
                )}
              </div>
              <p className="my-4 text-zinc-300">
                {mode === "hide"
                  ? "ผู้ใช้จะไม่เห็นประกาศนี้เมื่อโหลดหน้าใหม่ คุณเผยแพร่อีกครั้งได้ภายหลัง"
                  : "ทุกคนที่เปิดหน้าแรกในแอปเวอร์ชันที่รองรับจะเห็นประกาศนี้เป็นรายการล่าสุด"}
              </p>
            </>
          )}
          {error && (
            <p className="my-3 text-red-300" role="alert">
              {error}
            </p>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <button
              className={secondary}
              disabled={saving}
              onClick={() => {
                if (mode === "preview") {
                  setMode("edit");
                  setError("");
                } else close();
              }}
            >
              {mode === "preview" ? "กลับไปแก้ไข" : "ยกเลิก"}
            </button>
            <button
              className={primary}
              disabled={saving}
              onClick={() => (mode === "edit" ? preview() : void save())}
            >
              {saving
                ? "กำลังบันทึก…"
                : mode === "edit"
                  ? "ดูตัวอย่าง"
                  : mode === "hide"
                    ? "ยืนยันซ่อน"
                    : "ยืนยันเผยแพร่"}
            </button>
          </div>
        </Panel>
      )}
    </div>
  );
}
