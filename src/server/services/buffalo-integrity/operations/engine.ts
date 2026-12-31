import { operationStatus } from "./status";
import { isDatabaseRepairPlan } from "./types";
import {
  bindOperationId,
  reportDiagnostic,
} from "~/server/diagnostics/reporter";
import { randomUUID } from "crypto";
import {
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  type Hex,
  type TransactionSerialized,
} from "viem";
import {
  IntegrityError,
  PublicationReadbackError,
  payloadHash,
  asJson,
} from "./hash";
import {
  type Repository,
  type ChainPorts,
  type Operation,
  type Claim,
  type Step,
  type Domain,
  type OperationIntent,
  type Signed,
  type Plan,
} from "./types";

function assertPlan(plan: Plan, operation: Operation) {
  if (
    payloadHash({
      ...plan.domain,
      nft: plan.domain.nft.toLowerCase(),
      manager: plan.domain.manager.toLowerCase(),
    }) !== payloadHash(operation.domain) ||
    !/^0x[0-9a-fA-F]{40}$/.test(plan.sender) ||
    plan.confirmations < 3 ||
    !Number.isInteger(plan.confirmations) ||
    !/^\d+$/.test(plan.maxFeeWei) ||
    BigInt(plan.maxFeeWei) <= 0n
  )
    throw new IntegrityError("INVALID_SERVER_PLAN");
}
export async function verifySignedEnvelope(
  step: Step,
  signed: Signed,
  nonce: number,
  plan: Plan,
): Promise<void> {
  const parsed = parseTransaction(signed.bytes as Hex);
  const sender = await recoverTransactionAddress({
    serializedTransaction: signed.bytes as TransactionSerialized,
  });
  const envelope = signed.envelope;
  if (
    keccak256(signed.bytes as Hex).toLowerCase() !==
      signed.hash.toLowerCase() ||
    sender.toLowerCase() !== step.sender.toLowerCase() ||
    envelope.from.toLowerCase() !== step.sender.toLowerCase() ||
    parsed.chainId !== step.chainId ||
    envelope.chainId !== step.chainId ||
    (parsed.nonce ?? 0) !== nonce ||
    envelope.nonce !== nonce ||
    parsed.to?.toLowerCase() !== step.expected.to.toLowerCase() ||
    envelope.to.toLowerCase() !== step.expected.to.toLowerCase() ||
    (parsed.data ?? "0x").toLowerCase() !== step.expected.data.toLowerCase() ||
    envelope.data.toLowerCase() !== step.expected.data.toLowerCase() ||
    (parsed.value ?? 0n) !== BigInt(step.expected.value) ||
    envelope.value !== step.expected.value ||
    parsed.gas !== BigInt(envelope.gas) ||
    parsed.gasPrice !== BigInt(envelope.gasPrice) ||
    BigInt(envelope.gas) <= 0n ||
    BigInt(envelope.gasPrice) <= 0n ||
    BigInt(envelope.value) !== 0n ||
    BigInt(envelope.gas) * BigInt(envelope.gasPrice) > BigInt(plan.maxFeeWei)
  ) {
    throw new IntegrityError("SIGNED_ENVELOPE_MISMATCH");
  }
}

/** One bounded step per request; SQL leases never enclose a network call. */
export class OperationEngine {
  constructor(
    private readonly repository: Repository,
    private readonly chain: ChainPorts,
    private readonly budget = { milliseconds: 55000, now: () => Date.now() },
  ) {}
  private async io<T>(
    deadline: number,
    callback: () => Promise<T>,
  ): Promise<T> {
    if (this.budget.now() >= deadline)
      throw new IntegrityError("REQUEST_BUDGET_EXCEEDED");
    const result = await callback();
    if (this.budget.now() >= deadline)
      throw new IntegrityError("REQUEST_BUDGET_EXCEEDED");
    return result;
  }
  async create(
    owner: string,
    key: string,
    intent: OperationIntent,
    domain: Domain,
  ) {
    return this.repository.create(owner, key, intent, domain);
  }
  async status(id: string, owner: string, known?: Operation) {
    const operation =
      known?.id === id && known.owner === owner
        ? known
        : await this.repository.get(id, owner);
    bindOperationId(operation.id);
    const steps = await this.repository.steps(id);
    const waiting =
      operation.state === "READY" && operation.reason === "WALLET_QUEUE_BUSY"
        ? steps.find((step) => step.state === "RESERVED" && !step.signedBytes)
        : undefined;
    return operationStatus(
      operation,
      steps.map((step) => ({ ...step, hasSignedBytes: !!step.signedBytes })),
      waiting ? await this.repository.queueAhead?.(waiting) : undefined,
    );
  }

  private async withClaim<T>(
    id: string,
    owner: string,
    callback: (claim: Claim, operation: Operation) => Promise<T>,
  ): Promise<T | null> {
    await this.repository.get(id, owner);
    bindOperationId(id);
    const claim = await this.repository.claim(id, owner, randomUUID());
    if (!claim) return null;
    try {
      return await callback(claim, await this.repository.get(id, owner));
    } finally {
      await this.repository.release(claim);
    }
  }
  async prepare(id: string, owner: string, expectedVersion: number) {
    await this.prepareOnly(id, owner, expectedVersion);
    return this.status(id, owner);
  }
  async prepareOnly(id: string, owner: string, expectedVersion: number) {
    await this.withClaim(id, owner, async (claim, operation) => {
      if (operation.state !== "DRAFT" || operation.version !== expectedVersion)
        throw new IntegrityError("STALE_DRAFT_REVISION");
      if (
        operation.intent.kind === "identity_repair" &&
        operation.intent.mode === "database_only"
      )
        throw new IntegrityError("REPAIR_DATABASE_EXECUTOR_REQUIRED");
      const plan = await this.io(
        this.budget.now() + this.budget.milliseconds,
        () => this.chain.prepare(operation),
      );
      assertPlan(plan, operation);
      await this.repository.ready(claim, plan);
    });
  }
  async cancel(id: string, owner: string) {
    await this.withClaim(id, owner, async (claim) =>
      this.repository.cancel(claim),
    );
    return this.status(id, owner);
  }
  // Manual recovery is deliberately separate from advance: it can never
  // create a step, select a new nonce, sign, or approve registration.
  async recoverSignedMint(
    id: string,
    owner: string,
    expectedVersion: number,
    authorize: (op: Operation) => Promise<boolean>,
  ) {
    await this.withClaim(id, owner, async (claim, op) => {
      if (op.version !== expectedVersion)
        throw new IntegrityError("STALE_OPERATION_REVISION");
      if (
        op.intent.kind !== "create" ||
        op.state !== "BROADCAST_UNKNOWN" ||
        op.reason !== "BROADCAST_RESULT_UNKNOWN" ||
        op.actualToken !== null ||
        !op.plan ||
        isDatabaseRepairPlan(op.plan)
      )
        throw new IntegrityError("INVALID_OPERATION_STAGE");
      const steps = await this.repository.steps(id);
      const step = steps[0];
      assertPlan(op.plan, op);
      if (
        steps.length !== 1 ||
        !step ||
        step.kind !== "mint" ||
        step.ordinal !== 0 ||
        step.operationId !== id ||
        step.state !== "UNKNOWN" ||
        step.nonce === null ||
        !Number.isSafeInteger(Number(step.nonce)) ||
        !step.signedBytes ||
        !step.hash ||
        !step.envelope ||
        step.receipt !== null ||
        step.proof !== null ||
        step.chainId !== op.plan.domain.chainId ||
        step.sender.toLowerCase() !== op.plan.sender.toLowerCase() ||
        step.calldataHash !== payloadHash(step.expected.data)
      )
        throw new IntegrityError("INVALID_OPERATION_STAGE");
      const planned = await this.chain.nextStep(op, []);
      if (
        planned?.kind !== "mint" ||
        payloadHash(planned.call) !== payloadHash(step.expected)
      )
        throw new IntegrityError("STEP_INTENT_CONFLICT");
      await verifySignedEnvelope(
        step,
        { hash: step.hash, bytes: step.signedBytes, envelope: step.envelope },
        Number(step.nonce),
        op.plan,
      );
      if (!(await authorize(op)))
        throw new IntegrityError("INVALID_OPERATION_STAGE");
      if (
        await this.reconcile(
          claim,
          op,
          step,
          this.budget.now() + this.budget.milliseconds,
          false,
          false,
          true,
        )
      )
        await this.repository.setState(claim, "AWAITING_METADATA_ACTION");
    });
  }
  async advance(...args: Parameters<OperationEngine["advanceOnly"]>) {
    await this.advanceOnly(...args);
    return this.status(args[0], args[1]);
  }
  async advanceOnly(
    id: string,
    owner: string,
    action: "mint" | "metadata" | "resume",
    expectedVersion?: number,
    recoveryDecision?: (
      op: Operation,
    ) => Promise<"autoPublication" | "autoReconcile" | "wait" | null>,
  ) {
    await this.withClaim(id, owner, async (claim, initial) => {
      if (expectedVersion !== undefined && initial.version !== expectedVersion)
        throw new IntegrityError("STALE_OPERATION_REVISION");
      if (["DRAFT", "CANCELLED"].includes(initial.state))
        throw new IntegrityError("INVALID_OPERATION_STAGE");
      if (initial.state === "COMPLETED") return;
      if (initial.state === "NEEDS_REVIEW") {
        // Only a user-confirmed retry of the same, wholly unsigned create mint.
        if (
          initial.reason !== "GAS_BUDGET_EXCEEDED" ||
          initial.intent.kind !== "create" ||
          action !== "mint" ||
          expectedVersion === undefined ||
          initial.actualToken !== null ||
          !initial.plan ||
          isDatabaseRepairPlan(initial.plan)
        )
          return;
        const steps = await this.repository.steps(id);
        const step = steps[0];
        if (
          steps.length !== 1 ||
          !step ||
          step.ordinal !== 0 ||
          step.operationId !== id ||
          step.kind !== "mint" ||
          step.state !== "RESERVED" ||
          step.chainId !== initial.plan.domain.chainId ||
          step.sender.toLowerCase() !== initial.plan.sender.toLowerCase() ||
          step.signedBytes !== null ||
          step.hash !== null ||
          step.nonce !== null ||
          step.calldataHash !== null ||
          step.envelope !== null ||
          step.receipt !== null ||
          step.proof !== null
        )
          return;
        assertPlan(initial.plan, initial);
        const planned = await this.chain.nextStep(initial, []);
        if (
          planned?.kind !== "mint" ||
          payloadHash(planned.call) !== payloadHash(step.expected)
        )
          return;
      }
      if (!initial.plan) throw new IntegrityError("NO_APPROVED_PLAN");
      if (isDatabaseRepairPlan(initial.plan))
        throw new IntegrityError("REPAIR_DATABASE_EXECUTOR_REQUIRED");
      try {
        const mode = recoveryDecision ? await recoveryDecision(initial) : null;
        if (mode === "wait") return;
        if (mode) {
          await this.recoverConfirmedWork(claim, initial, mode);
          return;
        }
        await this.advanceClaim(
          claim,
          initial,
          action,
          this.budget.now() + this.budget.milliseconds,
        );
      } catch (error) {
        const publicationPending =
          error instanceof IntegrityError &&
          error.code === "PUBLIC_ASSET_READBACK_PENDING";
        // Unknown adapter errors are classified without logging provider strings/bytes.
        reportDiagnostic(error, {
          operationId: id,
          outcome: publicationPending ? "pending" : "unknown",
          nextAction: publicationPending
            ? "resume_existing"
            : "contact_support",
        });
        if (publicationPending) {
          await this.repository.setState(
            claim,
            "RECOVERY_REQUIRED",
            error.code,
            undefined,
            error instanceof PublicationReadbackError
              ? { readback: error.evidence }
              : undefined,
          );
          return;
        }
        if (error instanceof IntegrityError) {
          // Stale workers never change state or broadcast; the current owner reconciles its journal.
          if (
            [
              "STALE_OPERATION_LEASE",
              "STALE_WALLET_LEASE",
              "STALE_BROADCAST_LEASE",
            ].includes(error.code)
          )
            return;
          if (error.code === "EXPLICIT_MINT_ACTION_REQUIRED") throw error;
          if (error.code === "GAS_BUDGET_EXCEEDED") {
            // A rejected quote never consumes a nonce. Release only the unsigned
            // step's wallet slot, retaining the operation and chip reservation.
            for (const step of await this.repository.steps(id)) {
              if (
                step.state === "RESERVED" &&
                !step.signedBytes &&
                !step.hash &&
                step.nonce === null
              )
                await this.repository.releaseWallet(claim, step);
            }
          }
          if (error.code === "INTEGRITY_WRITES_PAUSED") {
            for (const step of await this.repository.steps(id))
              if (!step.signedBytes && step.state === "RESERVED")
                await this.repository.releaseWallet(claim, step);
            await this.repository.setState(claim, "READY", error.code);
            return;
          }
          if (error.code === "HISTORICAL_STATE_REQUIRED") {
            await this.repository.setState(
              claim,
              "RECOVERY_REQUIRED",
              error.code,
            );
            return;
          }
          if (error.code === "REQUEST_BUDGET_EXCEEDED") {
            const steps = await this.repository.steps(id);
            await this.repository.setState(
              claim,
              steps.some((step) => step.hash)
                ? "RECOVERY_REQUIRED"
                : "RETRYABLE",
              error.code,
            );
            return;
          }
          await this.repository.setState(claim, "NEEDS_REVIEW", error.code);
        } else {
          const steps = await this.repository.steps(id);
          await this.repository.setState(
            claim,
            steps.some((step) => step.hash) ? "RECOVERY_REQUIRED" : "RETRYABLE",
            "ADAPTER_UNAVAILABLE",
          );
        }
      }
    });
  }
  /** Operator review only reconciles the existing mined receipt. It cannot
   * sign, rebroadcast, select a new step, or publish business data. */
  async reviewReceipt(id: string, owner: string, expectedVersion: number) {
    await this.withClaim(id, owner, async (claim, initial) => {
      if (initial.version !== expectedVersion)
        throw new IntegrityError("STALE_OPERATION_REVISION");
      if (
        initial.state !== "NEEDS_REVIEW" ||
        initial.reason !== "RECEIPT_TRANSACTION_MISMATCH" ||
        !initial.plan ||
        isDatabaseRepairPlan(initial.plan)
      )
        throw new IntegrityError("INVALID_OPERATION_STAGE");
      const steps = await this.repository.steps(id);
      const current =
        steps.find((s) => s.state !== "CONFIRMED") ?? steps.at(-1);
      if (!current?.signedBytes || !current.hash || current.kind === "mint")
        throw new IntegrityError("INVALID_OPERATION_STAGE");
      if (
        await this.reconcile(
          claim,
          initial,
          current,
          this.budget.now() + this.budget.milliseconds,
          true,
        )
      )
        await this.repository.setState(claim, "CHAIN_STEPS");
    });
    return this.status(id, owner);
  }
  private async recoverConfirmedWork(
    claim: Claim,
    op: Operation,
    mode: "autoReconcile" | "autoPublication",
  ) {
    if (
      op.intent.kind === "identity_repair" ||
      !op.plan ||
      isDatabaseRepairPlan(op.plan)
    )
      throw new IntegrityError("INVALID_OPERATION_STAGE");
    const steps = await this.repository.steps(op.id);
    const deadline = this.budget.now() + this.budget.milliseconds;
    if (mode === "autoReconcile") {
      if (!["CHAIN_PENDING", "BROADCAST_UNKNOWN"].includes(op.state)) return;
      const current = steps.find((s) => s.state !== "CONFIRMED");
      if (!current?.hash || !current.signedBytes)
        throw new IntegrityError("MISSING_DURABLE_NONCE");
      if (await this.reconcile(claim, op, current, deadline, false, true))
        await this.repository.setState(
          claim,
          current.kind === "mint" ? "AWAITING_METADATA_ACTION" : "CHAIN_STEPS",
        );
      return;
    }
    if (
      op.state !== "RECOVERY_REQUIRED" ||
      op.reason !== "PUBLIC_ASSET_READBACK_PENDING"
    )
      return;
    if (
      (op.intent.kind === "create" &&
        (!op.actualToken || !steps.some((s) => s.kind === "mint"))) ||
      !steps.some((s) => s.kind === "uri") ||
      steps.some((s) => s.state !== "CONFIRMED" || !s.receipt)
    )
      throw new IntegrityError("NO_CHAIN_PROOF");
    for (const step of steps) {
      if (!(await this.reconcile(claim, op, step, deadline, true)))
        throw new IntegrityError("CONFIRMED_RECEIPT_CHANGED");
    }
    if (await this.io(deadline, () => this.chain.nextStep(op, steps)))
      throw new IntegrityError("PUBLICATION_PROOF_MISMATCH");
    // Keep the durable recovery state until completion so an interrupted call
    // cannot fall back to signing or reset its journaled retry allowance.
    const proof = await this.io(deadline, () =>
      this.chain.project(op, steps, claim),
    );
    if (
      !(await this.io(deadline, () =>
        this.chain.verifyPublication(op, steps, proof),
      ))
    )
      throw new IntegrityError("PUBLICATION_PROOF_MISMATCH");
    await this.repository.complete(claim, proof);
  }
  private async advanceClaim(
    claim: Claim,
    initial: Operation,
    action: "mint" | "metadata" | "resume",
    deadline: number,
  ) {
    let operation = initial;
    const plan = operation.plan!;
    if (isDatabaseRepairPlan(plan))
      throw new IntegrityError("REPAIR_DATABASE_EXECUTOR_REQUIRED");
    let steps = await this.repository.steps(operation.id);
    if (
      steps.length > 8 ||
      steps.some((step) => step.expected.effects.length > 16)
    )
      throw new IntegrityError("OPERATION_BOUND_EXCEEDED");
    let current = steps.find((step) => step.state !== "CONFIRMED");
    // A positive position is only a wait hint. Zero or an expired ticket still
    // requires fresh prerequisite proofs and an atomic wallet acquisition.
    if (
      operation.state === "READY" &&
      operation.reason === "WALLET_QUEUE_BUSY" &&
      current?.state === "RESERVED" &&
      !current.signedBytes &&
      ((await this.repository.queueAhead?.(current, claim)) ?? 0) > 0
    )
      return;
    // Re-check canonicality/effects for every confirmed prerequisite before another irreversible action or publication.
    for (const previous of steps.filter((step) => step.state === "CONFIRMED")) {
      if (!(await this.reconcile(claim, operation, previous, deadline))) return;
    }
    if (!current) {
      operation = await this.repository.get(claim.id, claim.owner);
      const spec = await this.io(deadline, () =>
        this.chain.nextStep(operation, steps),
      );
      if (!spec) {
        if (!steps.length) throw new IntegrityError("NO_CHAIN_PROOF");
        await this.repository.setState(claim, "PROJECTING");
        const proof = await this.io(deadline, () =>
          this.chain.project(operation, steps, claim),
        );
        await this.repository.setState(
          claim,
          "VERIFYING",
          undefined,
          asJson(proof),
        );
        if (
          !(await this.io(deadline, () =>
            this.chain.verifyPublication(operation, steps, proof),
          ))
        )
          throw new IntegrityError("PUBLICATION_PROOF_MISMATCH");
        await this.repository.complete(claim, proof);
        return;
      }
      if (operation.intent.kind === "identity_repair" && spec.kind === "mint")
        throw new IntegrityError("REMINT_FORBIDDEN");
      if (spec.kind === "mint") {
        if (steps.some((step) => step.kind === "mint"))
          throw new IntegrityError("REMINT_FORBIDDEN");
        if (action !== "mint")
          throw new IntegrityError("EXPLICIT_MINT_ACTION_REQUIRED");
      } else if (
        steps.some((step) => step.kind === "mint") &&
        !steps.some((step) => step.kind !== "mint") &&
        action !== "metadata"
      ) {
        await this.repository.setState(claim, "AWAITING_METADATA_ACTION");
        return;
      }
      if (!spec.call.effects.length || BigInt(spec.call.value) !== 0n)
        throw new IntegrityError("MISSING_EFFECT_CONTRACT");
      if (steps.length >= 8 || spec.call.effects.length > 16)
        throw new IntegrityError("OPERATION_BOUND_EXCEEDED");
      current = await this.repository.reserveStep(
        claim,
        spec,
        steps.length,
        plan,
      );
      steps = [...steps, current];
    }
    if (current.state === "REVERTED" || current.state === "REVIEW") {
      await this.repository.setState(
        claim,
        "NEEDS_REVIEW",
        "STEP_REQUIRES_REVIEW",
      );
      return;
    }
    if (current.signedBytes) {
      if (await this.reconcile(claim, operation, current, deadline)) {
        const nextState =
          current.kind === "mint" ? "AWAITING_METADATA_ACTION" : "CHAIN_STEPS";
        await this.repository.setState(claim, nextState);
      }
      return;
    }
    const wallet = await this.repository.wallet(claim, current);
    if (!wallet) {
      await this.repository.setState(claim, "READY", "WALLET_QUEUE_BUSY");
      return;
    }
    const sender = current.sender;
    const nonce = await this.io(deadline, () => this.chain.nonce(sender));
    if (nonce.pending !== nonce.latest) {
      await this.repository.setState(
        claim,
        "RECOVERY_REQUIRED",
        "UNMANAGED_PENDING_NONCE",
      );
      return;
    }
    if (
      !Number.isSafeInteger(nonce.latest) ||
      nonce.latest < 0 ||
      !Number.isSafeInteger(nonce.pending)
    )
      throw new IntegrityError("INVALID_NONCE");
    const signingStep = current;
    const signed = await this.io(deadline, () =>
      this.chain.sign(operation, signingStep, nonce.latest),
    );
    await verifySignedEnvelope(current, signed, nonce.latest, plan);
    await this.repository.journal(claim, wallet, current, signed); // durable BEFORE any network broadcast
    const journaled = (await this.repository.steps(operation.id)).find(
      (entry) => entry.id === current.id,
    )!;
    // This is also the recovery path after a crash immediately before broadcast.
    await this.broadcast(claim, journaled, deadline);
  }
  private async broadcast(claim: Claim, step: Step, deadline: number) {
    try {
      await this.repository.assertBroadcast(claim, step);
      if (this.chain.beforeBroadcast)
        await this.io(deadline, async () =>
          this.chain.beforeBroadcast!(
            await this.repository.get(claim.id, claim.owner),
            step,
          ),
        );
      const hash = await this.io(deadline, () =>
        this.chain.broadcast(step.signedBytes!),
      );
      if (hash.toLowerCase() !== step.hash!.toLowerCase())
        throw new IntegrityError("BROADCAST_HASH_MISMATCH");
      await this.repository.markStep(claim, step, "PENDING");
      await this.repository.setState(claim, "CHAIN_PENDING");
    } catch (error) {
      if (error instanceof IntegrityError) throw error;
      reportDiagnostic(error, {
        code: "BROADCAST_RESULT_UNKNOWN",
        operationId: claim.id,
        outcome: "unknown",
        nextAction: "resume_existing",
      });
      await this.repository.markStep(claim, step, "UNKNOWN");
      await this.repository.setState(
        claim,
        "BROADCAST_UNKNOWN",
        "BROADCAST_RESULT_UNKNOWN",
      );
    }
  }
  private async reconcile(
    claim: Claim,
    operation: Operation,
    current: Step,
    deadline: number,
    reviewOnly = false,
    observeOnly = false,
    manualMint = false,
  ): Promise<boolean> {
    const observation = await this.io(deadline, () =>
      this.chain.observe(current),
    );
    if (
      reviewOnly &&
      (observation.state !== "receipt" ||
        !observation.canonical ||
        !operation.plan ||
        isDatabaseRepairPlan(operation.plan) ||
        observation.confirmations < operation.plan.confirmations ||
        observation.receipt.status !== "success" ||
        (current.receipt &&
          observation.receipt.blockHash !== current.receipt.blockHash))
    )
      return false;
    if (observation.state === "pending") {
      await this.repository.setState(claim, "CHAIN_PENDING");
      return false;
    }
    if (observation.state === "missing") {
      if (current.nonce === null)
        throw new IntegrityError("MISSING_DURABLE_NONCE");
      if (manualMint) {
        if (
          observation.latestNonce !== Number(current.nonce) ||
          observation.pendingNonce !== Number(current.nonce)
        )
          throw new IntegrityError("UNMANAGED_PENDING_NONCE");
        // assertBroadcast requires the original wallet reservation and live fence.
        await this.broadcast(claim, current, deadline);
        return false;
      }
      if (observation.latestNonce > Number(current.nonce)) {
        await this.repository.markStep(claim, current, "REVIEW");
        throw new IntegrityError("NONCE_CONSUMED_BY_UNKNOWN_TRANSACTION");
      }
      if (current.state === "CONFIRMED") {
        await this.repository.markStep(claim, current, "UNKNOWN");
        await this.repository.setState(
          claim,
          "RECOVERY_REQUIRED",
          "CONFIRMED_RECEIPT_DISAPPEARED",
        );
        return false;
      }
      if (observeOnly) return false;
      const wallet = await this.repository.wallet(claim, current);
      if (!wallet) {
        await this.repository.setState(
          claim,
          "RECOVERY_REQUIRED",
          "WALLET_RESERVATION_CONFLICT",
        );
        return false;
      }
      await this.broadcast(claim, current, deadline); // identical bytes/hash/nonce only, never re-sign
      return false;
    }
    const receipt = observation.receipt;
    if (receipt.transactionHash.toLowerCase() !== current.hash?.toLowerCase())
      throw new IntegrityError("RECEIPT_HASH_MISMATCH");
    if (
      !observation.canonical ||
      (current.receipt && receipt.blockHash !== current.receipt.blockHash)
    ) {
      await this.repository.markStep(claim, current, "UNKNOWN", receipt);
      await this.repository.setState(
        claim,
        "RECOVERY_REQUIRED",
        "REORG_UNCERTAINTY",
      );
      return false;
    }
    if (!operation.plan || isDatabaseRepairPlan(operation.plan))
      throw new IntegrityError("REPAIR_DATABASE_EXECUTOR_REQUIRED");
    if (observation.confirmations < operation.plan.confirmations) {
      await this.repository.setState(claim, "CHAIN_PENDING");
      return false;
    }
    if (receipt.status === "reverted") {
      await this.repository.markStep(claim, current, "REVERTED", receipt);
      await this.repository.releaseWallet(claim, current);
      throw new IntegrityError("TRANSACTION_REVERTED");
    }
    const proof = await this.io(deadline, () =>
      this.chain.verifyEffects(operation, current, receipt),
    );
    // The verifier always runs. Only omit the duplicate journal mutation.
    // Keep wallet cleanup separate for a crash after the first durable proof.
    if (
      current.state !== "CONFIRMED" ||
      !current.receipt ||
      current.proof == null ||
      payloadHash(current.receipt) !== payloadHash(receipt) ||
      payloadHash(current.proof) !== payloadHash(proof.details) ||
      (proof.actualToken && proof.actualToken !== operation.actualToken)
    )
      await this.repository.markStep(
        claim,
        current,
        "CONFIRMED",
        receipt,
        proof,
      );
    await this.repository.releaseWallet(claim, current);
    return true;
  }
}
