import { createHash, timingSafeEqual } from "node:crypto";
import { IntegrityError } from "./hash";

// Kept outside tRPC. A shared account, an operation UUID or a chain hash
// conveys no authority to resubmit a signed transaction.
export function recoveryOperator(token: string) {
  const {
    BUFFALO_RECOVERY_OPERATOR: operator,
    BUFFALO_RECOVERY_TOKEN_SHA256: digest,
  } = process.env;
  if (
    process.env.BUFFALO_RECOVERY_ENABLED !== "1" ||
    process.env.VERCEL_ENV !== undefined ||
    !operator ||
    !/^[a-zA-Z0-9_.-]{1,64}$/.test(operator) ||
    !digest ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    !/^[a-zA-Z0-9_-]{43,128}$/.test(token) ||
    !timingSafeEqual(
      Buffer.from(digest, "hex"),
      createHash("sha256").update(token).digest(),
    )
  )
    throw new IntegrityError("RECOVERY_OPERATOR_REQUIRED");
  return operator;
}
