import { hasMissingEvidence, type JournalEvent } from "./retry";
import { inventoryRead } from "../create/inventory-read";
import { type StatusStep } from "./status";
import {
  applyRepairDatabaseProjection,
  validateRepairProjection,
  type DatabaseRepairProof,
} from "../repair/db-projection";
import { randomUUID } from "crypto";
import { type Prisma, type PrismaClient } from "@prisma/client";
import { standardMicrochip } from "../intent";
import { payloadHash, IntegrityError, asJson } from "./hash";
import {
  operationIntentSchema,
  type Operation,
  type Domain,
  type OperationIntent,
  type Step,
  type Claim,
  type BroadcastPermit,
  type WalletClaim,
  type Signed,
  type Plan,
  type StoredPlan,
  type DatabaseRepairPlan,
  isDatabaseRepairPlan,
  type StepSpec,
  type Repository,
  type Json,
  type OperationState,
  type ReceiptProof,
  type EffectProof,
  type PublicationProof,
} from "./types";

type Tx = Prisma.TransactionClient;
// Only an unsigned waiter loses its place after a closed tab. Wallet ownership
// has its own longer lease and a signed transaction never ages out.
const queueHeartbeatSeconds = 15;
type OpRow = {
  id: string;
  owner: string;
  updated_at: Date;
  next_attempt_at?: string | null;
  intent_hash: string;
  intent: OperationIntent;
  domain: Domain;
  plan: StoredPlan | null;
  state: OperationState;
  version: number;
  fence: bigint;
  actual_token: string | null;
  result: Json;
  reason: string | null;
};
type StepRow = {
  id: string;
  operation_id: string;
  ordinal: number;
  kind: Step["kind"];
  expected: Step["expected"];
  state: Step["state"];
  chain_id: number;
  sender: string;
  nonce: bigint | null;
  calldata_hash: string | null;
  transaction_hash: string | null;
  signed_bytes: string | null;
  never_sent?: boolean;
  transaction_envelope: Step["envelope"];
  receipt: ReceiptProof | null;
  proof: Json;
};
const operation = (row: OpRow): Operation => ({
  id: row.id,
  owner: row.owner,
  updatedAt: row.updated_at?.toISOString(),
  nextAttemptAt: row.next_attempt_at ?? null,
  intentHash: row.intent_hash,
  intent: row.intent,
  domain: row.domain,
  plan: row.plan,
  state: row.state,
  version: row.version,
  fence: row.fence.toString(),
  actualToken: row.actual_token,
  result: row.result,
  reason: row.reason,
});
const step = (row: StepRow): Step => ({
  id: row.id,
  operationId: row.operation_id,
  ordinal: row.ordinal,
  kind: row.kind,
  expected: row.expected,
  state: row.state,
  chainId: row.chain_id,
  sender: row.sender,
  nonce: row.nonce?.toString() ?? null,
  calldataHash: row.calldata_hash,
  hash: row.transaction_hash,
  signedBytes: row.signed_bytes,
  neverSent: row.never_sent === true,
  envelope: row.transaction_envelope,
  receipt: row.receipt,
  proof: row.proof,
});

/** Each transaction below is short SQL only. No callback performs RPC, signing or storage I/O. */
export class PostgresOperationRepository implements Repository {
  constructor(
    private readonly db: PrismaClient,
    // The API allows 60 seconds; retain the fence beyond its execution window.
    private readonly leaseSeconds = 75,
  ) {}
  private async transaction<T>(callback: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout='500ms'`;
        await tx.$executeRaw`SET LOCAL statement_timeout='2500ms'`;
        return callback(tx);
      },
      // Several fenced SQL round trips can exceed 3s on the hosted database.
      // Keep each statement/lock bounded above, with no RPC inside this window.
      { maxWait: 2000, timeout: 15000 },
    );
  }
  private async event(
    tx: Tx,
    id: string,
    kind: string,
    detail: Json = {},
    stepId: string | null = null,
  ) {
    await tx.$executeRaw`INSERT INTO buffalo_integrity.event(operation_id,step_id,kind,detail) VALUES (${id}::uuid,${stepId}::uuid,${kind},${JSON.stringify(detail)}::jsonb)`;
  }
  private async locked<T>(
    claim: Claim,
    callback: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    return this.transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM buffalo_integrity.operation WHERE id=${claim.id}::uuid AND owner=${claim.owner} AND fence=${BigInt(claim.fence)} AND lease_owner=${claim.holder} AND lease_until>clock_timestamp() FOR UPDATE`;
      if (!rows[0]) throw new IntegrityError("STALE_OPERATION_LEASE");
      return callback(tx);
    });
  }
  async create(
    owner: string,
    key: string,
    input: OperationIntent,
    domain: Domain,
    singleActive = false,
  ): Promise<Operation> {
    if (!owner || !key || key.length > 128)
      throw new IntegrityError("INVALID_OPERATION_KEY");
    const intent = operationIntentSchema.parse(input);
    if (
      !Number.isSafeInteger(domain.chainId) ||
      domain.chainId <= 0 ||
      !/^0x[0-9a-fA-F]{40}$/.test(domain.nft) ||
      !/^0x[0-9a-fA-F]{40}$/.test(domain.manager)
    )
      throw new IntegrityError("INVALID_CHAIN_DOMAIN");
    if (Buffer.byteLength(JSON.stringify(intent), "utf8") > 262144)
      throw new IntegrityError("INTENT_TOO_LARGE");
    if (intent.kind === "identity_repair") {
      if (
        intent.operationId !== key ||
        intent.manifest.operationId !== key ||
        intent.mode !== intent.manifest.mode ||
        intent.manifestHash !== payloadHash(intent.manifest)
      )
        throw new IntegrityError("REPAIR_MANIFEST_INVALID");
      validateRepairProjection(intent.manifest.database);
      if (
        intent.manifest.targets.length !==
          intent.manifest.database.targets.length ||
        payloadHash(
          intent.manifest.targets.map((target) => [
            target.sourceMicrochip,
            target.desiredMicrochip,
            target.desiredTokenId,
          ]),
        ) !==
          payloadHash(
            intent.manifest.database.targets.map((target) => [
              target.sourceMicrochip,
              target.desiredMicrochip,
              target.desiredTokenId,
            ]),
          )
      )
        throw new IntegrityError("REPAIR_MANIFEST_INVALID");
      if (intent.mode === "database_only" && intent.manifest.chain.steps.length)
        throw new IntegrityError("REPAIR_DATABASE_ONLY_HAS_CHAIN_STEPS");
      if (
        payloadHash([...new Set(intent.manifest.reservationChips)].sort()) !==
          payloadHash(
            [...new Set(intent.manifest.database.closureChips)].sort(),
          ) ||
        payloadHash([...new Set(intent.manifest.reservationTokens)].sort()) !==
          payloadHash(
            [...new Set(intent.manifest.database.closureTokens)].sort(),
          )
      )
        throw new IntegrityError("REPAIR_MANIFEST_INVALID");
    }
    const canonicalDomain = {
      ...domain,
      nft: domain.nft.toLowerCase(),
      manager: domain.manager.toLowerCase(),
    };
    if (
      intent.kind === "identity_repair" &&
      payloadHash({
        ...intent.manifest.domain,
        nft: intent.manifest.domain.nft.toLowerCase(),
        manager: intent.manifest.domain.manager.toLowerCase(),
      }) !== payloadHash(canonicalDomain)
    )
      throw new IntegrityError("REPAIR_MANIFEST_INVALID");
    const hash = payloadHash({ intent, domain: canonicalDomain });
    return this.transaction(async (tx) => {
      if (singleActive) {
        const lock = await tx.$queryRaw<
          { ok: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(hashtextextended(${`buffalo-create:${owner}`},0)) AS ok`;
        if (!lock[0]?.ok) throw new IntegrityError("ACCOUNT_OPERATION_BUSY");
        const active = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM buffalo_integrity.operation WHERE owner=${owner} AND idempotency_key<>${key} AND intent->>'kind'='create' AND state NOT IN ('COMPLETED','CANCELLED') LIMIT 1`;
        if (active[0]) throw new IntegrityError("CONTINUE_EXISTING_OPERATION");
      }
      const id =
        intent.kind === "identity_repair" ? intent.operationId : randomUUID();
      const inserted =
        await tx.$executeRaw`INSERT INTO buffalo_integrity.operation(id,owner,idempotency_key,intent_hash,intent,domain) VALUES (${id}::uuid,${owner},${key},${hash},${JSON.stringify(intent)}::jsonb,${JSON.stringify(canonicalDomain)}::jsonb) ON CONFLICT(owner,idempotency_key) DO NOTHING`;
      const rows = await tx.$queryRaw<
        OpRow[]
      >`SELECT * FROM buffalo_integrity.operation WHERE owner=${owner} AND idempotency_key=${key}`;
      const row = rows[0];
      if (!row || row.intent_hash !== hash)
        throw new IntegrityError("IDEMPOTENCY_PAYLOAD_CONFLICT");
      if (inserted) {
        const prefix = `${domain.chainId}:${canonicalDomain.nft}:`;
        const keys =
          intent.kind === "identity_repair"
            ? [
                ...intent.manifest.reservationChips.map(
                  (chip) => `${prefix}chip:${chip}`,
                ),
                ...intent.manifest.reservationTokens.map(
                  (token) => `${prefix}token:${token}`,
                ),
              ]
            : intent.kind === "create"
              ? [`${prefix}chip:${intent.buffalo.microchip}`]
              : [
                  `${prefix}chip:${intent.microchip}`,
                  `${prefix}token:${intent.tokenId}`,
                  ...(intent.patch.microchip &&
                  intent.patch.microchip !== intent.microchip
                    ? [
                        `${prefix}chip:${standardMicrochip(intent.patch.microchip)}`,
                      ]
                    : []),
                ];
        for (const reservation of [...new Set(keys)].sort()) {
          const claimed =
            await tx.$executeRaw`INSERT INTO buffalo_integrity.reservation(key,operation_id) VALUES (${reservation},${id}::uuid) ON CONFLICT DO NOTHING`;
          if (!claimed) throw new IntegrityError("COW_ALREADY_RESERVED");
        }
        await this.event(tx, id, "DRAFT_CREATED", { intentHash: hash });
      }
      return operation(row);
    });
  }
  /** One SQL statement gives operation + steps one MVCC snapshot. No chain/progress reads.
   * The lateral aggregate only visits the selected owner's capped 30 operations.
   * Signed bytes are reduced to a boolean inside PostgreSQL, never selected.
   */
  async listCreateSnapshots(owner: string) {
    const rows = await inventoryRead(
      this.db,
      (tx) => tx.$queryRaw<(OpRow & { inventory_steps: StatusStep[] })[]>`
      SELECT o.*, COALESCE(s.items,'[]'::jsonb) AS inventory_steps
      FROM (SELECT * FROM buffalo_integrity.operation
        WHERE owner=${owner} AND intent->>'kind'='create' AND state<>'CANCELLED'
        ORDER BY (state NOT IN ('COMPLETED','CANCELLED')) DESC, created_at DESC, id DESC LIMIT 30) o
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('kind',kind,'state',state,'hash',transaction_hash,
          'receipt',receipt,'hasSignedBytes',signed_bytes IS NOT NULL) ORDER BY ordinal) AS items
        FROM buffalo_integrity.step WHERE operation_id=o.id
      ) s ON true
      ORDER BY (o.state NOT IN ('COMPLETED','CANCELLED')) DESC, o.created_at DESC, o.id DESC`,
    );
    return rows.map((row) => ({
      operation: operation(row),
      steps: row.inventory_steps,
    }));
  }
  async get(id: string, owner: string): Promise<Operation> {
    return this.transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        OpRow[]
      >`SELECT o.*, (SELECT e.detail->>'nextAttemptAt' FROM buffalo_integrity.event e WHERE e.operation_id=o.id AND e.detail ? 'nextAttemptAt' ORDER BY e.id DESC LIMIT 1) AS next_attempt_at FROM buffalo_integrity.operation o WHERE o.id=${id}::uuid AND o.owner=${owner}`;
      if (!rows[0]) throw new IntegrityError("OPERATION_NOT_FOUND");
      return operation(rows[0]);
    });
  }
  async getByKey(owner: string, key: string): Promise<Operation | null> {
    return this.transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        OpRow[]
      >`SELECT * FROM buffalo_integrity.operation WHERE owner=${owner} AND idempotency_key=${key}`;
      return rows[0] ? operation(rows[0]) : null;
    });
  }
  async readyDatabaseRepair(
    claim: Claim,
    plan: DatabaseRepairPlan,
    expectedVersion: number,
  ): Promise<void> {
    await this.locked(claim, async (tx) => {
      const rows = await tx.$queryRaw<
        OpRow[]
      >`SELECT * FROM buffalo_integrity.operation WHERE id=${claim.id}::uuid`;
      const row = rows[0]!;
      if (
        row.intent.kind !== "identity_repair" ||
        row.intent.mode !== "database_only" ||
        plan.kind !== "database_repair" ||
        plan.approvalFingerprint !== row.intent.approvalFingerprint ||
        payloadHash(plan.domain) !== payloadHash(row.domain)
      )
        throw new IntegrityError("REPAIR_MANIFEST_INVALID");
      if (
        row.state !== "DRAFT" ||
        row.plan !== null ||
        (expectedVersion !== undefined && row.version !== expectedVersion)
      )
        throw new IntegrityError("STALE_DRAFT_REVISION");
      if (Buffer.byteLength(JSON.stringify(plan), "utf8") > 262144)
        throw new IntegrityError("INTENT_TOO_LARGE");
      await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state='READY',plan=${JSON.stringify(plan)}::jsonb,version=version+1,updated_at=clock_timestamp() WHERE id=${claim.id}::uuid`;
      await this.event(tx, claim.id, "REPAIR_APPROVED", {
        approvalFingerprint: plan.approvalFingerprint,
      });
    });
  }
  private async repairProjection(
    tx: Tx,
    claim: Claim,
    mode: "database_only" | "chain",
    expectedVersion?: number,
  ): Promise<DatabaseRepairProof> {
    const rows = await tx.$queryRaw<
      OpRow[]
    >`SELECT * FROM buffalo_integrity.operation WHERE id=${claim.id}::uuid`;
    const row = rows[0]!;
    if (
      row.intent.kind !== "identity_repair" ||
      row.intent.mode !== mode ||
      !row.plan
    )
      throw new IntegrityError("REPAIR_MANIFEST_INVALID");
    const intent = row.intent;
    if (row.state === "COMPLETED" && mode === "database_only")
      return row.result as unknown as DatabaseRepairProof;
    if (
      mode === "database_only"
        ? !isDatabaseRepairPlan(row.plan) ||
          row.plan.approvalFingerprint !== intent.approvalFingerprint
        : isDatabaseRepairPlan(row.plan)
    )
      throw new IntegrityError("REPAIR_MANIFEST_INVALID");
    if (expectedVersion !== undefined && row.version !== expectedVersion)
      throw new IntegrityError("STALE_OPERATION_REVISION");
    if (
      mode === "database_only"
        ? !["READY", "RETRYABLE", "RECOVERY_REQUIRED"].includes(row.state)
        : !["PROJECTING", "VERIFYING"].includes(row.state)
    )
      throw new IntegrityError("INVALID_OPERATION_STAGE");
    const steps = await tx.$queryRaw<
      StepRow[]
    >`SELECT * FROM buffalo_integrity.step WHERE operation_id=${claim.id}::uuid ORDER BY ordinal FOR UPDATE`;
    if (mode === "database_only" && steps.length)
      throw new IntegrityError("REPAIR_DATABASE_ONLY_HAS_CHAIN_STEPS");
    if (
      mode === "chain" &&
      (!steps.length ||
        steps.some(
          (step) => step.state !== "CONFIRMED" || !step.receipt || !step.proof,
        ))
    )
      throw new IntegrityError("NO_CHAIN_PROOF");
    const prefix = `${row.domain.chainId}:${row.domain.nft.toLowerCase()}:`;
    const expectedKeys = [
      ...new Set([
        ...intent.manifest.reservationChips.map(
          (chip) => `${prefix}chip:${chip}`,
        ),
        ...intent.manifest.reservationTokens.map(
          (token) => `${prefix}token:${token}`,
        ),
      ]),
    ].sort();
    const reservations = await tx.$queryRaw<
      { key: string }[]
    >`SELECT key FROM buffalo_integrity.reservation WHERE operation_id=${claim.id}::uuid ORDER BY key FOR UPDATE`;
    if (
      payloadHash(reservations.map((reservation) => reservation.key)) !==
      payloadHash(expectedKeys)
    )
      throw new IntegrityError("REPAIR_RESERVATION_LOST");
    const events = await tx.$queryRaw<
      { detail: DatabaseRepairProof }[]
    >`SELECT detail FROM buffalo_integrity.event WHERE operation_id=${claim.id}::uuid AND kind='REPAIR_DATABASE_PROJECTED' ORDER BY id DESC LIMIT 1`;
    const proof = await applyRepairDatabaseProjection(
      tx,
      intent.manifest.database,
      intent.manifestHash,
      events[0]?.detail,
    );
    if (!events.length)
      await this.event(
        tx,
        claim.id,
        "REPAIR_DATABASE_PROJECTED",
        asJson(proof),
      );
    return proof;
  }
  async projectRepairDatabase(claim: Claim): Promise<DatabaseRepairProof> {
    return this.locked(claim, (tx) =>
      this.repairProjection(tx, claim, "chain"),
    );
  }
  async completeDatabaseRepair(
    claim: Claim,
    expectedVersion: number,
  ): Promise<DatabaseRepairProof> {
    return this.locked(claim, async (tx) => {
      const proof = await this.repairProjection(
        tx,
        claim,
        "database_only",
        expectedVersion,
      );
      const updated =
        await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state='COMPLETED',result=${JSON.stringify(asJson(proof))}::jsonb,reason=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=${claim.id}::uuid AND state<>'COMPLETED'`;
      if (updated) {
        await tx.$executeRaw`DELETE FROM buffalo_integrity.reservation WHERE operation_id=${claim.id}::uuid`;
        await this.event(tx, claim.id, "COMPLETED", asJson(proof));
      }
      return proof;
    });
  }
  async steps(id: string): Promise<Step[]> {
    return this.transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        StepRow[]
      >`SELECT s.*, (s.state='SIGNED' AND EXISTS (
        SELECT 1 FROM buffalo_integrity.event e WHERE e.operation_id=s.operation_id AND e.step_id=s.id
        AND e.kind='SIGNED_BEFORE_BROADCAST' AND e.detail->>'protocol'='2' AND e.detail->>'hash'=s.transaction_hash
      ) AND NOT EXISTS (
        SELECT 1 FROM buffalo_integrity.event e WHERE e.operation_id=s.operation_id AND e.step_id=s.id
        AND e.kind IN ('BROADCAST_STARTED','SIGNED_STEP_RECOVERY','STEP_PENDING','STEP_UNKNOWN')
      )) AS never_sent FROM buffalo_integrity.step s WHERE operation_id=${id}::uuid ORDER BY ordinal`;
      return rows.map(step);
    });
  }
  async claim(
    id: string,
    owner: string,
    holder: string,
  ): Promise<Claim | null> {
    return this.transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { fence: bigint }[]
      >`UPDATE buffalo_integrity.operation SET lease_owner=${holder},lease_until=clock_timestamp()+(${this.leaseSeconds}::double precision*interval '1 second'),fence=fence+1 WHERE id=${id}::uuid AND owner=${owner} AND (lease_until IS NULL OR lease_until<clock_timestamp()) RETURNING fence`;
      return rows[0]
        ? { id, owner, holder, fence: rows[0].fence.toString() }
        : null;
    });
  }
  async release(claim: Claim): Promise<void> {
    await this.transaction(async (tx) => {
      await tx.$executeRaw`UPDATE buffalo_integrity.operation SET lease_owner=NULL,lease_until=NULL WHERE id=${claim.id}::uuid AND owner=${claim.owner} AND fence=${BigInt(claim.fence)} AND lease_owner=${claim.holder}`;
    });
  }
  async setState(
    claim: Claim,
    state: OperationState,
    reason?: string,
    result?: Json,
    evidence?: Record<string, Json>,
  ): Promise<void> {
    await this.locked(claim, async (tx) => {
      await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state=${state},reason=${reason ?? null},result=COALESCE(${result === undefined ? null : JSON.stringify(result)}::jsonb,result),version=version+1,updated_at=clock_timestamp() WHERE id=${claim.id}::uuid`;
      if (state === "READY" && reason === "WALLET_QUEUE_BUSY")
        await tx.$executeRaw`UPDATE buffalo_integrity.step SET updated_at=clock_timestamp()
          WHERE operation_id=${claim.id}::uuid AND state='RESERVED' AND signed_bytes IS NULL`;
      await this.event(tx, claim.id, state, {
        ...evidence,
        ...(reason ? { reason } : {}),
      });
    });
  }
  async ready(claim: Claim, plan: Plan): Promise<void> {
    await this.locked(claim, async (tx) => {
      const updated =
        await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state='READY',plan=${JSON.stringify(plan)}::jsonb,version=version+1,updated_at=clock_timestamp() WHERE id=${claim.id}::uuid AND state='DRAFT' AND plan IS NULL AND NOT (intent->>'kind'='identity_repair' AND intent->>'mode'='database_only')`;
      if (!updated) throw new IntegrityError("INVALID_OPERATION_STAGE");
      await this.event(tx, claim.id, "READY");
    });
  }
  async reserveStep(
    claim: Claim,
    spec: StepSpec,
    ordinal: number,
    plan: Plan,
  ): Promise<Step> {
    return this.locked(claim, async (tx) => {
      const operations = await tx.$queryRaw<
        OpRow[]
      >`SELECT * FROM buffalo_integrity.operation WHERE id=${claim.id}::uuid`;
      const intent = operations[0]!.intent;
      if (
        intent.kind === "identity_repair" &&
        (intent.mode === "database_only" || spec.kind === "mint")
      )
        throw new IntegrityError("REPAIR_CHAIN_ACTION_FORBIDDEN");
      const id = randomUUID();
      await tx.$executeRaw`INSERT INTO buffalo_integrity.step(id,operation_id,ordinal,kind,expected,chain_id,sender) VALUES (${id}::uuid,${claim.id}::uuid,${ordinal},${spec.kind},${JSON.stringify(spec.call)}::jsonb,${plan.domain.chainId},${plan.sender.toLowerCase()}) ON CONFLICT(operation_id,ordinal) DO NOTHING`;
      const rows = await tx.$queryRaw<
        StepRow[]
      >`SELECT * FROM buffalo_integrity.step WHERE operation_id=${claim.id}::uuid AND ordinal=${ordinal}`;
      if (!rows[0] || payloadHash(rows[0].expected) !== payloadHash(spec.call))
        throw new IntegrityError("STEP_INTENT_CONFLICT");
      await this.event(tx, claim.id, "STEP_RESERVED", {}, rows[0].id);
      return step(rows[0]);
    });
  }
  /** READY/WALLET_QUEUE_BUSY starts a ticket. Renewing only the unsigned step's
   * timestamp preserves the operation timestamp (FIFO order) and revision.
   * An expired ticket must rejoin at the back through a new READY transition.
   * Use one statement snapshot for the holder and all active waiters. */
  private async walletPosition(tx: Tx, current: Step) {
    const [row] = await tx.$queryRaw<
      { holder: string | null; position: number | null; waiting: number }[]
    >`WITH holder AS (
      SELECT w.active_step AS id
      FROM buffalo_integrity.wallet_lease w
      JOIN buffalo_integrity.step s ON s.id=w.active_step
      JOIN buffalo_integrity.operation o ON o.id=s.operation_id
      WHERE w.chain_id=${current.chainId} AND w.sender=${current.sender}
        AND NOT (
          w.lease_until IS NOT NULL AND w.lease_until < statement_timestamp()
          AND (o.lease_until IS NULL OR o.lease_until < statement_timestamp())
          AND s.state='RESERVED' AND s.signed_bytes IS NULL AND s.transaction_hash IS NULL
          AND s.nonce IS NULL AND s.calldata_hash IS NULL AND s.transaction_envelope IS NULL
          AND s.receipt IS NULL AND s.proof IS NULL
        )
    ), waiters AS (
      SELECT s.id, row_number() OVER (ORDER BY o.updated_at, s.id) - 1 AS ahead
      FROM buffalo_integrity.step s JOIN buffalo_integrity.operation o ON o.id=s.operation_id
      WHERE s.chain_id=${current.chainId} AND s.sender=${current.sender}
        AND s.state='RESERVED' AND s.signed_bytes IS NULL
        AND o.state='READY' AND o.reason='WALLET_QUEUE_BUSY'
        AND s.updated_at >= statement_timestamp() - ${queueHeartbeatSeconds}::int * interval '1 second'
        AND NOT EXISTS (SELECT 1 FROM holder WHERE holder.id=s.id)
    )
    SELECT (SELECT id FROM holder) AS holder,
      (SELECT ahead::int FROM waiters WHERE id=${current.id}::uuid) AS position,
      (SELECT count(*)::int FROM waiters) AS waiting`;
    if (!row) throw new IntegrityError("STALE_WALLET_LEASE");
    return row;
  }
  async queueAhead(current: Step, renew?: Claim): Promise<number | undefined> {
    const read = async (tx: Tx) => {
      if (renew) {
        const live =
          await tx.$executeRaw`UPDATE buffalo_integrity.step SET updated_at=clock_timestamp()
          WHERE id=${current.id}::uuid AND operation_id=${renew.id}::uuid AND state='RESERVED' AND signed_bytes IS NULL
          AND updated_at >= statement_timestamp() - ${queueHeartbeatSeconds}::int * interval '1 second'`;
        if (!live) return undefined;
      }
      const row = await this.walletPosition(tx, current);
      if (row.holder === current.id) return 0;
      return row.position === null
        ? undefined
        : row.position + (row.holder ? 1 : 0);
    };
    return renew ? this.locked(renew, read) : this.transaction(read);
  }
  async wallet(claim: Claim, current: Step): Promise<WalletClaim | null> {
    return this.locked(claim, async (tx) => {
      // Lock this exact wallet before reading eligibility. A second statement
      // sees the committed journal of a worker that held the lock before us.
      // WHERE false takes the conflict lock without writing a new row version.
      await tx.$executeRaw`INSERT INTO buffalo_integrity.wallet_lease(chain_id,sender)
        VALUES (${current.chainId},${current.sender}) ON CONFLICT(chain_id,sender)
        DO UPDATE SET active_step=EXCLUDED.active_step WHERE false`;
      const row = await this.walletPosition(tx, current);
      if (row.holder && row.holder !== current.id) return null;
      if (
        !row.holder &&
        !current.signedBytes &&
        (row.position ?? row.waiting) > 0
      )
        return null;
      const rows = await tx.$queryRaw<
        { fence: bigint }[]
      >`UPDATE buffalo_integrity.wallet_lease SET active_step=${current.id}::uuid,fence=fence+1,
        lease_until=clock_timestamp()+(${this.leaseSeconds}::double precision*interval '1 second')
        WHERE chain_id=${current.chainId} AND sender=${current.sender}
        RETURNING fence`;
      return rows[0]
        ? {
            chainId: current.chainId,
            sender: current.sender,
            stepId: current.id,
            fence: rows[0].fence.toString(),
          }
        : null;
    });
  }
  async journal(
    claim: Claim,
    wallet: WalletClaim,
    current: Step,
    signed: Signed,
  ): Promise<void> {
    await this.locked(claim, async (tx) => {
      const guard = await tx.$queryRaw<
        { fence: bigint }[]
      >`SELECT fence FROM buffalo_integrity.wallet_lease WHERE chain_id=${wallet.chainId} AND sender=${wallet.sender} AND active_step=${current.id}::uuid AND fence=${BigInt(wallet.fence)} AND lease_until>clock_timestamp() FOR UPDATE`;
      if (!guard[0]) throw new IntegrityError("STALE_WALLET_LEASE");
      const updated =
        await tx.$executeRaw`UPDATE buffalo_integrity.step SET nonce=${BigInt(signed.envelope.nonce)},calldata_hash=${payloadHash(signed.envelope.data)},transaction_hash=${signed.hash},signed_bytes=${signed.bytes},transaction_envelope=${JSON.stringify(signed.envelope)}::jsonb,state='SIGNED',updated_at=clock_timestamp() WHERE id=${current.id}::uuid AND operation_id=${claim.id}::uuid AND state='RESERVED' AND signed_bytes IS NULL AND transaction_hash IS NULL AND nonce IS NULL AND calldata_hash IS NULL AND transaction_envelope IS NULL AND receipt IS NULL AND proof IS NULL`;
      if (!updated) throw new IntegrityError("STEP_ALREADY_SIGNED");
      await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state='SIGNING',reason=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=${claim.id}::uuid`;
      await this.event(
        tx,
        claim.id,
        "SIGNED_BEFORE_BROADCAST",
        {
          hash: signed.hash,
          nonce: signed.envelope.nonce,
          protocol: 2,
          walletFence: wallet.fence,
        },
        current.id,
      );
    });
  }
  async recordMissing(claim: Claim, current: Step) {
    await this.locked(claim, (tx) =>
      this.event(
        tx,
        claim.id,
        "SIGNED_HASH_MISSING",
        { hash: current.hash, fence: claim.fence },
        current.id,
      ),
    );
  }
  /** The marker and one-shot permit are committed together before dispatch.
   * Signed reservations do not expire. The wallet fence must still match the
   * exact journal that created this transaction, even after a restart. */
  async assertBroadcast(
    claim: Claim,
    current: Step,
    permit: BroadcastPermit = "first",
  ): Promise<void> {
    await this.locked(claim, async (tx) => {
      const [guard] = await tx.$queryRaw<
        {
          first_send: boolean;
          version: number;
          intent_kind: string;
          manual: boolean;
          recovered: boolean;
        }[]
      >`SELECT o.version, o.intent->>'kind' AS intent_kind,
        s.state='SIGNED' AND j.detail->>'protocol'='2' AND NOT EXISTS (
          SELECT 1 FROM buffalo_integrity.event e WHERE e.operation_id=o.id AND e.step_id=s.id
          AND e.kind IN ('BROADCAST_STARTED','SIGNED_STEP_RECOVERY','STEP_PENDING','STEP_UNKNOWN')
        ) AS first_send,
        EXISTS (SELECT 1 FROM buffalo_integrity.event e WHERE e.operation_id=o.id AND e.kind='CREATE_MINT_RECOVERY' AND e.detail->>'fence'=o.fence::text) AS manual,
        EXISTS (SELECT 1 FROM buffalo_integrity.event e WHERE e.operation_id=o.id AND
          ((s.kind='mint' AND e.kind='CREATE_MINT_RECOVERY' AND e.detail->>'fence' IS DISTINCT FROM o.fence::text)
          OR (e.step_id=s.id AND e.kind='SIGNED_STEP_RECOVERY'))) AS recovered
        FROM buffalo_integrity.step s JOIN buffalo_integrity.operation o ON o.id=s.operation_id
        JOIN buffalo_integrity.wallet_lease w ON w.active_step=s.id AND w.chain_id=s.chain_id AND w.sender=s.sender
        JOIN buffalo_integrity.event j ON j.operation_id=o.id AND j.step_id=s.id AND j.kind='SIGNED_BEFORE_BROADCAST'
        WHERE s.id=${current.id}::uuid AND s.operation_id=${claim.id}::uuid AND s.transaction_hash=${current.hash}
        AND s.signed_bytes IS NOT NULL AND s.transaction_envelope=${JSON.stringify(current.envelope)}::jsonb
        AND s.expected=${JSON.stringify(current.expected)}::jsonb AND s.nonce=${BigInt(current.nonce!)}
        AND s.kind=${current.kind} AND s.sender=${current.sender} AND s.chain_id=${current.chainId}
        AND s.state IN ('SIGNED','PENDING','UNKNOWN') AND s.receipt IS NULL AND s.proof IS NULL
        AND j.detail->>'hash'=s.transaction_hash AND (j.detail->>'protocol' IS NULL OR o.intent->>'kind'='identity_repair' OR j.detail->>'walletFence'=w.fence::text)
        FOR UPDATE OF s,w`;
      if (
        !guard ||
        (permit === "first" && !guard.first_send) ||
        (permit === "manualMint" &&
          (!guard.manual || guard.recovered || current.kind !== "mint")) ||
        (permit === "repair" && guard.intent_kind !== "identity_repair")
      )
        throw new IntegrityError("STALE_BROADCAST_LEASE");
      if (typeof permit === "object") {
        if (
          guard.recovered ||
          guard.manual ||
          guard.version !== permit.version ||
          guard.intent_kind === "identity_repair" ||
          guard.first_send
        )
          throw new IntegrityError("INVALID_OPERATION_STAGE");
        const rows = await tx.$queryRaw<
          JournalEvent[]
        >`SELECT kind, step_id, created_at, detail->>'reason' AS reason FROM buffalo_integrity.event
          WHERE operation_id=${claim.id}::uuid AND (kind<>'SIGNED_HASH_MISSING' OR detail->>'hash'=${current.hash}) ORDER BY id`;
        if (
          !hasMissingEvidence(rows) ||
          rows.filter((r) => r.kind === "SIGNED_BEFORE_BROADCAST").at(-1)
            ?.step_id !== current.id
        )
          throw new IntegrityError("INSUFFICIENT_RECOVERY_EVIDENCE");
        await this.event(
          tx,
          claim.id,
          "SIGNED_STEP_RECOVERY",
          {
            hash: current.hash,
            operator: permit.operator,
            role: "operator",
            reason: "SIGNED_HASH_MISSING",
            version: permit.version,
            fence: claim.fence,
          },
          current.id,
        );
      }
      await this.event(
        tx,
        claim.id,
        "BROADCAST_STARTED",
        { hash: current.hash, fence: claim.fence },
        current.id,
      );
    });
  }
  async markStep(
    claim: Claim,
    current: Step,
    state: Step["state"],
    receipt?: ReceiptProof,
    proof?: EffectProof,
  ): Promise<void> {
    await this.locked(claim, async (tx) => {
      await tx.$executeRaw`UPDATE buffalo_integrity.step SET state=${state},receipt=COALESCE(${receipt ? JSON.stringify(receipt) : null}::jsonb,receipt),proof=COALESCE(${proof ? JSON.stringify(proof.details) : null}::jsonb,proof),updated_at=clock_timestamp() WHERE id=${current.id}::uuid AND operation_id=${claim.id}::uuid`;
      if (proof?.actualToken) {
        const prefix = `${current.chainId}:`;
        const rows = await tx.$queryRaw<
          OpRow[]
        >`SELECT * FROM buffalo_integrity.operation WHERE id=${claim.id}::uuid`;
        const record = rows[0]!;
        const key = `${prefix}${record.domain.nft.toLowerCase()}:token:${proof.actualToken}`;
        const claimed =
          await tx.$executeRaw`INSERT INTO buffalo_integrity.reservation(key,operation_id) VALUES (${key},${claim.id}::uuid) ON CONFLICT DO NOTHING`;
        if (!claimed) {
          const existing = await tx.$queryRaw<
            { operation_id: string }[]
          >`SELECT operation_id FROM buffalo_integrity.reservation WHERE key=${key}`;
          if (existing[0]?.operation_id !== claim.id)
            throw new IntegrityError("ACTUAL_TOKEN_RESERVED_BY_OTHER");
        }
        if (record.actual_token && record.actual_token !== proof.actualToken)
          throw new IntegrityError("ACTUAL_TOKEN_CHANGED");
        await tx.$executeRaw`UPDATE buffalo_integrity.operation SET actual_token=${proof.actualToken} WHERE id=${claim.id}::uuid`;
      }
      await this.event(
        tx,
        claim.id,
        `STEP_${state}`,
        { hash: current.hash, blockHash: receipt?.blockHash ?? null },
        current.id,
      );
    });
  }
  async releaseWallet(claim: Claim, current: Step): Promise<void> {
    await this.locked(claim, async (tx) => {
      // Rechecked mints may skip markStep but must still prove exclusive
      // ownership of the token reservation before any subsequent action.
      if (current.kind === "mint" && current.state === "CONFIRMED") {
        const held = await tx.$queryRaw<{ id: string }[]>`SELECT o.id
          FROM buffalo_integrity.operation o
          JOIN buffalo_integrity.reservation r ON r.operation_id=o.id
          WHERE o.id=${claim.id}::uuid AND o.actual_token IS NOT NULL
          AND r.key=${current.chainId}::text || ':' || lower(o.domain->>'nft') || ':token:' || o.actual_token`;
        if (!held.length)
          throw new IntegrityError("ACTUAL_TOKEN_RESERVED_BY_OTHER");
      }
      await tx.$executeRaw`UPDATE buffalo_integrity.wallet_lease SET active_step=NULL,lease_until=NULL WHERE chain_id=${current.chainId} AND sender=${current.sender} AND active_step=${current.id}::uuid AND EXISTS (SELECT 1 FROM buffalo_integrity.step WHERE id=${current.id}::uuid AND ((state IN ('CONFIRMED','REVERTED') AND receipt IS NOT NULL) OR (state='RESERVED' AND signed_bytes IS NULL AND nonce IS NULL AND transaction_hash IS NULL AND transaction_envelope IS NULL AND calldata_hash IS NULL AND receipt IS NULL AND proof IS NULL)))`;
    });
  }
  async complete(claim: Claim, result: PublicationProof): Promise<void> {
    await this.locked(claim, async (tx) => {
      const rows = await tx.$queryRaw<
        OpRow[]
      >`SELECT * FROM buffalo_integrity.operation WHERE id=${claim.id}::uuid`;
      if (rows[0]!.intent.kind === "identity_repair") {
        const prior = await tx.$queryRaw<
          { id: bigint }[]
        >`SELECT id FROM buffalo_integrity.event WHERE operation_id=${claim.id}::uuid AND kind='REPAIR_DATABASE_PROJECTED' LIMIT 1`;
        if (!prior.length)
          throw new IntegrityError("REPAIR_DATABASE_PROOF_MISMATCH");
        const proof = await this.repairProjection(tx, claim, "chain");
        if (proof.database !== result.database)
          throw new IntegrityError("REPAIR_DATABASE_PROOF_MISMATCH");
      }
      const unfinished = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM buffalo_integrity.step WHERE operation_id=${claim.id}::uuid AND state<>'CONFIRMED'`;
      if (unfinished.length) throw new IntegrityError("UNVERIFIED_STEPS");
      const count = await tx.$queryRaw<
        { count: bigint }[]
      >`SELECT count(*) FROM buffalo_integrity.step WHERE operation_id=${claim.id}::uuid`;
      if (!count[0]?.count) throw new IntegrityError("NO_CHAIN_PROOF");
      await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state='COMPLETED',result=${JSON.stringify(asJson(result))}::jsonb,reason=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=${claim.id}::uuid`;
      await tx.$executeRaw`DELETE FROM buffalo_integrity.reservation WHERE operation_id=${claim.id}::uuid`;
      await this.event(tx, claim.id, "COMPLETED", asJson(result));
    });
  }
  async cancel(claim: Claim): Promise<void> {
    await this.locked(claim, async (tx) => {
      const signed = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM buffalo_integrity.step WHERE operation_id=${claim.id}::uuid AND (state<>'RESERVED' OR signed_bytes IS NOT NULL OR transaction_hash IS NOT NULL OR transaction_envelope IS NOT NULL OR nonce IS NOT NULL OR calldata_hash IS NOT NULL OR receipt IS NOT NULL OR proof IS NOT NULL)`;
      if (signed.length)
        throw new IntegrityError("CANNOT_CANCEL_SIGNED_OPERATION");
      const changed =
        await tx.$executeRaw`UPDATE buffalo_integrity.operation SET state='CANCELLED',version=version+1 WHERE id=${claim.id}::uuid AND state IN ('DRAFT','READY','RETRYABLE','NEEDS_REVIEW','RECOVERY_REQUIRED','SIGNING')`;
      if (!changed) throw new IntegrityError("INVALID_CANCEL_STAGE");
      await tx.$executeRaw`UPDATE buffalo_integrity.wallet_lease SET active_step=NULL,lease_until=NULL WHERE active_step IN (SELECT id FROM buffalo_integrity.step WHERE operation_id=${claim.id}::uuid)`;
      await tx.$executeRaw`DELETE FROM buffalo_integrity.reservation WHERE operation_id=${claim.id}::uuid`;
      await this.event(tx, claim.id, "CANCELLED");
    });
  }
}
