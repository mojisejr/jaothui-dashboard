import type { PublicationReadbackError } from "./hash";

export type RetryMode = "autoPublication" | "autoReconcile";
export type JournalEvent = {
  kind: string;
  reason: string | null;
  next_attempt_at?: string | null;
  created_at: Date;
  step_id: string | null;
  step_kind?: string | null;
  live_attempt?: boolean | null;
  lease_until?: Date | null;
  blocked_code?: string | null;
  request_id?: string | null;
  legacy_reconstruction?: unknown;
  conflict_chip?: string | null;
  conflict_token?: string | null;
  readback?: PublicationReadbackError["evidence"] | null;
};
// Four progressively spaced checks fit a five-minute observation window,
// including the existing 55s per-request execution budget. Journaled attempts
// count even if the browser disconnects before receiving a response.
const delays = [5000, 15000, 30000, 60000];
const iso = (ms: number) => new Date(ms).toISOString();
export const retryEvent = (
  mode: RetryMode,
  scope: "EDIT" | "CREATE" = "EDIT",
) =>
  mode === "autoPublication"
    ? `${scope}_PUBLICATION_ATTEMPT`
    : `${scope}_RECONCILE_ATTEMPT`;

/** Only actual negative lookups qualify. Network failures, timeouts and old
 * attempt counters alone cannot authorize a transaction. */
export function hasMissingEvidence(rows: JournalEvent[]) {
  const start = rows
    .map((row) => row.kind)
    .lastIndexOf("SIGNED_BEFORE_BROADCAST");
  const signed = rows[start];
  if (!signed?.step_id) return false;
  let count = 0,
    last = 0;
  for (const row of rows.slice(start + 1)) {
    if (
      [
        "CHAIN_PENDING",
        "SIGNED_STEP_RECOVERY",
        "CREATE_MINT_RECOVERY",
      ].includes(row.kind)
    ) {
      count = 0;
      continue;
    }
    if (row.kind !== "SIGNED_HASH_MISSING" || row.step_id !== signed.step_id)
      continue;
    if (
      count === delays.length ||
      (count > 0 && +row.created_at - last < delays[count - 1]!)
    )
      continue;
    last = +row.created_at;
    count = Math.min(delays.length, count + 1);
  }
  return count === delays.length;
}

export function journalRetry(
  rows: JournalEvent[],
  mode: RetryMode,
  now: number,
  scope: "EDIT" | "CREATE" = "EDIT",
) {
  // Each different signed transaction has its own observation window.
  const start =
    mode === "autoReconcile"
      ? rows.map((row) => row.kind).lastIndexOf("SIGNED_BEFORE_BROADCAST")
      : 0;
  // Only the explicit, fenced create recovery grants another read-only window.
  const manual =
    scope === "CREATE" && mode === "autoReconcile"
      ? rows.map((row) => row.kind).lastIndexOf("CREATE_MINT_RECOVERY")
      : -1;
  const recovered =
    mode === "autoReconcile"
      ? rows.map((r) => r.kind).lastIndexOf("SIGNED_STEP_RECOVERY")
      : -1;
  const segment = rows.slice(Math.max(0, start, manual, recovered));
  const first = segment.find((row) =>
    mode === "autoPublication"
      ? row.kind === "RECOVERY_REQUIRED" &&
        row.reason === "PUBLIC_ASSET_READBACK_PENDING"
      : row.kind === "BROADCAST_UNKNOWN" ||
        row.kind === "SIGNED_STEP_RECOVERY" ||
        (scope === "CREATE" && row.kind === "CREATE_MINT_RECOVERY"),
  );
  const signedAt =
    segment[0]?.kind === "SIGNED_BEFORE_BROADCAST"
      ? segment[0].created_at.getTime()
      : null;
  const anchor = first
    ? +first.created_at
    : mode === "autoReconcile" && signedAt !== null && now >= signedAt + 180000
      ? signedAt + 180000
      : null;
  if (anchor === null) return null;
  const attempts = segment.filter(
    (row) => row.kind === retryEvent(mode, scope),
  );
  // A throttled read is a bounded transport attempt, not successful
  // evidence. Permit up to four additional probes inside the same window.
  const unavailable = segment.filter(
    (row) =>
      row.next_attempt_at &&
      +row.created_at >= +(attempts[0]?.created_at ?? Infinity),
  ).length;
  const charged = Math.max(0, attempts.length - Math.min(4, unavailable));
  const deadline = anchor + 300000;
  const latestAttempt = attempts.at(-1);
  // Another tab can observe the charged final attempt before its result is
  // recorded. Keep showing work while that exact attempt owns the live lease.
  if (
    latestAttempt?.live_attempt &&
    latestAttempt.lease_until &&
    +latestAttempt.lease_until > now
  ) {
    return {
      attempts: attempts.length,
      exhausted: false,
      nextAt: latestAttempt.lease_until.toISOString(),
      deadlineAt: iso(deadline),
    };
  }
  const last = latestAttempt?.created_at.getTime() ?? anchor;
  const cooldown = segment.reduce(
    (at, row) => Math.max(at, Date.parse(row.next_attempt_at ?? "") || 0),
    0,
  );
  const next = Math.max(cooldown, last + (delays[charged] ?? 0));
  // A tab can be absent for the entire window after a successful broadcast.
  // Keep the first observation due for that signed edit. The operation lease
  // records the attempt before reading the receipt, so reloads cannot renew it.
  const missedFirstCheck =
    scope === "EDIT" &&
    mode === "autoReconcile" &&
    !first &&
    !latestAttempt &&
    now >= deadline &&
    !!segment[0]?.step_id &&
    segment.at(-1)?.kind === "CHAIN_PENDING" &&
    segment.some(
      (row) =>
        row.kind === "STEP_PENDING" && row.step_id === segment[0]?.step_id,
    );
  const exhausted =
    charged >= delays.length ||
    next >= deadline ||
    (now >= deadline && !missedFirstCheck);
  return {
    attempts: attempts.length,
    exhausted,
    nextAt: exhausted ? null : iso(next),
    deadlineAt: iso(deadline),
  };
}
