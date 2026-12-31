import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { RpcBudget } from "./rpc-transport";

// Never keep a transaction open while sleeping or making a network call.
// A late success cannot clear another worker's newer cooldown.
export function rpcBudget(db: PrismaClient): RpcBudget {
  return {
    async claim(methods, priority) {
      const [row] = await db.$queryRaw<
        { wait_ms: number; probe_id: string | null; reserved: boolean }[]
      >`SELECT * FROM buffalo_integrity.claim_rpc(${methods}::integer,${priority},${randomUUID()}::uuid)`;
      if (!row || !Number.isInteger(row.wait_ms) || row.wait_ms < 0)
        throw new Error("Missing RPC permit");
      return {
        waitMs: row.wait_ms,
        reserved: row.reserved,
        ...(row.probe_id ? { probe: row.probe_id } : {}),
      };
    },
    async recheck() {
      const [row] = await db.$queryRaw<
        { pause: number }[]
      >`SELECT CASE WHEN blocked_until IS NULL THEN 0 ELSE
      greatest(1,least(2147483647,ceil(extract(epoch from greatest(blocked_until,probe_until)-clock_timestamp())*1000)))::int END AS pause
      FROM buffalo_integrity.rpc_budget WHERE provider='kub'`;
      if (!row) throw new Error("Missing RPC budget");
      return row.pause;
    },
    async cooldown(delayMs) {
      if (!Number.isFinite(delayMs) || delayMs < 0)
        throw new Error("Invalid RPC cooldown");
      await db.$executeRaw`UPDATE buffalo_integrity.rpc_budget SET
       blocked_until=greatest(blocked_until,clock_timestamp()+${Math.ceil(delayMs)}::double precision*interval '1 millisecond'),
       probe=NULL,probe_until=NULL WHERE provider='kub'`;
    },
    async healthy(probe) {
      await db.$executeRaw`UPDATE buffalo_integrity.rpc_budget SET
       blocked_until=NULL,probe=NULL,probe_until=NULL WHERE provider='kub' AND probe=${probe}::uuid`;
    },
  };
}
