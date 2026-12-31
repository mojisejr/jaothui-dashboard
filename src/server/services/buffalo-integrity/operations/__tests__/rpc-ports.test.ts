/** @jest-environment node */
import { encodeFunctionData, keccak256 } from "viem";
import { abi } from "~/server/blockchain/metadata-maneger/abi";
import { productionChainPorts } from "../loopback";
import { rpcRetryAt, withRpcContext } from "../rpc-transport";
import {
  account,
  domain,
  intent,
  memoryRepository,
  plan,
  testKey,
} from "../testing-fixtures";
import type { Step } from "../types";
afterEach(() => jest.restoreAllMocks());

async function setup() {
  const network = { ...domain, chainId: 31337 };
  const checkpoint = { number: "10", hash: "0x" + "ac".repeat(32) };
  const values: Record<string, unknown> = {
    eth_getBlockByNumber: {
      number: "0xa",
      hash: checkpoint.hash,
      transactions: [],
    },
    eth_chainId: "0x7a69",
    eth_getCode: "0x6000",
    eth_estimateGas: "0x5208",
    eth_gasPrice: "0x7",
    eth_getBalance: "0x100000",
    eth_getTransactionCount: "0x0",
    eth_getTransactionReceipt: null,
    eth_getTransactionByHash: null,
  };
  const batches: string[][] = [];
  type Request = { method: string; id: number };
  jest.spyOn(global, "fetch").mockImplementation(async (_, init) => {
    const payload = JSON.parse(String(init?.body)) as Request | Request[];
    batches.push(
      (Array.isArray(payload) ? payload : [payload]).map((c) => c.method),
    );
    function reply({ method, id }: Request) {
      return { jsonrpc: "2.0", id, result: values[method] };
    }
    if (!Array.isArray(payload) && payload.method === "eth_sendRawTransaction")
      return new Response("", {
        status: 429,
        headers: { "Retry-After": "10" },
      });
    return Response.json(
      Array.isArray(payload) ? payload.map(reply).reverse() : reply(payload),
    );
  });
  const expectedInstanceId = "test";
  const ports = productionChainPorts({
    rpcUrl: "https://synthetic.invalid",
    optimized: true,
    expectedInstanceId,
    privateKey: testKey,
    domain: network,
    checkpoint,
    codeHashes: {
      [domain.nft]: keccak256("0x6000"),
      [domain.manager]: keccak256("0x6000"),
    },
    maxFeeWei: plan.maxFeeWei,
    prepare: jest.fn(),
    project: jest.fn(),
    verifyPublication: jest.fn(),
    nextStep: jest.fn(),
  });
  const op = await memoryRepository().repo.create(
    "operator",
    "case",
    intent,
    network,
  );
  op.plan = { ...plan, domain: network, executionInstance: expectedInstanceId };
  const step: Step = {
    id: "step",
    operationId: op.id,
    kind: "dna_restore",
    ordinal: 0,
    chainId: network.chainId,
    sender: account.address,
    expected: {
      to: domain.manager,
      data: encodeFunctionData({
        abi,
        functionName: "setDNA",
        args: [1n, "test"],
      }),
      value: "0",
      effects: [],
    },
    nonce: null,
    state: "RESERVED",
    calldataHash: null,
    signedBytes: null,
    hash: null,
    envelope: null,
    receipt: null,
    proof: null,
  };
  return { op, step, ports, values, batches };
}
test("guard still verifies both contract hashes and network, checks chain again at sign, prepares no implicit fee/nonce", async () => {
  const { op, step, ports, batches } = await setup();
  const signed = await ports.sign(op, step, 0);
  expect(signed.envelope).toMatchObject({
    chainId: 31337,
    nonce: 0,
    gasPrice: "7",
  });
  expect(batches).toEqual([
    ["eth_getBlockByNumber", "eth_chainId", "eth_getCode", "eth_getCode"],
    ["eth_gasPrice", "eth_estimateGas"],
    ["eth_chainId"],
  ]);
});
test("signed bytes require a fresh preflight, broadcast is never batched or retried on 429", async () => {
  const { op, step, ports, batches } = await setup();
  const bytes = "0x1234";
  step.hash = keccak256(bytes);
  await withRpcContext({ operationId: op.id }, async () => {
    await expect(ports.broadcast(bytes)).rejects.toThrow(
      "BROADCAST_PREFLIGHT_REQUIRED",
    );
    await ports.beforeBroadcast!(op, step);
    const error: unknown = await ports
      .broadcast(bytes)
      .catch((cause: unknown) => cause);
    expect(rpcRetryAt(error)).toBeGreaterThan(Date.now());
    await expect(ports.broadcast(bytes)).rejects.toThrow(
      "BROADCAST_PREFLIGHT_REQUIRED",
    );
  });
  expect(batches).toEqual([
    ["eth_getBlockByNumber", "eth_chainId", "eth_getCode", "eth_getCode"],
    ["eth_sendRawTransaction"],
  ]);
});
test("insufficient recovery balance and changed code each block signed recovery", async () => {
  const { op, step, ports, values } = await setup();
  step.envelope = (await ports.sign(op, step, 0)).envelope;
  values.eth_getBalance = "0x1";
  await expect(ports.assertRecoveryFunds!(op, step)).rejects.toThrow(
    "INSUFFICIENT_RECOVERY_BALANCE",
  );
  values.eth_getCode = "0xdead";
  await expect(ports.assertRecoveryFunds!(op, step)).rejects.toThrow(
    "DEPLOYED_CODE_CHANGED",
  );
});
test("observe only reports missing after two valid nulls and fresh latest and pending nonces", async () => {
  const { step, ports, values, batches } = await setup();
  step.hash = keccak256("0x1234");
  values.eth_getTransactionByHash = false;
  await expect(ports.observe(step)).rejects.toThrow();
  expect(batches.flat()).not.toContain("eth_getTransactionCount");
  values.eth_getTransactionByHash = null;
  await expect(ports.observe(step)).resolves.toEqual({
    state: "missing",
    latestNonce: 0,
    pendingNonce: 0,
  });
  expect(batches.at(-1)).toEqual([
    "eth_getTransactionCount",
    "eth_getTransactionCount",
  ]);
});
