import type { NextApiRequest, NextApiResponse } from "next";
import { z } from "zod";
import { isAuth } from "~/server/services/auth.service";
import * as delivery from "~/server/work-center/delivery";
import * as store from "~/server/work-center/store";
import {
  AccessError,
  decision,
  inPilot,
  intake,
  matches,
  MAX,
  requireAccess,
  verifyOwner,
  verifyReceipt,
  workerCommand,
} from "~/server/work-center/access";
import {
  authenticate,
  key,
  limit,
  ownerId,
  signImage,
  upload,
} from "~/server/work-center/private";

export const config = { api: { bodyParser: false } };
async function input(req: NextApiRequest, image = false) {
  const size = image ? MAX : 96 * 1024;
  requireAccess(
    req.headers["content-type"]?.split(";")[0] ===
      (image ? "image/webp" : "application/json"),
    415,
  );
  requireAccess(Number(req.headers["content-length"] ?? 0) <= size, 413);
  let count = 0;
  const chunks: Buffer[] = [];
  for await (const bytes of req as AsyncIterable<Buffer>) {
    count += bytes.length;
    requireAccess(count <= size, 413);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}
async function json(req: NextApiRequest): Promise<unknown> {
  const raw = await input(req);
  try {
    return JSON.parse(raw.toString("utf8")) as unknown;
  } catch {
    throw new AccessError(400);
  }
}
const ok = { ok: true };
async function run(req: NextApiRequest) {
  requireAccess(process.env.WORK_CENTER_ENABLED === "1", 404);
  requireAccess(req.method === "POST", 405);
  const action = req.query.action;
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  requireAccess(token, 401);
  if (action === "relay" || action === "chat" || action === "ticket") {
    const sender = matches(token, process.env.WORK_CENTER_RELAY_TOKEN);
    const reporter = matches(token, process.env.WORK_CENTER_CHAT_TOKEN);
    requireAccess(
      sender !== reporter && (action === "relay" ? sender : reporter),
    );
    const payload = await json(req);
    if (action === "ticket")
      return delivery.ticket(delivery.lookup.parse(payload).id);
    if (action === "chat") return delivery.chat(delivery.change.parse(payload));
    const cmd = delivery.command.parse(payload);
    if (cmd.action === "take") return { item: await delivery.reserve(cmd.compact) };
    await delivery.settle(cmd);
    return ok;
  }
  if (action === "worker") {
    const night = matches(token, process.env.WORK_CENTER_WORKER_TOKEN);
    const business = matches(token, process.env.WORK_CENTER_BUSINESS_TOKEN);
    requireAccess(
      process.env.WORK_CENTER_DISPATCH === "1" && night !== business,
    );
    const cmd = workerCommand.parse(await json(req));
    requireAccess(
      inPilot(
        process.env.WORK_CENTER_START,
        Date.now(),
        cmd.action === "claim" || cmd.action === "waiting" ? night : undefined,
        business && process.env.WORK_CENTER_EARLY_BUSINESS === "1",
        process.env.WORK_CENTER_CONTINUOUS === "1",
      ),
    );
    if (cmd.action === "waiting") {
      requireAccess(business);
      return {
        ok: true,
        waiting: await store.businessWaiting(),
        continuous: process.env.WORK_CENTER_CONTINUOUS === "1",
      };
    }
    if (cmd.action === "report") requireAccess(night);
    if (cmd.action === "claim") requireAccess(cmd.night === night);
    // A lease from the other queue must not authorize a heartbeat or a finish.
    if (
      cmd.action === "progress" ||
      cmd.action === "heartbeat" ||
      cmd.action === "finish"
    ) {
      requireAccess(await store.leaseForLane(cmd.id, cmd.lease, night));
    }
    switch (cmd.action) {
      case "claim":
        return store.claim(cmd.night, cmd.worker);
      case "progress":
        requireAccess(
          (cmd.phase === "testing") === (cmd.pr === undefined),
          400,
        );
        await store.progress(cmd.id, cmd.lease, cmd.phase, cmd.pr);
        return ok;
      case "heartbeat":
        await store.heartbeat(cmd.id, cmd.lease);
        return ok;
      case "report":
        await store.report(cmd.text);
        return ok;
      case "finish": {
        requireAccess((cmd.state === "decision") === !!cmd.proposal, 400);
        await store.finish(cmd);
        return ok;
      }
    }
  }
  if (["delegate", "upload", "submit"].includes(String(action)))
    requireAccess(process.env.WORK_CENTER_INTAKE === "1", 404);
  if (action === "delegate") {
    // A narrowly scoped intake token cannot read jobs or authorize changes.
    const source = matches(token, process.env.WORK_CENTER_OWNER_INBOX_TOKEN)
      ? "owner"
      : matches(token, process.env.WORK_CENTER_ORACLE_INBOX_TOKEN)
        ? "oracle"
        : null;
    requireAccess(source);
    const data = intake.parse(await json(req));
    requireAccess(!data.images.length, 400);
    await limit("delegate", 20);
    return store.submit(source, data);
  }
  requireAccess(
    process.env.username && process.env.secret && isAuth(token),
    401,
  );
  const allowed = (process.env.WORK_CENTER_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim());
  requireAccess(
    req.headers.origin &&
      allowed.includes(req.headers.origin) &&
      new URL(req.headers.origin).host === req.headers.host,
  );
  if (action === "login") {
    await limit("login", 8);
    const data = z
      .object({
        email: z.string().email().max(254),
        password: z.string().min(1).max(256),
      })
      .strict()
      .parse(await json(req));
    return authenticate(data, token);
  }
  const proof = req.headers["x-work-owner"];
  const owner = ownerId();
  const verified =
    !!owner &&
    typeof proof === "string" &&
    verifyOwner(proof, key(), owner, token, action === "decide");
  if (action === "feed") {
    const feed = await store.feed(verified);
    for (const job of feed.jobs)
      if (job.images) job.images = job.images.map((_, i) => job.id + "/" + i);
    return {
      ...feed,
      ownerEnabled:
        !!owner &&
        !!(
          process.env.WORK_CENTER_OWNER_CODE_HASH ??
          process.env.WORK_CENTER_ANON_KEY
        ),
      personalCode: !!process.env.WORK_CENTER_OWNER_CODE_HASH,
      dispatchEnabled:
        process.env.WORK_CENTER_DISPATCH === "1" &&
        inPilot(
          process.env.WORK_CENTER_START,
          Date.now(),
          undefined,
          process.env.WORK_CENTER_EARLY_BUSINESS === "1",
          process.env.WORK_CENTER_CONTINUOUS === "1",
        ),
      intakeEnabled: process.env.WORK_CENTER_INTAKE === "1",
      decisionsEnabled: verified && process.env.WORK_CENTER_DECISIONS === "1",
    };
  }
  requireAccess(!proof || verified);
  const source = verified ? "owner" : "team";
  const binding = source + "-" + token;
  if (action === "upload") {
    const request = z.string().uuid().parse(req.query.key);
    const slot = z.enum(["0", "1", "2"]).parse(req.query.slot);
    await limit("upload", 40);
    return upload(await input(req, true), request, Number(slot), binding);
  }
  if (action === "submit") {
    await limit("submit", 30);
    const data = intake.parse(await json(req));
    try {
      data.images = data.images.map((ticket) =>
        verifyReceipt(ticket, key(), data.key, binding),
      );
    } catch {
      throw new AccessError(400);
    }
    requireAccess(new Set(data.images).size === data.images.length, 400);
    return store.submit(source, data);
  }
  requireAccess(verified);
  const body = await json(req);
  if (action === "read") {
    const { ids } = z
      .object({ ids: z.array(z.number().int().positive()).max(1000) })
      .parse(body);
    await store.readNotices(ids);
    return ok;
  }
  if (action === "decide") {
    requireAccess(process.env.WORK_CENTER_DECISIONS === "1", 404);
    await store.decide(decision.parse(body));
    return ok;
  }
  if (action === "image")
    return signImage(z.object({ path: z.string().max(80) }).parse(body).path);
  throw new AccessError(404);
}
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    const result = await run(req);
    res.status(200).json(result);
  } catch (e) {
    const status =
      e instanceof AccessError
        ? e.status
        : e instanceof z.ZodError
          ? 400
          : e instanceof Error && e.message === "CONFLICT"
            ? 409
            : 503;
    res.status(status).json({ ok: false });
  }
}
