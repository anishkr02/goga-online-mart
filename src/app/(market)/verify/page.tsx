"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { safeNext, useAction, useLoad, useMarket } from "@/components/market/state";
import { Notice } from "@/components/market/ui";
import { api, read } from "@/lib/nijomart/client";

/** The team's WhatsApp Business number with country code, for example 91XXXXXXXXXX. */
const BUSINESS = (process.env.NEXT_PUBLIC_NIJOMART_WHATSAPP ?? "").replace(/\D/g, "");

function Verify() {
  const params = useSearchParams();
  const next = safeNext(params.get("next"));
  const newDevice = params.get("device") === "new";
  const { user } = useMarket();
  const [code, setCode] = useState("");
  const task = useAction();
  const status = useLoad(user ? "status" + user.userId : "", () => read(api.GET("/auth/customer/status")));
  const text = "NIJO VERIFY " + code;
  const done = status.value?.phoneVerified;
  const asked = useRef(false);
  const unverified = status.value && !status.value.phoneVerified;
  const { run } = task;
  useEffect(() => {
    if (!unverified || asked.current) return;
    asked.current = true;
    void run(async () => setCode((await read(api.POST("/auth/customer/phone-verification"))).code));
  }, [unverified, run]);
  if (user === null)
    return (
      <main className="nj-main nj-wrap nj-narrow nj-section nj-stack">
        <h1>Please log in first</h1>
        <Link className="nj-btn" href="/join?mode=login&next=/verify">Log in</Link>
      </main>
    );
  const note = "NIJO NEW PHONE: I signed in on a new phone with " + (status.value?.phone ?? "my number");
  return (
    <main className="nj-main">
      <div className="nj-verify">
        <div className="nj-bubble">
          {done ? "Your number is" : "NIJO VERIFY"}
          <strong>{done ? "Verified" : code || "••••••"}</strong>
        </div>
      </div>
      <div className="nj-wrap nj-narrow nj-section nj-stack">
        <h1 style={{ fontSize: 31 }}>{done ? "Thank you. All done." : "Show us it's really your number"}</h1>
        {!done && (
          <p>
            Send this code from the WhatsApp of {status.value?.phone ?? "your registered number"}. Our team checks it by hand,
            so it can take some time. The code works for 24 hours.
          </p>
        )}
        <Notice text={task.error || status.error} />
        {!done && !code && (
          <button
            type="button"
            className="nj-btn"
            disabled={task.busy || !user}
            onClick={() => task.run(async () => setCode((await read(api.POST("/auth/customer/phone-verification"))).code))}
          >
            Get my code
          </button>
        )}
        {!done && code && BUSINESS && (
          <a className="nj-btn" href={`https://wa.me/${BUSINESS}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
            Open WhatsApp and send
          </a>
        )}
        {!done && code && !BUSINESS && <p className="nj-good">Our WhatsApp number is coming soon. You can shop without this step.</p>}
        {done && newDevice && BUSINESS && (
          <a className="nj-btn" href={`https://wa.me/${BUSINESS}?text=${encodeURIComponent(note)}`} target="_blank" rel="noopener noreferrer">
            Tell us about this new phone on WhatsApp
          </a>
        )}
        <Link className="nj-btn nj-btn-line" href={next}>{done ? "Continue" : "Do it later and start shopping"}</Link>
      </div>
    </main>
  );
}
export default function VerifyPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
