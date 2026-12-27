"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import { DuskSky, Shopfront } from "@/components/market/art";
import { ACTIVE_SEASON, SEASONS } from "@/components/market/season";
import { safeNext, useAction, useMarket } from "@/components/market/state";
import { Notice } from "@/components/market/ui";
import { api, ApiError, read } from "@/lib/nijomart/client";

const digits = (v: string, max: number) => v.replace(/\D/g, "").slice(0, max);
/** Accepts pasted numbers such as +91 98765 43210. */
const mobile = (v: string) => {
  const d = v.replace(/\D/g, "");
  return (d.length > 10 && d.startsWith("91") ? d.slice(2) : d).slice(0, 10);
};
/** Experiment phase: the 4-digit PIN is the only secret. Must match CUSTOMER_PIN_ONLY on the backend. */
const PIN_ONLY = process.env.NEXT_PUBLIC_CUSTOMER_PIN_ONLY === "true";
const isMobile = (v: string) => /^[6-9]\d{9}$/.test(v);

/** A random name for this browser. It is not a secret and proves nothing. */
function deviceId(): string {
  try {
    const old = localStorage.getItem("nm.device");
    if (old) return old;
    const made = crypto.randomUUID();
    localStorage.setItem("nm.device", made);
    return made;
  } catch {
    return crypto.randomUUID();
  }
}

type Step = "number" | "again" | "login" | "activate" | "recover" | "reset";
function JoinForm() {
  const params = useSearchParams();
  const router = useRouter();
  const { refreshUser, user } = useMarket();
  const next = safeNext(params.get("next"));
  const initialMode = params.get("mode");
  const [step, setStep] = useState<Step>(
    initialMode === "login" ? "login" : initialMode === "activate" ? "activate" : initialMode === "recover" ? "recover" : "number",
  );
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [again, setAgain] = useState("");
  const [password, setPassword] = useState("");
  const [pin, setPin] = useState("");
  const [code, setCode] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [recoveryCode, setRecoveryCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [info, setInfo] = useState("");
  const [show, setShow] = useState(false);
  const task = useAction();
  const same = again.length === 10 && again === phone;

  function go(to: Step) {
    task.setError("");
    setInfo("");
    setAgain("");
    setPassword("");
    setPin("");
    setCode("");
    setRecoveryCode(null);
    setStep(to);
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void task.run(async () => {
      if (step === "activate") {
        const rawCode = code.trim();
        if (rawCode.length < 16 || rawCode.length > 40)
          throw Error("Enter the 16–40 character activation code from the NijoMart team.");
        if (password.length < 8 || password.length > 128)
          throw Error("Your password needs 8–128 characters.");
        if (pin.length !== 4) throw Error("Your PIN needs 4 digits.");
        await read(
          api.POST("/auth/customer/activate", {
            body: { code: rawCode, password, pin, deviceId: deviceId() },
          }),
        );
        refreshUser();
        router.replace(next);
        return;
      }
      if (step === "recover") {
        if (!isMobile(phone)) throw Error("Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.");
        const res = await read(api.POST("/auth/recovery/request", { body: { phone, scope: "customer" } }));
        setRecoveryCode(res);
        return;
      }
      if (step === "reset") {
        if (resetToken.trim().length < 16) throw Error("Paste the reset token sent by the NijoMart team.");
        if (!(PIN_ONLY && /^\d{4}$/.test(password)) && (password.length < 8 || password.length > 128))
          throw Error(PIN_ONLY ? "Your new PIN needs 4 digits." : "Your new password needs 8–128 characters.");
        await read(
          api.POST("/auth/recovery/reset", {
            body: { resetToken: resetToken.trim(), newPassword: password },
          }),
        );
        setInfo(PIN_ONLY ? "PIN updated. You can now log in." : "Password updated. You can now log in with your new password.");
        setStep("login");
        setPassword("");
        setResetToken("");
        return;
      }
      if (!isMobile(phone)) throw Error("Enter a 10-digit mobile number that starts with 6, 7, 8 or 9.");
      if (step === "number") {
        if (!name.trim()) throw Error("Please enter your name.");
        setStep("again");
        return;
      }
      if (step === "login" && PIN_ONLY) {
        if (pin.length !== 4) throw Error("Your PIN needs 4 digits.");
        let firstTime = false;
        try { firstTime = !localStorage.getItem("nm.device"); } catch {}
        try {
          await read(api.POST("/auth/customer/pin/login", { body: { phone, pin, deviceId: deviceId() } }));
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) throw Error("That number or PIN is not right.");
          throw err;
        }
        refreshUser();
        router.replace(firstTime ? "/verify?device=new&next=" + encodeURIComponent(next) : next);
        return;
      }
      if (step === "login") {
        try {
          await read(api.POST("/auth/customer/login", { body: { phone, password, deviceId: deviceId() } }));
        } catch (err) {
          if (err instanceof ApiError && err.status === 401) throw Error("That number or password is not right.");
          throw err;
        }
        refreshUser();
        router.replace(next);
        return;
      }
      if (!same) throw Error("The two numbers are different.");
      if (PIN_ONLY) {
        if (pin.length !== 4) throw Error("Your PIN needs 4 digits.");
        try {
          await read(
            api.POST("/auth/customer/pin/register", {
              body: { phone, confirmPhone: again, fullName: name.trim(), pin, deviceId: deviceId() },
            }),
          );
        } catch (err) {
          if (err instanceof ApiError && err.status === 409)
            throw Error("This number cannot be registered. If you already have an account, please log in.");
          throw err;
        }
        refreshUser();
        router.replace("/verify?next=" + encodeURIComponent(next));
        return;
      }
      if (password.length < 8 || password.length > 128)
        throw Error("Your password needs 8–128 characters.");
      if (
        !/\p{Lu}/u.test(password) ||
        !/\p{Ll}/u.test(password) ||
        !/\p{N}/u.test(password) ||
        !/[^\p{L}\p{N}\s\p{C}]/u.test(password)
      )
        throw Error("Use an uppercase letter, a lowercase letter, a number and a special character.");
      if (password.replace(/\D/g, "").includes(phone))
        throw Error("Do not put your phone number in your password.");
      if (/^(.)\1+$/.test(password))
        throw Error("Do not repeat the same character for your password.");
      if (pin.length !== 4) throw Error("Your PIN needs 4 digits.");
      try {
        await read(
          api.POST("/auth/customer/register", {
            body: { phone, confirmPhone: again, fullName: name.trim(), password, pin, deviceId: deviceId() },
          }),
        );
      } catch (err) {
        if (err instanceof ApiError && err.status === 409)
          throw Error("This number cannot be registered. If you already have an account, please log in.");
        throw err;
      }
      refreshUser();
      router.replace("/verify?next=" + encodeURIComponent(next));
    });
  }

  if (user && !task.busy)
    return (
      <div className="nj-stack">
        <h1>You are logged in</h1>
        <Link className="nj-btn" href={next}>Continue</Link>
      </div>
    );

  const pinBox = (
    <label className="nj-field">
      {step === "login" ? "Your 4-digit PIN" : "Pick a 4-digit PIN"}
      <input type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(digits(e.target.value, 4))} />
      {step !== "login" && <small>Not easy ones like 1234 or 1111.</small>}
    </label>
  );
  const passwordBox = (
    <label className="nj-field">
      {step === "login" ? "Password" : "Make a password"}
      <input
        type={show ? "text" : "password"}
        required
        maxLength={128}
        autoComplete={step === "login" ? "current-password" : "new-password"}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      {step === "again" && (
        <small>
          8–128 characters with an uppercase letter, a lowercase letter, a number and a special character. Do not use your phone number or a common password.
        </small>
      )}
    </label>
  );
  const showBox = (
    <button type="button" className="nj-btn-text" style={{ alignSelf: "flex-start" }} aria-pressed={show} onClick={() => setShow(!show)}>
      {show ? "Hide password" : "Show password"}
    </button>
  );
  return (
    <form className="nj-stack" onSubmit={submit} noValidate>
      {step === "number" && (
        <>
          <div>
            <h1>Come on in</h1>
            <p style={{ marginTop: 6 }}>Join in two small steps. No OTP.</p>
          </div>
          <label className="nj-field">
            Mobile number
            <input type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="10-digit number" value={phone} onChange={(e) => setPhone(mobile(e.target.value))} />
          </label>
          <label className="nj-field">
            Your name
            <input autoComplete="name" maxLength={120} placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <Notice text={task.error} />
          <button className="nj-btn">Continue</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("login")}>I already have an account</button>
        </>
      )}
      {step === "again" && (
        <>
          <h1>Type your number again</h1>
          <label className="nj-field">
            Same mobile number
            <input type="tel" inputMode="numeric" autoComplete="off" autoFocus placeholder="10-digit number" value={again} onChange={(e) => setAgain(mobile(e.target.value))} />
          </label>
          {again.length === 10 && !same && <Notice text="This does not match your first number." />}
          {same && (
            <>
              <p className="nj-good" role="status">Numbers match.</p>
              {PIN_ONLY ? pinBox : (
                <>
              {passwordBox}
              {showBox}
              <label className="nj-field">
                Pick a 4-digit PIN
                <input type={show ? "text" : "password"} inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(digits(e.target.value, 4))} />
                <small>Not easy ones like 1234 or 1111.</small>
              </label>
                </>
              )}
            </>
          )}
          <Notice text={task.error} />
          {same && <button className="nj-btn" disabled={task.busy}>{task.busy ? "Opening your account…" : "Create my account"}</button>}
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("number")}>Change my first number</button>
        </>
      )}
      {step === "login" && (
        <>
          <h1>Welcome back</h1>
          {info && <p className="nj-good" role="status">{info}</p>}
          <label className="nj-field">
            Mobile number
            <input type="tel" inputMode="numeric" autoComplete="username" placeholder="10-digit number" value={phone} onChange={(e) => setPhone(mobile(e.target.value))} />
          </label>
          {PIN_ONLY ? pinBox : passwordBox}
          {!PIN_ONLY && showBox}
          <Notice text={task.error} />
          <button className="nj-btn" disabled={task.busy}>{task.busy ? "Logging in…" : "Log in"}</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("recover")}>{PIN_ONLY ? "Forgot PIN?" : "Forgot password?"}</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("activate")}>Have an activation code?</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("number")}>I am new here</button>
        </>
      )}
      {step === "activate" && (
        <>
          <div>
            <h1>Activate your account</h1>
            <p style={{ marginTop: 6 }}>Use the one-time code issued by the NijoMart team.</p>
          </div>
          <label className="nj-field">
            Activation code
            <input required minLength={16} maxLength={40} autoComplete="off" placeholder="Paste activation code" value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          {passwordBox}
          {showBox}
          <label className="nj-field">
            Pick a 4-digit PIN
            <input type={show ? "text" : "password"} inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(digits(e.target.value, 4))} />
          </label>
          <Notice text={task.error} />
          <button className="nj-btn" disabled={task.busy}>{task.busy ? "Activating…" : "Activate & log in"}</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("login")}>Back to log in</button>
        </>
      )}
      {step === "recover" && (
        <>
          <div>
            <h1>{PIN_ONLY ? "Reset your PIN" : "Reset your password"}</h1>
            <p style={{ marginTop: 6 }}>Get a WhatsApp code and our team will send you a reset token.</p>
          </div>
          {recoveryCode ? (
            <div className="nj-bubble" role="status">
              Send this code on WhatsApp from {phone}
              <strong>{recoveryCode.code}</strong>
            </div>
          ) : (
            <label className="nj-field">
              Mobile number
              <input type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="10-digit number" value={phone} onChange={(e) => setPhone(mobile(e.target.value))} />
            </label>
          )}
          <Notice text={task.error} />
          {!recoveryCode && <button className="nj-btn" disabled={task.busy}>{task.busy ? "Requesting…" : "Get WhatsApp code"}</button>}
          <button type="button" className="nj-btn nj-btn-line" onClick={() => go("reset")}>I already have a reset token</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("login")}>Back to log in</button>
        </>
      )}
      {step === "reset" && (
        <>
          <div>
            <h1>{PIN_ONLY ? "Set a new PIN" : "Set a new password"}</h1>
            <p style={{ marginTop: 6 }}>Paste the reset token our team sent you.</p>
          </div>
          <label className="nj-field">
            Reset token
            <input required autoComplete="off" placeholder="Paste reset token" value={resetToken} onChange={(e) => setResetToken(e.target.value)} />
          </label>
          <label className="nj-field">
            {PIN_ONLY ? "New 4-digit PIN" : "New password"}
            <input type={show ? "text" : "password"} required minLength={PIN_ONLY ? 4 : 8} maxLength={128} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            {!PIN_ONLY && <small>8–128 characters with uppercase, lowercase, number and special character.</small>}
          </label>
          {showBox}
          <Notice text={task.error} />
          <button className="nj-btn" disabled={task.busy}>{task.busy ? "Saving…" : "Save new password"}</button>
          <button type="button" className="nj-btn nj-btn-text" onClick={() => go("login")}>Back to log in</button>
        </>
      )}
    </form>
  );
}

const paint = (wall: string, awning: string) => ({ wall, awning, pale: "#FFFFFF" });
export default function JoinPage() {
  const dusk = SEASONS[ACTIVE_SEASON].dusk;
  return (
    <main className="nj-main">
      <div className="nj-door-scene">
        {dusk && <DuskSky />}
        <Link className="nj-logo" href="/" aria-label="NijoMart home">NijoMart</Link>
        <div className="nj-shops" aria-hidden="true">
          <div className="nj-shop"><Shopfront name="" paint={paint("#3D62C4", "#8FB0FF")} art="book" /></div>
          <div className="nj-shop"><Shopfront name="" paint={paint("#B92C52", "#FF7D9C")} art="shoe" /></div>
          <div className="nj-shop"><Shopfront name="" paint={paint("#B5501A", "#FFB07A")} art="bear" /></div>
        </div>
        <div className="nj-road" />
      </div>
      <div className="nj-wrap nj-narrow nj-join">
        <Suspense>
          <JoinForm />
        </Suspense>
      </div>
    </main>
  );
}
