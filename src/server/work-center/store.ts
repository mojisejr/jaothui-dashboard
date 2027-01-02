import { createHash, randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { db } from "~/server/db";
import type {
  Claim,
  Decision,
  Feed,
  Finish,
  Intake,
  Job,
  Notice,
  Proposal,
  Source,
  ShiftDigest,
  State,
} from "~/work-center/types";

type Tx = Prisma.TransactionClient;
type Row = Pick<
  Job,
  | "id"
  | "source"
  | "version"
  | "title"
  | "system"
  | "kind"
  | "urgent"
  | "state"
  | "summary"
> & {
  note: string;
  images: string[];
  checkpoint: string;
  recovering: boolean;
  prioritized: boolean;
  created: Date;
  updated: Date;
  proposal: Proposal | null;
  decision_until: Date | null;
  approval: Job["approval"] | null;
  lease_until: Date | null;
  worker: string | null;
};
function conflict(): never {
  throw new Error("CONFLICT");
}
const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

// The event doubles as a durable inbox. NOTIFY is a wake-up hint with no
// user data. It is only delivered if the transaction commits.
export async function event(
  tx: Tx,
  row: Pick<Job, "id" | "version">,
  actor: string,
  kind: string,
  text: string,
  detail: unknown = {},
) {
  await tx.$executeRaw`INSERT INTO work_center.event (job_id,version,actor,kind,text,detail)
  VALUES (${row.id},${row.version},${actor},${kind},${text},${JSON.stringify(detail)}::jsonb)`;
  await tx.$executeRaw`SELECT pg_notify('jt_work_center', ${String(row.id)})`;
}

export async function submit(
  source: Source,
  data: Intake,
): Promise<{ id: number }> {
  const { title, kind, system, note, images, urgent, key } = data;
  const fingerprint = digest(
    JSON.stringify([title, kind, system, note, images, urgent]),
  );
  return db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<
      { id: number; version: number }[]
    >`INSERT INTO work_center.job
      (source,request_key,fingerprint,title,kind,system,note,images,urgent)
      VALUES (${source},${key}::uuid,${fingerprint},${title},${kind},${system},${note},${images}::text[],${urgent})
      ON CONFLICT (source,request_key) DO NOTHING RETURNING id,version`;
    if (!row) {
      const [prior] = await tx.$queryRaw<
        { id: number }[]
      >`SELECT id FROM work_center.job WHERE source=${source} AND request_key=${key}::uuid AND fingerprint=${fingerprint}`;
      return prior ?? conflict();
    }
    await event(tx, row, source, "submitted", "รับงานแล้ว · " + title);
    return { id: row.id };
  });
}

function present(row: Row, owner: boolean, now: Date): Job {
  const expired = row.decision_until !== null && row.decision_until <= now;
  const offline = row.lease_until !== null && row.lease_until <= now;
  const { id, version, source, title, kind, system, urgent, created, updated } =
    row;
  const out: Job = {
    id,
    version,
    source,
    title,
    kind,
    system,
    urgent,
    created: created.toISOString(),
    updated: updated.toISOString(),
    state: expired || offline ? "paused" : row.state,
    summary: expired
      ? "ข้อเสนอหมดอายุ รอตรวจใหม่"
      : offline
        ? "ขาดการติดต่อ รอตรวจงานเดิม"
        : row.summary,
  };
  if (owner) {
    out.note = row.note;
    out.images = row.images;
    out.checkpoint = row.checkpoint;
    if (row.recovering || offline) out.recovering = true;
    if (row.proposal && row.decision_until && !expired) {
      out.proposal = row.proposal;
      out.decisionExpires = row.decision_until.toISOString();
    }
    if (
      row.approval &&
      Date.parse(row.approval.expires) > now.getTime() &&
      !offline
    )
      out.approval = row.approval;
  }
  return out;
}

// Everyone here already has Dashboard access. Project only counters from the worker
// report. Never forward report text, notes, job identifiers or links to staff.
function digestReport(row?: {
  text: string;
  created: Date;
}): ShiftDigest | undefined {
  if (!row) return;
  const { text, created } = row;
  const header =
    /^กะ ([1-9]\d{0,6})(?:\/3)? · \d{4}-\d{2}-\d{2}(?: · |\n|$)/.exec(text);
  if (!header) return;
  const stats =
    /^ตรวจโค้ด (\d{1,3}) รอบ · เปิด PR (\d{1,4}) รายการ · รอตัดสินใจ (\d{1,4}) งาน$/m.exec(
      text,
    );
  const checks =
    text.match(
      /^(?:หน้าเว็บ|หน้า Dashboard|หน้างาน|ข่าวในแอป|เวอร์ชันสโตร์) · (?:ผ่าน · \d+ ms|ตรวจไม่ผ่าน .*)$/gm,
    ) ?? [];
  const calls = /^เรียก AI (\d{1,5}) ครั้ง • /m.exec(text);
  const latency =
    /^JT-\d+ • รอบขอรับงานใช้เวลา (\d{1,7}) มิลลิวินาที วัดที่ตัวรับงาน 1 ครั้ง$/m.exec(
      text,
    );
  const errors = /^(\d{1,4}) ครั้งที่ตรวจไม่สำเร็จ$/m.exec(text);
  return {
    created: created.toISOString(),
    day: Number(header[1]),
    ...(stats && {
      audits: Number(stats[1]),
      prs: Number(stats[2]),
      decisions: Number(stats[3]),
    }),
    ...(calls && { calls: Number(calls[1]) }),
    ...(latency && { latency: Number(latency[1]) }),
    ...(errors && { errors: Number(errors[1]) }),
    checked: checks.length,
    passed: checks.filter((line) => line.includes(" · ผ่าน · ")).length,
    reserved: /^หยุดเพื่อสำรองโควตา 50%$/m.test(text),
    blocked: /^มีรายการที่ยังยืนยันผลไม่ได้/m.test(text),
  };
}

export async function feed(owner: boolean): Promise<Feed> {
  return db.$transaction(
    async (tx) => {
      const [{ stamp: now }] = await tx.$queryRaw<
        [{ stamp: Date }]
      >`SELECT now() AS stamp`;
      const rows = owner
        ? await tx.$queryRaw<Row[]>`
      SELECT * FROM work_center.job
      WHERE state NOT IN ('completed','failed','cancelled') OR id IN
       (SELECT id FROM work_center.job WHERE state IN ('completed','failed','cancelled') ORDER BY updated DESC,id DESC LIMIT 100)
      ORDER BY updated DESC,id DESC`
        : await tx.$queryRaw<
            Row[]
          >`SELECT id,version,source,title,kind,system,urgent,created,updated,state,summary,decision_until,lease_until
      FROM work_center.job WHERE source='team' ORDER BY updated DESC,id DESC LIMIT 100`;
      const notices: Notice[] = [];
      let shiftDigest: ShiftDigest | undefined;
      let activeInspections = 0;
      if (owner) {
        const events = await tx.$queryRaw<
          {
            id: number;
            job_id: number | null;
            kind: string;
            text: string;
            created: Date;
            read: boolean;
          }[]
        >`
      SELECT id,job_id,kind,text,created,read_at IS NOT NULL AS "read" FROM work_center.event
      WHERE read_at IS NULL OR id IN (SELECT id FROM work_center.event ORDER BY id DESC LIMIT 100)
        OR id = (SELECT id FROM work_center.event WHERE kind='report' ORDER BY id DESC LIMIT 1)
      ORDER BY id DESC`;
        for (const { job_id, created, ...rest } of events)
          notices.push({
            ...rest,
            jobId: job_id ?? undefined,
            created: created.toISOString(),
          });
      } else {
        const [latest] = await tx.$queryRaw<
          { text: string | null; created: Date | null; active: number }[]
        >`
        SELECT r.text,r.created,j.active FROM
          (SELECT count(*)::int AS active FROM work_center.job
           WHERE source='oracle' AND state='active' AND lease_until>now()) j
        LEFT JOIN (SELECT text,created FROM work_center.event WHERE actor='worker' AND kind='report' ORDER BY id DESC LIMIT 1) r ON true`;
        activeInspections = latest?.active ?? 0;
        if (latest?.text && latest.created)
          shiftDigest = digestReport({
            text: latest.text,
            created: latest.created,
          });
      }
      return {
        ...(shiftDigest && { shiftDigest }),
        ...(activeInspections && { activeInspections }),
        owner,
        now: now.toISOString(),
        jobs: rows.map((row) => present(row, owner, now)),
        notices,
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

// A receipt must always resolve to the original bytes. Serialize quota checks
// across uploads; take a fresh snapshot after acquiring the transaction lock.
const evidenceLimit = 100 * 1024 * 1024;
export async function putEvidence(path: string, bytes: Buffer): Promise<void> {
  await db.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(583401,31004)`;
      const [prior] = await tx.$queryRaw<{ identical: boolean }[]>`
      SELECT bytes = ${bytes}::bytea AS identical FROM work_center.evidence WHERE path=${path}`;
      if (prior) {
        if (!prior.identical) conflict();
        return;
      }
      const inserted = await tx.$executeRaw`
      INSERT INTO work_center.evidence(path, bytes)
      SELECT ${path}, ${bytes}::bytea
      WHERE (SELECT coalesce(sum(octet_length(bytes)),0) FROM work_center.evidence)
        <= ${evidenceLimit - bytes.length}`;
      if (inserted !== 1) conflict();
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

// Owner authentication and job attachment lookup are required before reading.
export async function readEvidence(path: string): Promise<Buffer> {
  const [result] = await db.$queryRaw<{ bytes: Uint8Array }[]>`
    SELECT bytes FROM work_center.evidence WHERE path=${path}`;
  if (!result) conflict();
  return Buffer.from(result.bytes);
}

// Owner authentication is required in the HTTP handler.
export async function getImage(id: number, index: number): Promise<string> {
  if (!Number.isInteger(index) || index < 0 || index >= 3) conflict();
  const [result] = await db.$queryRaw<
    { path: string | null }[]
  >`SELECT images[${index + 1}::int] AS path FROM work_center.job WHERE id=${id}`;
  return result?.path ?? conflict();
}
export async function readNotices(ids: number[]): Promise<void> {
  if (!ids.length) return;
  await db.$executeRaw`UPDATE work_center.event SET read_at=now() WHERE id=ANY(${ids}::int[]) AND read_at IS NULL`;
}
export async function report(text: string): Promise<void> {
  await db.$executeRaw`INSERT INTO work_center.event(actor,kind,text) VALUES('worker','report',${text})`;
}

// The version pins the exact proposal and SHA recorded at finish. Recheck
// against the working tree before exercising an approval.
export async function decide(data: Decision): Promise<void> {
  const { id, version, choice, comment } = data;
  await db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<
      Row[]
    >`SELECT * FROM work_center.job WHERE id=${id} AND version=${version} FOR UPDATE`;
    if (!row) conflict();
    const [{ stamp: now }] = await tx.$queryRaw<
      [{ stamp: Date }]
    >`SELECT clock_timestamp() AS stamp`;
    const expired = row.decision_until !== null && row.decision_until <= now;
    const offline = row.lease_until !== null && row.lease_until <= now;
    let state: State = "queued";
    let summary: string;
    let approval: Job["approval"];
    switch (choice) {
      case "approve":
      case "revise":
      case "reject":
        if (
          row.state !== "decision" ||
          !row.proposal ||
          !row.decision_until ||
          expired
        )
          conflict();
        if (choice === "approve") {
          approval = {
            version,
            scope: row.proposal.scope,
            sha: row.proposal.sha,
            expires: row.decision_until.toISOString(),
          };
          summary = "อนุมัติข้อเสนอแล้ว รอดำเนินการ";
        } else if (choice === "revise") {
          summary = "ขอปรับเพิ่มเติม";
        } else {
          state = "cancelled";
          summary = "ไม่อนุมัติข้อเสนอ";
        }
        break;
      case "prioritize":
        if (row.state !== "queued") conflict();
        summary = "จัดลำดับงานก่อนแล้ว";
        break;
      case "pause":
        if (row.state !== "queued") conflict();
        state = "paused";
        summary = "พักงานไว้ก่อน";
        break;
      case "resume":
        if (!expired && !offline && !["paused", "failed"].includes(row.state))
          conflict();
        summary = "รอทีมตรวจสอบงานเดิม";
        break;
      case "cancel":
        if (
          row.recovering ||
          !["decision", "paused", "queued", "failed"].includes(row.state)
        )
          conflict();
        state = "cancelled";
        summary = "ยกเลิกรายการแล้ว";
        break;
      default:
        conflict();
    }
    const [saved] = await tx.$queryRaw<
      { id: number; version: number }[]
    >`UPDATE work_center.job
   SET version=version+1,updated=clock_timestamp(),state=${state},summary=${summary},
   approval=${approval ? JSON.stringify(approval) : null}::jsonb,proposal=NULL,decision_until=NULL,
   checkpoint=${row.checkpoint + "\n" + JSON.stringify({ owner: choice, comment, version })},
   prioritized=${choice === "prioritize" || row.prioritized},
   worker=NULL,lease_digest=NULL,lease_until=NULL,recovering=${offline || row.recovering}
   WHERE id=${id} AND version=${version} RETURNING id,version`;
    if (!saved) conflict();
    await event(tx, saved, "owner", choice, summary, {
      ...data,
      proposal: row.proposal,
      approval,
    });
  });
}
export async function businessWaiting() {
  const [row] = await db.$queryRaw<{ waiting: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM work_center.job WHERE source='team' AND
      ((state='active' AND lease_until<=clock_timestamp()) OR
       (state='queued' AND NOT EXISTS (SELECT 1 FROM work_center.job busy
         WHERE busy.state='active' AND busy.system=job.system)))
  ) AS waiting`;
  return row!.waiting;
}

export async function claim(
  night: boolean,
  worker: string,
): Promise<Claim | null> {
  const lease = randomBytes(32).toString("hex");
  return db.$transaction(async (tx) => {
    // Serialize selection only. One active job per target across all consumers.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(583401,31003)`;
    const [claimed] = await tx.$queryRaw<Row[]>`
    WITH picked AS (
      SELECT j.id FROM work_center.job j
      WHERE ((${night} AND j.source IN ('owner','oracle'))
        OR (NOT ${night} AND j.source='team'))
        AND ((j.state='active' AND j.lease_until<=clock_timestamp())
          OR (j.state='queued' AND NOT EXISTS (
            SELECT 1 FROM work_center.job busy WHERE busy.state='active' AND busy.system=j.system)))
      ORDER BY (j.state='active') DESC,j.urgent DESC,j.prioritized DESC,(j.approval IS NOT NULL) DESC,
        (j.created<now()-interval '48 hours') DESC,
        CASE j.source WHEN 'owner' THEN 0 WHEN 'team' THEN 1 ELSE 2 END,
        j.created,j.id
      LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE work_center.job j SET lease_digest=${digest(lease)},worker=${worker},
    recovering=(j.state='active' OR j.recovering),
    approval=CASE WHEN j.state='active' OR (j.approval->>'expires')::timestamptz <= clock_timestamp() THEN NULL ELSE j.approval END,
    lease_until=clock_timestamp()+interval '120 seconds',version=j.version+1,
    state='active',updated=clock_timestamp(),
    summary=CASE WHEN j.state='active' OR j.recovering THEN 'กำลังตรวจสอบงานเดิม' ELSE 'กำลังดำเนินการ' END
    FROM picked WHERE j.id=picked.id RETURNING j.*`;
    if (!claimed) return null;
    await event(
      tx,
      claimed,
      worker,
      claimed.recovering ? "recovery" : "claimed",
      claimed.summary,
      { night },
    );
    return { job: present(claimed, true, claimed.updated), lease };
  });
}
export async function leaseForLane(
  id: number,
  lease: string,
  night: boolean,
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ valid: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM work_center.job
      WHERE id=${id} AND state='active' AND lease_digest=${digest(lease)}
        AND lease_until>clock_timestamp()
        AND ((${night} AND source IN ('owner','oracle')) OR (NOT ${night} AND source='team'))
    ) AS valid`;
  return row?.valid === true;
}
export async function heartbeat(id: number, lease: string): Promise<void> {
  const count =
    await db.$executeRaw`UPDATE work_center.job SET lease_until=clock_timestamp()+interval '120 seconds'
 WHERE id=${id} AND state='active' AND lease_digest=${digest(lease)} AND lease_until>clock_timestamp()`;
  if (count !== 1) conflict();
}
// Fixed milestones only. Never expose model output or ticket contents in the channel.
const milestones = {
  testing: "กำลังทดสอบโค้ดในสำเนาแยก",
  preview: "เปิด PR แล้ว กำลังตรวจผลทดสอบก่อนรวมโค้ด",
  promote: "ผ่าน staging กำลังตรวจ PR เข้า main",
  deploying: "รวมเข้า main แล้ว กำลังตรวจระบบจริง",
};
export async function progress(
  id: number,
  lease: string,
  phase: keyof typeof milestones,
  pr?: number,
) {
  await db.$transaction(async (tx) => {
    const summary = milestones[phase] + (pr ? " · PR #" + pr : "");
    const [row] = await tx.$queryRaw<Row[]>`UPDATE work_center.job SET
      summary=${summary},version=version+1,updated=clock_timestamp()
      WHERE id=${id} AND state='active' AND NOT recovering AND approval IS NULL
      AND lease_digest=${digest(lease)} AND lease_until>clock_timestamp() RETURNING *`;
    if (!row?.worker) conflict();
    await event(tx, row, row.worker, phase, summary, { pr });
  });
}
export async function finish(data: Finish): Promise<void> {
  const { id, state, summary, checkpoint, proposal, lease } = data;
  if ((state === "decision") !== !!proposal) conflict();
  await db.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<Row[]>`SELECT * FROM work_center.job
    WHERE id=${id} AND state='active' AND lease_digest=${digest(lease)} FOR UPDATE`;
    if (!row || !row.worker) conflict();
    const [saved] = await tx.$queryRaw<Row[]>`UPDATE work_center.job
   SET state=${state},summary=${summary},checkpoint=${checkpoint},
    version=version+1,updated=clock_timestamp(),approval=NULL,
    proposal=${proposal ? JSON.stringify(proposal) : null}::jsonb,
    decision_until=CASE WHEN ${state === "decision"} THEN clock_timestamp()+interval '24 hours' ELSE NULL END,
    worker=NULL,lease_digest=NULL,lease_until=NULL,recovering=false
    WHERE id=${id} AND lease_until>clock_timestamp() RETURNING *`;
    if (!saved) conflict();
    await event(tx, saved, row.worker, state, summary, {
      checkpoint,
      proposal,
      approval: row.approval,
    });
  });
}
