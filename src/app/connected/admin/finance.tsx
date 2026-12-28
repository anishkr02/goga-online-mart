"use client";
import { Pager, useAdminList, PAYOUT_LIMIT } from "./pagination";
import { useState } from "react";
import { api, read, rupees } from "@/lib/nijomart/client";
import { Notice, useLoad } from "../shared";

function fmtDate(value: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

function todayIst() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

export function SellerBillsPanel() {
  const [status, setStatus] = useState<"" | "ready" | "paid" | "failed" | "cancelled">("");
  const list = useAdminList("admin-seller-bills-" + status, (query) =>
    read(
      api.GET("/admin/seller-bills", {
        params: { query: { ...query, ...(status ? { status } : {}) } },
      }),
    ),
    PAYOUT_LIMIT,
  );
  const bills = list.value?.bills ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Seller payout bills</h2>
          <p>Review weekly seller settlement bills, verification status, and overdue alerts.</p>
        </div>
        <div className="line">
          <select
            aria-label="Filter seller bills by status"
            value={status}
            onChange={(e) => { list.page.move(0); setStatus(e.target.value as typeof status); }}
            style={{ width: "auto" }}
          >
            <option value="">All statuses</option>
            <option value="ready">Ready</option>
            <option value="paid">Paid</option>
            <option value="failed">Failed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
        </div>
      </div>
      <Notice text={list.error} />
      <Pager label="Seller bills" page={list.page} count={list.value ? bills.length : undefined} />
      {!list.value ? (
        <p>Loading seller bills…</p>
      ) : bills.length === 0 ? (
        <p>No seller bills found.</p>
      ) : (
        bills.map((b) => (
          <article className="row line spread" key={b.id}>
            <div>
              <h3>{b.shops || `Seller ${b.sellerId.slice(0, 8)}`} · {rupees(Number(b.net))}</h3>
              <p>
                Gross {rupees(Number(b.gross))} · Deductions {rupees(Number(b.deductions))} · {b.lines} line(s) · Cutoff {fmtDate(b.cutoff)}
                {b.reference ? ` · Ref ${b.reference}` : ""}
              </p>
            </div>
            <div className="line">
              <span className={"adm-pill " + (b.destinationVerified ? "ok" : "warn")}>
                {b.destinationVerified ? "Bank verified" : "Unverified"}
              </span>
              <span className={"adm-pill " + (b.status === "paid" ? "ok" : b.overdue || b.status === "failed" ? "danger" : "warn")}>
                {b.overdue && b.status === "ready" ? "overdue" : b.status}
              </span>
            </div>
          </article>
        ))
      )}
    </section>
  );
}

export function DailyReportPanel() {
  const [date, setDate] = useState(todayIst);
  const report = useLoad("admin-daily-" + date, () =>
    read(api.GET("/admin/reports/daily", { params: { query: { date } } })),
  );
  const r = report.value;
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Daily financial report</h2>
          <p>Captured payments, refunds, and net collections for an IST calendar day.</p>
        </div>
        <div className="line">
          <input
            aria-label="Report date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            style={{ width: "auto" }}
          />
          <button type="button" className="quiet" onClick={report.refresh}>Refresh</button>
        </div>
      </div>
      <Notice text={report.error} />
      {!r ? (
        <p>Loading report…</p>
      ) : (
        <div className="tiles">
          <article className="panel"><small>Orders placed</small><div className="metric">{r.ordersPlaced}</div></article>
          <article className="panel"><small>Captured payments</small><div className="metric">{r.captureCount}</div></article>
          <article className="panel"><small>Gross captured</small><div className="metric">{rupees(Number(r.grossCapturedPaise))}</div></article>
          <article className="panel"><small>Refunded to date</small><div className="metric">{rupees(Number(r.refundedToDatePaise))}</div></article>
          <article className="panel"><small>Net collected</small><div className="metric">{rupees(Number(r.netCollectedPaise))}</div></article>
        </div>
      )}
    </section>
  );
}

export function SettingsPanel() {
  const list = useLoad("admin-settings", () => read(api.GET("/admin/settings")));
  const rows = list.value?.settings ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Platform settings</h2>
          <p>Read-only snapshot of live marketplace configuration values.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error} />
      {!list.value ? (
        <p>Loading settings…</p>
      ) : rows.length === 0 ? (
        <p>No settings returned.</p>
      ) : (
        rows.map((s) => (
          <div className="row line spread" key={s.key}>
            <div>
              <h3>{s.key}</h3>
              <p>Updated {fmtDate(s.updated_at)}</p>
            </div>
            <span className="adm-pill">{Array.isArray(s.value) ? s.value.join(", ") : String(s.value)}</span>
          </div>
        ))
      )}
    </section>
  );
}

export function AuditLogPanel() {
  const list = useAdminList("admin-audit", (query) =>
    read(api.GET("/admin/audit", { params: { query } })),
  );
  const events = list.value?.events ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Audit log</h2>
          <p>Recent admin and security events recorded by the backend.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error} />
      <Pager label="Audit log" page={list.page} count={list.value ? events.length : undefined} />
      {!list.value ? (
        <p>Loading audit log…</p>
      ) : events.length === 0 ? (
        <p>No audit events yet.</p>
      ) : (
        events.map((ev) => (
          <div className="row line spread" key={ev.id}>
            <div>
              <h3>{ev.action}</h3>
              <p>
                {ev.entity_type}
                {ev.entity_id ? ` · ${ev.entity_id.slice(0, 8)}` : ""}
                {ev.actor_id ? ` · by ${ev.actor_id.slice(0, 8)}` : ""}
              </p>
            </div>
            <span className="adm-pill">{fmtDate(ev.created_at)}</span>
          </div>
        ))
      )}
    </section>
  );
}
