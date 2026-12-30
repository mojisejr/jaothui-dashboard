/** @jest-environment node */
import { gasLimit } from "../gas-budget";
const cap = 50000000000000000n;
test("keeps full headroom at 30 gwei and fits the quoted mint at 36 gwei", () => {
  expect(gasLimit(1168306n, 30000000000n, cap, true)).toBe(1460382n);
  const bounded = gasLimit(1168306n, 36000000000n, cap, true);
  expect(bounded).toBe(1388888n);
  expect(bounded * 36000000000n).toBeLessThanOrEqual(cap);
  expect(bounded * 100n).toBeGreaterThanOrEqual(1168306n * 115n);
});
test("only mint can use a reduced margin and never below 15 percent", () => {
  expect(gasLimit(100n, 1n, 115n, true)).toBe(115n);
  expect(() => gasLimit(100n, 1n, 114n, true)).toThrow("GAS_BUDGET_EXCEEDED");
  expect(() => gasLimit(1168306n, 36000000000n, cap, false)).toThrow(
    "GAS_BUDGET_EXCEEDED",
  );
  expect(() => gasLimit(1168306n, 40000000000n, cap, true)).toThrow(
    "GAS_BUDGET_EXCEEDED",
  );
  expect(() => gasLimit(0n, 1n, cap, true)).toThrow();
  expect(() => gasLimit(100n, 0n, cap, true)).toThrow();
});
