import { createHash, timingSafeEqual } from "node:crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import sharp from "sharp";
export class AccessError extends Error {
  constructor(public status: number) {
    super("Work center request denied");
  }
}
export function requireAccess(ok: unknown, status = 403): asserts ok {
  if (!ok) throw new AccessError(status);
}
export function credential(value?: string) {
  requireAccess(value && value.length >= 32, 503);
  return value;
}
export function matches(value?: string, secret?: string) {
  if (!value || !secret || secret.length < 32) return false;
  const a = Buffer.from(value),
    b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
export const digest = (s: string | Buffer) =>
  createHash("sha256").update(s).digest("hex");
const epoch = () => Math.floor(Date.now() / 1000);
export function ownerProof(
  key: string,
  id: string,
  session: string,
  iat = epoch(),
) {
  return jwt.sign({ sub: id, session: digest(session), iat }, credential(key), {
    algorithm: "HS256",
    audience: "wc-owner",
    expiresIn: 1800,
  });
}
export function verifyOwner(
  proof: string,
  key: string,
  id: string,
  session: string,
  fresh = false,
  clockTimestamp = epoch(),
) {
  try {
    const result = jwt.verify(proof, credential(key), {
      audience: "wc-owner",
      subject: id,
      algorithms: ["HS256"],
      clockTimestamp,
      maxAge: fresh ? 600 : 1800,
    });
    return typeof result !== "string" && result.session === digest(session);
  } catch {
    return false;
  }
}
export function receipt(key: string, path: string, session: string) {
  return jwt.sign({ path, sub: digest(session) }, credential(key), {
    algorithm: "HS256",
    audience: "wc-image",
    expiresIn: 3600,
  });
}
export function verifyReceipt(
  token: string,
  key: string,
  request: string,
  session: string,
) {
  const v = jwt.verify(token, key, {
    algorithms: ["HS256"],
    subject: digest(session),
    audience: "wc-image",
  });
  requireAccess(
    typeof v !== "string" &&
      typeof v.path === "string" &&
      v.path.startsWith(request + "/"),
    400,
  );
  return v.path;
}
export const MAX = 2 * 1024 * 1024;
export async function cleanImage(input: Buffer) {
  requireAccess(input.byteLength > 0 && input.byteLength <= MAX, 413);
  const image = sharp(input, {
    limitInputPixels: 12_000_000,
    failOn: "warning",
  });
  const m = await image.metadata();
  requireAccess(m.format === "webp" && (m.pages ?? 1) === 1, 415);
  const bytes = await image.rotate().webp({ quality: 92 }).toBuffer();
  requireAccess(bytes.byteLength <= MAX, 413);
  return bytes;
}
const short = (max: number) => z.string().trim().min(1).max(max);
export const intake = z
  .object({
    key: z.string().uuid(),
    title: short(120),
    kind: z.enum(["bug", "feature", "other"]),
    system: z.enum(["dashboard", "web", "mobile", "event", "other"]),
    urgent: z.boolean(),
    note: short(6000),
    images: z.array(short(1100)).max(3),
  })
  .strict();
const id = z.number().int().positive();
export const decision = z
  .object({
    id,
    version: id,
    choice: z.enum([
      "approve",
      "revise",
      "reject",
      "pause",
      "resume",
      "cancel",
      "prioritize",
    ]),
    comment: z.string().trim().max(500),
  })
  .strict();
const proposal = z
  .object({
    reason: short(1000),
    suggestion: short(1000),
    impact: short(1000),
    cost: short(1000),
    risk: short(1000),
    scope: short(1000),
    sha: z
      .string()
      .regex(/^[a-fA-F0-9]{7,64}$/)
      .optional(),
  })
  .strict();
const lease = short(200);
export const workerCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("waiting") }).strict(),
  z
    .object({
      action: z.literal("claim"),
      night: z.boolean(),
      worker: short(100),
    })
    .strict(),
  z
    .object({
      action: z.literal("progress"),
      id,
      lease,
      phase: z.enum(["testing", "preview", "promote", "deploying"]),
      pr: z.number().int().positive().max(999999999).optional(),
    })
    .strict(),
  z.object({ action: z.literal("heartbeat"), id, lease }).strict(),
  z.object({ action: z.literal("report"), text: short(12000) }).strict(),
  z
    .object({
      action: z.literal("finish"),
      id,
      lease,
      state: z.enum(["completed", "failed", "paused", "decision"]),
      summary: short(300),
      checkpoint: z.string().max(12000),
      proposal: proposal.optional(),
    })
    .strict(),
]);
export function inPilot(
  day: string | undefined,
  now: number,
  night?: boolean,
  earlyBusiness = false,
  continuous = false,
) {
  if (!day || !/^\d{4}-\d\d-\d\d$/.test(day)) return false;
  const start = Date.parse(day + "T00:00:00+07:00");
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(now) ||
    new Date(start + 7 * 3600000).toISOString().slice(0, 10) !== day
  )
    return false;
  const diff = now - start;
  if (earlyBusiness && night !== true && diff < 0 && diff >= -21 * 3600000)
    return true;
  if (!(diff >= 0 && (continuous || diff < 51 * 3600000))) return false;
  const minute = (diff / 60000) % 1440;
  return night === undefined || minute < 150 || (!night && minute >= 180);
}
