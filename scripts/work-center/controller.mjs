import { patrolTopic, reportReason } from "./report-labels.mjs";
import { createHash } from "node:crypto";
import { patrolSpec, authorizePatrol, slots } from "./night.mjs";
import { baseline } from "./baseline.mjs";
// Single-writer state. The DB lease is authoritative even if this Mac loses its journal.
export const RESERVE_PERCENT = 50;
const MINUTE = 60000;
const DAY = 1440 * MINUTE;
export function windowAt(start, now, continuous = false) {
  const utc = Date.parse(start + "T00:00:00+07:00");
  if (
    !/^\d{4}-\d\d-\d\d$/.test(start) ||
    !Number.isFinite(now) ||
    !Number.isFinite(utc) ||
    new Date(utc + 420 * MINUTE).toISOString().slice(0, 10) !== start
  )
    throw Error("invalid start");
  const elapsed = now - utc,
    index = Math.floor(elapsed / DAY),
    day = index + 1,
    minute = Math.floor((elapsed - index * DAY) / MINUTE);
  const mode =
    elapsed < 0
      ? "early"
      : !continuous && elapsed >= 2 * DAY + 180 * MINUTE
        ? "closed"
        : minute < 150
          ? "night"
          : minute < 180
            ? "report"
            : "urgent";
  return {
    mode,
    day,
    minute,
    deadline:
      utc +
      index * DAY +
      (mode === "night" ? 160 : mode === "report" ? 180 : 1440) * MINUTE,
  };
}
// This is an eligibility check only. An agent cannot use its own output as evidence.
export function releaseAllowed(w, e) {
  return (
    w.mode === "night" &&
    [2, 3].includes(w.day) &&
    w.minute < 120 &&
    e?.system === "dashboard" &&
    e.risk === "green" &&
    Boolean(e.writer && e.reviewer && e.reviewer !== e.writer) &&
    ["approvals", "checks", "clean", "rollback", "monitor", "quota"].every(
      (key) => e[key] === true,
    )
  );
}
// Polls and preflight establish a fresh baseline. Only meter deltas across an
// attempted analysis belong to the pilot, including calls with no result.
export function charge(
  ledger,
  day,
  sample,
  now,
  includeDelta = true,
  weekly = false,
) {
  if (
    !sample ||
    ![sample.time, sample.reset, sample.minFree, sample.used].every(
      Number.isFinite,
    ) ||
    sample.time > now ||
    now - sample.time > MINUTE ||
    sample.used < 0 ||
    sample.used > 100 ||
    sample.minFree > 100 - sample.used ||
    (weekly
      ? sample.used >= 100 - RESERVE_PERCENT || sample.minFree <= 0
      : sample.minFree <= RESERVE_PERCENT) ||
    sample.reset <= now ||
    (ledger.last && // Subscription reset times can differ by a second across requests.
      // Pin the first value so repeated rounding cannot extend the period.
      (Math.abs((ledger.resetAnchor ?? ledger.last.reset) - sample.reset) >
        2000 ||
        ledger.last.used > sample.used ||
        ledger.last.time > sample.time))
  )
    throw Error("usage unknown");
  if (ledger.day !== day) {
    ledger.day = day;
    ledger.current = 0;
  }
  const delta =
    includeDelta && ledger.last && ledger.previousDay === day
      ? sample.used - ledger.last.used
      : 0;
  ledger.previousDay = day;
  ledger.resetAnchor ??= ledger.last?.reset ?? sample.reset;
  ledger.last = sample;
  ledger.current += delta;
  ledger.total = (ledger.total ?? 0) + delta;
  if (weekly) return "go";
  return ledger.current >= 1 || ledger.total >= 3
    ? "stop"
    : ledger.current >= 0.5 || ledger.total >= 2.5
      ? "warn"
      : "go";
}
export function rolesFor(job, day) {
  const lead = job.kind === "bug" ? "Reliability" : "Performance";
  return job.source === "team" || job.urgent || day === 1
    ? [lead]
    : [lead, "Quality"];
}
const paused = (reason, checkpoint) => ({
  state: "paused",
  summary: reason,
  checkpoint,
});
export const DIAGNOSTIC_SCOPE =
  "ตรวจสอบและจัดทำข้อเสนอเพิ่มเติมเท่านั้น ห้ามแก้หรือปล่อยระบบ";
function validApproval(job, sha, stamp) {
  const approval = job.approval;
  // Owner decision and the subsequent single claim each increment the version.
  return (
    !approval ||
    (approval.scope === DIAGNOSTIC_SCOPE &&
      Date.parse(approval.expires) > stamp &&
      approval.version + 2 === job.version &&
      approval.sha === sha)
  );
}
function propose(reviews, sha) {
  const checkpoint = reviews
    .map((r) => r.role + " — " + r.reason + "\n" + r.suggestion)
    .join("\n");
  return {
    state: "decision",
    summary: "ตรวจเบื้องต้นแล้ว รอเจ้าของพิจารณา ยังไม่มีการแก้ระบบ",
    checkpoint,
    proposal: {
      reason: reviews[0].reason,
      suggestion: reviews
        .map((r) => r.suggestion)
        .join("\n")
        .slice(0, 950),
      impact: "ข้อสังเกตจากข้อมูลแจ้งงาน ต้องตรวจหลักฐานและทดสอบซ้ำก่อนแก้จริง",
      cost: "ยังไม่อนุมัติค่าใช้จ่าย",
      risk: "ต้องตรวจโดยเจ้าของ",
      scope: DIAGNOSTIC_SCOPE,
      ...(sha ? { sha } : {}),
    },
  };
}

function proposeIfReady(reviews, roles, sha, job, ctx) {
  if (reviews.length !== roles.length) return null;
  const out = propose(reviews, sha);
  if (
    (ctx.revision?.() ?? ctx.sha) !== sha ||
    !validApproval(job, sha, ctx.now())
  ) {
    return paused("รุ่นงานหรือสิทธิ์เปลี่ยน ต้องตรวจใหม่", out.checkpoint);
  }
  // Completing a diagnostic step does not prove the underlying fix was deployed.
  if (job.approval)
    return paused(
      "ตรวจตามที่อนุมัติแล้ว รอผู้ดูแลรับช่วงแก้ไข",
      out.checkpoint,
    );
  return out;
}
// Preserve exact patch bytes. Omit private context lines, never redact and then approve an edit.
const privateLine =
  /https?:|www\.|[\w.+-]+@[\w.-]+|(?:[\d๐-๙][ .-]?){8}|(?:sk-|ghp_|eyJ)[A-Za-z0-9_/-]{10}|\b(?:bearer|password|token|secret|api[-_]?key|authorization)\b|[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/i;
function blueEvidence(input, job, draft, plan) {
  const { base, edits, checks, context } = input ?? {};
  if (
    !["dashboard", "event", "web"].includes(job.system) ||
    base !== draft.base ||
    typeof base !== "string" ||
    !/^[a-f0-9]{40}$/.test(base) ||
    !Array.isArray(edits) ||
    !edits.length ||
    edits.length > 8 ||
    edits.length !== plan.edits?.length ||
    !Array.isArray(context) ||
    !context.length ||
    context.length > 9 ||
    !Array.isArray(checks) ||
    !checks.length ||
    checks.length > 10 ||
    checks.some(
      (x) =>
        typeof x !== "string" ||
        !/^[a-zA-Z0-9./_ ()=-]{1,160}$/.test(x) ||
        privateLine.test(x),
    )
  )
    return null;
  const path = edits[0]?.path;
  if (
    typeof path !== "string" ||
    path.length > 180 ||
    !/^[\w./()[\]-]+\.tsx$/.test(path) ||
    path.includes("..") ||
    privateLine.test(path)
  )
    return null;
  const source = context.find((f) => f?.path === path)?.text;
  if (typeof source !== "string" || source.length > 36000) return null;
  const text = source
    .split("\n")
    .map((line) => (privateLine.test(line) ? "[omitted]" : line))
    .join("\n");
  const patch = [];
  let size = 0;
  for (const edit of edits) {
    const original = plan.edits[patch.length];
    const { before, after } = edit ?? {};
    if (
      edit?.path !== path ||
      original?.path !== path ||
      before !== original.before ||
      after !== original.after ||
      typeof before !== "string" ||
      typeof after !== "string" ||
      (size += before.length + after.length) > 5000 ||
      !before.trim() ||
      before === after ||
      privateLine.test(before) ||
      privateLine.test(after) ||
      before.includes("[omitted]") ||
      after.includes("[omitted]") ||
      text.split(before).length !== 2
    )
      return null;
    patch.push({ path, before, after });
  }
  const data = {
    system: job.system,
    base,
    edits: patch,
    checks: [...checks],
    context: [{ path, text }],
  };
  const binding = createHash("sha256")
    .update(JSON.stringify([job.id, job.version, data]))
    .digest("hex");
  return { ...data, binding };
}

export async function tick(ctx) {
  const { start, state, now, save, post } = ctx;
  const weekly = ctx.weekly === true;
  const continuous = weekly && ctx.continuous === true;
  const currentWindow = () => {
    const slot = windowAt(start, now(), continuous);
    // The business-only opening day does not consume the first overnight shift.
    if (
      slot.day === 0 &&
      slot.minute >= 180 &&
      ctx.earlyBusiness &&
      ctx.dayEnabled
    )
      return { ...slot, mode: "urgent" };
    return slot;
  };
  const w = currentWindow();
  if (["early", "closed"].includes(w.mode)) return w.mode;
  if (state.start !== start || now() < (state.lastTick || 0))
    throw Error("state mismatch");
  state.lastTick = now();
  state.ledger ??= {};
  state.shifts ??= {};
  // Keep the working set bounded. The append-only journal retains earlier reports.
  const first = continuous ? Math.max(1, w.day - 14) : 1;
  if (continuous)
    for (const key of Object.keys(state.shifts)) {
      if (Number(key) < first - 1) delete state.shifts[key];
    }
  for (let prev = first; prev < w.day; prev++)
    if (!state.shifts[prev]?.sent) {
      state.shifts[prev] ??= {};
      if (!state.shifts[prev].missed) {
        state.shifts[prev].missed = true;
        save("missed", { day: prev });
      }
    }
  const shift = (state.shifts[w.day] ??= {
    logs: [],
    errors: 0,
    first: w.minute,
  });
  const patrol =
    ctx.patrol === true && weekly && !!ctx.prepare && !!ctx.enqueue;
  const record = (msg) => {
    if (w.mode === "urgent")
      (shift.dayLog ??= []).push("กลางวันก่อนหน้า " + msg);
    else shift.logs.push(msg);
    save("entry", { day: w.day, msg });
  };
  const send = async (payload, route = post) => {
    if (now() >= w.deadline) throw Error("cutoff");
    return route(payload);
  };
  if (w.mode === "report" || w.mode === "urgent") {
    if (w.day > 0 && !shift.sent && !shift.sending && w.minute >= 160) {
      const summary = [
        "กะ " +
          w.day +
          (continuous ? " · " : "/3 · ") +
          new Date(Date.parse(start + "T00:00:00Z") + (w.day - 1) * DAY)
            .toISOString()
            .slice(0, 10),
        ...(patrol
          ? [
              "ตรวจโค้ด " +
                (shift.audits ?? 0) +
                " รอบ · เปิด PR " +
                (shift.prs?.length ?? 0) +
                " รายการ · รอตัดสินใจ " +
                (shift.decisions ?? 0) +
                " งาน",
              ...(shift.probes ?? ["ไม่ได้ตรวจหน้าเว็บในกะนี้"]),
              ...(shift.outcomes ?? []),
              ...(state.reserveStop ? ["หยุดเพื่อสำรองโควตา 50%"] : []),
              ...Object.entries(state.releaseHolds ?? {}).map(
                ([system, x]) =>
                  "พักการปล่อย " +
                  system +
                  " · ตรวจ JT-" +
                  x.job +
                  " PR #" +
                  x.pr,
              ),
              ...(state.pendingAnalysis || state.incident
                ? ["มีรายการที่ยังยืนยันผลไม่ได้ ตรวจบันทึกก่อนทำต่อ"]
                : []),
              ...(shift.first > 30 ? ["เริ่มกะล่าช้า"] : []),
            ]
          : [ctx.prepare ? "ตรวจงานและเปิด PR ให้รีวิว" : "ตรวจอย่างเดียว"]),
        ...Object.entries(state.shifts)
          .filter(([, s]) => s.missed)
          .map(([n]) => "คืน " + n + " ขาดรายงาน"),

        ...(!continuous && w.day === 3
          ? [
              "สรุปทดลอง • งานหลัก " +
                Object.values(state.shifts).reduce(
                  (n, x) => n + (x.nightCount ?? (x.main ? 1 : 0)),
                  0,
                ) +
                " • งานทีม Business " +
                Object.values(state.shifts).reduce(
                  (n, x) => n + (x.businessCount || 0),
                  0,
                ) +
                " • ครั้งที่ตรวจไม่สำเร็จรวม " +
                Object.values(state.shifts).reduce(
                  (n, x) => n + (x.errors || 0),
                  0,
                ),
            ]
          : []),
        ...(shift.logs.length === 0 ? ["ไม่มีงานที่รับตรวจในกะนี้"] : []),
        shift.errors + " ครั้งที่ตรวจไม่สำเร็จ",
        "เรียก AI " +
          (shift.calls ?? 0) +
          (weekly ? " ครั้ง • รวม " : "/2 ครั้ง • รวม ") +
          (state.calls ?? 0) +
          (weekly ? " ครั้ง • กันโควตาสัปดาห์ 50%" : "/6 ครั้ง"),
        state.ledger.day === w.day && !state.pendingAnalysis
          ? "โควตาบัญชีที่สังเกตได้เพิ่ม " +
            state.ledger.current +
            " จุด • รวม " +
            state.ledger.total +
            " จุด"
          : "ไม่ทราบยอดโควตารอบนี้",
        !continuous && w.day === 3
          ? "ปิดการทดลอง 03.00 น. ไม่มีรอบที่สี่"
          : "งานที่ต้องตรวจต่อให้เปิดจากรายการเดิม",
        ...shift.logs,
        ...(state.shifts[w.day - 1]?.dayLog ?? []),
      ]
        .join("\n")
        .slice(0, 11999);
      shift.sending = true;
      save("report-intent", { day: w.day, summary });
      await send({ action: "report", text: summary });
      shift.sent = true;
      save("reported", { day: w.day });
      // Dashboard is authoritative. Never replay a report to recover a notification.
      if (ctx.mirror && now() + 5500 < w.deadline && !ctx.cancelled?.()) {
        save("mirror-intent", { day: w.day });
        let status = "unknown";
        try {
          status = await ctx.mirror({
            day: w.day,
            main: shift.main,
            errors: shift.errors,
            ...(patrol
              ? {
                  date: new Date(
                    Date.parse(start + "T00:00:00Z") + (w.day - 1) * DAY,
                  )
                    .toISOString()
                    .slice(0, 10),
                  results: shift.reportRows ?? [],
                  holds: Object.entries(state.releaseHolds ?? {}).map(
                    ([system, hold]) => ({
                      system,
                      job: hold.job,
                      pr: hold.pr,
                    }),
                  ),
                  checks: shift.probes ?? [],
                  audits: shift.audits ?? 0,
                  decisions: shift.decisions ?? 0,
                  reserved: !!state.reserveStop,
                  blocked: !!(
                    state.pendingAnalysis ||
                    state.incident ||
                    shift.hold
                  ),
                  prs: shift.prs ?? [],
                  probes: shift.probes?.length ?? 0,
                  issues:
                    shift.probes?.filter((v) => v.includes("ตรวจไม่ผ่าน"))
                      .length ?? 0,
                }
              : {}),
          });
        } catch {}
        save("mirror-result", { day: w.day, status });
      }
    }
    if (w.mode === "report" || !ctx.dayEnabled) return "idle";
  }
  // Both credentials share one lock, journal, daily counter and pilot counter.
  const atCallLimit = () =>
    !weekly && ((shift.calls ?? 0) >= 2 || (state.calls ?? 0) >= 6);
  if (
    (state.reserveStop && !(continuous && now() > state.reserveUntil + 2000)) ||
    shift.hold ||
    state.incident ||
    state.pendingAnalysis ||
    atCallLimit() ||
    (!weekly &&
      (state.ledger.total >= 2.5 ||
        (state.ledger.day === w.day && state.ledger.current >= 0.5)))
  )
    return "hold";
  const canNight = w.mode === "night" && (patrol || !shift.main);
  if (!canNight && !ctx.dayEnabled) return "idle";
  // A negative hint never grants ownership. The claim transaction still checks eligibility.
  if (!canNight && ctx.hasBusiness && !(await ctx.hasBusiness())) return "idle";
  let meterBlocked = false;
  async function check(inFlight = false) {
    if (
      state.reserveStop &&
      !(continuous && !inFlight && now() > state.reserveUntil + 2000)
    )
      return false;
    try {
      if (now() >= w.deadline || ctx.cancelled?.()) return false;
      let sample;
      try {
        sample = await ctx.meter();
      } catch (error) {
        // Two 18s meter reads plus the 15s heartbeat fit inside the 60s freshness window.
        if (
          !weekly ||
          error?.message !== "meter timeout" ||
          ctx.cancelled?.() ||
          now() + 19000 >= w.deadline
        )
          throw error;
        save("meter-retry", { day: w.day });
        sample = await ctx.meter();
      }
      const remaining = weekly ? 100 - sample?.used : sample?.minFree;
      const reset =
        state.reserveUntil ??
        state.ledger.resetAnchor ??
        state.ledger.last?.reset;
      const rollover =
        continuous &&
        !inFlight &&
        Number.isFinite(reset) &&
        now() > reset + 2000;
      // Replacing the ledger requires a fresh meter sample from a later window.
      // A clock tick alone must never reopen the queues.
      if (
        continuous &&
        (!Number.isFinite(sample?.time) ||
          sample.time > now() ||
          now() - sample.time > MINUTE ||
          !Number.isFinite(sample.reset) ||
          sample.reset <= now() ||
          !Number.isFinite(remaining) ||
          remaining < 0 ||
          remaining > 100 ||
          (rollover && sample.time <= reset))
      )
        throw Error("unverified weekly quota");
      if (Number.isFinite(remaining) && remaining <= RESERVE_PERCENT) {
        if (continuous) state.reserveUntil = Math.max(sample.reset, reset ?? 0);
        state.reserveStop = true;
        save("reserve-stop", { day: w.day, remaining });
        record("หยุด AI ทั้งสองคิวเพื่อเก็บโควตาอย่างน้อย 50% ให้เจ้าของ");
        return false;
      }
      // A short-window block must not latch the weekly stop. Poll again before claiming.
      if (weekly && sample?.minFree === 0) {
        if (!inFlight && state.pendingAnalysis) {
          state.pendingAnalysis = null;
          save("short-window-empty", { day: w.day });
        }
        return false;
      }
      const ledger = rollover ? {} : state.ledger;
      const gate = charge(
        ledger,
        w.day,
        sample,
        now(),
        !!state.pendingAnalysis,
        weekly,
      );
      if (rollover) {
        state.ledger = ledger;
        state.reserveStop = false;
        delete state.reserveUntil;
        save("weekly-reset", { day: w.day, reset: sample.reset });
      }
      if (!inFlight) state.pendingAnalysis = null;
      if (gate !== "go") {
        shift.hold = true;
        record("งดรับงานเพิ่มตามเกณฑ์โควตา " + gate);
      }
      save("usage", {
        day: w.day,
        gate,
        used: sample.used,
        total: state.ledger.total,
      });
      return gate === "go";
    } catch {
      // A bad reading fences this job. The next tick must still pass preflight.
      // Never clear a reserve stop, pending analysis or an uncertain finish here.
      if (weekly) {
        meterBlocked = true;
        save("meter-unavailable", { day: w.day });
        return false;
      }
      shift.hold = true;
      record("พักงานเพราะตรวจโควตาไม่ได้หรือถึงวงเงินสำรอง");
      return false;
    }
  }
  if (
    weekly ||
    state.ledger.day !== w.day ||
    !state.ledger.last ||
    now() - state.ledger.last.time >= MINUTE
  )
    if (!(await check())) return "hold";
  const current = currentWindow();
  if (
    current.mode !== w.mode ||
    current.day !== w.day ||
    now() + 30000 >= w.deadline
  )
    return "idle";
  // Never use the night credential as a fallback for Business. Try one job per wake.
  let night = false;
  let began = performance.now();
  async function poll(route) {
    save("poll", { day: w.day, night });
    began = performance.now();
    return send(
      {
        action: "claim",
        worker: (night ? "jt-night-" : "jt-business-") + start,
        night,
      },
      route,
    );
  }
  // Public GETs once, even on owner-heavy nights. Never delay queued business.
  let claim = null;
  if (ctx.dayEnabled) {
    if (!ctx.businessPost) throw Error("missing Business transport");
    claim = await poll(ctx.businessPost);
  }
  if (
    !claim &&
    canNight &&
    !ctx.cancelled?.() &&
    windowAt(start, now(), continuous).mode === "night"
  ) {
    night = true;
    claim = await poll(post);
    if (!claim && patrol && !shift.probes && ctx.probe && !ctx.cancelled?.()) {
      shift.probes = await ctx.probe();
      save("public-checks", { day: w.day, checks: shift.probes });
      return "idle";
    }
  }
  const reply = (payload) => send(payload, night ? post : ctx.businessPost);
  const elapsed = performance.now() - began;
  if (!claim) {
    if (patrol) {
      // One intake per time slot. Persist the key before sending and the returned id before claim.
      // On ambiguous acknowledgement reuse only that key. Never publish from an unbound job.
      if (
        !night ||
        w.minute >= 135 ||
        ctx.cancelled?.() ||
        now() + 12 * MINUTE >= w.deadline
      )
        return "idle";
      const ids = (shift.patrolIds ??= []);
      const slot = ids.length;
      if (
        slot >= slots.length ||
        w.minute < slots[slot] ||
        (shift.nextAt ?? 0) > now()
      )
        return "idle";
      if (ctx.hasBusiness && (await ctx.hasBusiness())) return "idle";
      const spec = patrolSpec(start, w.day, slot);
      save("patrol-intent", { day: w.day, slot, key: spec.key });
      const id = await ctx.enqueue(spec);
      if (!Number.isSafeInteger(id) || id <= 0 || ids.includes(id))
        throw Error("invalid scheduled id");
      ids.push(id);
      shift.nextAt = now() + 10 * MINUTE;
      record("จัดคิว JT-" + id + " · " + spec.title);
      return "idle";
    }
    if (
      ctx.enqueue &&
      ctx.diagnose &&
      w.day <= 3 &&
      night &&
      !shift.fallback &&
      w.minute >= 75 &&
      w.minute < 140 &&
      !ctx.cancelled?.() &&
      now() + 60000 < w.deadline
    ) {
      // Only on an empty queue. If the response is lost, retry with the same key.
      const spec = baseline(start, w.day);
      save("fallback-intent", { day: w.day, key: spec.key });
      shift.fallback = await ctx.enqueue(spec);
      record("ฝากงานตรวจประจำกะ JT-" + shift.fallback);
    }
    return "idle";
  }
  const { job, lease } = claim;
  if (!Number.isSafeInteger(job?.id) || !lease) throw Error("invalid claim");
  const scope =
    night && patrol
      ? authorizePatrol(job, start, w.day, shift.patrolIds)
      : null;
  if (night) {
    shift.main ??= job.id;
    shift.nightCount = (shift.nightCount ?? 0) + 1;
  } else shift.businessCount = (shift.businessCount ?? 0) + 1;
  record(
    "รับ JT-" +
      job.id +
      " รุ่น " +
      job.version +
      " เวลา " +
      new Date(now()).toISOString(),
  );
  let result,
    inspectionEvidence = [];
  const base = { id: job.id, lease };
  const deadline = Math.min(w.deadline - 30000, now() + 10 * MINUTE);
  const beat = () => reply({ action: "heartbeat", ...base });
  const sha = ctx.revision?.() ?? ctx.sha;
  if (
    (patrol && job.source === "oracle" && !scope) ||
    job.recovering ||
    !validApproval(job, sha, now()) ||
    (night ? !["owner", "oracle"].includes(job.source) : job.source !== "team")
  ) {
    result = paused(
      "ต้องตรวจข้อมูลเดิมก่อนทำต่อ",
      "ตรวจสิทธิ์ รุ่นงาน ผลภายนอกและ commit ปัจจุบัน ห้ามส่งคำสั่งซ้ำ",
    );
  } else if (
    job.source === "oracle" &&
    shift.fallback === job.id &&
    ctx.diagnose &&
    !job.approval
  ) {
    try {
      await beat();
      const evidence = await ctx.diagnose(w.day, elapsed);
      if (
        ctx.cancelled?.() ||
        now() >= deadline ||
        (ctx.revision?.() ?? ctx.sha) !== sha ||
        !sha
      )
        throw Error("stale result");
      result = {
        state: "completed",
        summary: evidence,
        checkpoint: [
          job.title,
          evidence,
          sha,
          new Date(now()).toISOString(),
        ].join("\n"),
      };
    } catch {
      shift.errors++;
      result = paused(
        "ตรวจประจำกะไม่ครบ ต้องทบทวนผล",
        "ตรวจสิทธิ์ ฐานโค้ด และเวลาที่เหลือ",
      );
    }
  } else {
    const reviews = [];
    const stop = new AbortController();
    const cancelReview = () => stop.abort();
    ctx.signal?.addEventListener("abort", cancelReview, { once: true });
    let draft,
      preparing = false,
      publishing = false,
      intent = false,
      heartbeat;
    // Only deployment checks get extra wall time. Never extend model or shift deadlines.
    const releaseDeadline = Math.min(w.deadline - 30000, deadline + 4 * MINUTE);
    const valid = () =>
      !stop.signal.aborted &&
      !ctx.cancelled?.() &&
      now() + 15000 < (intent ? releaseDeadline : deadline) &&
      !meterBlocked &&
      !shift.hold &&
      !state.reserveStop &&
      !state.incident &&
      (ctx.revision?.() ?? ctx.sha) === sha;
    const guard = async () => {
      if (!valid()) throw Error("stale review");
      await beat();
      if (!valid()) throw Error("stale lease");
    };
    // Keep a lease during local clone, validation and GitHub operations.
    // The CLI has its own heartbeat and meter inside inspect.
    const interval = ctx.prepare
      ? setInterval(() => {
          if (heartbeat || (!preparing && !publishing)) return;
          heartbeat = guard()
            .catch(() => stop.abort())
            .finally(() => {
              heartbeat = undefined;
            });
        }, 20000)
      : undefined;
    const reserveCall = (role, details = {}) => {
      shift.calls = (shift.calls ?? 0) + 1;
      state.calls = (state.calls ?? 0) + 1;
      state.pendingAnalysis = { day: w.day, role, id: job.id, ...details };
      save("inspect", { ...state.pendingAnalysis, calls: state.calls });
    };
    try {
      if (ctx.prepare && !job.approval && (job.source !== "oracle" || scope)) {
        preparing = true;
        await guard();
        draft = await ctx.prepare(job, stop.signal, scope ?? undefined);
        if (scope && !draft) throw Error("no target source");
        await heartbeat;
        await guard();
        preparing = false;
      }
      const roles = draft ? ["Developer"] : rolesFor(job, w.day);
      let evidence = draft?.fragments;
      let followUp;
      let inspected = 0;
      for (const role of roles) {
        if (
          now() >= deadline ||
          ctx.cancelled?.() ||
          inspected >= 2 ||
          atCallLimit() ||
          !validApproval(job, sha, now())
        )
          break;
        await beat();
        if (
          !(await check()) ||
          now() >= deadline ||
          ctx.cancelled?.() ||
          !validApproval(job, sha, now())
        )
          break;
        // Reserve before spawning. An interrupted attempt requires reconciliation.
        inspected++;
        reserveCall(role);
        const analysis = await ctx.inspect(
          role,
          job,
          deadline,
          async () => {
            await beat();
            if (!(await check(true))) throw Error("budget hold");
          },
          followUp ?? reviews[0],
          evidence,
        );
        if (!analysis?.reason?.trim() || !analysis?.suggestion?.trim())
          throw Error("missing analysis");
        reviews.push({ ...analysis, role });
        if (scope) shift.audits = (shift.audits ?? 0) + 1;
        if (scope)
          inspectionEvidence = [
            draft.base,
            analysis.reason,
            analysis.suggestion,
          ];
        save("analysis", {
          day: w.day,
          role,
          id: job.id,
          usage: analysis.usage ?? "unknown",
        });
        const usage = analysis.usage;
        record(
          "JT-" +
            job.id +
            " • " +
            role +
            " • " +
            (usage
              ? "token เข้า " +
                (usage.input ?? "?") +
                " ออก " +
                (usage.output ?? "?")
              : "ไม่ทราบ token รายงานนี้"),
        );
        if (!(await check())) break;
        // Only an explicit request for more code may spend a second pass.
        // No retry on a decision, a proposed patch or any publication attempt.
        if (
          !scope &&
          weekly &&
          draft?.expand &&
          inspected === 1 &&
          analysis.disposition === "context" &&
          analysis.edits?.length === 0 &&
          valid() &&
          now() + 60000 < deadline
        ) {
          const more = draft.expand();
          if (
            more?.some(
              (part) =>
                !evidence.some(
                  (earlier) =>
                    earlier.path === part.path &&
                    earlier.text.includes(part.text),
                ),
            )
          ) {
            evidence = more;
            followUp = reviews.pop();
            save("expanded-context", { id: job.id, files: more.length });
            roles.push("Developer");
          }
        }
      }
      const reviewed = proposeIfReady(
        reviews,
        followUp ? ["Developer"] : roles,
        sha,
        job,
        ctx,
      );
      if (draft && !valid())
        result = paused(
          "หยุดก่อนเปิด PR เพื่อรักษางบหรือสิทธิ์งาน",
          "ตรวจงบ เวลาที่เหลือ และสิทธิ์ของคิวเดิม",
        );
      else if (
        scope &&
        draft &&
        reviews[0]?.disposition === "clear" &&
        reviews[0]?.edits?.length === 0
      ) {
        result = {
          state: "completed",
          summary:
            "ตรวจ" + scope.label + "แล้ว · ไม่พบปัญหาที่มีหลักฐานในส่วนที่ตรวจ",
          checkpoint: reviews[0].reason,
        };
      } else if (
        draft &&
        reviewed?.state === "decision" &&
        reviews[0]?.disposition === "patch"
      ) {
        publishing = true;
        if (ctx.progress)
          await reply({ action: "progress", ...base, phase: "testing" });
        const releaseGuard = async () => {
          await guard();
          if (!(await check()) || !valid()) throw Error("review guard");
        };
        let requested = false;
        const reviewBlue = async (input) => {
          if (!weekly || requested || intent || state.pendingAnalysis)
            return false;
          requested = true;
          const packet = blueEvidence(input, job, draft, reviews[0]);
          if (!packet) return false;
          await releaseGuard();
          const { binding } = packet;
          reserveCall("Blue", { binding });
          let response;
          try {
            response = await ctx.inspect(
              "Blue",
              { system: job.system },
              deadline,
              async () => {
                try {
                  await guard();
                  if (!(await check(true)) || !valid())
                    throw Error("review hold");
                } catch (error) {
                  // A transient lost lease or quota reading must fence this publication.
                  stop.abort();
                  throw error;
                }
              },
              undefined,
              packet,
            );
          } catch {
            // A missing verdict can only fall back to PR after a fresh lease and meter.
          }
          await releaseGuard();
          const approved =
            response?.verdict === "approve" &&
            response.binding === binding &&
            Object.keys(response).every((key) =>
              ["verdict", "binding", "usage"].includes(key),
            ) &&
            blueEvidence(input, job, draft, reviews[0])?.binding === binding;
          save("analysis", {
            day: w.day,
            role: "Blue",
            id: job.id,
            binding,
            approved,
            usage: response?.usage ?? "unknown",
          });
          record(
            "JT-" +
              job.id +
              " • Blue • " +
              (approved ? "ผ่านการตรวจ" : "รอเจ้าของรีวิว PR"),
          );
          return approved;
        };
        result = await draft.publish(
          reviews[0],
          releaseGuard,
          (op, data) => {
            if (op === "pr-intent") intent = true;
            // Persist before any irreversible main merge. Other sites can still work.
            if (op === "merge-intent" && data.to === "main") {
              (state.releaseHolds ??= {})[job.system] = {
                job: job.id,
                pr: data.pr,
              };
            }
            if (
              op === "production-verified" &&
              state.releaseHolds?.[job.system]?.job === job.id
            ) {
              delete state.releaseHolds[job.system];
            }
            save(op, data);
          },
          ctx.progress
            ? {
                watch: guard,
                reviewBlue,
                timeLeft: () => releaseDeadline - now(),
                progress: (phase, pr) =>
                  reply({ action: "progress", ...base, phase, pr }),
              }
            : undefined,
        );
      } else
        result =
          reviewed ??
          paused(
            "พักการตรวจเพื่อรักษางบหรือเวลาของกะ",
            reviews.map((r) => r.reason).join("\n") || "ยังไม่เริ่มตรวจ",
          );
    } catch (error) {
      shift.errors++;
      if (intent) {
        result = paused(
          "ยังยืนยัน PR ไม่ได้ ให้ตรวจ GitHub ก่อนทำต่อ",
          "ตรวจ branch work-center/jt-" +
            job.id +
            " และประวัติ PR ก่อน ห้ามส่งซ้ำ",
        );
      } else if (preparing || publishing) {
        const summary = error?.check
          ? "ทดสอบไม่ผ่าน ยังไม่เปิด PR"
          : "ต้องตรวจขอบเขตหรือความพร้อมของโค้ดก่อนเปิด PR";
        result = paused(
          summary,
          error?.check
            ? "ตรวจขั้น " + error.check
            : "ตรวจรุ่นโค้ด สิทธิ์ ขอบเขตการแก้ และรายการเดิม",
        );
      } else
        result = paused(
          "ตรวจได้ไม่ครบ ต้องทบทวนก่อนทำต่อ",
          "ตรวจการเชื่อมต่อ สิทธิ์ และเวลาที่เหลือ ไม่ได้แก้ไขระบบ",
        );
      if (meterBlocked && !intent)
        result = paused(
          "ตรวจโควตาไม่สำเร็จ พักรายการนี้ไว้ก่อน",
          "ตรวจโควตาและสถานะเดิมก่อนทำต่อ ยังไม่ได้เปิด PR",
        );
      if (state.reserveStop && !intent)
        result = paused("หยุด AI ตามเกณฑ์โควตา 50%", "ยังไม่ได้แก้ระบบ");
      if (!(await check()) && !weekly) shift.hold = true;
    } finally {
      clearInterval(interval);
      ctx.signal?.removeEventListener("abort", cancelReview);
      stop.abort();
      await heartbeat;
      try {
        draft?.clean();
      } catch {
        save("cleanup-required", { id: job.id });
      }
    }
  }
  if (scope) {
    result.checkpoint = [
      result.checkpoint,
      "ตรวจ " + scope.label,
      ...scope.paths,
      ...inspectionEvidence,
    ]
      .join("\n")
      .slice(0, 12000);
  }
  save("finish-intent", { day: w.day, id: job.id, state: result.state });
  try {
    await reply({ action: "finish", ...base, ...result });
    // Only a confirmed finish can retire this job's in-flight marker on a quota hold.
    if (continuous && state.pendingAnalysis?.id === job.id) {
      state.pendingAnalysis = null;
      save("analysis-settled", { day: w.day, id: job.id });
    }
  } catch {
    state.incident = true;
    record("JT-" + job.id + " ยืนยันผลไม่ได้ ห้ามส่งซ้ำ");
    throw Error("reconcile required");
  }
  if (patrol && w.mode === "night") {
    const pr = Number(result.summary.match(/PR #(\d+)/)?.[1]);
    (shift.reportRows ??= []).push({
      job: job.id,
      actor: night ? "night" : "business",
      system: job.system,
      kind: result.state,
      ...(scope ? { topic: patrolTopic(job.title) } : {}),
      reason: reportReason(result.state, result.summary),
      ...(pr ? { pr } : {}),
    });
    if (pr) (shift.prs ??= []).push({ system: job.system, pr });
    if (result.state === "decision")
      shift.decisions = (shift.decisions ?? 0) + 1;
    (shift.outcomes ??= []).push(
      "JT-" +
        job.id +
        " · " +
        job.system +
        " · " +
        (scope ? scope.label + " · " : "") +
        result.summary,
    );
  }
  record("JT-" + job.id + " • " + result.summary);
  return result.state;
}
