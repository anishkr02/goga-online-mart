"use client";
import { useEffect, useState, useSyncExternalStore } from "react";

const subscribe = () => () => {};
const client = () => true;
const server = () => false;

// Match the server on hydration, then initialize editable state once per storage key.
// Never expose the previous account's value during an account switch.
export function useBrowserState<T>(key: string, fallback: T, read: () => T) {
  const hydrated = useSyncExternalStore(subscribe, client, server);
  const active = hydrated ? key : null;
  const [loaded, setLoaded] = useState<string | null>(null);
  const [value, setValue] = useState<T>(fallback);
  if (loaded !== active) {
    setLoaded(active);
    try {
      setValue(active ? read() : fallback);
    } catch {
      setValue(fallback);
    }
  }
  return [value, setValue, hydrated] as const;
}

export function useClock() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
