"use client";
import Image from "next/image";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { useLoad, useAction, Notice, form, field } from "../shared";
function Pages({
  offset,
  set,
  count,
}: {
  offset: number;
  set: (v: number) => void;
  count: number;
}) {
  return (
    <div className="line">
      {offset > 0 && (
        <button className="quiet" onClick={() => set(offset - 10)}>
          Previous page
        </button>
      )}
      {count === 10 && (
        <button className="quiet" onClick={() => set(offset + 10)}>
          Next page
        </button>
      )}
    </div>
  );
}
function Picture({ id, type }: { id: string; type: string }) {
  const [image, set] = useState("");
  const task = useAction();
  return (
    <div className="stack">
      <button
        className="quiet"
        disabled={task.busy}
        onClick={() =>
          image
            ? set("")
            : task.run(async () => {
                const data = await read(
                  api.GET("/admin/driver-documents/{id}", { params: { path: { id } } }),
                );
                set(data.image);
              })
        }
      >
        {image ? "Hide" : "Inspect"} {type.replaceAll("_", " ")}
      </button>
      <Notice text={task.error} />
      {image && (
        <Image
          unoptimized
          width={600}
          height={400}
          alt={"Demo " + type}
          src={"data:image/jpeg;base64," + image}
        />
      )}
    </div>
  );
}
const actions = {
  approve: "Approve driver and vehicle",
  reject: "Reject and request changes",
  suspend: "Suspend driver",
  reactivate: "Reactivate driver",
  reapply: "Return for new documents",
};
type Action = keyof typeof actions;
type Status = "pending" | "approved" | "suspended";
export function DriverReviews() {
  const [status, set] = useState<Status>("pending"),
    [offset, move] = useState(0),
    [notice, tell] = useState("");
  const task = useAction();
  const { value, error, refresh } = useLoad(status + offset, () =>
    read(api.GET("/admin/driver-reviews", { params: { query: { status, limit: 10, offset } } })),
  );
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Driver applications</h2>
        <button className="quiet" onClick={refresh}>
          Refresh drivers
        </button>
      </div>
      <p>
        Local review · Inspect each sample and check vehicle details. Use Refresh verification above
        if prompted.
      </p>
      <div className="line">
        {(["pending", "approved", "suspended"] as const).map((s) => (
          <button
            key={s}
            aria-pressed={status === s}
            className={status === s ? "" : "quiet"}
            onClick={() => {
              set(s);
              move(0);
              tell("");
            }}
          >
            {s[0].toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>
      <Notice text={error || task.error} />
      {notice && <p role="status">{notice}</p>}
      {value?.length === 0 && <p>No {status} applications on this page.</p>}
      {value?.map((d) => {
        const available: Action[] =
          status === "pending"
            ? d.state === "submitted"
              ? ["approve", "reject"]
              : []
            : status === "approved"
              ? ["suspend"]
              : ["reactivate", "reapply"];
        return (
          <details className="panel" key={d.version}>
            <summary>
              {d.name || "Driver"} · {d.vehicle} · {d.state}{" "}
              {d.documents.some((x) => x.alert) && " · Check expiry"}
            </summary>
            <div className="stack">
              <small>Driver · {d.id}</small>
              <p>
                Email {d.emailVerified ? "verified" : "pending"} ·{" "}
                {d.registration || (d.motor ? "No vehicle number" : "Cycle")}
              </p>
              <p>
                {d.completed} completed · {d.cancellations} late cancellations in 7 days ·{" "}
                {d.rating ? d.rating + " ★ from " + d.ratings : "No ratings"}
              </p>
              {d.note && <p>Previous decision · {d.note}</p>}
              {d.documents.map((x) => (
                <div key={x.id}>
                  <Picture type={x.type} id={x.id} />
                  {x.expiry && (
                    <small>
                      Expires {x.expiry} · {x.alert || "Current"}
                    </small>
                  )}
                </div>
              ))}
              {!available.length ? (
                <p>Waiting for the driver to submit documents.</p>
              ) : (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    const data = form(e),
                      action = field(data, "action") as Action,
                      reason = field(data, "reason");
                    if (!confirm(actions[action] + " for " + (d.name || d.id) + "?")) return;
                    tell("");
                    void task.run(async () => {
                      await read(
                        api.POST("/admin/driver-reviews/{id}/decision", {
                          params: { path: { id: d.id } },
                          body: { version: d.version, action, reason },
                        }),
                      );
                      tell("Decision saved for " + (d.name || d.id));
                      refresh();
                    });
                  }}
                >
                  <label>
                    Decision
                    <select required name="action" defaultValue="">
                      <option disabled value="">
                        Choose a decision
                      </option>
                      {available.map((a) => (
                        <option value={a} key={a}>
                          {actions[a]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Reason visible to driver (5–250 characters)
                    <textarea name="reason" minLength={5} maxLength={250} required />
                  </label>
                  <button disabled={task.busy}>Record decision</button>
                </form>
              )}
            </div>
          </details>
        );
      })}
      <Pages offset={offset} set={move} count={value?.length || 0} />
    </section>
  );
}
export function Destinations() {
  const [offset, move] = useState(0),
    task = useAction();
  const { value, error, refresh } = useLoad(String(offset), () =>
    read(api.GET("/admin/demo-destinations", { params: { query: { offset, limit: 10 } } })),
  );
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Payout verification</h2>
        <button className="quiet" onClick={refresh}>
          Refresh destinations
        </button>
      </div>
      <p>Simulate a ₹1 check on a fictional destination. No money moves.</p>
      <Notice text={error || task.error} />
      {value?.length === 0 && <p>No demo destinations on this page.</p>}
      {value?.map((d) => (
        <article key={d.id} className="stack">
          <strong>
            {d.kind.toUpperCase()} · {d.last4} ·{" "}
            {d.verifiedAt ? "Mock verified" : d.failed ? "Failed" : "Pending"}
          </strong>
          <small>Driver · {d.driverId}</small>
          {d.reference ? (
            <small>{d.reference}</small>
          ) : (
            <div className="line">
              {(["success", "failed"] as const).map((result) => (
                <button
                  disabled={task.busy}
                  className={result === "failed" ? "quiet" : ""}
                  key={result}
                  onClick={() =>
                    task.run(async () => {
                      await read(
                        api.POST("/admin/demo-destinations/{id}/test", {
                          params: { path: { id: d.id } },
                          body: { result },
                        }),
                      );
                      refresh();
                    })
                  }
                >
                  {result === "success" ? "Simulate success" : "Simulate failure"}
                </button>
              ))}
            </div>
          )}
        </article>
      ))}
      <Pages offset={offset} set={move} count={value?.length || 0} />
    </section>
  );
}
