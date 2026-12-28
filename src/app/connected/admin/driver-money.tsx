"use client";
import { Pager, PAYOUT_LIMIT, useAdminList, usePage } from "./pagination";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { field, form, Notice, useAction, useLoad } from "../shared";

const rupees = (paise: string) => "₹" + (Number(paise) / 100).toFixed(2);
const when = (value: string) =>
  new Date(value).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const short = (id: string) => id.slice(0, 8);
// Look up masked accounts only for the drivers visible on this page.
function useDestinations(rows?: { driverId: string }[]) {
  const driverIds = [...new Set(rows?.map(row => row.driverId))].join(",");
  return useLoad("destinations:" + driverIds, async () => {
    if (!driverIds) return [];
    return read(api.GET("/admin/driver-payout-destinations", {
      params: { query: { limit: PAYOUT_LIMIT, offset: 0, driverIds } },
    }));
  });
}

export function PayoutDestinationsPanel() {
  const list = useAdminList("admin-driver-destinations", (query) =>
    read(api.GET("/admin/driver-payout-destinations", { params: { query } })), PAYOUT_LIMIT);
  const task = useAction();
  const [shown, setShown] = useState<{ id: string; holderName: string; accountNumber: string | null; ifsc: string | null; upiId: string | null }>();
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Driver payout details</h2>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      <Pager label="Payout details" page={list.page} count={list.value?.length}
        disabled={task.busy} onMove={() => setShown(undefined)} />
      {list.value?.length === 0 && <p>No payout details on this page.</p>}
      {list.value?.map((d) => {
        const params = { path: { id: d.id } };
        return (
          <article className="row stack" key={d.id}>
            <div className="line spread">
              <h3>Driver {short(d.driverId)} · {d.kind === "upi" ? "UPI" : "Bank"} ending {d.last4}</h3>
              <span className={"adm-pill " + (d.verifiedAt ? "ok" : "warn")}>{d.verifiedAt ? "Verified" : "To verify"}</span>
            </div>
            {shown?.id === d.id ? (
              <div className="adm-code-box">
                <strong>{shown.holderName}</strong>
                <code>{shown.upiId ?? `${shown.accountNumber} · ${shown.ifsc}`}</code>
                <button type="button" className="quiet" onClick={() => setShown(undefined)}>Hide</button>
              </div>
            ) : (
              <button
                type="button"
                className="quiet"
                disabled={task.busy}
                onClick={() => void task.run(async () => setShown(await read(api.GET("/admin/driver-payout-destinations/{id}/details", { params }))))}
              >
                Show full details (recorded in the audit log)
              </button>
            )}
            {!d.verifiedAt && (
              <form
                className="stack"
                onSubmit={(e) => {
                  const data = form(e);
                  void task.run(async () => {
                    await read(api.POST("/admin/driver-payout-destinations/{id}/decision", {
                      params,
                      body: {
                        action: "verify",
                        method: field(data, "method") === "bank_evidence" ? "bank_evidence" : "external_test_transfer",
                        reference: field(data, "reference"),
                        confirmedOwner: true,
                        reason: field(data, "reason"),
                      },
                    }));
                    setShown(undefined);
                    list.refresh();
                  });
                }}
              >
                <div className="adm-grid-2">
                  <label>
                    Checked by
                    <select name="method">
                      <option value="external_test_transfer">Small test transfer</option>
                      <option value="bank_evidence">Bank evidence</option>
                    </select>
                  </label>
                  <label>
                    Reference number
                    <input name="reference" required minLength={6} maxLength={40} />
                  </label>
                </div>
                <label>
                  Note
                  <input name="reason" required minLength={5} maxLength={250} />
                </label>
                <label className="line">
                  <input type="checkbox" required style={{ width: "auto", minHeight: "auto" }} />
                  I confirmed this account belongs to the driver.
                </label>
                <button disabled={task.busy}>Mark verified</button>
              </form>
            )}
            <form
              className="line"
              onSubmit={(e) => {
                const reason = field(form(e), "reason");
                void task.run(async () => {
                  await read(api.POST("/admin/driver-payout-destinations/{id}/decision", { params, body: { action: "reject", reason } }));
                  list.refresh();
                });
              }}
            >
              <input name="reason" required minLength={5} maxLength={250} placeholder="Reason to reject or remove" />
              <button className="danger" disabled={task.busy}>Reject</button>
            </form>
          </article>
        );
      })}
    </section>
  );
}

export function DriverPayoutsPanel() {
  const pending = usePage(PAYOUT_LIMIT);
  const list = useAdminList("admin-driver-payouts:" + pending.offset, (query) =>
    read(api.GET("/admin/driver-payouts", {
      params: { query: { ...query, pendingOffset: pending.offset } },
    })), PAYOUT_LIMIT);
  const destinations = useDestinations(list.value?.enabled ? list.value.batches : undefined);
  const task = useAction();
  const [note, setNote] = useState("");
  const value = list.value;
  const reload = () => {
    list.refresh();
    destinations.refresh();
  };
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Driver payouts</h2>
        <button type="button" className="quiet" onClick={reload}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      {note && <p className="success" role="status">{note}</p>}
      {value && !value.enabled && <p>Manual driver payouts are switched off on this server.</p>}
      {value && (
        <>
          <div className="line">
            <button
              type="button"
              disabled={task.busy || !value.enabled}
              onClick={() => void task.run(async () => {
                const r = await read(api.POST("/admin/driver-payouts/run"));
                setNote(`Statements made: ${r.created}. Failed: ${r.failed}.`);
                reload();
              })}
            >
              Prepare due statements
            </button>
            <button
              type="button"
              className="quiet"
              disabled={task.busy}
              onClick={() => void task.run(async () => {
                const r = await read(api.GET("/admin/driver-payouts/reconciliation"));
                setNote(r.ok ? `Reconciliation passed for ${r.batches} statements.` : `Reconciliation FAILED: ${JSON.stringify(r)}`);
              })}
            >
              Check reconciliation
            </button>
          </div>
          <h3>Pending earnings</h3>
          <Pager label="Pending earnings" page={pending} count={value.pending.length} disabled={task.busy} />
          {!value.pending.length && <p>No pending earnings on this page.</p>}
          {value.pending.map((p) => (
            <p key={p.driverId}>
              Driver {short(p.driverId)} · {rupees(p.net)} waiting · {p.eligible ? "ready for a statement" : "not ready yet"}
            </p>
          ))}
          <h3>Driver statements</h3>
          <Notice text={destinations.error} />
          <Pager label="Driver statements" page={list.page} count={value.batches.length} disabled={task.busy} />
          {!value.batches.length && <p>No statements on this page.</p>}
          {value.batches.map((b) => {
            const params = { path: { id: b.id } };
            const expected = { expectedNet: b.net, destinationId: b.destinationId };
            const current = destinations.value?.find((d) => d.driverId === b.driverId && d.verifiedAt);
            const notStarted = b.status === "ready" || b.status === "failed";
            const done = async () => reload();
            return (
              <article className="row stack" key={b.id}>
                <div className="line spread">
                  <h3>Driver {short(b.driverId)} · {rupees(b.net)}</h3>
                  <span className={"adm-pill " + (b.status === "paid" ? "ok" : "warn")}>{b.status.replaceAll("_", " ")}</span>
                </div>
                <p>
                  Due {when(b.due)}{b.overdue ? " · overdue" : ""}
                  {b.reference ? ` · Ref ${b.reference}` : ""}
                  {b.reason ? ` · ${b.reason}` : ""}
                </p>
                {b.status === "ready" && (
                  <button type="button" disabled={task.busy} onClick={() => void task.run(async () => {
                    if (!confirm(`Start paying ${rupees(b.net)}? Send the money only after this.`)) return;
                    await read(api.POST("/admin/driver-payouts/{id}/decision", { params, body: { action: "begin", ...expected } }));
                    await done();
                  })}>
                    Start transfer
                  </button>
                )}
                {b.status === "failed" && (
                  <button type="button" disabled={task.busy} onClick={() => void task.run(async () => {
                    await read(api.POST("/admin/driver-payouts/{id}/decision", { params, body: { action: "retry", ...expected } }));
                    await done();
                  })}>
                    Retry
                  </button>
                )}
                {b.status === "transfer_pending" && (
                  <>
                    <form className="stack" onSubmit={(e) => {
                      const data = form(e);
                      const at = field(data, "at");
                      void task.run(async () => {
                        await read(api.POST("/admin/driver-payouts/{id}/decision", {
                          params,
                          body: {
                            action: "pay", ...expected, reference: field(data, "reference"),
                            transferredAt: (at ? new Date(at) : new Date()).toISOString(), confirmedExternalPayment: true,
                          },
                        }));
                        await done();
                      });
                    }}>
                      <div className="adm-grid-2">
                        <label>
                          UTR / transfer reference
                          <input name="reference" required minLength={6} maxLength={40} />
                        </label>
                        <label>
                          Sent at (blank means now)
                          <input name="at" type="datetime-local" step={1} />
                        </label>
                      </div>
                      <label className="line">
                        <input type="checkbox" required style={{ width: "auto", minHeight: "auto" }} />
                        The money has been sent.
                      </label>
                      <button disabled={task.busy}>Mark paid</button>
                    </form>
                    <form className="stack" onSubmit={(e) => {
                      const data = form(e);
                      void task.run(async () => {
                        await read(api.POST("/admin/driver-payouts/{id}/decision", {
                          params,
                          body: {
                            action: "fail", ...expected, confirmedNoTransfer: true,
                            evidenceReference: field(data, "evidence"), reason: field(data, "reason"),
                          },
                        }));
                        await done();
                      });
                    }}>
                      <div className="adm-grid-2">
                        <label>
                          Evidence reference
                          <input name="evidence" required minLength={6} maxLength={40} />
                        </label>
                        <label>
                          What happened
                          <input name="reason" required minLength={5} maxLength={250} />
                        </label>
                      </div>
                      <label className="line">
                        <input type="checkbox" required style={{ width: "auto", minHeight: "auto" }} />
                        I confirmed no money left the account.
                      </label>
                      <button className="danger" disabled={task.busy}>Mark failed</button>
                    </form>
                  </>
                )}
                {notStarted && current && current.id !== b.destinationId && (
                  <form className="line" onSubmit={(e) => {
                    const reason = field(form(e), "reason");
                    void task.run(async () => {
                      await read(api.POST("/admin/driver-payouts/{id}/decision", {
                        params, body: { action: "rebind", ...expected, newDestinationId: current.id, reason },
                      }));
                      await done();
                    });
                  }}>
                    <input name="reason" required minLength={5} maxLength={250} placeholder={`Reason to use new account ending ${current.last4}`} />
                    <button disabled={task.busy}>Use new account</button>
                  </form>
                )}
                {notStarted && (
                  <form className="line" onSubmit={(e) => {
                    const reason = field(form(e), "reason");
                    void task.run(async () => {
                      await read(api.POST("/admin/driver-payouts/{id}/decision", { params, body: { action: "cancel", ...expected, reason } }));
                      await done();
                    });
                  }}>
                    <input name="reason" required minLength={5} maxLength={250} placeholder="Reason to cancel statement" />
                    <button className="danger" disabled={task.busy}>Cancel statement</button>
                  </form>
                )}
              </article>
            );
          })}
        </>
      )}
    </section>
  );
}

export function OffboardingPanel({ canOps, canFinance }: { canOps: boolean; canFinance: boolean }) {
  const list = useAdminList("admin-offboarding", (query) =>
    read(api.GET("/admin/driver-offboarding", { params: { query } })), PAYOUT_LIMIT);
  const destinations = useDestinations(canFinance ? list.value : undefined);
  const task = useAction();
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Drivers leaving</h2>
        <button type="button" className="quiet" onClick={() => { list.refresh(); destinations.refresh(); }}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      <Notice text={destinations.error} />
      <Pager label="Drivers leaving" page={list.page} count={list.value?.length} disabled={task.busy} />
      {list.value?.length === 0 && <p>No leaving requests on this page.</p>}
      {list.value?.map((r) => {
        const params = { path: { id: r.id } };
        const b = r.balance;
        const dest = destinations.value?.find((d) => d.driverId === r.driverId && d.verifiedAt);
        return (
          <article className="row stack" key={r.id}>
            <div className="line spread">
              <h3>Driver {short(r.driverId)}</h3>
              <span className="adm-pill warn">{r.status}</span>
            </div>
            <p>{when(r.requestedAt)} · {r.requestReason}</p>
            {(r.status === "requested" || r.status === "approved") && (
              <p>
                Active trips {b.activeTrips} · Open reports {b.openProblems} · Penalties {b.openPenalties} · Returns {b.pendingReturns} ·
                Unpaid statements {b.unpaidBatches} · Not in a statement {rupees(b.unbatchedNet)}
              </p>
            )}
            {r.status === "requested" && canOps && (
              <form className="line" onSubmit={(e) => {
                const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "reject" ? "reject" : "approve";
                const reason = field(form(e), "reason");
                if (!confirm(`${action === "approve" ? "Approve" : "Reject"} this leaving request?`)) return;
                void task.run(async () => {
                  await read(api.POST("/admin/driver-offboarding/{id}/decision", { params, body: { action, reason } }));
                  list.refresh();
                });
              }}>
                <input name="reason" required minLength={5} maxLength={500} placeholder="Reason for your decision" />
                <button value="approve" disabled={task.busy}>Approve</button>
                <button value="reject" className="danger" disabled={task.busy}>Reject</button>
              </form>
            )}
            {r.status === "approved" && canFinance && (
              <>
                {Number(b.unbatchedNet) > 0 && (dest ? (
                  <form className="line" onSubmit={(e) => {
                    const reason = field(form(e), "reason");
                    void task.run(async () => {
                      await read(api.POST("/admin/driver-offboarding/{id}/final-payout", {
                        params, body: { expectedNet: b.unbatchedNet, destinationId: dest.id, reason },
                      }));
                      list.refresh();
                    });
                  }}>
                    <input name="reason" required minLength={5} maxLength={500} placeholder={`Reason · pay to account ending ${dest.last4}`} />
                    <button disabled={task.busy}>Make final statement</button>
                  </form>
                ) : (
                  <p>A verified payout account is needed for the final statement.</p>
                ))}
                <form className="line" onSubmit={(e) => {
                  const reason = field(form(e), "reason");
                  if (!confirm("Close this driver account? This removes their driver access.")) return;
                  void task.run(async () => {
                    await read(api.POST("/admin/driver-offboarding/{id}/close", { params, body: { expectedNet: "0", reason } }));
                    list.refresh();
                  });
                }}>
                  <input name="reason" required minLength={5} maxLength={500} placeholder="Reason to close" />
                  <button className="danger" disabled={task.busy}>Close account</button>
                </form>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
