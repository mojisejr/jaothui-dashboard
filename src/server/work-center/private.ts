import { z } from "zod";
import { db } from "~/server/db";
import { getImage, putEvidence, readEvidence } from "./store";
import {
  AccessError,
  requireAccess,
  digest,
  ownerProof,
  credential,
  matches,
  receipt,
  cleanImage,
} from "./access";

export const key = () => credential(process.env.WORK_CENTER_SIGNING_KEY);
export const ownerId = () => process.env.WORK_CENTER_OWNER_UUID;
function origin() {
  const url = new URL(process.env.WORK_CENTER_SUPABASE_URL ?? "");
  requireAccess(url.protocol === "https:" || url.hostname === "127.0.0.1", 503);
  return url.origin;
}
const bucket = "jt-work-evidence";
export async function limit(bucket: string, max: number) {
  const [counter] = await db.$queryRaw<
    { used: number }[]
  >`INSERT INTO work_center.throttle AS t(bucket,minute,used)
 VALUES (${bucket},date_trunc('minute',now()),1)
 ON CONFLICT (bucket) DO UPDATE SET minute=excluded.minute,
 used=CASE WHEN t.minute=excluded.minute THEN t.used+1 ELSE 1 END RETURNING used`;
  requireAccess(counter && counter.used <= max, 429);
}
export async function authenticate(
  credentials: { email: string; password: string },
  session: string,
) {
  const expected = ownerId();
  requireAccess(expected && z.string().uuid().safeParse(expected).success, 403);
  const hash = process.env.WORK_CENTER_OWNER_CODE_HASH;
  if (hash) {
    requireAccess(
      credentials.email === "owner@local.invalid" &&
        credentials.password.length >= 32 &&
        matches(digest(credentials.password), hash),
    );
    return { proof: ownerProof(key(), expected, session) };
  }
  const apiKey = process.env.WORK_CENTER_ANON_KEY;
  requireAccess(apiKey, 503);
  const r = await fetch(origin() + "/auth/v1/token?grant_type=password", {
    method: "POST",
    headers: { apikey: apiKey, "content-type": "application/json" },
    body: JSON.stringify(credentials),
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(9000),
  });
  requireAccess(r.ok, 403);
  const { user } = z
    .object({
      user: z.object({ id: z.string(), email_confirmed_at: z.string().min(1) }),
    })
    .parse(await r.json());
  requireAccess(user.id === expected);
  // Discard upstream tokens. Owner session is scoped to this Dashboard login.
  return { proof: ownerProof(key(), expected, session) };
}
async function storage(route: string, body: Buffer | string) {
  const token = credential(process.env.WORK_CENTER_STORAGE_TOKEN);
  return await fetch(origin() + "/storage/v1/" + route, {
    method: "POST",
    headers: {
      apikey: process.env.WORK_CENTER_ANON_KEY ?? token,
      Authorization: "Bearer " + token,
      "content-type":
        typeof body === "string" ? "application/json" : "image/webp",
      "x-upsert": "false",
    },
    body: typeof body === "string" ? body : new Uint8Array(body),
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(14000),
  });
}
export async function upload(
  input: Buffer,
  request: string,
  slot: number,
  binding: string,
) {
  const safe = await cleanImage(input).catch((e: unknown) => {
    throw e instanceof AccessError ? e : new AccessError(415);
  });
  const path = request + "/" + slot + "-" + digest(safe) + ".webp";
  if (process.env.WORK_CENTER_EVIDENCE === "database") {
    await putEvidence(path, safe);
    return { receipt: receipt(key(), path, binding) };
  }
  const r = await storage("object/" + bucket + "/" + path, safe);
  // Immutable, content-addressed path. Only this private writer may insert.
  if (!r.ok) {
    const duplicate = z
      .object({ error: z.literal("Duplicate") })
      .safeParse(await r.json());
    requireAccess(
      duplicate.success && (r.status === 409 || r.status === 400),
      502,
    );
  }
  return { receipt: receipt(key(), path, binding) };
}
export async function signImage(reference: string) {
  const [a, b, extra] = reference.split("/");
  requireAccess(!extra && a && b, 400);
  const id = z.coerce.number().int().positive().parse(a),
    index = z.coerce.number().int().min(0).max(2).parse(b);
  const path = await getImage(id, index);
  requireAccess(/^[0-9a-f-]{36}\/[012]-[a-f0-9]{64}\.webp$/i.test(path), 404);
  if (process.env.WORK_CENTER_EVIDENCE === "database") {
    const data = await readEvidence(path);
    requireAccess(path.endsWith("-" + digest(data) + ".webp"), 409);
    return { url: "data:image/webp;base64," + data.toString("base64") };
  }
  const r = await storage(
    "object/sign/" + bucket + "/" + path,
    JSON.stringify({ expiresIn: 90 }),
  );
  requireAccess(r.ok, 502);
  const { signedURL } = z
    .object({ signedURL: z.string() })
    .parse(await r.json());
  requireAccess(
    signedURL.startsWith("/object/sign/" + bucket + "/" + path + "?"),
    502,
  );
  return { url: origin() + "/storage/v1" + signedURL };
}
