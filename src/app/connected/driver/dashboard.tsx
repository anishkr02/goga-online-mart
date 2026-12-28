"use client";
import { useClock } from "@/lib/browser-state";
import { useState } from "react";
import { api, read, rupees } from "@/lib/nijomart/client";
import { field, form, Notice, useAction, useLoad } from "../shared";
import { Profile, Support } from "../account-tools";
const money = (n: string) => rupees(Number(n));
const date = (s: string) => new Date(s).toLocaleDateString("en-IN");
export function Dashboard() {
  const now = useClock();
  const [tab, select] = useState("Overview"),
    [offset, move] = useState(0);
  const { value: v, error, refresh } = useLoad(tab, () => read(api.GET("/driver/dashboard")));
  const history = useLoad("history" + offset + tab, () =>
    read(api.GET("/driver/history", { params: { query: { offset, limit: 10 } } })),
  );
  const task = useAction();
  const d = v?.profile;
  return (
    <section className="stack">
      <div className="line">
        {["Overview", "Trips", "Earnings", "Profile", "Help"].map((t) => (
          <button
            key={t}
            aria-pressed={t === tab}
            className={t === tab ? "" : "quiet"}
            onClick={() => select(t)}
          >
            {t}
          </button>
        ))}
      </div>
      <Notice text={error || task.error || history.error} />
      {v && d && tab === "Overview" && (
        <>
          <strong>
            {d.name || "Driver"} · {d.completed} completed ·{" "}
            {d.rating ? d.rating + " ★ (" + d.ratings + ")" : "No ratings yet"}
          </strong>
          <div className="tiles">
            {[
              ["Today · IST", v.totals.today],
              ["Last 7 days", v.totals.week],
            ].map(([label, n]) => (
              <article className="panel" key={label}>
                <small>{label}</small>
                <div className="metric">{money(n)}</div>
              </article>
            ))}
          </div>
          <small>{d.cancellations} late cancellations in 7 days</small>
          {d.lowerPriorityUntil && Date.parse(d.lowerPriorityUntil) > now && (
            <Notice
              text={"Reduced priority until " + new Date(d.lowerPriorityUntil).toLocaleString()}
            />
          )}
        </>
      )}
      {tab === "Trips" && (
        <>
          <h2>Trip history</h2>
          {history.value?.map((t) => (
            <div className="panel stack" key={t.id}>
              <strong>
                {t.kind.replace("_", " ")} · {t.status}
              </strong>
              <span>
                {t.assignedAt && date(t.assignedAt)} · {t.bags} bag units · {money(t.earned)}
              </span>
              <small>{t.reason || t.id}</small>
            </div>
          ))}
          {history.value?.length === 0 && <p>No more trips.</p>}
          <div className="line">
            <button disabled={!offset} onClick={() => move(offset - 10)}>
              Previous
            </button>
            <button disabled={history.value?.length !== 10} onClick={() => move(offset + 10)}>
              Next
            </button>
          </div>
        </>
      )}
      {tab === "Earnings" && v && (
        <>
          <h2>Net entries · {money(v.totals.lifetime)}</h2>
          <small>Awaiting a payout batch · {money(v.totals.unbatched)}</small>
          {v.ledger.map((e) => (
            <p key={e.id}>
              {date(e.createdAt)} · {e.kind} · {money(e.amount)}
            </p>
          ))}
          <h2>Payouts</h2>
          {!v.payouts.length && <p>No payout batches yet.</p>}
          {v.payouts.map((p) => (
            <details key={p.id}>
              <summary>
                {p.simulated ? "Simulation · " : ""}
                {date(p.cutoff)} · {p.status} · {money(p.net)}
              </summary>
              <p>
                Gross {money(p.gross)} · Deductions {money(p.deductions)}
              </p>
              {p.due && (
                <small>
                  Target · {new Date(p.due).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}{" "}
                  IST
                </small>
              )}
              {p.lines.map((l) => (
                <p key={l.id}>
                  {date(l.at)} · {l.kind} {l.trip?.slice(0, 8)} · {money(l.amount)}
                </p>
              ))}
              {p.reference && <small>{p.reference}</small>}
            </details>
          ))}
          <h2>Penalties</h2>
          {!v.penalties.length && <p>No penalties.</p>}
          {v.penalties.map((p) => (
            <div key={p.id}>
              {date(p.createdAt)} · {p.status} · {money(p.amount)}
              <p>{p.explanation}</p>
              {p.status === "proposed" && (
                <form
                  onSubmit={(e) => {
                    const explanation = field(form(e), "explanation");
                    void task.run(async () => {
                      await read(
                        api.POST("/driver/penalties/{id}/explain", {
                          params: { path: { id: p.id } },
                          body: { explanation },
                        }),
                      );
                      refresh();
                    });
                  }}
                >
                  <label>
                    Explanation (5–500 characters)
                    <textarea required name="explanation" minLength={5} maxLength={500} />
                  </label>
                  <button disabled={task.busy}>Submit for review</button>
                </form>
              )}
            </div>
          ))}
        </>
      )}
      {tab === "Profile" && v && d && (
        <>
          <h2>Vehicle and verification</h2>
          <p>
            {d.vehicle} · {d.registration || "No registration recorded"} · {d.capacity} bag units
          </p>
          {!v.documents.length && <p>No documents on file.</p>}
          {v.documents.map((doc, i) => (
            <p key={i}>
              {doc.type} · {doc.verifiedAt ? "Verified" : "Under review"}
            </p>
          ))}
          <Profile />
        </>
      )}
      {tab === "Help" && <Support driver />}
      <button
        className="quiet"
        onClick={() => {
          refresh();
          history.refresh();
        }}
      >
        Refresh dashboard
      </button>
    </section>
  );
}
