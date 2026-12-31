# Buffalo RPC recovery

Applies to create, edit and DNA. The original registration gates remain separate.
Enable the following independently on the Dashboard deployment.

- Install 20261231073100_buffalo_rpc_budget from jaothui-front before setting BUFFALO_RPC_SHARED_BUDGET=1. The SQL under database/ mirrors that migration. Never apply it twice. The private schema is not exposed to public roles. Budget is per database for one KUB provider, shared across instances. Database failure stops dispatch.
- BUFFALO_RPC_OPTIMIZED=1 enables allowlisted read batches. BUFFALO_RPC_METRICS=1 logs method counts, HTTP outcome and network time without request bodies. Verify the RPC actually supports arrays. The budget is an internal starting limit, not a provider entitlement. Monitor HTTP 429 and RPC errors separately. Check for exhausted windows and signed operations before changing flags.
- NEXT_PUBLIC_BUFFALO_SIN1=1 at build time selects the same authenticated tRPC handler in Singapore for buffaloCreate and buffaloEdit. Keep /api/trpc for existing clients. Never retry a failed mutation on another route.
- No new scheduler. The foreground tab drives continuation. Reopen the original operation to resume. The operation lease, transaction hash, single-use broadcast marker and cooldown persist across deployments. An older release cannot interpret new dispatch evidence. Drain writes before rolling back. Leave the additive tables and all event history in place. Do not point old writers at an unresolved signed operation.

## Operator procedure

1. Retrieve the operation through the authorized account. Verify the network, ID, version, step, hash, target token, original request and wallet before proceeding. Check the latest step and receipts. Use the existing progress card for normal confirmations or publication. Do not start another operation.
2. Never infer absence from timeout, 429, a stale provider, a reorg, changed nonce or incomplete receipt. If a transaction was once confirmed but disappears, stop and investigate canonical history. If wallet, intent, prerequisites or database disagree, preserve the reservation and escalate.
3. An operator on a trusted non-Vercel host can use scripts/buffalo-recover-step.ts only with the approved runtime configuration. Supply BUFFALO_RECOVERY_ENABLED=1, BUFFALO_RECOVERY_OPERATOR and BUFFALO_RECOVERY_TOKEN_SHA256 from restricted configuration. Supply the corresponding high-entropy token on stdin via a protected pipe. Never log token, credentials, RPC URL, signed bytes or live payload. The tool is off by default and unavailable from the web.
4. Use observe OWNER OPERATION VERSION STEP HASH. This may persist observations and advance a confirmed state. Re-read version after each operation. Respect cooldown. Pending or confirmed receipts do not authorize replay. Four actual, spaced negative observations for the same signed step are required. This excludes provider errors.
5. Only after review, use confirm with the current exact arguments. It checks journal, signature, planned effects, chain, permissions, nonce, balance and the wallet fence before consuming one permit. It may transmit only the original signed bytes. Never replace the nonce, sign a new transaction or clear a lock manually. If another failure occurs after the marker, retain evidence for investigation.
6. Check receipt, effect proof, projection and file readback for the same operation. Mint confirmation still awaits a separate registration action. Disable the local operator capability after use.

## Rollout

Check authenticated reads on both routes, an unauthorized read, mixed-route rejection, region in invocation logs and quota activity. Start with one required real registration and monitor the first day and week. Separate time waiting on user action, queue, RPC and file verification. Track p50, p95, max, count over 60 seconds and unresolved work. No production test mint.
