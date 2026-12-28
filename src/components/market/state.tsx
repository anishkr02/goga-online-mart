"use client";
import { useBrowserState } from "@/lib/browser-state";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api, ApiError, message, read } from "@/lib/nijomart/client";
import type { ArtName } from "./art";
import type { Pin } from "./data";

/** Load something and reload it when `key` changes. An empty key loads nothing. */
export function useLoad<T>(key: string, fn: () => Promise<T>) {
  const [version, bump] = useState(0);
  const [result, set] = useState<{ key: string; value?: T; error?: string }>();
  const load = useRef(fn);
  useEffect(() => { load.current = fn; }, [fn]);
  const refresh = useCallback(() => bump((v) => v + 1), []);
  const tries = useRef(0);
  useEffect(() => {
    if (!key) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    load.current().then(
      (value) => {
        if (!live) return;
        tries.current = 0;
        set({ key, value });
      },
      (e) => {
        if (!live) return;
        set((old) => ({ key, error: message(e), value: old?.key === key ? old.value : undefined }));
        /* Too many requests in this minute: wait, then try again by itself. */
        if (e instanceof ApiError && e.status === 429 && tries.current < 5) {
          tries.current += 1;
          again = setTimeout(() => bump((v) => v + 1), 12_000);
        }
      },
    );
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [key, version]);
  const mine = key !== "" && result?.key === key ? result : undefined;
  return { value: mine?.value, error: mine?.error, loading: key !== "" && !mine, refresh };
}

/** Run one action at a time and keep its error for the screen. */
export function useAction() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  return { run, busy, error, setError };
}

export const store = {
  get<T>(area: "local" | "session", key: string): T | null {
    try {
      const raw = (area === "local" ? localStorage : sessionStorage).getItem(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  },
  set(area: "local" | "session", key: string, value: unknown) {
    try {
      const box = area === "local" ? localStorage : sessionStorage;
      if (value === null) box.removeItem(key);
      else box.setItem(key, JSON.stringify(value));
    } catch {
      /* Private browsing: the page still works, it just forgets on reload. */
    }
  },
};

/** Remember how a product looks, because the basket answer has no picture. */
export type Look = { image: string | null; art: ArtName; tint: string };
const LOOKS = "nm.market.looks";
export function keepLook(id: string, look: Look) {
  const all = store.get<Record<string, Look>>("local", LOOKS) ?? {};
  delete all[id];
  store.set("local", LOOKS, Object.fromEntries([...Object.entries(all).slice(-60), [id, look]]));
}
export function looks(): Record<string, Look> {
  return store.get<Record<string, Look>>("local", LOOKS) ?? {};
}

export type CartItem = { productId: string; qty: number };
export type Place = Pin & { id: string; label: string; addressText: string };
export type User = { userId: string };

const MAX_LINES = 50;
export const MAX_QTY = 99;
const CART = "nm.market.cart";
const PLACE = "nm.market.place";

type Market = {
  ready: boolean;
  user: User | null | undefined;
  userError?: string;
  refreshUser: () => void;
  signOut: () => Promise<void>;
  cart: CartItem[];
  count: number;
  qtyOf: (id: string) => number;
  setQty: (id: string, qty: number) => void;
  clearCart: () => void;
  place: Place | null;
  setPlace: (p: Place | null) => void;
};
const Context = createContext<Market | null>(null);
export function useMarket(): Market {
  const value = useContext(Context);
  if (!value) throw new Error("useMarket needs MarketProvider");
  return value;
}

async function whoAmI(): Promise<User | null> {
  try {
    const me = await read(api.GET("/auth/me"));
    return { userId: me.userId };
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}
const isItem = (i: unknown): i is CartItem => {
  const x = i as CartItem | null;
  return (
    typeof x?.productId === "string" && Number.isInteger(x.qty) && x.qty > 0 && x.qty <= MAX_QTY
  );
};

export function MarketProvider({ children }: { children: ReactNode }) {
  const me = useLoad("me", whoAmI);
  const [cart, setCart, ready] = useBrowserState<CartItem[]>(CART, [], () => {
    const saved = store.get<unknown[]>("local", CART);
    return Array.isArray(saved) ? saved.filter(isItem).slice(0, MAX_LINES) : [];
  });
  const [place, keepPlace] = useBrowserState<Place | null>(PLACE, null, () =>
    store.get<Place>("session", PLACE),
  );
  useEffect(() => {
    if (ready) store.set("local", CART, cart);
  }, [ready, cart]);

  const setPlace = useCallback((p: Place | null) => {
    keepPlace(p);
    store.set("session", PLACE, p);
  }, [keepPlace]);

  /* After sign-in, start with the customer's default address. */
  const userId = me.value?.userId;
  useEffect(() => {
    if (!userId || !ready || place) return;
    let live = true;
    read(api.GET("/customer/addresses"))
      .then((rows) => {
        const a = rows.find((r) => r.isDefault) ?? rows[0];
        if (live && a)
          setPlace({ id: a.id, label: a.label, addressText: a.addressText, lat: Number(a.lat), lng: Number(a.lng) });
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [userId, ready, place, setPlace]);

  const setQty = useCallback((id: string, qty: number) => {
    setCart((items) => {
      const next = Math.min(MAX_QTY, Math.max(0, qty));
      const at = items.findIndex((i) => i.productId === id);
      if (at < 0) return next && items.length < MAX_LINES ? [...items, { productId: id, qty: next }] : items;
      return next
        ? items.map((i, n) => (n === at ? { ...i, qty: next } : i))
        : items.filter((_, n) => n !== at);
    });
  }, [setCart]);
  const clearCart = useCallback(() => setCart([]), [setCart]);
  const refreshUser = me.refresh;
  const signOut = useCallback(async () => {
    try {
      await read(api.POST("/auth/logout"));
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) throw e;
    }
    setPlace(null);
    setCart([]);
    refreshUser();
  }, [refreshUser, setPlace, setCart]);

  const value = useMemo<Market>(
    () => ({
      ready,
      user: me.value,
      userError: me.error,
      refreshUser,
      signOut,
      cart,
      count: cart.reduce((n, i) => n + i.qty, 0),
      qtyOf: (id) => cart.find((i) => i.productId === id)?.qty ?? 0,
      setQty,
      clearCart,
      place,
      setPlace,
    }),
    [ready, me.value, me.error, refreshUser, signOut, cart, setQty, clearCart, place, setPlace],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

/** Only ever go to a page on this website after sign-in. */
export function safeNext(value: string | null, fallback = "/"): string {
  return value && /^\/(?![/\\])[^\\]*$/.test(value) ? value : fallback;
}
