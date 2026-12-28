"use client";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { field, form, Notice, useAction } from "../shared";

const business = (process.env.NEXT_PUBLIC_NIJOMART_WHATSAPP ?? "").replace(/\D/g, "");

export function ForgotPassword() {
  const request = useAction();
  const reset = useAction();
  const [issued, setIssued] = useState<{ code: string; expiresAt: string }>();
  const [done, setDone] = useState(false);
  return (
    <details>
      <summary>Forgot driver password?</summary>
      <div className="stack">
        <form
          className="stack"
          onSubmit={(e) => {
            const phone = field(form(e), "phone");
            setDone(false);
            void request.run(async () => {
              setIssued(await read(api.POST("/auth/recovery/request", { body: { phone, scope: "driver" } })));
            });
          }}
        >
          <label>
            Registered mobile number
            <input required name="phone" type="tel" inputMode="numeric" autoComplete="tel-national" pattern="[6-9][0-9]{9}" maxLength={10} onChange={() => setIssued(undefined)} />
          </label>
          <Notice text={request.error} />
          <button disabled={request.busy}>Get recovery code</button>
        </form>
        {issued && (
          <div className="stack" role="status">
            <p>
              Send this code to the NijoMart team from your WhatsApp: <strong>{issued.code}</strong>
              <br />
              Valid until {new Date(issued.expiresAt).toLocaleString("en-IN")}.
            </p>
            {business && (
              <a href={`https://wa.me/${business}?text=${encodeURIComponent("NIJO DRIVER RECOVERY " + issued.code)}`} target="_blank" rel="noreferrer">
                Open WhatsApp
              </a>
            )}
          </div>
        )}
        <form
          className="stack"
          onSubmit={(e) => {
            const element = e.currentTarget,
              data = form(e);
            setDone(false);
            void reset.run(async () => {
              const password = String(data.get("password"));
              if (password !== String(data.get("again"))) throw Error("The two passwords do not match.");
              await read(api.POST("/auth/recovery/reset", { body: { resetToken: field(data, "token"), newPassword: password } }));
              element.reset();
              setIssued(undefined);
              setDone(true);
            });
          }}
        >
          <label>
            Reset token from the team
            <input required name="token" type="password" autoComplete="off" pattern="[A-Za-z0-9_\x2D]{43}" maxLength={43} />
          </label>
          <label>
            New driver password
            <input required name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} />
          </label>
          <label>
            Type the password again
            <input required name="again" type="password" autoComplete="new-password" minLength={8} maxLength={128} />
          </label>
          <small>Never share the token or your password.</small>
          <Notice text={reset.error} />
          <button disabled={reset.busy}>Set new password</button>
          {done && <p role="status">Password updated. Sign in with your new password.</p>}
        </form>
      </div>
    </details>
  );
}
