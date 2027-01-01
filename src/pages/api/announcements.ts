import type { NextApiRequest, NextApiResponse } from "next";
import { isAuth } from "~/server/services/auth.service";
import { db } from "~/server/db";
import { command, execute } from "~/server/announcements/store";

export const config = { api: { bodyParser: { sizeLimit: "24kb" } } };

export default async function announcements(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  res.setHeader("Cache-Control", "private, no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).end();
  }
  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
  if (!process.env.secret || !process.env.username || !token || !isAuth(token))
    return res.status(401).end();
  const origin = req.headers.origin;
  if (
    !origin ||
    !req.headers.host ||
    (origin !== "https://" + req.headers.host &&
      !(
        process.env.NODE_ENV === "development" &&
        origin === "http://" + req.headers.host
      ))
  )
    return res.status(403).end();
  if (req.headers["content-type"]?.split(";")[0] !== "application/json")
    return res.status(415).end();
  const input = command.safeParse(req.body);
  if (!input.success) return res.status(400).end();
  try {
    const result = await execute(db, input.data);
    if (!result) return res.status(409).end();
    return res.status(200).json(result);
  } catch {
    return res.status(503).end();
  }
}
