import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { enabled, getFeed, ownerLogout } from "~/work-center/client";
import type { Feed } from "~/work-center/types";

type Snapshot = {
  feed?: Feed;
  stale: boolean;
  reload: (clear?: boolean) => Promise<void>;
};
const WorkContext = createContext<Snapshot | null>(null);
export const useWork = () => useContext(WorkContext);
export function WorkProvider({
  token,
  children,
}: {
  token: string | null;
  children: ReactNode;
}) {
  const [state, setState] = useState<{
    session: string | null;
    feed?: Feed;
    stale: boolean;
  }>({ session: null, stale: false });
  const seq = useRef(0);
  const invalidate = useCallback(() => {
    seq.current += 1;
  }, []);
  const reload = useCallback(
    async (clear = false) => {
      if (!enabled || !token) return;
      const id = ++seq.current;
      if (clear) setState({ session: token, stale: false });
      try {
        const feed = await getFeed();
        if (id === seq.current)
          setState({ session: token, feed, stale: false });
      } catch {
        if (id === seq.current) setState({ session: token, stale: true });
      }
    },
    [token],
  );
  useEffect(() => {
    if (!enabled || !token) return;
    void reload();
    const refresh = () => {
      if (!document.hidden) void reload();
    };
    const expire = () => {
      invalidate();
      setState({ session: token, stale: true });
    };
    const changed = (e: StorageEvent) => {
      if (
        e.key === null ||
        e.key === "jaothui-jwt" ||
        e.key === "jt-owner-exit"
      ) {
        expire();
        ownerLogout();
        if (localStorage.getItem("jaothui-jwt") === token) void reload();
      }
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener("online", refresh);
    window.addEventListener("offline", expire);
    window.addEventListener("storage", changed);
    window.addEventListener("pagehide", expire);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      invalidate();
      window.clearInterval(timer);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", expire);
      window.removeEventListener("storage", changed);
      window.removeEventListener("pagehide", expire);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, reload, invalidate]);
  const snapshot = state.session === token ? state : { stale: false };
  return (
    <WorkContext.Provider
      value={enabled && token ? { ...snapshot, reload } : null}
    >
      {children}
    </WorkContext.Provider>
  );
}
