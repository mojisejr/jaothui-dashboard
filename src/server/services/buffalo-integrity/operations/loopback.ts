import {
  createPublicClient,
  createWalletClient,
  keccak256,
  decodeEventLog,
  decodeFunctionData,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  currentRpcContext,
  rpcReadTransport,
  rpcBroadcastTransport,
  rpcRetryAt,
  withRpcContext,
  type RpcBudget,
} from "./rpc-transport";
import { gasLimit } from "./gas-budget";
import { bitkub_mainnet } from "~/server/blockchain/chain";
import { abi as managerAbi } from "~/server/blockchain/metadata-maneger/abi";
import { abi as nftAbi } from "~/server/blockchain/nft/abi";
import { type RawMetadata } from "~/interfaces/i-metadata";
import { chainSnapshot, managerManifest } from "../field-policy";
import { IntegrityError, payloadHash, asJson } from "./hash";
import { bindReceiptEvidence, receiptEvidence } from "./receipt-evidence";
import { assertReceiptTransaction } from "./receipt-transaction";
import {
  type ChainPorts,
  type Claim,
  type Plan,
  type Operation,
  type Step,
  type StepSpec,
  type Signed,
  type EffectProof,
  type PublicationProof,
  type Json,
  type Domain,
} from "./types";

export function verifiedMintToken(
  event: Record<string, unknown>,
  expected: { receiver: string; tokenUri: string },
): bigint {
  // This NFT contract emits the mint recipient in MintWithMetadata.operator.
  if (
    typeof event._tokenId !== "bigint" ||
    event._tokenURI !== expected.tokenUri ||
    String(event.operator).toLowerCase() !== expected.receiver.toLowerCase()
  )
    throw new IntegrityError("MINT_EVENT_BINDING_MISMATCH");
  return event._tokenId;
}

export function assertLoopbackUrl(value: string): string {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  )
    throw new IntegrityError("LOOPBACK_ONLY");
  return url.href;
}
export function serializedValue(value: unknown): Json {
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value))
    return value.toLowerCase();
  if (Array.isArray(value))
    return value.map((entry: unknown) => serializedValue(entry));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        serializedValue(entry),
      ]),
    );
  return asJson(value);
}
export interface LoopbackConfig {
  expectedInstanceId: string;
  rpcUrl: string;
  optimized?: boolean;
  budget?: RpcBudget;
  privateKey: Hex;
  domain: Domain;
  codeHashes: Record<string, string>;
  maxFeeWei: string;
  prepare: (operation: Operation) => Promise<Plan>;
  beforeSign?: (operation: Operation) => Promise<void>;
  beforeBroadcast?: (operation: Operation, step: Step) => Promise<void>;
  reconcileCurrent?: (operation: Operation, step: Step) => Promise<void>;
  nextStep: (operation: Operation, steps: Step[]) => Promise<StepSpec | null>;
  project: (
    operation: Operation,
    steps: Step[],
    claim: Claim,
  ) => Promise<PublicationProof>;
  verifyPublication: (
    operation: Operation,
    steps: Step[],
    proof: PublicationProof,
  ) => Promise<boolean>;
}
/** Explicit test-only factory. No env/default RPC or production signer import exists. */
export function loopbackChainPorts(config: LoopbackConfig): ChainPorts {
  return configuredChainPorts(config);
}
export function productionChainPorts(
  config: LoopbackConfig & { checkpoint: { number: string; hash: string } },
): ChainPorts {
  const url = new URL(config.rpcUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new IntegrityError("PRODUCTION_RPC_HTTPS_REQUIRED");
  return configuredChainPorts(config, config.checkpoint);
}
function configuredChainPorts(
  config: LoopbackConfig,
  checkpoint?: { number: string; hash: string },
): ChainPorts {
  const rpc = checkpoint ? config.rpcUrl : assertLoopbackUrl(config.rpcUrl);
  const account = privateKeyToAccount(config.privateKey);
  const options = { optimized: config.optimized, budget: config.budget };
  const transport = rpcReadTransport(rpc, options);
  const broadcaster = createPublicClient({
    transport: rpcBroadcastTransport(rpc, options),
  });
  const publicClient = createPublicClient({
    chain: { ...bitkub_mainnet, id: config.domain.chainId },
    transport,
  });
  const dynamicRead = publicClient.readContract as (parameters: {
    address: Address;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
    blockNumber: bigint;
  }) => Promise<unknown>;
  const wallet = createWalletClient({
    account,
    chain: { ...bitkub_mainnet, id: config.domain.chainId },
    transport,
  });
  const allowed = [
    config.domain.nft.toLowerCase(),
    config.domain.manager.toLowerCase(),
  ];
  function checkContracts() {
    return Promise.all(
      allowed.map(async (contract) => {
        const code = await publicClient.getCode({
          address: contract as Address,
        });
        if (!code || keccak256(code) !== config.codeHashes[contract])
          throw new IntegrityError("DEPLOYED_CODE_CHANGED");
      }),
    );
  }
  async function isolated() {
    if (checkpoint) {
      const [block, chainId] = await Promise.all([
        publicClient.getBlock({ blockNumber: BigInt(checkpoint.number) }),
        publicClient.getChainId(),
        checkContracts(),
      ]);
      if (block.hash !== checkpoint.hash || chainId !== config.domain.chainId)
        throw new IntegrityError("PRODUCTION_NETWORK_MISMATCH");
    } else {
      const response = await fetch(rpc, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "anvil_metadata",
          params: [],
        }),
        signal: AbortSignal.timeout(2000),
      });
      const result = (await response.json()) as {
        result?: { clientVersion?: string; instanceId?: string };
      };
      const [chainId] = await Promise.all([
        publicClient.getChainId(),
        checkContracts(),
      ]);
      if (
        !result.result?.clientVersion?.toLowerCase().includes("anvil") ||
        result.result.instanceId !== config.expectedInstanceId ||
        chainId !== config.domain.chainId
      )
        throw new IntegrityError("NOT_ISOLATED_ANVIL");
    }
  }
  // Bound to a single engine claim. An abandoned preflight cannot be reused
  // by a subsequent worker, even when it has the exact same signed bytes.
  const checked = new WeakMap<
    object,
    { hash: string; step: Step["kind"]; version: number }
  >();
  const ports: ChainPorts = {
    async prepare(operation) {
      await isolated();
      const plan = await config.prepare(operation);
      if (plan.executionInstance !== config.expectedInstanceId)
        throw new IntegrityError("ISOLATED_INSTANCE_MISMATCH");
      if (
        plan.sender.toLowerCase() !== account.address.toLowerCase() ||
        BigInt(plan.maxFeeWei) > BigInt(config.maxFeeWei)
      )
        throw new IntegrityError("PLAN_SENDER_OR_GAS_BOUND");
      return plan;
    },
    nextStep: config.nextStep,

    async nonce(sender) {
      const [latest, pending] = await Promise.all([
        publicClient.getTransactionCount({
          address: sender as Address,
          blockTag: "latest",
        }),
        publicClient.getTransactionCount({
          address: sender as Address,
          blockTag: "pending",
        }),
      ]);
      return { latest, pending };
    },
    async sign(operation, step, nonce): Promise<Signed> {
      if (operation.plan?.executionInstance !== config.expectedInstanceId)
        throw new IntegrityError("ISOLATED_INSTANCE_MISMATCH");
      await isolated();
      await config.beforeSign?.(operation);
      if (!allowed.includes(step.expected.to.toLowerCase()))
        throw new IntegrityError("UNAPPROVED_CONTRACT");
      const nftCall =
        step.expected.to.toLowerCase() === config.domain.nft.toLowerCase();
      const decoded = decodeFunctionData({
        abi: (nftCall ? nftAbi : managerAbi) as Abi,
        data: step.expected.data as Hex,
      });
      const allowedFunctions: Record<string, string[]> = {
        mint: ["mintWithMetadata"],
        uri: ["setTokenURI"],
        metadata: ["addMetadata"],
        batch: ["addMetadataBatch"],
        dna_restore: ["setDNA"],
        parents: ["setParent"],
        setter: [
          "setName",
          "setHeight",
          "setCertId",
          "setDetail",
          "setRarity",
          "setDNA",
        ],
      };
      if (!allowedFunctions[step.kind]?.includes(decoded.functionName))
        throw new IntegrityError("UNAPPROVED_CONTRACT_ACTION");
      if (
        !operation.plan ||
        !("sender" in operation.plan) ||
        operation.plan.sender.toLowerCase() !== account.address.toLowerCase()
      )
        throw new IntegrityError("UNAPPROVED_SIGNER");
      const call = {
        account,
        to: step.expected.to as Address,
        data: step.expected.data as Hex,
        value: BigInt(step.expected.value),
      };
      const [estimate, gasPrice] = await Promise.all([
        // A local Account makes viem prepare fees, gas and a second pending
        // nonce internally. Specify the same from address for estimation.
        publicClient.estimateGas(
          config.optimized
            ? { ...call, account: account.address, nonce }
            : call,
        ),
        publicClient.getGasPrice(),
      ]);
      const configured = BigInt(config.maxFeeWei);
      const approved = BigInt(operation.plan.maxFeeWei);
      const gas = gasLimit(
        estimate,
        gasPrice,
        configured < approved ? configured : approved,
        operation.intent.kind === "create" && step.kind === "mint",
      );
      if (gas < (estimate * 125n) / 100n) {
        try {
          await publicClient.call({ ...call, gas, gasPrice });
        } catch (error) {
          if (rpcRetryAt(error) !== undefined) throw error;
          throw new IntegrityError("GAS_BUDGET_EXCEEDED");
        }
      }
      const bytes = await wallet.signTransaction({
        ...call,
        nonce,
        gas,
        gasPrice,
        type: "legacy",
      });
      return {
        bytes,
        hash: keccak256(bytes),
        envelope: {
          chainId: config.domain.chainId,
          from: account.address,
          to: call.to,
          data: call.data,
          value: call.value.toString(),
          nonce,
          gas: gas.toString(),
          gasPrice: gasPrice.toString(),
        },
      };
    },
    async assertRecoveryFunds(operation, step) {
      const plan = operation.plan,
        envelope = step.envelope;
      if (
        !plan ||
        !("sender" in plan) ||
        plan.executionInstance !== config.expectedInstanceId
      )
        throw new IntegrityError("ISOLATED_INSTANCE_MISMATCH");
      if (
        !envelope ||
        [plan.sender, step.sender, envelope.from].some(
          (sender) => sender.toLowerCase() !== account.address.toLowerCase(),
        ) ||
        envelope.chainId !== config.domain.chainId
      )
        throw new IntegrityError("UNAPPROVED_SIGNER");
      const fee = BigInt(envelope.gas) * BigInt(envelope.gasPrice);
      if (
        fee <= 0n ||
        fee > BigInt(plan.maxFeeWei) ||
        fee > BigInt(config.maxFeeWei)
      )
        throw new IntegrityError("GAS_BUDGET_EXCEEDED");
      await isolated();
      const balance = await publicClient.getBalance({
        address: account.address,
        blockTag: "pending",
      });
      if (balance < fee + BigInt(envelope.value))
        throw new IntegrityError("INSUFFICIENT_RECOVERY_BALANCE");
    },
    async broadcast(bytes) {
      return broadcaster.sendRawTransaction({
        serializedTransaction: bytes as Hex,
      });
    },
    async observe(step) {
      await isolated();
      if (!step.hash) throw new IntegrityError("MISSING_SIGNED_HASH");
      let receipt;
      try {
        receipt = await publicClient.getTransactionReceipt({
          hash: step.hash as Hex,
        });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.name !== "TransactionReceiptNotFoundError"
        )
          throw error;
        try {
          await publicClient.getTransaction({ hash: step.hash as Hex });
          return { state: "pending" };
        } catch (transactionError) {
          if (
            !(transactionError instanceof Error) ||
            transactionError.name !== "TransactionNotFoundError"
          )
            throw transactionError;
        }
        const [latestNonce, pendingNonce] = await Promise.all([
          publicClient.getTransactionCount({
            address: step.sender as Address,
            blockTag: "latest",
          }),
          publicClient.getTransactionCount({
            address: step.sender as Address,
            blockTag: "pending",
          }),
        ]);
        return { state: "missing", latestNonce, pendingNonce };
      }
      const [block, latest] = await Promise.all([
        publicClient.getBlock({ blockNumber: receipt.blockNumber }),
        publicClient.getBlockNumber({ cacheTime: 0 }),
      ]);
      return {
        state: "receipt",
        receipt: {
          transactionHash: receipt.transactionHash,
          blockHash: receipt.blockHash,
          blockNumber: receipt.blockNumber.toString(),
          status: receipt.status,
        },
        canonical: block.hash === receipt.blockHash,
        confirmations: Number(latest - receipt.blockNumber + 1n),
      };
    },
    async verifyEffects(operation, step, receipt): Promise<EffectProof> {
      await isolated();
      const [transaction, rawReceipt, canonicalBlock] = await Promise.all([
        publicClient.getTransaction({ hash: receipt.transactionHash as Hex }),
        publicClient.getTransactionReceipt({
          hash: receipt.transactionHash as Hex,
        }),
        publicClient.getBlock({ blockNumber: BigInt(receipt.blockNumber) }),
      ]);
      await assertReceiptTransaction(
        transaction,
        step,
        receipt.transactionHash,
        operation.plan,
      );
      if (
        rawReceipt.transactionHash.toLowerCase() !==
          receipt.transactionHash.toLowerCase() ||
        rawReceipt.blockNumber !== BigInt(receipt.blockNumber) ||
        canonicalBlock.hash !== receipt.blockHash ||
        rawReceipt.blockHash !== receipt.blockHash ||
        rawReceipt.status !== "success"
      )
        throw new IntegrityError("RECEIPT_CANONICALITY_CHANGED");
      const saved =
        step.state === "CONFIRMED"
          ? receiptEvidence(operation, step, receipt)
          : null;
      if (saved) {
        if (
          saved.binding.blockTimestamp !== canonicalBlock.timestamp.toString()
        )
          throw new IntegrityError("RECEIPT_TIMESTAMP_CHANGED");
        if (saved.observedHead) {
          const anchor = await publicClient.getBlock({
            blockNumber: BigInt(saved.observedHead.number),
          });
          if (
            anchor.hash?.toLowerCase() !== saved.observedHead.hash.toLowerCase()
          )
            throw new IntegrityError("RECONCILIATION_HEAD_CHANGED");
        }
        const actualToken = saved.effects.find(
          (e) => e.kind === "mint",
        )?.actualToken;
        return {
          ...(typeof actualToken === "string" ? { actualToken } : {}),
          details: asJson(saved),
        };
      }
      const evaluate = async (blockNumber: bigint) => {
        let actualToken: string | undefined;
        const details: Json[] = [];
        for (const effect of step.expected.effects) {
          if (
            !allowed.includes(
              (effect.kind === "mint"
                ? effect.nft
                : effect.contract
              ).toLowerCase(),
            )
          )
            throw new IntegrityError("UNAPPROVED_EFFECT_CONTRACT");
          if (effect.kind === "read") {
            const value = await dynamicRead({
              address: effect.contract as Address,
              abi: effect.abi as unknown as Abi,
              functionName: effect.functionName,
              args: effect.args,
              blockNumber,
            });
            const projected =
              effect.projection === "manager-manifest"
                ? managerManifest(value as RawMetadata)
                : effect.projection === "manager-business"
                  ? {
                      ...chainSnapshot(value as RawMetadata),
                      issuedAt: (
                        value as RawMetadata
                      ).certify.issuedAt.toString(),
                    }
                  : effect.projection === "nft-uri" && Array.isArray(value)
                    ? value.slice(0, 2)
                    : value;
            if (
              payloadHash(serializedValue(projected)) !==
              payloadHash(serializedValue(effect.expected))
            )
              throw new IntegrityError("FIELD_READBACK_MISMATCH");
            details.push({
              kind: "read",
              field: effect.functionName,
              value: serializedValue(projected),
              ...(effect.projection === "manager-manifest" ||
              effect.projection === "manager-business"
                ? {
                    nativeCreatedAt: serializedValue(
                      (value as RawMetadata).createdAt,
                    ),
                    nativeUpdatedAt: serializedValue(
                      (value as RawMetadata).updatedAt,
                    ),
                  }
                : {}),
              ...(effect.projection === "nft-uri" && Array.isArray(value)
                ? {
                    nativeCreatedAt: serializedValue(value[2]),
                    nativeUpdatedAt: serializedValue(value[3]),
                  }
                : {}),
            });
          } else {
            const minted = rawReceipt.logs
              .filter(
                (log) => log.address.toLowerCase() === effect.nft.toLowerCase(),
              )
              .flatMap((log) => {
                try {
                  const decoded = decodeEventLog({
                    abi: nftAbi as Abi,
                    data: log.data,
                    topics: log.topics,
                  });
                  return decoded.eventName === "MintWithMetadata"
                    ? [decoded.args as unknown as Record<string, unknown>]
                    : [];
                } catch {
                  return [];
                }
              });
            if (minted.length !== 1)
              throw new IntegrityError("MINT_EVENT_NOT_UNIQUE");
            const event = minted[0]!;
            const token = verifiedMintToken(event, effect);
            const transfers = rawReceipt.logs
              .filter(
                (log) => log.address.toLowerCase() === effect.nft.toLowerCase(),
              )
              .flatMap((log) => {
                try {
                  const decoded = decodeEventLog({
                    abi: nftAbi as Abi,
                    data: log.data,
                    topics: log.topics,
                  });
                  return decoded.eventName === "Transfer"
                    ? [decoded.args as unknown as Record<string, unknown>]
                    : [];
                } catch {
                  return [];
                }
              })
              .filter(
                (event) =>
                  event.from === "0x0000000000000000000000000000000000000000" &&
                  event.tokenId === token &&
                  String(event.to).toLowerCase() ===
                    effect.receiver.toLowerCase(),
              );
            if (transfers.length !== 1)
              throw new IntegrityError("MINT_RECEIVER_MISMATCH");
            actualToken = token.toString();
            const [owner, uri, nftRecord] = await Promise.all([
              publicClient.readContract({
                address: effect.nft as Address,
                abi: nftAbi,
                functionName: "ownerOf",
                args: [token],
                blockNumber,
              }),
              publicClient.readContract({
                address: effect.nft as Address,
                abi: nftAbi,
                functionName: "tokenURI",
                args: [token],
                blockNumber,
              }),
              publicClient.readContract({
                address: effect.nft as Address,
                abi: nftAbi,
                functionName: "tokenIdToUri",
                args: [token],
                blockNumber,
              }),
            ]);
            if (
              String(owner).toLowerCase() !== effect.receiver.toLowerCase() ||
              uri !== effect.tokenUri ||
              !Array.isArray(nftRecord) ||
              nftRecord[0] !== effect.imageUri
            )
              throw new IntegrityError("MINT_BINDING_READBACK_MISMATCH");
            details.push({
              kind: "mint",
              actualToken,
              receiver: effect.receiver,
              tokenUri: effect.tokenUri,
              nativeCreatedAt: serializedValue(nftRecord[2]),
              nativeUpdatedAt: serializedValue(nftRecord[3]),
            });
          }
        }
        return { actualToken, details };
      };
      let evaluated: Awaited<ReturnType<typeof evaluate>>;
      let qualification: {
        origin: "receipt-state" | "current-full-state";
        observedHead?: { number: string; hash: string };
      } = { origin: "receipt-state" };
      try {
        evaluated = await evaluate(BigInt(receipt.blockNumber));
      } catch (error) {
        let message = "";
        let cause: unknown = error;
        for (let i = 0; i < 8 && cause instanceof Error; i++) {
          message += " " + cause.message;
          cause = (cause as Error & { cause?: unknown }).cause;
        }
        if (
          !/missing trie node|historical state (?:is )?(?:pruned|unavailable)|state is not available|no state available/i.test(
            message,
          )
        )
          throw error;
        if (!config.reconcileCurrent)
          throw new IntegrityError("HISTORICAL_STATE_REQUIRED");
        const head = await publicClient.getBlock();
        if (head.number === null || !head.hash)
          throw new IntegrityError("CANONICAL_BLOCK_REQUIRED");
        evaluated = await evaluate(head.number);
        qualification = {
          origin: "current-full-state",
          observedHead: { number: head.number.toString(), hash: head.hash },
        };
        for (const detail of evaluated.details) {
          const d = detail as Record<string, Json>;
          if (
            d.kind === "mint" &&
            (d.nativeCreatedAt !== canonicalBlock.timestamp.toString() ||
              d.nativeUpdatedAt !== "0")
          )
            throw new IntegrityError("CURRENT_MINT_NATIVE_CONFLICT");
          if (
            d.kind === "read" &&
            (d.field === "tokenIdToUri" ||
              (step.kind === "metadata" && d.field === "getMetadata")) &&
            (d.nativeCreatedAt !== canonicalBlock.timestamp.toString() ||
              d.nativeUpdatedAt !== canonicalBlock.timestamp.toString())
          )
            throw new IntegrityError("CURRENT_RECEIPT_NATIVE_CONFLICT");
        }
        const candidate = {
          ...bindReceiptEvidence(
            operation,
            step,
            receipt,
            canonicalBlock.timestamp,
            evaluated.details,
            qualification,
          ),
          ...(evaluated.actualToken
            ? { actualToken: evaluated.actualToken }
            : {}),
        };
        await config.reconcileCurrent(
          {
            ...operation,
            actualToken: evaluated.actualToken ?? operation.actualToken,
          },
          {
            ...step,
            state: "CONFIRMED",
            receipt,
            proof: asJson(candidate.details),
          },
        );
        if (
          (await publicClient.getBlock({ blockNumber: head.number })).hash !==
          head.hash
        )
          throw new IntegrityError("CURRENT_RECONCILIATION_REORG");
      }
      return {
        ...bindReceiptEvidence(
          operation,
          step,
          receipt,
          canonicalBlock.timestamp,
          evaluated.details,
          qualification,
        ),
        ...(evaluated.actualToken
          ? { actualToken: evaluated.actualToken }
          : {}),
      };
    },
    project: config.project,
    verifyPublication: config.verifyPublication,
  };

  function context(op: Operation, step?: Step) {
    return { operationId: op.id, version: op.version, step: step?.kind };
  }
  return {
    ...ports,
    prepare: (op) => withRpcContext(context(op), () => ports.prepare(op)),
    nextStep: (op, steps) =>
      withRpcContext(context(op), () => ports.nextStep(op, steps)),
    sign: (op, step, nonce) =>
      withRpcContext(context(op, step), () => ports.sign(op, step, nonce)),
    async beforeBroadcast(op, step) {
      const claim = currentRpcContext();
      if (claim) checked.delete(claim);
      await withRpcContext(
        { ...context(op, step), priority: "signed" },
        async () => {
          await config.beforeBroadcast?.(op, step);
          await isolated();
        },
      );
      if (claim && step.hash && claim.operationId === op.id)
        checked.set(claim, {
          hash: step.hash,
          step: step.kind,
          version: op.version,
        });
    },
    assertRecoveryFunds: (op, step) =>
      withRpcContext({ ...context(op, step), priority: "signed" }, () =>
        ports.assertRecoveryFunds!(op, step),
      ),
    async broadcast(bytes) {
      const claim = currentRpcContext();
      const pass = claim ? checked.get(claim) : undefined;
      if (claim) checked.delete(claim);
      if (!pass || pass.hash !== keccak256(bytes as Hex))
        throw new IntegrityError("BROADCAST_PREFLIGHT_REQUIRED");
      return withRpcContext(
        { priority: "signed", step: pass.step, version: pass.version },
        () => ports.broadcast(bytes),
      );
    },
    observe: (step) =>
      withRpcContext(
        { operationId: step.operationId, step: step.kind, priority: "signed" },
        () => ports.observe(step),
      ),
    verifyEffects: (op, step, receipt) =>
      withRpcContext({ ...context(op, step), priority: "signed" }, () =>
        ports.verifyEffects(op, step, receipt),
      ),
    project: (op, steps, claim) =>
      withRpcContext(context(op), () => ports.project(op, steps, claim)),
    verifyPublication: (op, steps, proof) =>
      withRpcContext(context(op), () =>
        ports.verifyPublication(op, steps, proof),
      ),
  };
}
