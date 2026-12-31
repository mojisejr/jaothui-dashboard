import type { RouterOutputs } from "~/utils/api";

type Job =
  | RouterOutputs["buffaloCreate"]["view"]
  | RouterOutputs["buffaloEdit"]["view"];

// A read started before an advance may finish after it. Retry attempts are
// journal entries and can advance without incrementing the operation version.
export function keepCurrent(current: Job, next: Job) {
  if (current.id !== next.id) return true;
  if (current.version !== next.version) return current.version > next.version;
  const before = current.progress;
  const after = next.progress;
  if (!before || !after) return !!before;
  const oldRetry = before.unknownRetry ?? before.fileRetry;
  const newRetry = after.unknownRetry ?? after.fileRetry;
  if (oldRetry && newRetry && oldRetry.deadlineAt === newRetry.deadlineAt) {
    if (oldRetry.attempts !== newRetry.attempts)
      return oldRetry.attempts > newRetry.attempts;
    if (oldRetry.exhausted !== newRetry.exhausted) return oldRetry.exhausted;
  }
  return before.checkedAt > after.checkedAt;
}

export function walletQueue(job: Job) {
  if (job.state !== "READY" || job.reason !== "WALLET_QUEUE_BUSY") return;
  const reserved = job.steps.find((step) => step.state === "RESERVED");
  if (!reserved) return;
  const ahead = job.queueAhead;
  const position =
    ahead === undefined
      ? ""
      : ahead === 0
        ? "อยู่หน้าคิวแล้ว "
        : `มี ${ahead} รายการก่อนหน้า `;
  return {
    kind: reserved.kind,
    message:
      position +
      "เปิดหน้านี้ไว้ ระบบจะทำรายการเดิมต่ออัตโนมัติเมื่อกระเป๋าพร้อม",
  };
}

// Only slow down routine observation. Recovery deadlines come from the server.
// The queue cap leaves room for another heartbeat inside the 15 s ticket TTL.
export function observationDelay(
  job: Job | null | undefined,
  fallback: number,
) {
  if (
    job?.state === "CHAIN_PENDING" &&
    !job.reason &&
    !job.progress?.unknownRetry
  ) {
    const step = job.steps.at(-1);
    if (step?.state === "PENDING" && step.hash) return 3420;
  }
  if (job?.state === "READY" && job.reason === "WALLET_QUEUE_BUSY") {
    const ahead = job.queueAhead ?? 0;
    // Only the first waiting tab checks for handoff at this pace. A positive
    // queue position only renews the ticket in PG, never calls the chain.
    if (job.queueAhead === 1 || job.queueAhead === 0) return 750;
    if (ahead > 1) return Math.min(6000, 1500 + (ahead - 1) * 1900);
  }
  return fallback;
}
