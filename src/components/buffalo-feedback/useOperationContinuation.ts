import { useEffect, useReducer, useRef } from "react";

/** Polling may replace the DTO at any time. Only durable progress or a pause
 * should reset the continuation clock, never a fresh copy of the same DTO. */
export function useOperationContinuation({
  id,
  state,
  version,
  enabled,
  delay,
  resume,
}: {
  id?: string;
  state?: string;
  version?: number;
  enabled: boolean;
  delay: number;
  resume: () => Promise<void>;
}) {
  const latest = useRef(resume);
  const [settled, rearm] = useReducer((value: number) => value + 1, 0);
  const last = useRef<string>();
  latest.current = resume;
  useEffect(() => {
    if (!id || !enabled) return;
    const key = [id, state, version].join("/");
    // Only expedite newly confirmed work. A busy lease or unchanged response
    // must use the regular cadence, even if React batches both busy renders.
    const expedite =
      state &&
      ["CHAIN_STEPS", "PROJECTING", "VERIFYING"].includes(state) &&
      last.current !== key;
    const timer = setTimeout(
      () => {
        last.current = key;
        void latest.current().finally(rearm);
      },
      expedite ? 250 : delay,
    );
    return () => clearTimeout(timer);
  }, [id, state, version, enabled, delay, settled]);
}
