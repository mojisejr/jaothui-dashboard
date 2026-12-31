/** @jest-environment node */
import { mkdtemp, readFile, mkdir, rm } from "fs/promises";
import { join, resolve } from "path";
import { randomUUID } from "crypto";
import {
  localAssetStorage,
  operationPrefix,
  contentHash,
  supabaseAssetStorage,
} from "../storage";
import { type SupabaseClient } from "@supabase/supabase-js";
const roots: string[] = [];
beforeAll(async () => {
  await mkdir(resolve(".tmp/tests"), { recursive: true });
});
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});
async function temporary(prefix: string) {
  const directory = await mkdtemp(resolve(".tmp/tests", prefix));
  roots.push(directory);
  return directory;
}
test("owned immutable objects and aliases reject replacement and traversal; same content retries are idempotent", async () => {
  const directory = await temporary("buffalo-assets-");
  const storage = localAssetStorage(directory, "http://127.0.0.1:18551");
  const key = `${operationPrefix("shared:qa", randomUUID())}/source.jpg`;
  await storage.putImmutable(key, Buffer.from("original"), "image/jpeg");
  await storage.putImmutable(key, Buffer.from("original"), "image/jpeg");
  await expect(
    storage.putImmutable(key, Buffer.from("other"), "image/jpeg"),
  ).rejects.toThrow("ASSET_ALREADY_BOUND");
  await storage.putImmutable(
    "buffalo/999.jpg",
    Buffer.from("legacy"),
    "image/jpeg",
  );
  await expect(
    storage.putImmutable("buffalo/999.jpg", Buffer.from("new"), "image/jpeg"),
  ).rejects.toThrow("ASSET_ALREADY_BOUND");
  expect((await storage.get("buffalo/999.jpg"))?.toString()).toBe("legacy");
  expect(() => storage.publicUrl("../../secret")).toThrow("UNOWNED_ASSET_KEY");
  expect(contentHash(await readFile(join(directory, key)))).toBe(
    contentHash(Buffer.from("original")),
  );
});
test("concurrent different aliases cannot silently overwrite one another", async () => {
  const directory = await temporary("buffalo-alias-");
  const storage = localAssetStorage(directory, "http://127.0.0.1:18551");
  const outcomes = await Promise.allSettled([
    storage.putImmutable(
      "json/1000.json",
      Buffer.from("A"),
      "application/json",
    ),
    storage.putImmutable(
      "json/1000.json",
      Buffer.from("B"),
      "application/json",
    ),
  ]);
  expect(outcomes.filter((o) => o.status === "fulfilled")).toHaveLength(1);
  expect(["A", "B"]).toContain(
    (await storage.get("json/1000.json"))?.toString(),
  );
});
test("production-compatible Supabase port uses no-overwrite and preserves permission errors", async () => {
  const upload = jest.fn().mockResolvedValue({ error: null });
  const download = jest.fn().mockResolvedValue({
    data: null,
    error: { statusCode: "403", message: "permission denied" },
  });
  const from = jest.fn(() => ({
    upload,
    download,
    getPublicUrl: () => ({
      data: {
        publicUrl: "https://assets.example.test/slipstorage/buffalo/1.jpg",
      },
    }),
  }));
  const storage = supabaseAssetStorage(
    { storage: { from } } as unknown as SupabaseClient,
    "slipstorage",
  );
  await storage.putImmutable(
    "buffalo/1.jpg",
    Buffer.from("jpeg"),
    "image/jpeg",
  );
  expect(from).toHaveBeenCalledWith("slipstorage");
  expect(upload).toHaveBeenCalledWith(
    "buffalo/1.jpg",
    expect.any(Buffer),
    expect.objectContaining({ upsert: false, contentType: "image/jpeg" }),
  );
  await expect(storage.get("buffalo/1.jpg")).rejects.toThrow(
    "STORAGE_ORIGIN_UNAVAILABLE",
  );
  download.mockResolvedValueOnce({
    error: { statusCode: "404", message: "Object missing" },
  });
  expect(await storage.get("buffalo/2.jpg")).toBeNull();
});

test("authenticated alias reads bypass a stale intermediary without changing the public URL or replaying writes", async () => {
  const { freshAliasFetch } = await import("../storage");
  const spy = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("ok"));
  try {
    const read = freshAliasFetch("http://127.0.0.1:18663", "slipstorage");
    const base = "http://127.0.0.1:18663/storage/v1/object/slipstorage/";
    const options = { method: "GET", headers: { authorization: "synthetic" } };
    for (const name of ["buffalo/1.jpg", "buffalo/1.jpg", "json/1.json"])
      await read(base + name, options);
    const urls = spy.mock.calls.map(([x]) => new URL(String(x)));
    expect(
      new Set(urls.map((u) => u.searchParams.get("cacheNonce"))).size,
    ).toBe(3);
    expect(spy.mock.calls[0]?.[1]).toMatchObject({
      ...options,
      cache: "no-store",
      redirect: "error",
    });
    for (const [url, method] of [
      [base + "operations/abc/source.jpg", "GET"],
      [base + "json/1.json", "POST"],
      [base.replace("/object/", "/object/public/") + "buffalo/1.jpg", "GET"],
    ]) {
      await read(url!, { method: method! });
      expect(spy.mock.calls.at(-1)?.[0]).toBe(url);
    }
  } finally {
    spy.mockRestore();
  }
});

test("Supabase adapter reads current alias bytes immediately after overwrite when the old URL is cached", async () => {
  const { freshAliasFetch } = await import("../storage");
  const { createClient } = await import("@supabase/supabase-js");
  const root = "http://127.0.0.1:18663";
  let current = "old";
  const cache = new Map<string, string>();
  const spy = jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(root);
      if (init?.method === "POST") {
        current = String(init.body);
        return new Response(
          JSON.stringify({ Key: "slipstorage/buffalo/1.jpg" }),
        );
      }
      if (!cache.has(url.href)) cache.set(url.href, current);
      return new Response(cache.get(url.href));
    });
  try {
    const client = createClient(root, "synthetic", {
      global: { fetch: freshAliasFetch(root, "slipstorage") },
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    const storage = supabaseAssetStorage(client, "slipstorage");
    const key = "buffalo/1.jpg";
    expect((await storage.get(key))?.toString()).toBe("old");
    await storage.replaceAlias!(
      key,
      Buffer.from("new"),
      "image/jpeg",
      contentHash(Buffer.from("old")),
    );
    expect((await storage.get(key))?.toString()).toBe("new");
    await storage.replaceAlias!(
      key,
      Buffer.from("new"),
      "image/jpeg",
      contentHash(Buffer.from("old")),
    );
    expect(
      spy.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
    await expect(
      storage.replaceAlias!(
        key,
        Buffer.from("wrong"),
        "image/jpeg",
        contentHash(Buffer.from("old")),
      ),
    ).rejects.toThrow("ALIAS_BASELINE_CHANGED");
  } finally {
    spy.mockRestore();
  }
});
