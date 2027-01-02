import {
  patrolTopic,
  reportReason,
} from "../../../scripts/work-center/report-labels.mjs";
import { topic } from "./discord-topic";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db } from "~/server/db";
import { event } from "./store";

const positive = z.number().int().positive().max(2147483647);
const subject = z.enum(["mobile", "dashboard", "web", "event", "other"]);
export const change = z
  .object({
    id: positive,
    version: positive,
    system: subject,
    phase: z.enum(["started", "review", "blocked", "failed", "completed"]),
    pr: positive.max(999999999).optional(),
  })
  .strict()
  .refine((x) => (x.phase === "review") === (x.pr !== undefined));
export const lookup = z.object({ id: positive }).strict();
export const command = z.discriminatedUnion("action", [
  z
    .object({ action: z.literal("take"), compact: z.boolean().optional() })
    .strict(),
  z
    .object({
      action: z.literal("settle"),
      receipt: z.string().uuid(),
      result: z.enum([
        "sent",
        "retry",
        "unknown",
        "rejected",
        "edited",
        "grouped",
      ]),
      message: z
        .string()
        .regex(/^\d{17,21}$/)
        .optional(),
      target: z
        .string()
        .regex(/^\d{17,21}$/)
        .optional(),
      delay: positive.max(86400).optional(),
    })
    .strict(),
]);
type Ack = Extract<z.infer<typeof command>, { action: "settle" }>;
function conflict(): never {
  throw Error("CONFLICT");
}
type Ticket = {
  id: number;
  system: string;
  version: number;
  state: string;
  updated: Date;
};
export async function ticket(id: number) {
  const [row] = await db.$queryRaw<
    Ticket[]
  >`SELECT id,version,state,system,updated FROM work_center.job WHERE id=${id}`;
  return row ?? conflict();
}
export async function chat(input: z.infer<typeof change>) {
  const { id, system, version, phase, pr } = input;
  const summary = {
    started: "กำลังดำเนินการผ่าน Chat",
    review: "รอรีวิว PR #" + pr + " · ยังไม่ได้รวมโค้ด",
    blocked: "รอเจ้าของตัดสินใจใน Chat",
    failed: "ทำงานไม่สำเร็จ ตรวจรายละเอียดใน Chat",
    completed: "ดำเนินการเสร็จแล้วผ่าน Chat",
  }[phase];
  const state = phase === "completed" || phase === "failed" ? phase : "paused";
  const kind =
    phase === "started"
      ? "chat_start"
      : phase === "blocked"
        ? "chat_decision"
        : state;
  return db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<
      (Ticket & {
        recovering: boolean;
        summary: string;
        previous: string;
        proposal: unknown;
      })[]
    >`
 SELECT j.id,j.system,j.state,j.version,j.recovering,j.summary,j.proposal,e.kind AS previous
 FROM work_center.job j JOIN work_center.event e ON e.job_id=j.id AND e.version=j.version
 WHERE j.id=${id} AND j.system=${system} FOR UPDATE OF j`;
    if (!row) conflict();
    if (
      row.summary === summary &&
      row.state === state &&
      (row.version === version || row.version === version + 1)
    )
      return { id, version: row.version };
    if (
      row.version !== version ||
      row.recovering ||
      row.previous === "pause" ||
      !["queued", "decision", "paused"].includes(row.state)
    )
      conflict();
    const repo = {
      mobile: "mobile",
      dashboard: "dashboard",
      event: "event",
      web: "front",
      other: "",
    }[system];
    if (pr && !repo) conflict();
    const link = pr
      ? "https://github.com/mojisejr/jaothui-" + repo + "/pull/" + pr + "\n"
      : "";
    const [saved] = await tx.$queryRaw<
      { id: number; version: number }[]
    >`UPDATE work_center.job SET
 version=version+1,state=${state},updated=clock_timestamp(),summary=${summary},
 checkpoint=${link}||checkpoint||chr(10)||${"Chat · " + summary},proposal=NULL,decision_until=NULL,approval=NULL
 WHERE id=${id} AND version=${version} RETURNING id,version`;
    if (!saved) conflict();
    await event(tx, saved, "oracle-chat", kind, summary, {
      phase,
      pr,
      previousProposal: row.proposal,
    });
    return saved;
  });
}

function reportContext(
  source: string,
  event: { kind: string; actor: string; text: string },
) {
  const { kind, actor, text } = event;
  const who =
    kind === "submitted"
      ? source === "team"
        ? "team"
        : source === "owner"
          ? "owner"
          : "night"
      : actor === "oracle-chat"
        ? "chat"
        : actor === "owner"
          ? "owner"
          : source === "team"
            ? "business"
            : "night";
  const reason = reportReason(kind, text);
  return { actor: who, ...(reason ? { reason } : {}) };
}
type Envelope = {
  id: number;
  kind: string;
  job: number;
  system: string;
  receipt: string;
  occurredAt: Date;
  pr: number | null;
  history: ({ kind: string; message: string } & ReturnType<
    typeof reportContext
  >)[];
  urgent: boolean;
};
export async function reserve(compact = false) {
  return db.$transaction(async (tx) => {
    // An abandoned send might already be visible. Never post it a second time.
    await tx.$executeRaw`WITH lost AS (
 UPDATE work_center.delivery SET status='review' WHERE status='sending' AND due<=now() RETURNING event_id)
 INSERT INTO work_center.event(actor,kind,text)
 SELECT 'discord','delivery_review','ยืนยันการส่ง Discord ไม่ได้ · JT-'||lpad(e.job_id::text,5,'0')||' · เหตุการณ์ '||e.id
 FROM lost JOIN work_center.event e ON e.id=lost.event_id`;
    const [row] = await tx.$queryRaw<
      (Envelope & {
        actor: string;
        source: string;
        superseded: boolean;
        text: string;
        title: string;
        category: string;
      })[]
    >`
 WITH picked AS (
 SELECT d.event_id FROM work_center.delivery d JOIN work_center.event e ON e.id=d.event_id
 WHERE d.status='pending' AND d.due<=now() AND NOT EXISTS(
 SELECT 1 FROM work_center.delivery prior JOIN work_center.event p ON p.id=prior.event_id
 WHERE p.job_id=e.job_id AND p.version<e.version AND prior.status IN ('pending','sending'))
 ORDER BY d.event_id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
 ), changed AS (
 UPDATE work_center.delivery d SET status='sending',attempts=attempts+1,receipt=${randomUUID()}::uuid,due=now()+interval '120 seconds'
 FROM picked WHERE d.event_id=picked.event_id RETURNING d.event_id,d.receipt)
 SELECT e.id,e.created AS "occurredAt",e.kind,e.actor,e.text,e.job_id AS job,j.version>e.version AS superseded,j.source,j.system,j.urgent,j.title,j.kind AS category,c.receipt FROM changed c
 JOIN work_center.event e ON c.event_id=e.id JOIN work_center.job j ON j.id=e.job_id`;
    if (!row) return null;
    const { actor, source, superseded, text, title, category, ...safe } = row;
    const context = reportContext(source, { actor, kind: row.kind, text });
    const past = await tx.$queryRaw<
      {
        kind: string;
        actor: string;
        text: string;
        target: string | null;
        message: string | null;
        num: string | null;
      }[]
    >`
      SELECT e.kind,e.actor,e.text,d.target_id AS target,d.message_id AS message,COALESCE(e.detail->>'pr',
        substring(e.text from '^รอรีวิว PR #([1-9][0-9]{0,8}) · ยังไม่ได้รวมโค้ด$')) AS num
      FROM work_center.event e LEFT JOIN work_center.delivery d ON e.id=d.event_id
      WHERE e.job_id=${row.job} AND e.id<=${row.id} ORDER BY e.id DESC`;
    const valid = (n: string | null) => n && /^[1-9][0-9]{0,8}$/.test(n);
    const direct = past[0]?.num;
    const latest = past.find((p) => valid(p.num))?.num;
    const pr = latest ? Number(latest) : null;
    // When the first PR appears, update the earlier Discord messages in place.
    const history: Envelope["history"] = [];
    if (!compact && valid(direct ?? null)) {
      for (const prev of past.slice(1)) {
        if (valid(prev.num)) break;
        if (prev.message)
          history.push({
            kind: prev.kind,
            message: prev.message,
            ...reportContext(source, prev),
          });
      }
    }
    // A short escalation has its own receipt. Never edit it as the job card.
    const target = past.find((p) => p.message && !p.target)?.message;
    const critical = ["restored", "uncertain"].includes(context.reason ?? "");
    const actionable = [
      "decision",
      "chat_decision",
      "failed",
      "paused",
    ].includes(row.kind);
    const previous = past[1];
    const repeated =
      previous &&
      previous.kind === row.kind &&
      previous.num === past[0]?.num &&
      reportReason(previous.kind, previous.text) === context.reason;
    const quiet =
      !critical &&
      (superseded || (!target && source === "oracle" && !actionable));
    const mode = quiet
      ? "grouped"
      : !target
        ? "post"
        : actionable && !repeated && context.reason !== "reserve"
          ? "alert"
          : "edit";
    return {
      ...safe,
      ...(compact ? { mode, ...(target && !quiet ? { target } : {}) } : {}),
      ...context,
      ...(context.reason === "restored" || context.reason === "uncertain"
        ? { rollback: context.reason }
        : {}),
      topic:
        (source === "oracle" ? patrolTopic(title) : undefined) ??
        topic(title, category),
      pr,
      history,
      review: context.reason === "review",
    };
  });
}

export async function settle({ receipt, result, message, delay, target }: Ack) {
  if (
    (result === "sent") !== !!message ||
    (result === "edited" && !target) ||
    (target !== undefined && result !== "sent" && result !== "edited") ||
    (target !== undefined && target === message)
  )
    conflict();
  return db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<
      {
        event_id: number;
        attempts: number;
        status: string;
        message_id: string | null;
        target_id: string | null;
      }[]
    >`
 SELECT event_id,attempts,status,message_id,target_id FROM work_center.delivery WHERE receipt=${receipt}::uuid FOR UPDATE`;
    if (!row) conflict();
    const delivered =
      result === "sent" || result === "grouped" || result === "edited";
    if (
      delivered &&
      row.status === result &&
      (message ?? null) === row.message_id &&
      (target ?? null) === row.target_id
    )
      return;
    if (target) {
      const [original] = await tx.$queryRaw<{ message_id: string }[]>`
        SELECT d.message_id FROM work_center.delivery d
        JOIN work_center.event prior ON prior.id=d.event_id
        JOIN work_center.event current_event ON current_event.id=${row.event_id}
        WHERE prior.job_id=current_event.job_id AND prior.version<current_event.version
          AND d.status='sent' AND d.target_id IS NULL ORDER BY prior.version DESC LIMIT 1`;
      if (original?.message_id !== target) conflict();
    }
    if (row.status === "pending" && result === "retry") return;
    if (row.status !== "sending" && !(row.status === "review" && delivered))
      conflict();
    const status = delivered
      ? result
      : result === "retry" && row.attempts < 8
        ? "pending"
        : "review";
    const seconds = Math.max(
      delay ?? 1,
      Math.min(3600, 15 * 2 ** row.attempts),
    );
    await tx.$executeRaw`UPDATE work_center.delivery SET status=${status},target_id=${target ?? null},message_id=${message ?? null},
 sent_at=CASE WHEN ${status} IN ('sent','edited') THEN now() ELSE NULL END,due=now()+make_interval(secs=>${seconds}::double precision)
 WHERE event_id=${row.event_id}`;
    if (status === "review")
      await tx.$executeRaw`INSERT INTO work_center.event(actor,kind,text)
 SELECT 'discord','delivery_review','ตรวจการแจ้งเตือน Discord · JT-'||lpad(job_id::text,5,'0')||' · เหตุการณ์ '||id
 FROM work_center.event WHERE id=${row.event_id}`;
  });
}
