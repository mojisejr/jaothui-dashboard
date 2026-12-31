import type { NextApiRequest, NextApiResponse } from "next";
import correlatedHandler from "../trpc/[trpc]";

// The original endpoint remains compatible with older clients. Reuse its
// entire auth, validation and request-id boundary; never redirect a mutation.
export const config = {
  api: { bodyParser: false },
  maxDuration: 60,
  regions: ["sin1"],
};
export default function buffaloHandler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  const paths = req.query.trpc;
  if (
    typeof paths !== "string" ||
    !paths
      .split(",")
      .every((path) => /^buffalo(?:Create|Edit)\.[a-zA-Z0-9_]+$/.test(path))
  ) {
    res.status(404).end();
    return;
  }
  return correlatedHandler(req, res);
}
