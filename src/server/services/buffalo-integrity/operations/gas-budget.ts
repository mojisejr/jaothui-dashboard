import { IntegrityError } from "./hash";

// Keep the approved maximum cost. Only a create mint may trim the
// discretionary buffer, and only if a second bounded simulation succeeds.
export function gasLimit(
  estimate: bigint,
  price: bigint,
  cap: bigint,
  mint: boolean,
) {
  if (estimate <= 0n || price <= 0n || cap <= 0n)
    throw new IntegrityError("GAS_BUDGET_EXCEEDED");
  const preferred = (estimate * 125n) / 100n;
  const affordable = cap / price;
  if (preferred <= affordable) return preferred;
  if (!mint || affordable * 100n < estimate * 115n)
    throw new IntegrityError("GAS_BUDGET_EXCEEDED");
  return affordable;
}
