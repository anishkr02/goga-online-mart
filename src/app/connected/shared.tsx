"use client";
import { GuidedInput, mobileHint } from "@/components/forms/GuidedInput";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { MasterJaapiGamusaCrest, AuthenticGamusaBanner } from "@/components/brand/AssameseMotifs";
import { api, read, ApiError, message } from "@/lib/nijomart/client";

export function useLoad<T>(key: string, fn: () => Promise<T>) {
  const [version, reload] = useState(0);
  const [result, set] = useState<{ key: string; value?: T; error?: string }>();
  const load = useRef(fn);
  useEffect(() => { load.current = fn; }, [fn]);
  const refresh = useCallback(() => reload((v) => v + 1), []);
  useEffect(() => {
    let live = true;
    load.current().then(
      (value) => {
        if (live) set({ key, value });
      },
      (e) => {
        if (live) set({ key, error: message(e) });
      },
    );
    return () => {
      live = false;
    };
  }, [key, version]);
  return {
    value: result?.key === key ? result.value : undefined,
    error: result?.key === key ? result.error : undefined,
    refresh,
  };
}
export function useAction() {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function run(fn: () => Promise<void>) {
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
  }
  return { run, busy, error };
}
export function Notice({ text }: { text?: string }) {
  return text ? (
    <p className="notice" role="alert">
      {text}
    </p>
  ) : null;
}
export function field(data: FormData, key: string) {
  return String(data.get(key) ?? "").trim();
}
export function form(e: React.FormEvent<HTMLFormElement>) {
  e.preventDefault();
  return new FormData(e.currentTarget);
}
export function Pager({
  offset,
  total,
  step,
  onChange,
}: {
  offset: number;
  total: number;
  step: number;
  onChange: (n: number) => void;
}) {
  return total > step ? (
    <div className="line">
      <button className="quiet" disabled={!offset} onClick={() => onChange(offset - step)}>
        Previous
      </button>
      <span>
        {offset + 1}–{Math.min(offset + step, total)} of {total}
      </span>
      <button
        className="quiet"
        disabled={offset + step >= total}
        onClick={() => onChange(offset + step)}
      >
        Next
      </button>
    </div>
  ) : null;
}
async function identity() {
  try {
    return await read(api.GET("/auth/me"));
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}
const Device = createContext<{ user?: Awaited<ReturnType<typeof identity>>; refresh: () => void }>({
  refresh: () => {},
});
export const useDevice = () => useContext(Device);
export function Connected({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const me = useLoad("me", identity);
  const task = useAction();
  const admin = path === "/connected/admin";
  const driver = path === "/connected/driver";
  const seller = path === "/connected/seller";
  useEffect(() => {
    window.addEventListener("focus", me.refresh);
    return () => window.removeEventListener("focus", me.refresh);
  }, [me.refresh]);
  if (driver || seller || admin) {
    return (
      <Device.Provider value={{ user: me.value, refresh: me.refresh }}>
        <Notice text={me.error || task.error} />
        {children}
      </Device.Provider>
    );
  }
  return (
    <Device.Provider value={{ user: me.value, refresh: me.refresh }}>
      <div className="nm">
        <AuthenticGamusaBanner className="w-full h-3" />
        <header>
          <Link className="logo" href="/connected">
            <MasterJaapiGamusaCrest className="h-12 w-12" />
            NijoMart
          </Link>
          <nav>
            {[
              ["/connected", "Market"],
              ["/connected/account", "Account"],
              ["/connected/seller", "Seller"],
              ["/connected/driver", "Driver"],
              ["/connected/admin", "Admin"],
            ].map(([href, title]) => (
              <Link aria-current={path === href ? "page" : undefined} key={href} href={href}>
                {title}
              </Link>
            ))}
          </nav>
          {!admin && me.value ? (
            <button
              className="quiet"
              disabled={task.busy}
              onClick={() =>
                task.run(async () => {
                  try {
                    await read(api.POST("/auth/logout"));
                  } catch (e) {
                    if (!(e instanceof ApiError && e.status === 401)) throw e;
                  }
                  sessionStorage.removeItem("nm.checkout." + me.value?.userId);
                  sessionStorage.removeItem("nm.cart");
                  sessionStorage.removeItem("nm.pin");
                  me.refresh();
                  window.location.reload();
                })
              }
            >
              Sign out · {me.value.userId.slice(0, 6)}
            </button>
          ) : (
            <small>Local development</small>
          )}
        </header>
        <main>
          <Notice text={me.error || task.error} />
          {children}
        </main>
      </div>
    </Device.Provider>
  );
}
export function Login({purpose="signup",audience}:{purpose?:"signup"|"driver_register";audience?:"seller"}={}) {
  const { refresh } = useDevice();
  const [digits, setDigits] = useState(6);
  const [phone, setPhone] = useState("");
  const task = useAction();
  return (
    <form
      className="panel stack"
      onSubmit={(e) => {
        const data = form(e);
        task.run(async () => {
          if (!phone) {
            const value = field(data, "phone");
            const challenge = await read(
              api.POST("/auth/otp/request", { body: { phone: value, purpose } }),
            );
            setDigits(challenge.codeDigits ?? 6);
            setPhone(value);
            return;
          }
          let deviceId = localStorage.getItem("nm.device");
          if (!deviceId) {
            deviceId = crypto.randomUUID();
            localStorage.setItem("nm.device", deviceId);
          }
          await read(
            api.POST("/auth/otp/verify", {
              body: { phone, code: field(data, "code"), deviceId, purpose, audience },
            }),
          );
          refresh();
        });
      }}
    >
      <h2>{phone ? "Verify your phone" : "Sign in by phone"}</h2>
      {phone ? (
        <>
          <p>Use the mock code for {phone} from your backend terminal.</p>
          <label>
            Verification code
            <GuidedInput
              key="code"
              name="code"
              digits={digits}
              required
              autoComplete="one-time-code"
              hint={`Enter the ${digits}-digit phone code, including any leading zero.`}
            />
          </label>
          <button type="button" className="quiet" onClick={() => setPhone("")}>
            Change number
          </button>
        </>
      ) : (
        <label>
          Mobile number
          <GuidedInput
            key="phone"
            name="phone"
            mobile
            required
            hint={mobileHint}
            placeholder="9876543210"
          />
        </label>
      )}
      <Notice text={task.error} />
      <button disabled={task.busy}>{phone ? "Verify code" : "Request OTP"}</button>
    </form>
  );
}
