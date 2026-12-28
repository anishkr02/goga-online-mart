"use client";
import { Pager, PAYOUT_LIMIT, useLocalPage } from "./pagination";
import { useState } from "react";
import { api, read, rupees } from "@/lib/nijomart/client";
import { Notice, useLoad, useAction, form, field } from "../shared";
const money = (n: string) => rupees(Number(n));
const date = (s: string) =>
  new Date(s).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
function Breakdown({ id }: { id: string }) {
  const [offset, set] = useState(0);
  const { value: v, error } = useLoad(id + offset, () =>
    read(
      api.GET("/admin/payouts/{id}", { params: { path: { id }, query: { offset, limit: 20 } } }),
    ),
  );
  return (
    <div className="stack">
      <Notice text={error} />
      {v && (
        <>
          {v.lines.map((l) => (
            <div className="line spread" key={l.refId}>
              <small>
                {l.refType.replaceAll("_", " ")} · {l.refId.slice(0, 8)}
              </small>
              <strong>{money(l.amountPaise)}</strong>
            </div>
          ))}
          <strong>Statement total · {money(v.lines_total_paise)}</strong>
          <div className="line">
            {offset > 0 && (
              <button className="quiet" onClick={() => set(offset - 20)}>
                Previous
              </button>
            )}
            {v.lines.length === 20 && (
              <button className="quiet" onClick={() => set(offset + 20)}>
                More
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
export function Settlements() {
  const {
    value: v,
    error,
    refresh,
  } = useLoad("settlement", () => read(api.GET("/admin/driver-settlements")));
  const task = useAction();
  const pending = useLocalPage(v?.pending, PAYOUT_LIMIT);
  const history = useLocalPage(v?.batches, PAYOUT_LIMIT);
  const [notice, set] = useState("");
  const [expanded, expand] = useState<string[]>([]);
  const run = (fn: () => Promise<{ status: string }>) =>
    task.run(async () => {
      set("");
      try {
        const r = await fn();
        set("Simulation · " + r.status);
      } finally {
        refresh();
      }
    });
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Driver settlements</h2>
        <button className="quiet" onClick={refresh}>
          Refresh settlements
        </button>
      </div>
      <p>
        Simulation only · All times in IST. No bank transfer is made. Refresh verification before
        making changes.
      </p>
      <Notice text={error || task.error} />
      {notice && <strong role="status">{notice}</strong>}
      {v && (
        <>
          {!v.enabled && <p>Simulation is disabled for this payment provider.</p>}
          <h3>Unbatched earnings</h3>
          {!v.pending.length && <p>No unbatched earnings through the last cutoff.</p>}
          <Pager label="Unbatched earnings" {...pending} count={pending.rows?.length} disabled={task.busy} />
          {pending.rows?.map((p) => (
            <article className="panel stack" key={p.driverId}>
              <strong>Driver · {p.driverId}</strong>
              <p>
                {p.count} entries through {date(p.cutoff)} · Due {date(p.due)}
              </p>
              <p>
                Gross {money(p.gross)} · Deductions {money(p.deductions)} · Net {money(p.net)}
              </p>
              {p.net === "0" || p.net.startsWith("-") ? (
                <p>Carry forward until the balance is positive.</p>
              ) : (
                <>
                  {Date.parse(p.due) <= Date.parse(v.now) && (
                    <Notice text="Overdue · Batch still pending" />
                  )}
                  <button
                    disabled={!v.enabled || task.busy}
                    onClick={() =>
                      run(() =>
                        read(
                          api.POST("/admin/driver-settlements", {
                            body: {
                              driverId: p.driverId,
                              cutoff: p.cutoff,
                              net: p.net,
                              fingerprint: p.fingerprint,
                            },
                          }),
                        ),
                      )
                    }
                  >
                    Prepare mock batch · {money(p.net)}
                  </button>
                </>
              )}
            </article>
          ))}
          <h3>Statements and payment history</h3>
          {!v.batches.length && <p>No simulation batches yet.</p>}
          <Pager label="Simulation statements" {...history} count={history.rows?.length} disabled={task.busy} />
          {history.rows?.map((b) => {
            const params = { path: { id: b.id } };
            return (
              <details
                className="panel"
                key={b.id}
                onToggle={(e) => {
                  const open = e.currentTarget.open;
                  expand((ids) => (open ? [...ids, b.id] : ids.filter((id) => id !== b.id)));
                }}
              >
                <summary>
                  {b.overdue ? "Overdue · " : ""}
                  {b.status} · {money(b.net)} · Driver {b.driverId.slice(0, 8)} · {date(b.cutoff)}
                </summary>
                <div className="stack">
                  <small>Driver · {b.driverId}</small>
                  <p>
                    Due {date(b.due)} · Gross {money(b.gross)} · Deductions {money(b.deductions)}
                  </p>
                  {expanded.includes(b.id) && <Breakdown id={b.id} />}
                  {b.paidAt && (
                    <p>
                      Simulated on {date(b.paidAt)} · {b.reference}
                    </p>
                  )}
                  {b.status === "ready" && (
                    <>
                      <button
                        disabled={!v.enabled || task.busy}
                        onClick={() => {
                          if (
                            confirm(
                              "Confirm simulated payment of " +
                                money(b.net) +
                                "? No money will move.",
                            )
                          )
                            void run(() =>
                              read(
                                api.POST("/admin/driver-settlements/{id}/decision", {
                                  params,
                                  body: { action: "pay", expectedNet: b.net },
                                }),
                              ),
                            );
                        }}
                      >
                        Simulate payment
                      </button>
                      <form
                        className="stack"
                        onSubmit={(e) => {
                          const reason = field(form(e), "reason");
                          void run(() =>
                            read(
                              api.POST("/admin/driver-settlements/{id}/decision", {
                                params,
                                body: { action: "fail", reason },
                              }),
                            ),
                          );
                        }}
                      >
                        <label>
                          Test failure reason (5–250 characters)
                          <input name="reason" required minLength={5} maxLength={250} />
                        </label>
                        <button className="quiet" disabled={!v.enabled || task.busy}>
                          Simulate failure
                        </button>
                      </form>
                    </>
                  )}
                  {b.status === "failed" && (
                    <>
                      <p>{b.reason}</p>
                      <button
                        disabled={!v.enabled || task.busy}
                        onClick={() =>
                          run(() =>
                            read(
                              api.POST("/admin/driver-settlements/{id}/decision", {
                                params,
                                body: { action: "retry" },
                              }),
                            ),
                          )
                        }
                      >
                        Return batch to ready
                      </button>
                    </>
                  )}
                </div>
              </details>
            );
          })}
        </>
      )}
    </section>
  );
}
