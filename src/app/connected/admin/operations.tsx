"use client";
import { Pager, useAdminList, useLocalPage } from "./pagination";
import { useState } from "react";
import { api, read, rupees } from "@/lib/nijomart/client";
import { field, form, Notice, useAction, useLoad } from "../shared";

function fmtDate(value: string | null) {
  if (!value) return "—";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? value
    : d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
}

export function OrdersPanel() {
  const [status, setStatus] = useState<"" | "pending_payment" | "placed" | "completed" | "cancelled">("");
  const list = useAdminList("admin-orders-" + status, (query) =>
    read(
      api.GET("/admin/orders", {
        params: { query: { ...query, ...(status ? { status } : {}) } },
      }),
    ),
  );
  const rows = list.value?.orders ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Orders</h2>
          <p>Browse all marketplace orders and payment states.</p>
        </div>
        <div className="line">
          <select
            aria-label="Filter orders by status"
            value={status}
            onChange={(e) => { list.page.move(0); setStatus(e.target.value as typeof status); }}
            style={{ width: "auto" }}
          >
            <option value="">All statuses</option>
            <option value="placed">Placed</option>
            <option value="pending_payment">Pending payment</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
        </div>
      </div>
      <Notice text={list.error} />
      <Pager label="Orders" page={list.page} count={list.value ? rows.length : undefined} />
      {!list.value ? (
        <p>Loading orders…</p>
      ) : rows.length === 0 ? (
        <p>No orders match this filter.</p>
      ) : (
        rows.map((o) => (
          <article className="row line spread" key={o.id}>
            <div>
              <h3>Order #{o.order_no}</h3>
              <p>
                {o.mode.replaceAll("_", " ")} · Created {fmtDate(o.created_at)}
                {o.placed_at ? ` · Placed ${fmtDate(o.placed_at)}` : ""}
              </p>
            </div>
            <div className="line">
              <span className={"adm-pill " + (o.payment_status === "paid" ? "ok" : o.payment_status === "failed" ? "danger" : "warn")}>
                {o.payment_status.replaceAll("_", " ")}
              </span>
              <span className={"adm-pill " + (o.status === "completed" ? "ok" : o.status === "cancelled" ? "danger" : "warn")}>
                {o.status.replaceAll("_", " ")}
              </span>
            </div>
          </article>
        ))
      )}
    </section>
  );
}

export function RefundsPanel() {
  const list = useAdminList("admin-refunds", (query) =>
    read(api.GET("/admin/refunds", { params: { query } })),
  );
  const task = useAction();
  const [ok, setOk] = useState("");
  const rows = list.value?.refunds ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Refunds</h2>
          <p>Monitor refunds and retry any failed refund with a reason.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      <Pager label="Refunds" page={list.page} count={list.value ? rows.length : undefined} disabled={task.busy} />
      {ok && <p className="success" role="status">{ok}</p>}
      {!list.value ? (
        <p>Loading refunds…</p>
      ) : rows.length === 0 ? (
        <p>No refunds recorded.</p>
      ) : (
        rows.map((r) => (
          <article className="row stack" key={r.id}>
            <div className="line spread">
              <div>
                <h3>{rupees(Number(r.amount_paise))} · Order {r.order_id.slice(0, 8)}</h3>
                <p>{r.reason} · Updated {fmtDate(r.updated_at)}</p>
              </div>
              <span className={"adm-pill " + (r.status === "completed" ? "ok" : r.status === "failed" || r.status === "rejected" ? "danger" : "warn")}>
                {r.status}
              </span>
            </div>
            {r.status === "failed" && (
              <form
                className="line"
                onSubmit={(e) => {
                  const reason = field(form(e), "reason");
                  setOk("");
                  void task.run(async () => {
                    await read(api.POST("/admin/refunds/{id}/retry", { params: { path: { id: r.id } }, body: { reason } }));
                    setOk(`Queued retry for refund ${r.id.slice(0, 8)}.`);
                    list.refresh();
                  });
                }}
              >
                <input name="reason" required minLength={5} maxLength={500} placeholder="Reason to retry (5–500 chars)" />
                <button disabled={task.busy}>Retry refund</button>
              </form>
            )}
          </article>
        ))
      )}
    </section>
  );
}

export function IssuesPanel() {
  const list = useAdminList("admin-issues", (query) =>
    read(api.GET("/admin/issues", { params: { query } })),
  );
  const rows = list.value?.issues ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Customer issues</h2>
          <p>Track missing or damaged item claims and their refund status.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error} />
      <Pager label="Issues" page={list.page} count={list.value ? rows.length : undefined} />
      {!list.value ? (
        <p>Loading issues…</p>
      ) : rows.length === 0 ? (
        <p>No customer issues reported.</p>
      ) : (
        rows.map((i) => (
          <article className="row stack" key={i.id}>
            <div className="line spread">
              <div>
                <h3>Order {i.order_id.slice(0, 8)} · {i.claim_kind ? i.claim_kind.replaceAll("_", " ") : "claim"}</h3>
                <p>
                  {i.reason} · Created {fmtDate(i.created_at)}
                  {i.refund_paise ? ` · Refund ${rupees(Number(i.refund_paise))}` : ""}
                  {i.overdue ? " · OVERDUE" : ""}
                </p>
              </div>
              <span className={"adm-pill " + (i.status === "resolved" || i.status === "approved" ? "ok" : i.status === "rejected" || i.overdue ? "danger" : "warn")}>
                {i.status}
              </span>
            </div>
          </article>
        ))
      )}
    </section>
  );
}

export function FinesPanel() {
  const list = useAdminList("admin-fines", (query) =>
    read(api.GET("/admin/fines", { params: { query } })),
  );
  const task = useAction();
  const [ok, setOk] = useState("");
  const rows = list.value?.fines ?? [];
  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Seller fines</h2>
          <p>Approve or waive pending shop fines after reviewing the seller&apos;s explanation.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      <Pager label="Fines" page={list.page} count={list.value ? rows.length : undefined} disabled={task.busy} />
      {ok && <p className="success" role="status">{ok}</p>}
      {!list.value ? (
        <p>Loading fines…</p>
      ) : rows.length === 0 ? (
        <p>No fines found.</p>
      ) : (
        rows.map((f) => (
          <article className="row stack" key={f.id}>
            <div className="line spread">
              <div>
                <h3>{rupees(f.amount_paise)} · Shop {f.shop_id.slice(0, 8)}</h3>
                <p>{f.reason}</p>
                {f.seller_explanation && <p><strong>Seller explanation:</strong> {f.seller_explanation}</p>}
              </div>
              <span className={"adm-pill " + (f.status === "waived" ? "ok" : f.status === "pending" ? "warn" : "danger")}>
                {f.status}
              </span>
            </div>
            {f.status === "pending" && (
              <form
                className="line"
                onSubmit={(e) => {
                  const d = form(e);
                  const reason = field(d, "reason");
                  const status = field(d, "status") as "approved" | "waived";
                  setOk("");
                  void task.run(async () => {
                    await read(
                      api.POST("/admin/fines/{id}/decision", {
                        params: { path: { id: f.id } },
                        body: { status, reason },
                      }),
                    );
                    setOk(`Fine ${status}.`);
                    list.refresh();
                  });
                }}
              >
                <select name="status" defaultValue="waived" style={{ width: "auto" }}>
                  <option value="waived">Waive fine</option>
                  <option value="approved">Approve fine</option>
                </select>
                <input name="reason" required minLength={5} maxLength={500} placeholder="Decision reason (5–500 chars)" />
                <button disabled={task.busy}>Save decision</button>
              </form>
            )}
          </article>
        ))
      )}
    </section>
  );
}

export function AttemptsPanel() {
  const list = useLoad("admin-attempts", () => read(api.GET("/admin/attempts")));
  const reports = useAdminList("admin-problem-reports", (query) =>
    read(api.GET("/admin/problem-reports", { params: { query } })),
    30,
  );
  const task = useAction();
  const [ok, setOk] = useState("");
  const attemptPage = useLocalPage(list.value);
  const attempts = attemptPage.rows ?? [];
  const reportRows = reports.value?.reports ?? [];
  return (
    <div className="stack">
      <section className="panel stack">
        <div className="line spread">
          <div>
            <h2>Failed delivery attempts ({attempts.length})</h2>
            <p>Undelivered orders awaiting retry, return, or operations closure.</p>
          </div>
          <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
        </div>
        <Notice text={list.error || task.error} />
        {ok && <p className="success" role="status">{ok}</p>}
        <Pager label="Failed attempts" {...attemptPage} count={attempts.length} disabled={task.busy} />
        {!list.value ? (
          <p>Loading attempts…</p>
        ) : attempts.length === 0 ? (
          <p>No open failed delivery attempts.</p>
        ) : (
          attempts.map((a) => (
            <article className="row stack" key={a.id}>
              <div className="line spread">
                <div>
                  <h3>Order {a.order_id.slice(0, 8)} · {a.failure_kind}</h3>
                  <p>Reported {fmtDate(a.reported_at)} · Status: {a.status.replaceAll("_", " ")}</p>
                </div>
                <span className="adm-pill warn">{a.failure_kind}</span>
              </div>
              {a.resolve_stopped_at && (
              <>
              <p className="notice">Automatic retries stopped: {a.resolve_error}. Fix the cause, then retry.</p>
              <form
                className="line"
                onSubmit={(e) => {
                  const reason = field(form(e), "reason");
                  setOk("");
                  void task.run(async () => {
                    await read(
                      api.POST("/admin/attempts/{id}/retry-resolution", {
                        params: { path: { id: a.id } },
                        body: { reason },
                      }),
                    );
                    setOk(`Retried resolution for order ${a.order_id.slice(0, 8)}.`);
                    list.refresh();
                  });
                }}
              >
                <input name="reason" required minLength={5} maxLength={500} placeholder="Reason to retry resolution (5–500 chars)" />
                <button disabled={task.busy}>Retry resolution</button>
              </form>
              </>
              )}
            </article>
          ))
        )}
      </section>

      <section className="panel stack">
        <div className="line spread">
          <div>
            <h2>Driver problem reports</h2>
            <p>Road, shop, or customer issues reported by drivers.</p>
          </div>
          <button type="button" className="quiet" onClick={reports.refresh}>Refresh</button>
        </div>
        <Notice text={reports.error} />
        <Pager label="Problem reports" page={reports.page} count={reports.value ? reportRows.length : undefined} disabled={task.busy} />
        {!reports.value ? (
          <p>Loading reports…</p>
        ) : reportRows.length === 0 ? (
          <p>No driver problem reports.</p>
        ) : (
          reportRows.map((r) => (
            <article className="row line spread" key={r.id}>
              <div>
                <h3>{r.category.replaceAll("_", " ")}{r.urgent ? " · URGENT" : ""}</h3>
                <p>{r.note ?? "No extra note"} · {fmtDate(r.createdAt)}</p>
              </div>
              <span className={"adm-pill " + (r.status === "resolved" ? "ok" : r.urgent ? "danger" : "warn")}>
                {r.status}
              </span>
            </article>
          ))
        )}
      </section>
    </div>
  );
}
