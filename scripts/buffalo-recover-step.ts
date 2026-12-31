// Local operations host only. Supply the separate operator secret via a pipe.
// bun scripts/buffalo-recover-step.ts observe|confirm OWNER OPERATION VERSION STEP HASH
import { readFileSync } from "node:fs";
import { z } from "zod";
import { recoveryOperator } from "~/server/services/buffalo-integrity/operations/recovery";
import { IntegrityError } from "~/server/services/buffalo-integrity/operations/hash";
import { getCreateRuntime } from "~/server/services/buffalo-integrity/create/runtime";
import { getEditRuntime } from "~/server/services/buffalo-integrity/edit/runtime";

async function main() {
  const [action, owner, id, version, stepId, hash] = z
    .tuple([
      z.enum(["observe", "confirm"]),
      z.string().min(1).max(128),
      z.string().uuid(),
      z.coerce.number().int().positive(),
      z.string().uuid(),
      z.string().regex(/^0x[0-9a-f]{64}$/),
    ])
    .parse(process.argv.slice(2));
  if (process.stdin.isTTY)
    throw new IntegrityError("RECOVERY_OPERATOR_REQUIRED");
  const token = readFileSync(0, "utf8").trim();
  recoveryOperator(token);
  const base = getCreateRuntime();
  try {
    const op = await base.drafts.operations.get(id, owner);
    const engine =
      op.intent.kind === "edit" ? getEditRuntime().engine : base.engine;
    const result = await engine.recoverSignedStep(
      id,
      owner,
      { version, stepId, hash, observeOnly: action === "observe" },
      token,
    );
    console.log(
      JSON.stringify({
        id,
        version: result.version,
        state: result.state,
        reason: result.reason,
      }),
    );
  } finally {
    await base.db.$disconnect();
  }
}
void main().catch((error: unknown) => {
  console.error(
    error instanceof IntegrityError && /^[A-Z_]{1,80}$/.test(error.code)
      ? error.code
      : "RECOVERY_STOPPED",
  );
  process.exitCode = 1;
});
