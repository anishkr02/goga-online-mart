"use client";
import { Pager, useAdminList } from "./pagination";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { field, form, Notice, useAction } from "../shared";

export function OnboardingPanel() {
  const list = useAdminList("admin-onboarding", (query) =>
    read(api.GET("/admin/onboarding/applications", { params: { query } })),
  );
  const task = useAction();
  const [role, setRole] = useState<"seller" | "driver">("seller");
  const [ok, setOk] = useState("");
  const [issued, setIssued] = useState<{ name: string; role: string; code: string; expiresAt: string } | null>(null);
  const [closeId, setCloseId] = useState<{ id: string; version: number; action: "reject" | "cancel" } | null>(null);
  const apps = list.value?.applications ?? [];

  return (
    <div className="stack">
      <section className="panel stack">
        <div className="line spread">
          <div>
            <h2>Create seller or driver application</h2>
            <p>Manually onboard a shop owner or delivery partner and issue their one-time activation code.</p>
          </div>
        </div>
        <Notice text={task.error} />
        {ok && <p className="success" role="status">{ok}</p>}
        {issued && (
          <div className="adm-code-box" role="status">
            <strong>Activation code issued for {issued.name} ({issued.role})</strong>
            <code>{issued.code}</code>
            <small>
              Expires {new Date(issued.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}.{" "}
              {issued.role === "seller" && (
                <>Seller link: <code>/connected/seller?code={issued.code}</code></>
              )}
              {issued.role === "driver" && (
                <>Driver link: <code>/connected/driver?code={issued.code}</code></>
              )}
            </small>
            <div className="line">
              <button
                type="button"
                className="quiet"
                onClick={() => void navigator.clipboard?.writeText(issued.code)}
              >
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
            const target = e.currentTarget;
            setOk("");
            void task.run(async () => {
              const phone = field(d, "phone");
              const fullName = field(d, "fullName");
              const email = field(d, "email") || undefined;
              const body =
                role === "seller"
                  ? {
                      role: "seller" as const,
                      phone,
                      fullName,
                      email,
                      loginId: field(d, "loginId").toLowerCase(),
                      shop: {
                        name: field(d, "shopName"),
                        addressText: field(d, "addressText"),
                        lat: Number(field(d, "lat")),
                        lng: Number(field(d, "lng")),
                      },
                    }
                  : {
                      role: "driver" as const,
                      phone,
                      fullName,
                      email,
                      vehicleType: field(d, "vehicleType") as "tum_tum" | "bike" | "scooty" | "cycle",
                    };
              await read(api.POST("/admin/onboarding/applications", { body }));
              target.reset();
              setOk(`Application created for ${fullName}.`);
              list.refresh();
            });
          }}
        >
          <div className="adm-grid-2">
            <label>
              Role
              <select value={role} onChange={(e) => setRole(e.target.value as "seller" | "driver")}>
                <option value="seller">Seller (shop owner)</option>
                <option value="driver">Driver (delivery partner)</option>
              </select>
            </label>
            <label>
              Mobile number (10 digits)
              <input name="phone" required placeholder="9876543210" />
            </label>
            <label>
              Full name
              <input name="fullName" required maxLength={120} placeholder="Owner or driver name" />
            </label>
            <label>
              Email {role === "driver" ? "(required)" : "(optional)"}
              <input name="email" type="email" required={role === "driver"} maxLength={254} placeholder="name@example.com" />
            </label>
            {role === "seller" ? (
              <>
                <label>
                  Seller login ID (5–24 lowercase chars)
                  <input name="loginId" required minLength={5} maxLength={24} placeholder="e.g. gogamukh.books" />
                </label>
                <label>
                  Shop name
                  <input name="shopName" required minLength={2} maxLength={120} placeholder="e.g. Gogamukh Books" />
                </label>
                <label>
                  Shop address
                  <input name="addressText" required minLength={5} maxLength={300} placeholder="Main Road, Gogamukh" />
                </label>
                <div className="adm-grid-2">
                  <label>
                    Latitude
                    <input name="lat" type="number" step="any" required defaultValue="27.496" />
                  </label>
                  <label>
                    Longitude
                    <input name="lng" type="number" step="any" required defaultValue="94.501" />
                  </label>
                </div>
              </>
            ) : (
              <label>
                Vehicle type
                <select name="vehicleType" defaultValue="bike">
                  <option value="bike">Bike</option>
                  <option value="scooty">Scooty</option>
                  <option value="tum_tum">Tum Tum</option>
                  <option value="cycle">Cycle</option>
                </select>
              </label>
            )}
          </div>
          <div>
            <button disabled={task.busy}>Create application</button>
          </div>
        </form>
      </section>

      <section className="panel stack">
        <div className="line spread">
          <h2>Onboarding applications</h2>
          <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
        </div>
        <Notice text={list.error} />
        <Pager label="Onboarding applications" page={list.page} count={list.value ? apps.length : undefined} disabled={task.busy} onMove={() => setCloseId(null)} />
        {!list.value ? (
          <p>Loading applications…</p>
        ) : apps.length === 0 ? (
          <p>No onboarding applications yet.</p>
        ) : (
          apps.map((a) => {
            const params = { path: { id: a.id } };
            return (
              <article className="row stack" key={a.id}>
                <div className="line spread">
                  <div>
                    <h3>{a.fullName} · {a.role}</h3>
                    <p>
                      {a.phone}
                      {a.loginId ? ` · Login ID: ${a.loginId}` : ""}
                      {a.email ? ` · ${a.email}` : ""}
                      {` · v${a.version}`}
                    </p>
                  </div>
                  <span className={"adm-pill " + (a.status === "approved" ? "ok" : a.status === "rejected" || a.status === "cancelled" ? "danger" : "warn")}>
                    {a.status.replaceAll("_", " ")}
                  </span>
                </div>
                <div className="line">
                  {a.status === "pending" && (
                    <button
                      type="button"
                      disabled={task.busy}
                      onClick={() =>
                        void task.run(async () => {
                          await read(
                            api.POST("/admin/onboarding/applications/{id}/verify", {
                              params,
                              body: { version: a.version, documentsVerified: true, phoneVerified: true },
                            }),
                          );
                          setOk(`Verified ${a.fullName}.`);
                          list.refresh();
                        })
                      }
                    >
                      Mark verified
                    </button>
                  )}
                  {a.status === "verified" && (
                    <form
                      className="line"
                      onSubmit={(e) => {
                        const emergencyReason = String(new FormData(e.currentTarget).get("emergencyReason") ?? "").trim();
                        e.preventDefault();
                        void task.run(async () => {
                          await read(
                            api.POST("/admin/onboarding/applications/{id}/approve", {
                              params,
                              body: { version: a.version, ...(emergencyReason ? { emergencyReason } : {}) },
                            }),
                          );
                          setOk(`Approved ${a.fullName}. You can now issue their activation code.`);
                          list.refresh();
                        });
                      }}
                    >
                      <input
                        name="emergencyReason"
                        minLength={5}
                        maxLength={500}
                        aria-label="Emergency approval reason"
                        placeholder="Only if you verified it yourself (super admin): reason"
                      />
                      <button disabled={task.busy}>Approve</button>
                    </form>
                  )}
                  {a.status === "approved" && (
                    <button
                      type="button"
                      disabled={task.busy}
                      onClick={() =>
                        void task.run(async () => {
                          const res = await read(
                            api.POST("/admin/onboarding/applications/{id}/activation", {
                              params,
                              body: { version: a.version },
                            }),
                          );
                          setIssued({ name: a.fullName, role: a.role, code: res.code, expiresAt: res.expiresAt });
                          list.refresh();
                        })
                      }
                    >
                      Issue activation code
                    </button>
                  )}
                  {a.noticePending && (
                    <button
                      type="button"
                      className="quiet"
                      disabled={task.busy}
                      onClick={() =>
                        void task.run(async () => {
                          await read(api.POST("/admin/onboarding/applications/{id}/notice-sent", { params }));
                          setOk(`Marked notice sent for ${a.fullName}.`);
                          list.refresh();
                        })
                      }
                    >
                      Mark notice sent
                    </button>
                  )}
                  {["pending", "verified", "approved"].includes(a.status) && (
                    <>
                      {a.status !== "approved" && (
                        <button
                          type="button"
                          className="danger"
                          disabled={task.busy}
                          onClick={() => setCloseId({ id: a.id, version: a.version, action: "reject" })}
                        >
                          Reject
                        </button>
                      )}
                      <button
                        type="button"
                        className="quiet"
                        disabled={task.busy}
                        onClick={() => setCloseId({ id: a.id, version: a.version, action: "cancel" })}
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
                {a.role === "driver" && a.status === "activated" && a.userId &&
                  (a.driverStatus === "pending" || a.driverStatus === "approved") && (
                    <DriverApproval
                      userId={a.userId}
                      cycle={a.vehicleType === "cycle"}
                      approved={a.driverStatus === "approved"}
                      validUntil={a.documentsValidUntil}
                      done={() => {
                        setOk(`Saved driver approval for ${a.fullName}.`);
                        list.refresh();
                      }}
                    />
                  )}
                {closeId?.id === a.id && (
                  <form
                    className="line"
                    onSubmit={(e) => {
                      const reason = field(form(e), "reason");
                      void task.run(async () => {
                        const path =
                          closeId.action === "reject"
                            ? "/admin/onboarding/applications/{id}/reject"
                            : "/admin/onboarding/applications/{id}/cancel";
                        await read(api.POST(path, { params, body: { version: closeId.version, reason } }));
                        setCloseId(null);
                        setOk(`Application ${closeId.action === "reject" ? "rejected" : "cancelled"}.`);
                        list.refresh();
                      });
                    }}
                  >
                    <input name="reason" required minLength={5} maxLength={500} placeholder="Reason (5–500 characters)" />
                    <button className="danger" disabled={task.busy}>Confirm {closeId.action}</button>
                    <button type="button" className="quiet" onClick={() => setCloseId(null)}>Never mind</button>
                  </form>
                )}
              </article>
            );
          })
        )}
      </section>
    </div>
  );
}

function DriverApproval({ userId, cycle, approved, validUntil, done }: {
  userId: string; cycle: boolean; approved: boolean; validUntil: string | null; done: () => void;
}) {
  const task = useAction();
  return (
    <details>
      <summary>
        {approved ? `Driver approved${validUntil ? ` · documents valid until ${validUntil}` : ""} · update` : "Approve driver"}
      </summary>
      <form
        className="stack"
        onSubmit={(e) => {
          const d = form(e);
          void task.run(async () => {
            await read(
              api.POST("/admin/onboarding/drivers/{id}/approve", {
                params: { path: { id: userId } },
                body: {
                  documentsChecked: true,
                  vehicleNumber: field(d, "vehicleNumber").replace(/[\s-]/g, "").toUpperCase() || undefined,
                  validUntil: field(d, "validUntil") || undefined,
                  reason: field(d, "reason"),
                },
              }),
            );
            done();
          });
        }}
      >
        <p>The driver must have verified their email. Do not upload or type document numbers here.</p>
        <div className="adm-grid-2">
          {!cycle && (
            <label>
              Vehicle registration
              <input name="vehicleNumber" required maxLength={20} placeholder="AS22AB1234" />
            </label>
          )}
          <label>
            {cycle ? "ID valid until (optional)" : "Earliest document expiry"}
            <input name="validUntil" type="date" required={!cycle} />
          </label>
          <label>
            What you checked (5–500 characters)
            <input name="reason" required minLength={5} maxLength={500} placeholder="Licence and ID seen in person" />
          </label>
        </div>
        <label className="line">
          <input type="checkbox" required style={{ width: "auto" }} />
          I saw the original documents.
        </label>
        <Notice text={task.error} />
        <div>
          <button disabled={task.busy}>{approved ? "Save documents" : "Approve driver"}</button>
        </div>
      </form>
    </details>
  );
}

export function PhoneVerificationsPanel() {
  const list = useAdminList("admin-phone-verif", (query) =>
    read(api.GET("/admin/customer-phone-verifications", { params: { query } })),
  );
  const task = useAction();
  const [ok, setOk] = useState("");
  const rows = list.value ?? [];

  return (
    <section className="panel stack">
      <div className="line spread">
        <div>
          <h2>Customer WhatsApp phone verifications</h2>
          <p>Approve customers after verifying their NIJO VERIFY message on WhatsApp.</p>
        </div>
        <button type="button" className="quiet" onClick={list.refresh}>Refresh</button>
      </div>
      <Notice text={list.error || task.error} />
      <Pager label="Phone verifications" page={list.page} count={list.value ? rows.length : undefined} disabled={task.busy} />
      {ok && <p className="success" role="status">{ok}</p>}
      {!list.value ? (
        <p>Loading requests…</p>
      ) : rows.length === 0 ? (
        <p>No pending phone verification requests.</p>
      ) : (
        rows.map((r) => (
          <form
            className="row stack"
            key={r.id}
            onSubmit={(e) => {
              const d = form(e);
              const senderPhone = field(d, "senderPhone");
              const code = field(d, "code");
              void task.run(async () => {
                await read(
                  api.POST("/admin/customer-phone-verifications/{id}/approve", {
                    params: { path: { id: r.id } },
                    body: { senderPhone, code },
                  }),
                );
                setOk(`Verified phone ${r.phone}.`);
                list.refresh();
              });
            }}
          >
            <div>
              <h3>{r.fullName || "Customer"} · {r.phone}</h3>
              <p>Expires {new Date(r.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</p>
            </div>
            <div className="adm-grid-2">
              <label>
                WhatsApp sender phone
                <input name="senderPhone" required defaultValue={r.phone} placeholder="Sender phone from WhatsApp" />
              </label>
              <label>
                Code received on WhatsApp
                <input name="code" required minLength={4} maxLength={12} placeholder="Code from NIJO VERIFY message" />
              </label>
            </div>
            <div>
              <button disabled={task.busy}>Approve phone</button>
            </div>
          </form>
        ))
      )}
    </section>
  );
}

export function ThrottleClearPanel() {
  const task = useAction();
  const [ok, setOk] = useState("");
  return (
    <section className="panel stack">
      <h2>Unlock throttled login</h2>
      <p>Clear failed login limits for a phone number after verifying the person&apos;s identity.</p>
      <Notice text={task.error} />
      {ok && <p className="success" role="status">{ok}</p>}
      <form
        className="stack"
        onSubmit={(e) => {
          const d = form(e);
          const target = e.currentTarget;
          setOk("");
          void task.run(async () => {
            const identifier = field(d, "identifier");
            const reason = field(d, "reason");
            await read(api.POST("/admin/auth-throttle/clear", { body: { identifier, reason } }));
            target.reset();
            setOk(`Cleared login throttle for ${identifier}.`);
          });
        }}
      >
        <div className="adm-grid-2">
          <label>
            Phone number
            <input name="identifier" required minLength={5} maxLength={120} placeholder="e.g. 9876543210" />
          </label>
          <label>
            Reason (5–500 chars)
            <input name="reason" required minLength={5} maxLength={500} placeholder="Verified owner over phone call" />
          </label>
        </div>
        <div>
          <button disabled={task.busy}>Clear throttle</button>
        </div>
      </form>
    </section>
  );
}
