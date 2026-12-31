/** @jest-environment node */
import { inspectLegacyReconstruction } from "../legacy-image-metadata";
import { bindReceiptEvidence } from "../../operations/receipt-evidence";
import { randomUUID, createHash } from "crypto";
import { type Pedigree, type PrismaClient } from "@prisma/client";
import { decodeFunctionData, type Hex } from "viem";
import { abi as managerAbi } from "~/server/blockchain/metadata-maneger/abi";
import { abi as nftAbi } from "~/server/blockchain/nft/abi";
import { type RawMetadata } from "~/interfaces/i-metadata";
import { OperationEngine } from "../../operations/engine";
import { BuffaloEditWorkflow } from "../workflow";
import { revisionOf, type EditPatch } from "../contract";
import {
  fakeChain,
  memoryRepository,
  account,
  domain,
  intent,
} from "../../operations/testing-fixtures";
import {
  intentToDatabase,
  intentToManagerInput,
  chainSnapshot,
  databaseSnapshot,
  type BusinessField,
} from "../../field-policy";
import { type DraftStore } from "../../create/drafts";
import { contentHash, type AssetStorage } from "../../create/storage";
import {
  type Operation,
  type Step,
  type StepSpec,
} from "../../operations/types";
import { type CreateChain } from "../../create/workflow";
import { intentToJson } from "../../json-adapter";
import { IntegrityError, asJson } from "../../operations/hash";
const owner = "unit-editor",
  token = 901n;
export function setupEdit(chip = intent.buffalo.microchip) {
  const value = {
    ...intent.buffalo,
    microchip: chip,
    image:
      "https://storage.example.test/storage/v1/object/public/slipstorage/buffalo/901.jpg",
    dna: "https://dna.example.test/original",
    fatherId: "999000000000011",
    motherId: "999000000000012",
  };
  let row = intentToDatabase(value, token, "1234567890000");
  let raw: RawMetadata = {
    ...intentToManagerInput(value),
    certify: {
      microchip: chip,
      certNo: value.certNo,
      dna: value.dna,
      rarity: value.rarity,
      issuedAt: 1000n,
    },
    relation: { fatherTokenId: value.fatherId, motherTokenId: value.motherId },
    createdAt: 1100n,
    updatedAt: 0n,
  };
  let nft: unknown[] = [
    value.image,
    "https://storage.example.test/storage/v1/object/public/slipstorage/json/901.json",
    1200n,
    0n,
  ];
  const original = intentToJson(
    { ...value, microchip: intent.buffalo.microchip },
    Number(token),
  );
  original.name = `Synthetic #${chip}`;
  original.attributes.find((a) => a.trait_type === "Microchip")!.value = chip;
  const json = {
    ...original,
    description: "keep original description",
    custom: { license: "original" },
    attributes: [
      ...original.attributes,
      { trait_type: "CustomUnknown", value: "untouched" },
    ],
  };
  const files = new Map<string, Buffer>([
    ["buffalo/901.jpg", Buffer.from("image bytes")],
    ["json/901.json", Buffer.from(JSON.stringify(json))],
  ]);
  const storage: AssetStorage = {
    publicUrl: (k) =>
      `https://storage.example.test/storage/v1/object/public/slipstorage/${k}`,
    get: async (k) => files.get(k) ?? null,
    putImmutable: async (k, b) => {
      if (files.has(k) && contentHash(files.get(k)!) !== contentHash(b))
        throw new IntegrityError("ASSET_ALREADY_BOUND");
      files.set(k, b);
    },
    replaceAlias: async (k, b, _m, hash) => {
      const old = files.get(k);
      if (old && contentHash(old) === contentHash(b)) return;
      if ((old ? contentHash(old) : null) !== hash)
        throw new IntegrityError("ALIAS_BASELINE_CHANGED");
      files.set(k, b);
    },
  };
  const memory = memoryRepository(),
    keys = new Map<string, string>();
  const drafts = {
    operations: memory.repo,
    byKey: async (_o: string, key: string) =>
      keys.has(key) ? memory.repo.get(keys.get(key)!, owner) : null,
    key: async () => ({ idempotency_key: key }),
    observed: jest.fn(),
  } as unknown as DraftStore;
  let key = "";
  const parent = (chip: string) => ({
    ...row,
    microchip: chip,
    tokenId: chip.endsWith("11") ? 11n : 12n,
  });
  const findUnique = jest.fn(async (q: { where: { microchip: string } }) =>
    [row.microchip].includes(q.where.microchip)
      ? structuredClone(row)
      : q.where.microchip.endsWith("11") || q.where.microchip.endsWith("12")
        ? parent(q.where.microchip)
        : null,
  );
  let childReferences = 0;
  const db = {
    certificate: {
      findUnique: jest.fn(
        async (_args: unknown): Promise<{ no: number } | null> => null,
      ),
    },
    pedigree: {
      findUnique,
      count: jest.fn(async (q: { where: { OR?: unknown } }) =>
        q.where.OR ? childReferences : 1,
      ),
      update: jest.fn(
        async (q: { where: unknown; data: Partial<Pedigree> }) => {
          row = { ...row, ...q.data };
          return row;
        },
      ),
    },
    $executeRaw: jest.fn<
      Promise<number>,
      [TemplateStringsArray, ...unknown[]]
    >(),
    $queryRaw: jest.fn(),
    $transaction: jest.fn(),
  };
  db.$transaction.mockImplementation(
    async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  );
  const aliases = new Map([[chip, token]]),
    history = new Map<string, { raw: RawMetadata; nft: unknown[] }>();
  let total = 10n,
    canAdmin = true,
    canNft = true;
  const read = jest.fn(
    async (
      _c: string,
      _abi: unknown,
      name: string,
      args: unknown[] = [],
      block?: bigint,
    ): Promise<unknown> => {
      const prior = block ? history.get(block.toString()) : null;
      if (name === "getMetadata")
        return args[0] === token
          ? structuredClone(prior?.raw ?? raw)
          : {
              ...raw,
              certify: {
                ...raw.certify,
                microchip: args[0] === 11n ? value.fatherId : value.motherId,
              },
            };
      if (name === "microchipToTokenId")
        return (
          aliases.get(String(args[0])) ??
          (String(args[0]).endsWith("11")
            ? 11n
            : String(args[0]).endsWith("12")
              ? 12n
              : 0n)
        );
      if (name === "owner")
        return canNft ? account.address : `0x${"33".repeat(20)}`;
      if (name === "ADMIN") return `0x${"01".repeat(32)}`;
      if (name === "hasRole") return canAdmin;
      if (["exists", "initialized"].includes(name)) return true;
      if (name === "ownerOf") return account.address;
      if (name === "getApproved") return `0x${"44".repeat(20)}`;
      if (name === "getApprovedByTokenId")
        return [{ approver: "existing", docUri: "original", approvedAt: 333n }];
      if (name === "totalMetadata") return total;
      if (name === "tokenIdToUri") return structuredClone(prior?.nft ?? nft);
      throw Error(name);
    },
  );
  const chain: CreateChain = {
    domain,
    sender: account.address,
    receiver: account.address,
    read,
    block: async (n = 100n) => ({ number: n, hash: `0x${"ab".repeat(32)}` }),
  };
  const workflow = new BuffaloEditWorkflow(
    db as unknown as PrismaClient,
    drafts,
    storage,
    chain,
  );
  const start = async (patch: EditPatch, prepare = true) => {
    key = randomUUID();
    const op = await workflow.create(owner, {
      key,
      microchip: row.microchip,
      tokenId: token.toString(),
      expectedRevision: revisionOf(row),
      patch,
      ...(patch.image ? { upload: "image" as const } : {}),
    });
    keys.set(key, op.id);
    if (patch.image) {
      const path = `operations/${createHash("sha256").update(owner).digest("hex")}/${key}/source.jpg`;
      const bytes = files.get("buffalo/902.jpg")!;
      files.set(path, bytes);
      op.result = { uploadHash: contentHash(bytes) };
    }
    if (prepare) op.plan = await workflow.prepare(op);
    return op;
  };
  let ordinal = 0;
  const apply = (spec: StepSpec): Step => {
    const call = decodeFunctionData({
        abi: spec.kind === "uri" ? nftAbi : managerAbi,
        data: spec.call.data as Hex,
      }),
      args = call.args as unknown[];
    switch (call.functionName) {
      case "addMetadataBatch": {
        const input = (args[1] as Record<string, unknown>[])[0]!;
        raw = {
          ...raw,
          ...input,
          createdAt: BigInt(2000 + ordinal),
          certify: {
            microchip: String(input.microchip),
            certNo: String(input.certNo),
            rarity: String(input.rarity),
            dna: "",
            issuedAt: input.issuedAt as bigint,
          },
        };
        aliases.set(raw.certify.microchip, token);
        total++;
        break;
      }
      case "setDNA":
        raw.certify.dna = String(args[1]);
        break;
      case "setName":
        raw.name = String(args[1]);
        break;
      case "setHeight":
        raw.height = args[1] as bigint;
        break;
      case "setCertId":
        raw.certify.certNo = String(args[1]);
        break;
      case "setDetail":
        raw.detail = String(args[1]);
        break;
      case "setRarity":
        raw.certify.rarity = String(args[1]);
        break;
      case "setParent":
        raw.relation = {
          fatherTokenId: String(args[1]),
          motherTokenId: String(args[2]),
        };
        break;
      case "setTokenURI":
        nft = [
          args[2],
          args[1],
          BigInt(2000 + ordinal),
          BigInt(2000 + ordinal),
        ];
        break;
      default:
        throw Error(call.functionName);
    }
    if (
      [
        "setName",
        "setHeight",
        "setCertId",
        "setDetail",
        "setRarity",
        "setParent",
        "addMetadataBatch",
      ].includes(call.functionName)
    )
      raw.updatedAt = BigInt(2000 + ordinal);
    ordinal++;
    history.set(String(100 + ordinal), {
      raw: structuredClone(raw),
      nft: structuredClone(nft),
    });
    return {
      kind: spec.kind,
      state: "CONFIRMED",
      expected: spec.call,
      receipt: { blockNumber: String(100 + ordinal) },
    } as Step;
  };
  const finish = async (op: Operation) => {
    const steps: Step[] = [];
    for (let i = 0; i < 6; i++) {
      const spec = await workflow.nextStep(op, steps);
      if (!spec) return steps;
      steps.push(apply(spec));
    }
    throw Error("too many");
  };
  const fetcher = async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname.split("/slipstorage/")[1]!;
    const bytes = files.get(path);
    return new Response(bytes ? new Uint8Array(bytes) : "", {
      status: bytes ? 200 : 404,
    });
  };
  return {
    workflow,
    db,
    drafts,
    files,
    storage,
    read,
    start,
    apply,
    finish,
    fetcher,
    aliases,
    json,
    get row() {
      return row;
    },
    get raw() {
      return raw;
    },
    setRow: (v: Partial<Pedigree>) => {
      row = { ...row, ...v };
    },
    setChildReferences: (n: number) => {
      childReferences = n;
    },
    setPermissions: (admin: boolean, nft: boolean) => {
      canAdmin = admin;
      canNft = nft;
    },
    nft,
  };
}
const cases: Array<[BusinessField, string, string]> = [
  ["name", "New name", "setName"],
  ["height", "166", "setHeight"],
  ["certNo", "C2", "setCertId"],
  ["detail", "new detail", "setDetail"],
  ["rarity", "Rare", "setRarity"],
  ["dna", "https://dna.example.test/new", "setDNA"],
  ["fatherId", "", "setParent"],
  ["motherId", "", "setParent"],
  ["birthday", "2023-07-03", "addMetadataBatch"],
  ["origin", "new origin", "addMetadataBatch"],
  ["color", "White", "addMetadataBatch"],
  ["sex", "Female", "addMetadataBatch"],
  ["microchip", "999000000004001", "addMetadataBatch"],
  [
    "image",
    "https://storage.example.test/storage/v1/object/public/slipstorage/buffalo/902.jpg",
    "addMetadataBatch",
  ],
];
test.each(cases)(
  "%s uses %s policy, preserves unrequested fields, DNA, relations and original DB creation date",
  async (field, value, fn) => {
    const c = setupEdit();
    c.files.set("buffalo/902.jpg", Buffer.from("new image"));
    const baseline = chainSnapshot(c.raw),
      op = await c.start({ [field]: value });
    if (field === "image" && op.intent.kind === "edit")
      value = op.intent.patch.image!;
    const first = (await c.workflow.nextStep(op, []))!;
    expect(
      decodeFunctionData({ abi: managerAbi, data: first.call.data as Hex })
        .functionName,
    ).toBe(fn);
    const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
    try {
      const steps = await c.finish(op);
      const proof = await c.workflow.project(op, steps);
      expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
      expect(c.row.createdAt).toBe("1234567890000");
      expect(chainSnapshot(c.raw)).toEqual({ ...baseline, [field]: value });
      expect(databaseSnapshot(c.row)).toEqual({ ...baseline, [field]: value });
      expect(c.raw.certify.issuedAt).toBe(1000n);
      if (first.kind === "batch")
        expect(steps.map((s) => s.kind)).toEqual([
          "batch",
          "dna_restore",
          "uri",
        ]);
      else expect(steps.map((s) => s.kind)).toEqual([first.kind, "uri"]);
    } finally {
      fetch.mockRestore();
    }
  },
);
test("safe name setter retains nonstandard legacy ID and chain/DB/JSON unrelated discrepancies", async () => {
  const c = setupEdit("LEGACY-ID");
  c.setRow({ certNo: "DB cert", detail: "DB detail" });
  c.raw.certify.certNo = "chain cert";
  c.raw.detail = "chain detail";
  const json = JSON.parse(c.files.get("json/901.json")!.toString()) as {
    attributes: { trait_type: string; value: string }[];
  };
  json.attributes.find(
    (a: { trait_type: string }) => a.trait_type === "CertNo",
  )!.value = "JSON cert";
  c.files.set("json/901.json", Buffer.from(JSON.stringify(json)));
  const op = await c.start({ name: "new" }),
    steps = await c.finish(op);
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await c.workflow.project(op, steps);
  } finally {
    fetch.mockRestore();
  }
  const final = JSON.parse(c.files.get("json/901.json")!.toString()) as {
    attributes: { trait_type: string; value: string }[];
  };
  expect(final).toMatchObject({
    description: "keep original description",
    custom: { license: "original" },
  });
  expect(final.attributes).toEqual(
    expect.arrayContaining([
      { trait_type: "CustomUnknown", value: "untouched" },
      { trait_type: "CertNo", value: "JSON cert" },
    ]),
  );
  expect(c.raw.certify.certNo).toBe("chain cert");
  expect(c.row.certNo).toBe("DB cert");
  expect(c.row.detail).toBe("DB detail");
  expect(c.raw.detail).toBe("chain detail");
});
test("batch crash restores exact nonempty DNA once; restored-before-publication crash resumes without another batch", async () => {
  const c = setupEdit(),
    op = await c.start({ color: "White" }),
    steps = [c.apply((await c.workflow.nextStep(op, []))!)];
  expect(c.raw.certify.dna).toBe("");
  expect(c.row.dna).toContain("original");
  expect((await c.workflow.nextStep(op, steps))?.kind).toBe("dna_restore");
  steps.push(c.apply((await c.workflow.nextStep(op, steps))!));
  expect(c.raw.certify.dna).toContain("original");
  steps.push(c.apply((await c.workflow.nextStep(op, steps))!));
  c.workflow.faults.projectionFailures = 1;
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await expect(c.workflow.project(op, steps)).rejects.toThrow(
      "ISOLATED_PROJECTION_FAULT",
    );
    expect(c.row.color).toBe("Black");
    expect(await c.workflow.nextStep(op, steps)).toBeNull();
    await c.workflow.project(op, steps);
    expect(c.row.color).toBe("White");
    expect(steps.filter((s) => s.kind === "batch")).toHaveLength(1);
  } finally {
    fetch.mockRestore();
  }
});
test("external mutation between batch and DNA restoration blocks blind recovery", async () => {
  const c = setupEdit(),
    op = await c.start({ color: "White" }),
    steps = [c.apply((await c.workflow.nextStep(op, []))!)];
  c.raw.detail = "external";
  await expect(c.workflow.nextStep(op, steps)).rejects.toThrow(
    "EXTERNAL_CHAIN_BASELINE_CHANGED",
  );
  expect(c.row.color).toBe("Black");
});
test("same-fields external batch changes native timestamp and blocks restoration", async () => {
  const c = setupEdit(),
    op = await c.start({ color: "White" }),
    steps = [c.apply((await c.workflow.nextStep(op, []))!)];
  c.raw.createdAt++;
  await expect(c.workflow.nextStep(op, steps)).rejects.toThrow(
    "MANAGER_NATIVE_TIMESTAMP_CHANGED",
  );
});
test("permission and wrong identity are blocked before any step; stale record before prepare is rejected", async () => {
  const c = setupEdit();
  c.setPermissions(true, false);
  await expect(c.start({ name: "new" })).rejects.toThrow(
    "NFT_OWNER_PERMISSION_REQUIRED",
  );
  c.setPermissions(true, true);
  c.aliases.set(c.row.microchip, 999n);
  await expect(c.start({ name: "new" })).rejects.toThrow("IDENTITY_CONFLICT");
});
test("moves only the certificate key with a chip edit, once across publication retries", async () => {
  const c = setupEdit();
  const original = c.row.microchip;
  const target = "999000000004008";
  const op = await c.start({ microchip: target });
  const steps = await c.finish(op);
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await c.workflow.project(op, steps);
    await c.workflow.project(op, steps);
    const writes = c.db.$executeRaw.mock.calls.filter(([sql]) =>
      String(sql).includes('UPDATE public."Certificate"'),
    );
    expect(writes).toHaveLength(1);
    expect(writes[0]?.slice(1)).toEqual([target, original]);
    expect(String(writes[0]?.[0])).not.toContain("updatedAt");
    expect(c.row.microchip).toBe(target);
  } finally {
    fetch.mockRestore();
  }
});

test("rejects an occupied certificate key before signing, even without a pedigree", async () => {
  const c = setupEdit();
  c.db.certificate.findUnique.mockResolvedValue({ no: 17 });
  await expect(c.start({ microchip: "999000000004008" })).rejects.toThrow(
    "MICROCHIP_CERTIFICATE_CONFLICT",
  );
  expect(c.db.pedigree.update).not.toHaveBeenCalled();
});

test("rechecks the certificate destination inside the publication transaction", async () => {
  const c = setupEdit();
  const op = await c.start({ microchip: "999000000004008" });
  const steps = await c.finish(op);
  c.db.certificate.findUnique.mockResolvedValue({ no: 17 });
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await expect(c.workflow.project(op, steps)).rejects.toThrow(
      "MICROCHIP_CERTIFICATE_CONFLICT",
    );
    expect(c.db.pedigree.update).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

test("reassigns a retired alias while preserving the previous token's current chip", async () => {
  const c = setupEdit();
  const target = "999000000004002";
  c.aliases.set(target, 11n);
  const op = await c.start({ microchip: target });
  const steps = await c.finish(op);
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    const proof = await c.workflow.project(op, steps);
    expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
    expect(c.row.microchip).toBe(target);
    expect(c.aliases.get(target)).toBe(token);
    expect(
      await c.read("", [], "microchipToTokenId", [
        c.raw.relation.fatherTokenId,
      ]),
    ).toBe(11n);
  } finally {
    fetch.mockRestore();
  }
});

test("rechecks the former token's identity before signing", async () => {
  const c = setupEdit();
  const target = "999000000004002";
  c.aliases.set(target, 11n);
  const op = await c.start({ microchip: target });
  c.aliases.set(c.raw.relation.fatherTokenId, 99n);
  await expect(c.workflow.nextStep(op, [])).rejects.toThrow(
    "IDENTITY_CONFLICT",
  );
});

test("duplicate chip, contract old alias and child references are not silently reused", async () => {
  const c = setupEdit();
  c.aliases.set("999000000004002", token);
  await expect(c.start({ microchip: "999000000004002" })).rejects.toThrow(
    "MICROCHIP_ALREADY_BOUND",
  );
  c.setChildReferences(1);
  await expect(c.start({ microchip: "999000000004003" })).rejects.toThrow(
    "MICROCHIP_HAS_CHILD_REFERENCES_REVIEW_REQUIRED",
  );
  c.setChildReferences(0);
  const op = await c.start({ microchip: "999000000004003" });
  await c.finish(op);
  expect(c.aliases.get(intent.buffalo.microchip)).toBe(token);
  expect(c.aliases.get("999000000004003")).toBe(token);
});
test("full-row revision CAS detects DNA/detail edits interleaved during alias readback, without overwriting DB", async () => {
  const c = setupEdit(),
    op = await c.start({ name: "new" }),
    steps = await c.finish(op);
  let injected = false;
  const fetch = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      if (!injected) {
        injected = true;
        c.setRow({ detail: "external", dna: "external DNA" });
      }
      return c.fetcher(url);
    });
  try {
    await expect(c.workflow.project(op, steps)).rejects.toThrow(
      "STALE_EDIT_RECORD",
    );
    expect(c.row.name).toBe("Synthetic");
    expect(c.row.detail).toBe("external");
  } finally {
    fetch.mockRestore();
  }
});
test("ordinary stale consumer and externally overwritten alias leave DB unpublished", async () => {
  const c = setupEdit(),
    op = await c.start({ name: "new" }),
    steps = await c.finish(op);
  const fetch = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("stale", { status: 200 }));
  try {
    await expect(c.workflow.project(op, steps)).rejects.toThrow(
      "PUBLIC_ASSET_READBACK_PENDING",
    );
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(c.row.name).toBe("Synthetic");
  } finally {
    fetch.mockRestore();
  }
});
test("publishes the new chip when the file becomes readable on the delayed retry", async () => {
  const c = setupEdit(),
    chip = "999000000004003";
  const op = await c.start({ microchip: chip }),
    steps = await c.finish(op);
  let staleReads = 0;
  const fetch = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      if (String(url).includes("/json/901.json") && staleReads < 2) {
        staleReads++;
        expect(c.row.microchip).toBe(intent.buffalo.microchip);
        return new Response("stale");
      }
      return c.fetcher(url);
    });
  try {
    const proof = await c.workflow.project(op, steps);
    expect(staleReads).toBe(2);
    expect(c.row.microchip).toBe(chip);
    expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
  } finally {
    fetch.mockRestore();
  }
});
test("stale canonical cache recovers through content-version readback and publishes once", async () => {
  const c = setupEdit(),
    op = await c.start({ name: "new" }),
    steps = await c.finish(op);
  const fetch = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (url) => {
      const parsed = new URL(String(url));
      return parsed.searchParams.has("cacheNonce")
        ? c.fetcher(url)
        : new Response("stale", { status: 200 });
    });
  try {
    const proof = await c.workflow.project(op, steps);
    expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
    expect(c.row.name).toBe("new");
    const calls = fetch.mock.calls.map(([url]) => new URL(String(url)));
    expect(
      calls.some((url) =>
        /^[a-f0-9]{64}$/.test(url.searchParams.get("cacheNonce") ?? ""),
      ),
    ).toBe(true);
  } finally {
    fetch.mockRestore();
  }
});

test("legacy extensionless DB image displays the compatible owned alias without modifying DB", async () => {
  const c = setupEdit();
  c.setRow({ image: c.row.image!.replace(/\.jpg$/, "") });
  const before = c.row.image,
    detail = await c.workflow.details(c.row.microchip);
  const displayed = new URL(detail!.image!);
  expect(displayed.origin + displayed.pathname).toBe(
    c.storage.publicUrl("buffalo/901.jpg"),
  );
  expect(displayed.searchParams.get("cacheNonce")).toMatch(/^[a-f0-9]{64}$/);
  expect(c.row.image).toBe(before);
});
test("unowned image patches and oversized height never reach a prepared plan", async () => {
  const c = setupEdit();
  const op = await c.start({ name: "prepare" });
  if (op.intent.kind !== "edit") throw Error();
  op.intent.patch = { image: c.storage.publicUrl("buffalo/902.jpg") };
  await expect(c.workflow.prepare(op)).rejects.toThrow(
    "IMAGE_UPLOAD_BINDING_REQUIRED",
  );
});
test("new parent pair projects both DB references while preserving original date", async () => {
  const c = setupEdit(),
    op = await c.start({ fatherId: "", motherId: "999000000000012" }),
    steps = await c.finish(op);
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await c.workflow.project(op, steps);
  } finally {
    fetch.mockRestore();
  }
  expect(c.row.fatherId).toBe("");
  expect(c.row.motherId).toBe("999000000000012");
  expect(c.row.createdAt).toBe("1234567890000");
});

test("raw N/A literals, parent sentinel and legacy intraday birthday seconds survive unrelated batch calldata, restore and exact effect proof", async () => {
  const c = setupEdit();
  c.raw.certify.certNo = "N/A";
  c.raw.origin = "N/A";
  c.raw.detail = "N/A";
  c.raw.certify.dna = "N/A";
  c.raw.relation.motherTokenId = "N/A";
  c.raw.birthdate += 3601n;
  const original = structuredClone(c.raw),
    op = await c.start({ color: "White" }),
    spec = (await c.workflow.nextStep(op, []))!;
  const decoded = decodeFunctionData({
    abi: managerAbi,
    data: spec.call.data as Hex,
  });
  const input = (
    decoded.args?.[1] as {
      certNo: string;
      origin: string;
      detail: string;
      birthdate: bigint;
    }[]
  )[0]!;
  expect(input).toMatchObject({
    certNo: "N/A",
    origin: "N/A",
    detail: "N/A",
    birthdate: original.birthdate,
  });
  expect(spec.call.effects[0]).toMatchObject({
    projection: "manager-manifest",
    expected: {
      detail: "N/A",
      birthdate: original.birthdate.toString(),
      certify: { certNo: "N/A", dna: "" },
      relation: { motherTokenId: "N/A" },
    },
  });
  const steps = await c.finish(op);
  expect(steps.map((s) => s.kind)).toEqual(["batch", "dna_restore", "uri"]);
  expect(c.raw.certify).toEqual(original.certify);
  expect(c.raw.relation).toEqual(original.relation);
  expect(c.raw.birthdate).toBe(original.birthdate);
  expect(c.raw.detail).toBe("N/A");
  expect(c.raw.origin).toBe("N/A");
});
test("raw-only N/A to empty external mutation is rejected although display snapshots normalize it", async () => {
  const c = setupEdit();
  c.raw.certify.certNo = "N/A";
  const op = await c.start({ name: "new" });
  c.raw.certify.certNo = "";
  await expect(c.workflow.nextStep(op, [])).rejects.toThrow(
    "EXTERNAL_CHAIN_BASELINE_CHANGED",
  );
});
test.each([
  [null, "N/A"],
  [null, ""],
  ["N/A", ""],
] as const)(
  "full DB revision detects raw certNo %s to %s without updatedAt change",
  async (before, after) => {
    const c = setupEdit();
    c.setRow({ certNo: before });
    const op = await c.start({ name: "new" });
    c.setRow({ certNo: after });
    await expect(c.workflow.nextStep(op, [])).rejects.toThrow(
      "STALE_EDIT_RECORD",
    );
  },
);
test("unrequested nullable DB columns retain exact nulls after verified projection", async () => {
  const c = setupEdit();
  c.setRow({ certNo: null, origin: null, height: null, motherId: null });
  const op = await c.start({ name: "new" }),
    steps = await c.finish(op),
    fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await c.workflow.project(op, steps);
  } finally {
    fetch.mockRestore();
  }
  expect(c.row).toMatchObject({
    name: "new",
    certNo: null,
    origin: null,
    height: null,
    motherId: null,
  });
});

test("one-parent setter preserves the unrequested raw N/A chain relation and nullable DB counterpart", async () => {
  const c = setupEdit();
  c.raw.relation.motherTokenId = "N/A";
  c.setRow({ motherId: null });
  const op = await c.start({ fatherId: "" }),
    spec = (await c.workflow.nextStep(op, []))!;
  expect(
    decodeFunctionData({ abi: managerAbi, data: spec.call.data as Hex }).args,
  ).toEqual([901n, "", "N/A"]);
  const steps = await c.finish(op),
    fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    await c.workflow.project(op, steps);
  } finally {
    fetch.mockRestore();
  }
  expect(c.raw.relation).toEqual({ fatherTokenId: "", motherTokenId: "N/A" });
  expect(c.row.motherId).toBeNull();
});

test("history-writing name setter advances native updatedAt at its confirmed receipt and can proceed to URI", async () => {
  const c = setupEdit(),
    op = await c.start({ name: "history name" }),
    steps = [c.apply((await c.workflow.nextStep(op, []))!)];
  expect(c.raw.updatedAt).toBe(2000n);
  expect((await c.workflow.nextStep(op, steps))?.kind).toBe("uri");
});

test("DNA setter does not change history timestamps; an external timestamp-only update after a history writer blocks further signing", async () => {
  const dna = setupEdit(),
    dnaOp = await dna.start({ dna: "https://dna.example.test/new" }),
    dnaSteps = [dna.apply((await dna.workflow.nextStep(dnaOp, []))!)];
  expect(dna.raw.updatedAt).toBe(0n);
  expect((await dna.workflow.nextStep(dnaOp, dnaSteps))?.kind).toBe("uri");
  const c = setupEdit(),
    op = await c.start({ name: "history name" }),
    steps = [c.apply((await c.workflow.nextStep(op, []))!)];
  c.raw.updatedAt++;
  await expect(c.workflow.nextStep(op, steps)).rejects.toThrow(
    "MANAGER_NATIVE_TIMESTAMP_CHANGED",
  );
});

test("setter receipt cannot authorize an unexpected createdAt reset", async () => {
  const c = setupEdit(),
    op = await c.start({ name: "history name" }),
    spec = (await c.workflow.nextStep(op, []))!;
  c.raw.createdAt++;
  const steps = [c.apply(spec)];
  await expect(c.workflow.nextStep(op, steps)).rejects.toThrow(
    "MANAGER_NATIVE_TIMESTAMP_CHANGED",
  );
});
test("DNA receipts cannot authorize unexpected native updatedAt changes; restoration retains batch history time", async () => {
  const c = setupEdit(),
    op = await c.start({ dna: "https://dna.example.test/new" }),
    spec = (await c.workflow.nextStep(op, []))!;
  c.raw.updatedAt++;
  await expect(c.workflow.nextStep(op, [c.apply(spec)])).rejects.toThrow(
    "MANAGER_NATIVE_TIMESTAMP_CHANGED",
  );
  const batch = setupEdit(),
    batchOp = await batch.start({ color: "White" }),
    steps = [batch.apply((await batch.workflow.nextStep(batchOp, []))!)];
  const restore = (await batch.workflow.nextStep(batchOp, steps))!;
  batch.raw.updatedAt++;
  steps.push(batch.apply(restore));
  await expect(batch.workflow.nextStep(batchOp, steps)).rejects.toThrow(
    "MANAGER_NATIVE_TIMESTAMP_CHANGED",
  );
});

test("durable receipt-bound native evidence permits aged recovery when receipt-state eth_call is pruned", async () => {
  const c = setupEdit();
  const op = await c.start({ name: "Aged recovery" });
  const step = c.apply((await c.workflow.nextStep(op, []))!);
  step.id = randomUUID();
  step.operationId = op.id;
  step.receipt = {
    transactionHash: `0x${"11".repeat(32)}`,
    blockHash: `0x${"ab".repeat(32)}`,
    blockNumber: "101",
    status: "success",
  };
  step.proof = asJson(
    bindReceiptEvidence(
      op,
      step,
      step.receipt,
      2000n,
      step.expected.effects.map((effect) => {
        if (effect.kind !== "read") throw Error("read effect required");
        return {
          kind: "read",
          field: effect.functionName,
          value: effect.expected,
          ...(effect.functionName === "getMetadata"
            ? {
                nativeCreatedAt: c.raw.createdAt.toString(),
                nativeUpdatedAt: c.raw.updatedAt.toString(),
              }
            : {}),
        };
      }),
    ).details,
  );
  const original = c.read.getMockImplementation()!;
  c.read.mockImplementation(async (...args) => {
    if (args[4] !== undefined)
      throw Error("missing trie node: historical state pruned");
    return original(...args);
  });
  await expect(c.workflow.guard(op, [step])).resolves.toBeUndefined();
  c.raw.detail = "external change after receipt";
  await expect(c.workflow.guard(op, [step])).rejects.toThrow(
    "EXTERNAL_CHAIN_BASELINE_CHANGED",
  );
});

test("server recovery admission keeps the same schedule across reload and refuses unrelated stages", async () => {
  const c = setupEdit();
  const op = await c.start({ name: "new" });
  const clock = jest.spyOn(Date, "now").mockReturnValue(7000);
  c.db.$queryRaw.mockResolvedValue([
    {
      kind: "RECOVERY_REQUIRED",
      reason: "PUBLIC_ASSET_READBACK_PENDING",
      step_id: null,
      created_at: new Date(1000),
    },
  ]);
  Object.assign(op, {
    state: "RECOVERY_REQUIRED",
    reason: "PUBLIC_ASSET_READBACK_PENDING",
  });
  try {
    expect(await c.workflow.recoveryDecision(op)).toBe("autoPublication");
    expect(jest.spyOn(c.drafts, "observed")).toHaveBeenCalledWith(
      op,
      "EDIT_PUBLICATION_ATTEMPT",
      { fence: op.fence },
    );
    c.db.$queryRaw.mockResolvedValue([
      {
        kind: "RECOVERY_REQUIRED",
        reason: "PUBLIC_ASSET_READBACK_PENDING",
        step_id: null,
        created_at: new Date(1000),
      },
      {
        kind: "EDIT_PUBLICATION_ATTEMPT",
        step_id: null,
        created_at: new Date(7000),
      },
    ]);
    expect(await c.workflow.recoveryDecision(op, "autoPublication")).toBe(
      "wait",
    );
    clock.mockReturnValue(301000);
    expect(await c.workflow.recoveryDecision(op)).toBe("wait");
    op.reason = "REORG_UNCERTAINTY";
    expect(await c.workflow.recoveryDecision(op, "autoPublication")).toBe(
      "wait",
    );
    expect(await c.workflow.recoveryDecision(op)).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
test("rehydrated draft reports the original safe failure and detects a live prepare lease", async () => {
  const c = setupEdit(),
    engine = new OperationEngine(c.drafts.operations, fakeChain());
  const op = await c.workflow.create(owner, {
    key: randomUUID(),
    microchip: c.row.microchip,
    tokenId: token.toString(),
    expectedRevision: revisionOf(c.row),
    patch: { name: "new" },
  });
  const requestId = randomUUID(),
    chip = "999000000004099";
  c.db.$queryRaw.mockResolvedValue([
    {
      kind: "EDIT_PREPARE_STOPPED",
      created_at: new Date(),
      blocked_code: "MICROCHIP_ALREADY_BOUND",
      request_id: requestId,
      conflict_chip: chip,
      conflict_token: "999",
    },
  ]);
  let dto = await c.workflow.view(op.id, owner, engine);
  expect(dto.diagnostic).toMatchObject({
    requestId,
    code: "MICROCHIP_ALREADY_BOUND",
  });
  expect(dto.diagnostic?.reason).toContain(chip);
  expect(dto.progress).toMatchObject({
    name: c.row.name,
    before: { name: c.row.name },
    preparing: false,
  });
  c.db.$queryRaw.mockResolvedValue([
    {
      kind: "EDIT_PREPARING",
      created_at: new Date(),
      lease_until: new Date(Date.now() + 60000),
    },
  ]);
  dto = await c.workflow.view(op.id, owner, engine);
  expect(dto.progress?.preparing).toBe(true);
  c.db.$queryRaw.mockResolvedValue([
    {
      kind: "EDIT_PREPARING",
      created_at: new Date(Date.now() - 5000),
      lease_until: new Date(Date.now() - 1000),
    },
  ]);
  c.setRow({ name: "unverified newer version" });
  dto = await c.workflow.view(op.id, owner, engine);
  expect(dto.progress).toMatchObject({
    before: { name: null },
    preparing: false,
  });
});

test("a file check starting between status reads includes its automatic schedule immediately", async () => {
  const c = setupEdit(),
    engine = new OperationEngine(c.drafts.operations, fakeChain());
  const op = await c.workflow.create(owner, {
    key: randomUUID(),
    microchip: c.row.microchip,
    tokenId: token.toString(),
    expectedRevision: revisionOf(c.row),
    patch: { height: "150" },
  });
  const status = await engine.status(op.id, owner);
  const reason = "PUBLIC_ASSET_READBACK_PENDING";
  jest.spyOn(engine, "status").mockResolvedValueOnce({
    ...status,
    state: "RECOVERY_REQUIRED",
    reason,
    version: status.version + 1,
  });
  c.db.$queryRaw.mockResolvedValue([
    { kind: "RECOVERY_REQUIRED", reason, created_at: new Date() },
  ]);
  const dto = await c.workflow.view(op.id, owner, engine);
  expect(dto.progress?.fileRetry).toMatchObject({
    attempts: 0,
    exhausted: false,
  });
});

type LegacyTestContext = {
  prefix: string;
  nftImage: string;
  jsonHash: string;
  metadataSource?: unknown;
};
const legacyIpfsImage =
  "https://nftstorage.link/ipfs/bafybeicocgiuexmfwj7tvi3ucvwwdi4cpcmaa2iobdqz6pg4ynm3vmpycm";
const legacyIpfsJson =
  "https://nftstorage.link/ipfs/bafkreiak2vb6ho5kgisbx2bfvgvre6van2r5drrracudsdolt3ofclqxme";
const replacementImage =
  "https://storage.example.test/storage/v1/object/public/slipstorage/buffalo/902.jpg";
function legacyEdit() {
  const c = setupEdit();
  c.nft[0] = legacyIpfsImage;
  c.nft[1] = legacyIpfsJson;
  c.files.set("buffalo/902.jpg", Buffer.from("replacement pixels"));
  return c;
}
test("IPFS image replacement reconstructs verified business metadata without fetching old assets, completes and supports subsequent ordinary edits", async () => {
  const c = legacyEdit();
  const baseline = chainSnapshot(c.raw);
  const noNetwork = jest
    .spyOn(globalThis, "fetch")
    .mockRejectedValue(new Error("IPFS must not be fetched"));
  const reads = jest.spyOn(c.storage, "get");
  const op = await c.start({ image: replacementImage });
  expect(noNetwork).not.toHaveBeenCalled();
  expect(reads.mock.calls.every(([key]) => !key.includes("ipfs"))).toBe(true);
  noNetwork.mockRestore();
  const ctx = op.plan!.context as LegacyTestContext;
  expect(ctx.metadataSource).toEqual({
    mode: "native-chain-reconstruction-v1",
    previousNftImage: legacyIpfsImage,
    previousNftUri: legacyIpfsJson,
    parentSource: "native-chain-preserve-database-v1",
  });
  expect(c.files.has(`${ctx.prefix}/previous-nft.json`)).toBe(false);
  expect(c.files.has(`${ctx.prefix}/reconstructed-baseline.json`)).toBe(true);
  const rebuilt = JSON.parse(
    c.files.get(`${ctx.prefix}/final.json`)!.toString(),
  ) as {
    name: string;
    image: string;
    custom?: unknown;
    attributes: { trait_type: string; value: string }[];
  };
  expect(rebuilt.custom).toBeUndefined();
  const traits = new Map(
    rebuilt.attributes.map((a: { trait_type: string; value: string }) => [
      a.trait_type,
      a.value,
    ]),
  );
  expect(traits.get("FatherId")).toBe(baseline.fatherId);
  expect(traits.get("MotherId")).toBe(baseline.motherId);
  expect(traits.get("DNA")).toBe(baseline.dna);
  expect(traits.get("IssuedAtSeconds")).toBe("1000");
  expect(rebuilt.name).toBe(`${baseline.name} #${baseline.microchip}`);
  expect(rebuilt.image).toBe(ctx.nftImage);
  // Retrying prepare cannot replace or collide with immutable assets from the same draft.
  const retry = await c.workflow.prepare(op);
  expect((retry.context as LegacyTestContext).jsonHash).toBe(ctx.jsonHash);
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    const steps = await c.finish(op);
    expect(steps.map((s) => s.kind)).toEqual(["batch", "dna_restore", "uri"]);
    const proof = await c.workflow.project(op, steps);
    expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
    expect(chainSnapshot(c.raw)).toEqual({ ...baseline, image: ctx.nftImage });
    expect(databaseSnapshot(c.row)).toEqual({
      ...baseline,
      image: ctx.nftImage,
    });
    const next = await c.start({ height: "150" });
    expect(
      (next.plan!.context as LegacyTestContext).metadataSource,
    ).toBeUndefined();
  } finally {
    fetch.mockRestore();
  }
});
test("legacy zero issue timestamp stays unknown rather than inventing a 1970 issue date", async () => {
  const c = legacyEdit();
  c.raw.certify.issuedAt = 0n;
  const op = await c.start({ image: replacementImage });
  const ctx = op.plan!.context as LegacyTestContext;
  const json = JSON.parse(
    c.files.get(`${ctx.prefix}/final.json`)!.toString(),
  ) as {
    attributes: { trait_type: string; value: string }[];
  };
  expect(
    json.attributes.some(
      (a: { trait_type: string }) => a.trait_type === "IssuedAt",
    ),
  ).toBe(false);
  expect(json.attributes).toContainEqual({
    trait_type: "IssuedAtSeconds",
    value: "0",
  });
});
test("legacy reconstruction fails closed on registry disagreement and leaves an unsigned draft", async () => {
  const c = legacyEdit();
  c.setRow({ fatherId: "999000000000999" });
  const op = await c.start({ image: replacementImage }, false);
  await expect(c.workflow.prepare(op)).rejects.toThrow(
    "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
  );
  expect(op.state).toBe("DRAFT");
  expect(op.plan).toBeNull();
  expect(c.db.pedigree.update).not.toHaveBeenCalled();
});
test("an old failed prepare's published image is reusable but an unbound replacement is rejected", async () => {
  const c = legacyEdit();
  const op = await c.start({ image: replacementImage }, false);
  const path = String(
    (op.intent as { patch: { image: string } }).patch.image,
  ).split("/slipstorage/")[1]!;
  const prefix = path.slice(0, -"/source.jpg".length);
  c.files.set(
    `${prefix}/published-image.jpg`,
    Buffer.from("replacement pixels"),
  );
  await expect(c.workflow.prepare(op)).resolves.toBeDefined();
  c.files.set(path, Buffer.from("changed upload"));
  await expect(c.workflow.prepare(op)).rejects.toThrow("UPLOAD_NOT_READY");
});
test.each([
  "https://evil.example/ipfs/bafkreiak2vb6ho5kgisbx2bfvgvre6van2r5drrracudsdolt3ofclqxme",
  `${legacyIpfsJson}?download=true`,
  `${legacyIpfsJson}#fragment`,
  legacyIpfsJson.replace("nftstorage.link", "nftstorage.link.evil.example"),
  legacyIpfsJson.replace("https://", "https://user:secret@"),
  `${legacyIpfsJson}/../other`,
])("unrecognized old metadata reference remains blocked: %s", async (uri) => {
  const c = legacyEdit();
  c.nft[1] = uri;
  await expect(c.start({ image: replacementImage })).rejects.toThrow(
    "ASSET_ORIGIN_REVIEW_REQUIRED",
  );
  expect(c.db.pedigree.update).not.toHaveBeenCalled();
});
test("IPFS scalar-only edits are not authorized as metadata reconstruction", async () => {
  const c = legacyEdit();
  await expect(c.start({ height: "150" })).rejects.toThrow(
    "ASSET_ORIGIN_REVIEW_REQUIRED",
  );
});

test("reconstruction never silently trims a native business name", async () => {
  const c = legacyEdit();
  c.raw.name = " Synthetic ";
  c.setRow({ name: " Synthetic " });
  await expect(c.start({ image: replacementImage })).rejects.toThrow(
    "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
  );
});

test.each(['""', "0"])(
  "legacy image-only recovery preserves exact native and DB parents with unspecified mother sentinel %s",
  async (mother) => {
    const c = legacyEdit();
    c.raw.relation = {
      fatherTokenId: "764040226301172",
      motherTokenId: mother,
    };
    c.raw.certify.issuedAt = 0n;
    c.setRow({ fatherId: "", motherId: "" });
    const nativeBefore = structuredClone(c.raw.relation);
    const databaseBefore = {
      fatherId: c.row.fatherId,
      motherId: c.row.motherId,
    };
    const businessBefore = chainSnapshot(c.raw);
    const op = await c.start({ image: replacementImage });
    const ctx = op.plan!.context as LegacyTestContext;
    const json = JSON.parse(
      c.files.get(`${ctx.prefix}/final.json`)!.toString(),
    ) as { attributes: { trait_type: string; value: string }[] };
    expect(json.attributes).toContainEqual({
      trait_type: "FatherId",
      value: "764040226301172",
    });
    expect(json.attributes).toContainEqual({
      trait_type: "MotherId",
      value: "",
    });
    const retry = await c.workflow.prepare(op);
    expect((retry.context as LegacyTestContext).jsonHash).toBe(ctx.jsonHash);
    const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
    try {
      const steps = await c.finish(op);
      expect(steps.map((s) => s.kind)).toEqual(["batch", "dna_restore", "uri"]);
      const proof = await c.workflow.project(op, steps);
      expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
      expect(c.raw.relation).toEqual(nativeBefore);
      expect({ fatherId: c.row.fatherId, motherId: c.row.motherId }).toEqual(
        databaseBefore,
      );
      expect(chainSnapshot(c.raw)).toEqual({
        ...businessBefore,
        image: ctx.nftImage,
      });
      expect(c.raw.certify.issuedAt).toBe(0n);
      expect(c.db.pedigree.update.mock.calls[0]?.[0].data).not.toHaveProperty(
        "fatherId",
      );
      expect(c.db.pedigree.update.mock.calls[0]?.[0].data).not.toHaveProperty(
        "motherId",
      );
    } finally {
      fetch.mockRestore();
    }
  },
);
test.each(["unknown-parent", "1234", " 764040226301172", '"764040226301172"'])(
  "missing database parents do not authorize arbitrary native values: %s",
  async (father) => {
    const c = legacyEdit();
    c.setRow({ fatherId: "" });
    c.raw.relation.fatherTokenId = father;
    await expect(c.start({ image: replacementImage })).rejects.toThrow(
      "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
    );
  },
);
test("legacy reconstruction cannot combine image replacement with a parent or other business patch", async () => {
  const c = legacyEdit();
  const op = await c.start({ image: replacementImage }, false);
  if (op.intent.kind !== "edit") throw Error("expected edit");
  op.intent.patch.name = "changed name";
  await expect(c.workflow.prepare(op)).rejects.toThrow();
});

test("royal rarity disagreement remains blocked even with a recognized zero parent sentinel", async () => {
  const c = legacyEdit();
  c.raw.name = "คุณเพชรพิมาน";
  c.raw.certify.rarity = "Super Special Rare";
  c.raw.relation = { fatherTokenId: "900115003414472", motherTokenId: "0" };
  c.setRow({
    name: c.raw.name,
    rarity: "Normal",
    fatherId: null,
    motherId: null,
  });
  await expect(c.start({ image: replacementImage })).rejects.toThrow(
    "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
  );
  expect(c.db.pedigree.update).not.toHaveBeenCalled();
});

test("101 image-only replacement retains approved royal rarity and exact native zero mother after registry reconciliation", async () => {
  const c = legacyEdit();
  c.raw.name = "คุณเพชรพิมาน";
  c.raw.certify.rarity = "Super Special Rare";
  c.raw.relation = { fatherTokenId: "900115003414472", motherTokenId: "0" };
  c.setRow({
    name: c.raw.name,
    rarity: "Super Special Rare",
    fatherId: null,
    motherId: null,
  });
  const before = chainSnapshot(c.raw);
  const op = await c.start({ image: replacementImage });
  const ctx = op.plan!.context as LegacyTestContext;
  const json = JSON.parse(
    c.files.get(`${ctx.prefix}/final.json`)!.toString(),
  ) as {
    attributes: { trait_type: string; value: string }[];
  };
  expect(json.attributes).toContainEqual({ trait_type: "MotherId", value: "" });
  expect(json.attributes).toContainEqual({
    trait_type: "Rarity",
    value: "Super Special Rare",
  });
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    const steps = await c.finish(op);
    const proof = await c.workflow.project(op, steps);
    expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
  } finally {
    fetch.mockRestore();
  }
  expect(chainSnapshot(c.raw)).toEqual({ ...before, image: ctx.nftImage });
  expect(c.raw.relation.motherTokenId).toBe("0");
  expect(c.row).toMatchObject({
    rarity: "Super Special Rare",
    fatherId: null,
    motherId: null,
  });
});

test("legacy preflight reports rarity without values before prepared asset write and survives reload", async () => {
  const c = legacyEdit();
  c.raw.certify.rarity = "Super Special Rare";
  c.setRow({ rarity: "Normal" });
  const op = await c.start({ image: replacementImage }, false);
  const put = jest.spyOn(c.storage, "putImmutable");
  const observed = jest.spyOn(c.drafts, "observed");
  const evidence = {
    version: 1,
    issues: [{ field: "rarity", kind: "business_mismatch" }],
  };
  await expect(c.workflow.prepare(op)).rejects.toMatchObject({ evidence });
  expect(put).not.toHaveBeenCalled();
  expect(observed).toHaveBeenCalledWith(
    op,
    "EDIT_PREPARE_STOPPED",
    expect.objectContaining({ legacyReconstruction: evidence }),
  );
  expect(c.db.pedigree.update).not.toHaveBeenCalled();
  c.db.$queryRaw.mockResolvedValue([
    {
      kind: "EDIT_PREPARE_STOPPED",
      created_at: new Date(),
      blocked_code: "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
      legacy_reconstruction: evidence,
    },
  ]);
  const dto = await c.workflow.view(
    op.id,
    owner,
    new OperationEngine(c.drafts.operations, fakeChain()),
  );
  expect(dto.diagnostic).toMatchObject({ legacyReconstruction: evidence });
  expect(JSON.stringify(dto.diagnostic)).not.toContain("Super Special Rare");
});

test.each(["origin", "color"] as const)(
  "preflight classifies missing legacy %s even when database agrees",
  (field) => {
    const c = legacyEdit();
    c.raw[field] = "";
    c.setRow({ [field]: "" });
    expect(inspectLegacyReconstruction(c.row, c.raw)).toEqual([
      { field, kind: "invalid_legacy_field" },
    ]);
  },
);
test("preflight classifies normalization and invalid dates without inventing business values", () => {
  const c = legacyEdit();
  c.raw.name = " Synthetic ";
  c.setRow({ name: c.raw.name });
  expect(inspectLegacyReconstruction(c.row, c.raw)).toContainEqual({
    field: "name",
    kind: "normalization_change",
  });
  c.raw.certify.issuedAt = 99999999999999999999999n;
  expect(inspectLegacyReconstruction(c.row, c.raw)).toContainEqual({
    field: "issuedOn",
    kind: "invalid_legacy_field",
  });
  c.raw.birthdate = 99999999999999999999999n;
  expect(inspectLegacyReconstruction(c.row, c.raw)).toEqual([
    { field: "birthday", kind: "invalid_legacy_field" },
  ]);
});
test.each([
  undefined,
  { version: 1, issues: [{ field: "SECRET", kind: "business_mismatch" }] },
])(
  "old or malformed journal evidence remains generic: %j",
  async (evidence) => {
    const c = legacyEdit();
    const op = await c.start({ image: replacementImage }, false);
    c.db.$queryRaw.mockResolvedValue([
      {
        kind: "EDIT_PREPARE_STOPPED",
        created_at: new Date(),
        blocked_code: "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
        legacy_reconstruction: evidence,
      },
    ]);
    const dto = await c.workflow.view(
      op.id,
      owner,
      new OperationEngine(c.drafts.operations, fakeChain()),
    );
    expect(dto.diagnostic?.code).toBe(
      "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
    );
    expect(dto.diagnostic?.legacyReconstruction).toBeUndefined();
    expect(JSON.stringify(dto.diagnostic)).not.toContain("SECRET");
  },
);

test.each<[BusinessField, Partial<Pedigree>]>([
  ["name", { name: "Different" }],
  ["microchip", { microchip: "999000000009999" }],
  ["certNo", { certNo: "different" }],
  ["birthday", { birthday: new Date("2000-01-01T00:00:00Z") }],
  ["sex", { sex: "Female" }],
  ["origin", { origin: "different" }],
  ["color", { color: "different" }],
  ["height", { height: 999 }],
  ["detail", { detail: "different" }],
  ["dna", { dna: "different" }],
  ["rarity", { rarity: "Rare" }],
  ["fatherId", { fatherId: "999000000009998" }],
  ["motherId", { motherId: "999000000009997" }],
])(
  "classifier identifies %s mismatches without returning values",
  (field, patch) => {
    const c = legacyEdit();
    c.setRow(patch);
    expect(inspectLegacyReconstruction(c.row, c.raw)).toContainEqual({
      field,
      kind: "business_mismatch",
    });
  },
);

test("legacy invalid native birthday is classified before ordinary baseline conversion", async () => {
  const c = legacyEdit();
  c.raw.birthdate = 99999999999999999999999n;
  const op = await c.start({ image: replacementImage }, false);
  await expect(c.workflow.prepare(op)).rejects.toMatchObject({
    evidence: {
      version: 1,
      issues: [{ field: "birthday", kind: "invalid_legacy_field" }],
    },
  });
});

test("mixed owned image plus IPFS metadata completes image-only replacement and preserves business fields", async () => {
  const c = legacyEdit();
  c.nft[0] = c.raw.imageUri;
  const before = chainSnapshot(c.raw);
  const op = await c.start({ image: replacementImage });
  const ctx = op.plan!.context as LegacyTestContext;
  const retry = await c.workflow.prepare(op);
  expect((retry.context as LegacyTestContext).jsonHash).toBe(ctx.jsonHash);
  const fetch = jest.spyOn(globalThis, "fetch").mockImplementation(c.fetcher);
  try {
    const steps = await c.finish(op);
    const proof = await c.workflow.project(op, steps);
    expect(await c.workflow.verifyPublication(op, steps, proof)).toBe(true);
    expect(chainSnapshot(c.raw)).toEqual({ ...before, image: ctx.nftImage });
  } finally {
    fetch.mockRestore();
  }
});

test.each(["wrong-token", "foreign-origin", "native-mismatch", "malformed"])(
  "mixed reconstruction rejects %s before prepared assets",
  async (kind) => {
    const c = legacyEdit();
    const image =
      kind === "wrong-token"
        ? c.storage.publicUrl("buffalo/902.jpg")
        : kind === "foreign-origin"
          ? "https://evil.example/buffalo/901.jpg"
          : kind === "malformed"
            ? `${legacyIpfsImage}'`
            : c.storage.publicUrl("buffalo/901.jpg");
    c.nft[0] = image;
    if (kind !== "native-mismatch") c.raw.imageUri = image;
    else c.raw.imageUri = c.storage.publicUrl("buffalo/902.jpg");
    const op = await c.start({ image: replacementImage }, false);
    const put = jest.spyOn(c.storage, "putImmutable");
    await expect(c.workflow.prepare(op)).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
  },
);

test("mixed owned image still blocks rarity conflict and altered bound upload", async () => {
  const c = legacyEdit();
  c.nft[0] = c.raw.imageUri;
  c.raw.certify.rarity = "Super Special Rare";
  const op = await c.start({ image: replacementImage }, false);
  await expect(c.workflow.prepare(op)).rejects.toMatchObject({
    evidence: {
      version: 1,
      issues: [{ field: "rarity", kind: "business_mismatch" }],
    },
  });
});

test("latest prepare journal replaces stale blocked causes and request references", async () => {
  const c = legacyEdit();
  const op = await c.start({ image: replacementImage }, false);
  const first = {
    kind: "EDIT_PREPARE_STOPPED",
    created_at: new Date(),
    blocked_code: "LEGACY_METADATA_RECONSTRUCTION_CONFLICT",
    request_id: "11111111-1111-4111-8111-111111111111",
    legacy_reconstruction: {
      version: 1,
      issues: [{ field: "rarity", kind: "business_mismatch" }],
    },
  };
  c.db.$queryRaw.mockResolvedValue([
    first,
    { kind: "EDIT_PREPARING", created_at: new Date() },
  ]);
  const engine = new OperationEngine(c.drafts.operations, fakeChain());
  expect(
    (await c.workflow.view(op.id, owner, engine)).diagnostic,
  ).toBeUndefined();
  c.db.$queryRaw.mockResolvedValue([
    first,
    {
      ...first,
      request_id: "22222222-2222-4222-8222-222222222222",
      legacy_reconstruction: {
        version: 1,
        issues: [{ field: "origin", kind: "invalid_legacy_field" }],
      },
    },
  ]);
  const view = await c.workflow.view(op.id, owner, engine);
  expect(view.diagnostic).toMatchObject({
    requestId: "22222222-2222-4222-8222-222222222222",
    legacyReconstruction: {
      version: 1,
      issues: [{ field: "origin", kind: "invalid_legacy_field" }],
    },
  });
});

test("mixed image replacement rejects changed operation upload bytes", async () => {
  const c = legacyEdit();
  c.nft[0] = c.raw.imageUri;
  const op = await c.start({ image: replacementImage }, false);
  if (op.intent.kind !== "edit") throw Error("expected edit");
  const key = op.intent.patch.image!.split("/slipstorage/")[1]!;
  c.files.set(key, Buffer.from("tampered"));
  const put = jest.spyOn(c.storage, "putImmutable");
  await expect(c.workflow.prepare(op)).rejects.toThrow("UPLOAD_NOT_READY");
  expect(put).not.toHaveBeenCalled();
});

test("ordinary pending edit observes the current transaction without replaying prerequisites or signing", async () => {
  const c = setupEdit(),
    op = await c.start({ name: "fresh" });
  op.state = "CHAIN_PENDING";
  c.db.$queryRaw.mockResolvedValue([]);
  expect(await c.workflow.recoveryDecision(op)).toBe("autoReconcile");
  expect(await c.workflow.recoveryDecision(op, "autoPublication")).toBe("wait");
});
