"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, message } from "@/lib/nijomart/client";

/** Like useLoad, but a failed refresh keeps the last loaded data. An ended session drops it. */
export function useLiveLoad<T>(fn: () => Promise<T>, signedOut: () => void) {
  const [version, reload] = useState(0);
  const [result, set] = useState<{ value?: T; error?: string }>({});
  const load = useRef({ fn, signedOut });
  useEffect(() => {
    load.current = { fn, signedOut };
  }, [fn, signedOut]);
  const refresh = useCallback(() => reload((v) => v + 1), []);
  useEffect(() => {
    let live = true;
    load.current.fn().then(
      (value) => {
        if (live) set({ value });
      },
      (e) => {
        if (!live) return;
        const ended = e instanceof ApiError && (e.status === 401 || e.status === 403);
        set((last) => ({ value: ended ? undefined : last.value, error: message(e) }));
        if (e instanceof ApiError && e.status === 401) load.current.signedOut();
      },
    );
    return () => {
      live = false;
    };
  }, [version]);
  return { ...result, refresh };
}
