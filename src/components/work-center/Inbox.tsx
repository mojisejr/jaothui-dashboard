import Link from "next/link";
import { useState } from "react";
import {
  Bell,
  CaretRight,
  Key,
  ListChecks,
  MoonStars,
  Plus,
  WarningCircle,
} from "@phosphor-icons/react";
import type { Feed, Job } from "~/work-center/types";
import { markRead, ownerLogin, ownerLogout } from "~/work-center/client";
import {
  date,
  input,
  intakeTitle,
  manualNotice,
  Panel,
  primary,
  secondary,
} from "./Common";
import { useWork } from "./WorkProvider";
import { NightReport, NightDigest } from "./NightReport";
import { JobSummary, Order, reviewNumber } from "./Order";

function Login({ close }: { close: () => void }) {
  const work = useWork();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const personalCode = work?.feed?.personalCode;
  return (
    <Panel title="ยืนยันตัวตนเจ้าของ" close={close}>
      <form
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy || !work) return;
          const data = new FormData(e.currentTarget);
          setError("");
          setBusy(true);
          try {
            await ownerLogin(
              personalCode ? "owner@local.invalid" : String(data.get("email")),
              String(data.get("password")),
            );
            await work.reload(true);
            close();
          } catch (e) {
            setError(e instanceof Error ? e.message : "ยืนยันตัวตนไม่สำเร็จ");
          } finally {
            setBusy(false);
          }
        }}
      >
        {!personalCode && (
          <label className="block">
            อีเมลเจ้าของ
            <input
              className={input + " mt-2"}
              name="email"
              type="email"
              autoComplete="username"
              required
            />
          </label>
        )}
        <label className="block">
          {personalCode ? "รหัสส่วนตัวเจ้าของ" : "รหัสผ่าน"}
          <input
            className={input + " mt-2"}
            name="password"
            type="password"
            autoComplete={personalCode ? "off" : "current-password"}
            required
          />
        </label>
        {error && (
          <p role="alert" className="text-rose-200">
            {error}
          </p>
        )}
        <button className={primary + " w-full"} disabled={busy}>
          {busy ? "กำลังตรวจสอบ…" : "ยืนยันตัวตน"}
        </button>
      </form>
    </Panel>
  );
}

export function WorkBell() {
  const work = useWork();
  if (!work?.feed?.owner) return null;
  return <BellPanel feed={work.feed} />;
}
function BellPanel({ feed }: { feed: Feed }) {
  const work = useWork();
  const [open, toggle] = useState(false);
  const [selected, select] = useState<Job>();
  const [error, setError] = useState("");
  const unread = feed.notices.filter((n) => !n.read).map((n) => n.id);
  const read = async (ids: number[]) => {
    setError("");
    try {
      for (let i = 0; i < ids.length; i += 1000)
        await markRead(ids.slice(i, i + 1000));
    } catch {
      setError("ยังบันทึกไม่ได้ ลองใหม่อีกครั้ง");
    } finally {
      await work?.reload();
    }
  };
  return (
    <>
      <button
        className="relative ml-auto mr-2 grid h-11 w-11 shrink-0 place-content-center rounded-full bg-white/5 hover:bg-white/10"
        type="button"
        onClick={() => toggle(true)}
        aria-label={"การแจ้งเตือน ยังไม่อ่าน " + unread.length}
      >
        <Bell size={23} weight="duotone" className="text-orange-300" />
        {!!unread.length && (
          <span className="absolute -right-1 -top-1 rounded-full bg-primary-orange px-1.5 text-sm font-medium text-black">
            {unread.length > 99 ? "99+" : unread.length}
          </span>
        )}
      </button>
      {open && (
        <Panel title="การแจ้งเตือน" close={() => toggle(false)}>
          {!!unread.length && (
            <div className="flex items-center justify-between gap-2">
              <p className="text-zinc-300">ยังไม่อ่าน {unread.length} รายการ</p>
              <button
                className={secondary}
                type="button"
                onClick={() => void read(unread)}
              >
                อ่านทั้งหมด
              </button>
            </div>
          )}
          {error && (
            <p role="alert" className="text-rose-200">
              {error}
            </p>
          )}
          {!feed.notices.length && <p>ยังไม่มีการแจ้งเตือน</p>}
          <ul className="divide-y divide-white/10">
            {feed.notices.map((n) => {
              const job = feed.jobs.find((j) => j.id === n.jobId);
              return (
                <li key={n.id}>
                  <button
                    type="button"
                    className="block w-full rounded-lg px-2 py-4 text-left hover:bg-white/5"
                    onClick={() => {
                      if (!n.read) void read([n.id]);
                      select(job);
                    }}
                  >
                    <span className="flex items-center gap-2 text-sm text-zinc-300">
                      {!n.read && <span className="text-orange-300">ใหม่</span>}
                      {date(n.created)}
                    </span>
                    <span className="mt-1 block whitespace-pre-wrap [overflow-wrap:anywhere]">
                      {n.text}
                    </span>
                    {job && (
                      <span className="mt-1 block text-sm text-orange-300 [overflow-wrap:anywhere]">
                        {job.title} →
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          {selected && (
            <Order item={selected} close={() => select(undefined)} />
          )}
        </Panel>
      )}
    </>
  );
}

const tabs = ["รอตัดสินใจ", "งานเข้า", "ส่งมอบแล้ว", "งานที่ฉันฝาก"];
function Inbox({ feed }: { feed: Feed }) {
  const [tab, setTab] = useState<number>();
  const [limit, setLimit] = useState(3);
  const [selected, select] = useState<Job>();
  const pending = feed.jobs.filter(
    (j) => j.state === "decision" || reviewNumber(j),
  );
  const queue = feed.jobs.filter(
    (j) => !reviewNumber(j) && ["active", "paused", "queued"].includes(j.state),
  );
  const completed = feed.jobs.filter((j) => j.state === "completed");
  const groups = [
    pending,
    queue,
    completed,
    feed.jobs.filter((j) => j.source === "owner"),
  ];
  const urgent = feed.jobs.filter(
    (j) =>
      j.state === "failed" ||
      j.recovering === true ||
      (feed.dispatchEnabled !== false &&
        j.urgent &&
        j.state === "queued" &&
        Date.parse(feed.now) - Date.parse(j.created) >= 60000),
  );
  const active = tab ?? (pending.length ? 0 : queue.length ? 1 : 2);
  const group = groups[active] ?? [];

  return (
    <div>
      <NightReport feed={feed} select={select} />
      {urgent.map((j) => (
        <button
          key={j.id}
          type="button"
          onClick={() => select(j)}
          className="mb-2 flex min-h-11 w-full items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-left text-rose-200"
        >
          <WarningCircle size={20} className="shrink-0" />
          <span className="[overflow-wrap:anywhere]">
            {j.state === "failed"
              ? "ไม่สำเร็จ"
              : j.recovering
                ? "ต้องตรวจสอบงานเดิม"
                : "งานด่วนยังไม่มีผู้รับ"}{" "}
            · {j.title}
          </span>
          <CaretRight className="ml-auto shrink-0" />
        </button>
      ))}
      <div className="grid grid-cols-3 gap-2">
        {tabs.slice(0, 3).map((title, i) => (
          <button
            type="button"
            key={title}
            className={
              "rounded-xl border px-1 py-3 text-sm sm:text-base " +
              (active === i
                ? "border-primary-orange/80 bg-orange-500/10"
                : "border-glass-border bg-black/20 hover:bg-white/10")
            }
            aria-pressed={active === i}
            onClick={() => {
              setLimit(3);
              setTab(i);
            }}
          >
            {title}
            <span
              className={
                "mt-1 block text-2xl font-medium tabular-nums " +
                (i === 0 && pending.length ? "text-purple-200" : "text-white")
              }
            >
              {groups[i]?.length}
            </span>
          </button>
        ))}
      </div>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-medium">{tabs[active]}</h3>
        <button
          type="button"
          onClick={() => {
            setLimit(3);
            setTab(3);
          }}
          aria-pressed={active === 3}
          className="min-h-11 text-sm text-orange-300"
        >
          {tabs[3]} ({groups[3]?.length})
        </button>
      </div>
      {active !== 0 && !!pending.length && (
        <button
          type="button"
          className="mb-2 min-h-11 w-full rounded-lg bg-purple-500/15 px-3 text-left text-purple-200"
          onClick={() => setTab(0)}
        >
          รอคุณนนท์ตัดสินใจ {pending.length} เรื่อง →
        </button>
      )}
      {!group.length && (
        <p className="py-3 text-center text-zinc-300">
          ยังไม่มีรายการในหมวดนี้
        </p>
      )}
      <ul className="divide-y divide-white/10">
        {group.slice(0, limit).map((job) => (
          <li key={job.id}>
            <button
              type="button"
              className="flex w-full items-center gap-2 rounded-xl py-3 hover:bg-white/5"
              onClick={() => select(job)}
            >
              <JobSummary job={job} />
              <CaretRight className="shrink-0 text-orange-300" size={18} />
            </button>
          </li>
        ))}
      </ul>
      {limit < group.length && (
        <button
          type="button"
          className={secondary + " mb-3 w-full"}
          onClick={() => setLimit(limit + 10)}
        >
          ดูเพิ่มเติม
        </button>
      )}
      {selected && <Order item={selected} close={() => select(undefined)} />}
    </div>
  );
}

export function WorkHome() {
  const work = useWork();
  const [login, setLogin] = useState(false);
  if (!work) return null;
  const owner = work.feed?.owner;
  const canLogin = work.feed && work.feed.ownerEnabled !== false && !owner;
  return (
    <section
      className="glass-card mx-auto mb-8 max-w-3xl rounded-3xl p-4 sm:p-6"
      aria-label="ศูนย์รับงาน"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-xl font-medium">
          <ListChecks weight="duotone" className="text-orange-300" size={24} />{" "}
          ศูนย์รับงาน
        </h2>
        {owner ? (
          <button
            type="button"
            className="min-h-11 text-sm text-zinc-300"
            onClick={() => {
              ownerLogout();
              void work.reload(true);
            }}
          >
            ออกจากโหมดเจ้าของ
          </button>
        ) : (
          canLogin && (
            <button
              type="button"
              className="inline-flex min-h-11 items-center gap-1 text-sm text-zinc-300"
              onClick={() => setLogin(true)}
            >
              <Key /> สำหรับเจ้าของ
            </button>
          )
        )}
      </div>
      {work.feed && !owner && <NightDigest feed={work.feed} />}
      {canLogin && (
        <button
          type="button"
          onClick={() => setLogin(true)}
          className="mb-4 flex min-h-14 w-full items-center gap-3 rounded-2xl border border-violet-300/25 bg-violet-400/[0.07] px-4 text-left text-violet-100"
        >
          <MoonStars size={23} weight="duotone" />
          <span>
            ดูรายงานกะกลางคืน{" "}
            <span className="block text-sm text-zinc-300">
              ยืนยันตัวตนเจ้าของเพื่อดูผลงานและ PR
            </span>
          </span>
          <CaretRight className="ml-auto" />
        </button>
      )}
      {work.stale && (
        <p role="alert" className="mb-3 text-amber-200">
          โหลดข้อมูลล่าสุดไม่ได้{" "}
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => void work.reload()}
          >
            ลองใหม่
          </button>
        </p>
      )}
      {work.feed?.intakeEnabled === false ? (
        <p className="mb-3 text-zinc-300">ปิดรับงานชั่วคราว</p>
      ) : (
        work.feed?.dispatchEnabled === false && (
          <p className="mb-3 text-zinc-300">{manualNotice}</p>
        )
      )}
      {work.feed?.owner && <Inbox feed={work.feed} />}
      <div className="mt-3 flex flex-wrap gap-2">
        {work.feed && work.feed.intakeEnabled !== false && (
          <Link
            href="/dashboard/jobs/new"
            className={primary + " flex-1 whitespace-nowrap"}
          >
            <Plus weight="bold" />
            {intakeTitle(work.feed)}
          </Link>
        )}
        <Link
          href="/dashboard/jobs"
          className={secondary + " flex-1 whitespace-nowrap"}
        >
          รายการงาน
        </Link>
      </div>
      {login && canLogin && (
        <Login
          key={String(work.feed?.personalCode)}
          close={() => setLogin(false)}
        />
      )}
    </section>
  );
}
