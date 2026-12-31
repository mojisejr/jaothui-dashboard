import { act, renderHook } from "@testing-library/react";
import { observationDelay } from "../durableProgress";
import { useOperationContinuation } from "../useOperationContinuation";

afterEach(() => {
  jest.useRealTimers();
});

test("only the first waiting operator renews more frequently", () => {
  const delay = (queueAhead?: number) =>
    observationDelay(
      { state: "READY", reason: "WALLET_QUEUE_BUSY", queueAhead } as Parameters<
        typeof observationDelay
      >[0],
      1500,
    );
  expect([delay(), delay(0), delay(1), delay(2), delay(8)]).toEqual([
    1500, 750, 750, 3400, 6000,
  ]);
});
test.each([
  [3420, 1650],
  [8000, 8000],
])(
  "post-queue observation at cadence %i respects server pauses",
  async (delay, first) => {
    jest.useFakeTimers();
    const resume = jest.fn(async () => undefined);
    const page = renderHook(
      ({ state, delay }) =>
        useOperationContinuation({
          queued: state === "READY",
          state,
          delay,
          id: "op",
          version: 1,
          enabled: true,
          resume,
        }),
      { initialProps: { state: "READY", delay: 750 } },
    );
    const tick = async (ms: number) =>
      act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
      });
    await tick(750);
    expect(resume).toHaveBeenCalledTimes(1);
    page.rerender({ state: "CHAIN_PENDING", delay });
    await tick(first - 1);
    expect(resume).toHaveBeenCalledTimes(1);
    await tick(1);
    expect(resume).toHaveBeenCalledTimes(2);
    await tick(delay - 1);
    expect(resume).toHaveBeenCalledTimes(2);
    page.unmount();
  },
);
