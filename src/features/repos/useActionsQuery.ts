import { useCallback, useEffect, useRef, useState } from "react";
import { notify } from "@/lib/toast";

/** A single in-flight query, stale-response protection and optional background refresh. */
export function useActionsQuery<T>(
  load: () => Promise<T>,
  {
    pollInterval = 0,
    paused = false,
  }: { pollInterval?: number; paused?: boolean } = {},
) {
  const [state, setState] = useState<{
    request: typeof load;
    data: T | null;
    error: string | null;
    refreshing: boolean;
  }>({ request: load, data: null, error: null, refreshing: true });
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const refreshRef = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let pending = false;
    let refreshQueued = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setState({ request: load, data: null, error: null, refreshing: true });

    function schedule() {
      if (disposed || !pollInterval) return;
      // Retry less often during network failures or API throttling.
      timer = setTimeout(
        () => {
          if (!document.hidden && !pausedRef.current) void run();
          else schedule();
        },
        Math.min(pollInterval * 2 ** Math.min(failures, 3), 120000),
      );
    }

    async function run(manual = false) {
      if (disposed) return;
      if (pending) {
        refreshQueued ||= manual;
        return;
      }
      clearTimeout(timer);
      pending = true;
      setState((current) => ({ ...current, refreshing: true }));
      try {
        const data = await load();
        failures = 0;
        if (!disposed)
          setState({ request: load, data, error: null, refreshing: false });
      } catch (reason) {
        failures++;
        if (!disposed)
          setState((current) => ({
            ...current,
            error: notify.fromError(reason),
            refreshing: false,
          }));
      } finally {
        pending = false;
        if (!disposed && refreshQueued) {
          refreshQueued = false;
          void run(true);
        } else schedule();
      }
    }

    const refresh = () => {
      void run(true);
    };
    const resume = () => {
      if (!document.hidden && !pausedRef.current && pollInterval) void run();
    };
    refreshRef.current = refresh;
    document.addEventListener("visibilitychange", resume);
    void run();
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [load, pollInterval]);

  const reload = useCallback(() => refreshRef.current(), []);
  // Do not expose the previous workflow/run while the new effect is starting.
  const current =
    state.request === load
      ? state
      : { data: null, error: null, refreshing: true };
  return {
    ...current,
    loading: current.data === null && current.refreshing,
    reload,
  };
}
