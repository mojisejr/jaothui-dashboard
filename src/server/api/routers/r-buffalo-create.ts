import { z } from "zod";
import { createTRPCRouter, protectProcedure } from "~/server/api/trpc";
import {
  getCreateRuntime,
  type CreateRuntime,
} from "~/server/services/buffalo-integrity/create/runtime";
import { draftInputSchema } from "~/server/services/buffalo-integrity/create/contract";
import { diagnosticTRPCError } from "~/server/diagnostics/transport";
export const sharedAccount = () => `shared:${process.env.username!}`;
async function safe<T>(callback: () => Promise<T>) {
  try {
    return await callback();
  } catch (error) {
    throw diagnosticTRPCError(error);
  }
}
const id = z.object({ id: z.string().uuid() }).strict();
const version = id.extend({ version: z.number().int().nonnegative() }).strict();
export function createBuffaloCreateRouter(
  runtimeFactory: () => CreateRuntime = getCreateRuntime,
) {
  return createTRPCRouter({
    list: protectProcedure.query(() =>
      safe(async () => {
        const runtime = runtimeFactory();
        return runtime.workflow.inventory(sharedAccount());
      }),
    ),
    view: protectProcedure.input(id).query(({ input }) =>
      safe(() => {
        const runtime = runtimeFactory();
        return runtime.workflow.view(input.id, sharedAccount(), runtime.engine);
      }),
    ),
    create: protectProcedure
      .input(
        z.object({ key: z.string().uuid(), input: draftInputSchema }).strict(),
      )
      .mutation(({ input }) =>
        safe(async () => {
          const runtime = runtimeFactory();
          runtime.assertCanStart?.();
          const op = await runtime.workflow.create(
            sharedAccount(),
            input.key,
            input.input,
          );
          return runtime.workflow.view(op.id, sharedAccount(), runtime.engine);
        }),
      ),
    revise: protectProcedure
      .input(
        version
          .extend({
            input: draftInputSchema,
            keepImage: z.boolean().optional(),
          })
          .strict(),
      )
      .mutation(({ input }) =>
        safe(async () => {
          const runtime = runtimeFactory();
          runtime.assertCanStart?.();
          const op = await runtime.workflow.revise(
            input.id,
            sharedAccount(),
            input.version,
            input.input,
            input.keepImage,
          );
          return runtime.workflow.view(op.id, sharedAccount(), runtime.engine);
        }),
      ),
    prepare: protectProcedure.input(version).mutation(({ input }) =>
      safe(async () => {
        const runtime = runtimeFactory();
        await runtime.engine.prepareOnly(
          input.id,
          sharedAccount(),
          input.version,
        );
        return runtime.workflow.view(input.id, sharedAccount(), runtime.engine);
      }),
    ),
    advance: protectProcedure
      .input(
        version
          .extend({
            action: z.enum(["mint", "metadata", "resume", "recoverMint"]),
            mode: z.enum(["autoPublication", "autoReconcile"]).optional(),
          })
          .strict(),
      )
      .mutation(({ input }) =>
        safe(async () => {
          const runtime = runtimeFactory();
          if (input.action === "recoverMint") {
            if (input.mode) throw new Error("INVALID_OPERATION_STAGE");
            runtime.assertCanStart?.();
            await runtime.engine.recoverSignedMint(
              input.id,
              sharedAccount(),
              input.version,
              (op) => runtime.workflow.authorizeMintRecovery(op),
            );
          } else
            await runtime.engine.advanceOnly(
              input.id,
              sharedAccount(),
              input.action,
              input.version,
              (op) => runtime.workflow.recoveryDecision(op, input.mode),
            );
          return runtime.workflow.view(
            input.id,
            sharedAccount(),
            runtime.engine,
          );
        }),
      ),
  });
}
export const buffaloCreateRouter = createBuffaloCreateRouter();
