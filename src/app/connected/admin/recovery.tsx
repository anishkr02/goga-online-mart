"use client";
import { Pager, useAdminList } from "./pagination";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { field, form, Notice, useAction } from "../shared";

function fmtDate(value: string) {
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

export function RecoveryCasesPanel() {
  const list = useAdminList("admin-recovery-cases", (query) => read(api.GET("/admin/recovery/cases", { params: { query } })));
  const task = useAction();
  const [ok, setOk] = useState("");
  const [tokenInfo, setTokenInfo] = useState<{ phone: string; scope: string; resetToken: string; expiresAt: string } | null>(null);
  const rows = list.value ?? [];

  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>WhatsApp account recovery</h2>
          <p>Verify the sender&apos;s WhatsApp message code, then authorize a one-time reset token.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      <Pager label="Recovery cases" page={list.page} count={list.value ? rows.length : undefined} disabled={task.busy} onMove={() => setTokenInfo(null)} />
      {ok && <p className="success" role="status">{ok}</p>}
      {tokenInfo && (
        <div className="adm-code-box" role="status">
          <strong>Reset token issued for {tokenInfo.phone} ({tokenInfo.scope})</strong>
          <code>{tokenInfo.resetToken}</code>
          <small>Expires {fmtDate(tokenInfo.expiresAt)}. Share privately with the account owner.</small>
          <div className="line">
            <button type="button" className="quiet" onClick={() => void navigator.clipboard?.writeText(tokenInfo.resetToken)}>
              Copy token
            </button>
            <button type="button" className="quiet" onClick={() => setTokenInfo(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      {!list.value ? (
        <p>Loading recovery cases…</p>
      ) : rows.length === 0 ? (
        <p>No password recovery requests.</p>
      ) : (
        rows.map((r) => {
          const params = { path: { id: r.id } };
          return (
            <article className="row stack" key={r.id}>
              <div className="line spread">
                <div>
                  <h3>{r.fullName || "User"} · {r.phone} ({r.scope})</h3>
                  <p>Attempts: {r.attempts} · Expires {fmtDate(r.expiresAt)}</p>
                </div>
                <span className={"adm-pill " + (r.status === "verified" ? "ok" : r.status === "rejected" ? "danger" : "warn")}>
                  {r.status}
                </span>
              </div>
              {r.status === "pending" && (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    const d = form(e);
                    const senderPhone = field(d, "senderPhone");
                    const code = field(d, "code");
                    setOk("");
                    void task.run(async () => {
                      await read(api.POST("/admin/recovery/cases/{id}/verify", { params, body: { senderPhone, code } }));
                      setOk(`Verified WhatsApp code for ${r.phone}.`);
                      list.refresh();
                    });
                  }}
                >
                  <div className="adm-grid-2">
                    <label>
                      Sender phone
                      <input name="senderPhone" required inputMode="numeric" placeholder="Number shown in WhatsApp" />
                    </label>
                    <label>
                      WhatsApp code
                      <input name="code" required minLength={16} maxLength={40} autoComplete="off" placeholder="XXXX-XXXX-XXXX-XXXX" />
                    </label>
                  </div>
                  <div>
                    <button disabled={task.busy}>Verify code</button>
                  </div>
                </form>
              )}
              {r.status === "verified" && (
                <div className="line">
                  <button
                    type="button"
                    disabled={task.busy}
                    onClick={() => {
                      setOk("");
                      void task.run(async () => {
                        const res = await read(api.POST("/admin/recovery/cases/{id}/authorize", { params }));
                        setTokenInfo({ phone: r.phone, scope: r.scope, resetToken: res.resetToken, expiresAt: res.expiresAt });
                        list.refresh();
                      });
                    }}
                  >
                    Authorize &amp; issue reset token
                  </button>
                </div>
              )}
              {["pending", "verified"].includes(r.status) && (
                <form
                  className="line"
                  onSubmit={(e) => {
                    const reason = field(form(e), "reason");
                    setOk("");
                    void task.run(async () => {
                      await read(api.POST("/admin/recovery/cases/{id}/reject", { params, body: { reason } }));
                      setOk(`Rejected recovery case for ${r.phone}.`);
                      list.refresh();
                    });
                  }}
                >
                  <input name="reason" required minLength={5} maxLength={500} placeholder="Reason to reject (5–500 chars)" />
                  <button className="danger" disabled={task.busy}>Reject</button>
                </form>
              )}
            </article>
          );
        })
      )}
    </section>
  );
}

export function CustomerLoginCodesPanel() {
  const task = useAction();
  const [issued, setIssued] = useState<{ phone: string; code: string; expiresAt: string } | null>(null);
  return (
    <section className="panel stack">
      <div>
        <h2>Issue customer login code (for sellers / drivers)</h2>
        <p>Create a one-time code so an existing seller or driver can activate their own customer shopping login.</p>
      </div>
      <Notice text={task.error} />
      {issued && (
        <div className="adm-code-box" role="status">
          <strong>Customer login code for {issued.phone}</strong>
          <code>{issued.code}</code>
          <small>Expires {fmtDate(issued.expiresAt)}. They can activate it at <code>/join?mode=activate</code>.</small>
          <div className="line">
            <button type="button" className="quiet" onClick={() => void navigator.clipboard?.writeText(issued.code)}>
              Copy code
            </button>
            <button type="button" className="quiet" onClick={() => setIssued(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}
      <form
        className="stack"
        onSubmit={(e) => {
          const d = form(e);
          const phone = field(d, "phone");
          const target = e.currentTarget;
          void task.run(async () => {
            const res = await read(
              api.POST("/admin/customer-logins", { body: { phone, requestedFromThisNumber: true } }),
            );
            setIssued({ phone, code: res.code, expiresAt: res.expiresAt });
            target.reset();
          });
        }}
      >
        <label>
          Registered mobile number (10 digits)
          <input name="phone" required placeholder="9876543210" />
        </label>
        <label className="line" style={{ fontWeight: 600 }}>
          <input type="checkbox" required style={{ width: "auto", minHeight: "auto" }} />
          Confirmed the request came directly from this phone number.
        </label>
        <div>
          <button disabled={task.busy}>Issue customer login code</button>
        </div>
      </form>
    </section>
  );
}
