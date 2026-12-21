"use client";
import {DriverReviews,Destinations} from "./reviews";
import { Settlements } from "./settlements";
import { GuidedInput } from "@/components/forms/GuidedInput";
import { useEffect, useState } from "react";
import { api, read, ApiError } from "@/lib/nijomart/client";
import { Login, useDevice, useLoad, useAction, form, field, Notice } from "../shared";

function Credentials({ reauth = false, done }: { reauth?: boolean; done: () => void }) {
  const task = useAction();
  return (
    <form
      className="panel stack"
      onSubmit={(e) => {
        const d = form(e);
        const body = {
          email: field(d, "email"),
          password: String(d.get("password")),
          code: field(d, "code"),
        };
        const target = e.currentTarget;
        task.run(async () => {
          if (reauth) await read(api.POST("/admin/auth/reauthenticate", { body }));
          else await read(api.POST("/admin/auth/login", { body }));
          target.reset();
          done();
        });
      }}
    >
      <h2>{reauth ? "Verify again" : "Admin sign in"}</h2>
      <label>
        Admin email
        <GuidedInput
          maxLength={254}
          hint="Use the email from your invitation, like name@example.com."
          type="email"
          name="email"
          autoComplete="username"
          required
        />
      </label>
      <label>
        Password
        <GuidedInput
          hint="Use 12–128 characters."
          type="password"
          name="password"
          autoComplete="current-password"
          minLength={12}
          maxLength={128}
          required
        />
      </label>
      <label>
        Authenticator code
        <GuidedInput
          name="code"
          digits={6}
          required
          autoComplete="one-time-code"
          hint="Enter the current 6 digits from your authenticator app, including any leading zero."
        />
      </label>
      <Notice text={task.error} />
      <button disabled={task.busy}>{reauth ? "Verify again" : "Sign in as admin"}</button>
    </form>
  );
}
function Enrollment() {
  const { user } = useDevice();
  const task = useAction();
  const [pending, start] = useState<{ token: string; secret: string }>();
  const [complete, finish] = useState(false);
  return (
    <details className="panel">
      <summary>Activate an invitation</summary>
      {user === null ? (
        <Login />
      ) : (
        user && (
          <div className="stack">
            <p>
              Verified device account
              <br />
              <code>{user.userId}</code>
            </p>
            {complete ? (
              <p className="success">
                Account activated. Wait for the next authenticator code and sign in.
              </p>
            ) : pending ? (
              <form
                className="stack"
                onSubmit={(e) => {
                  const d = form(e);
                  task.run(async () => {
                    await read(
                      api.POST("/admin/auth/activate", {
                        body: {
                          token: pending.token,
                          password: String(d.get("password")),
                          code: field(d, "code"),
                        },
                      }),
                    );
                    start(undefined);
                    finish(true);
                  });
                }}
              >
                <p>
                  In your authenticator app, add a time-based account using this private key. Keep
                  this page open and the key private. The code changes every 30 seconds.
                </p>
                <code>{pending.secret}</code>
                <label>
                  New admin password
                  <GuidedInput
                    hint="Use 12–128 characters."
                    name="password"
                    type="password"
                    minLength={12}
                    maxLength={128}
                    required
                    autoComplete="new-password"
                  />
                </label>
                <label>
                  First authenticator code
                  <GuidedInput
                    name="code"
                    digits={6}
                    required
                    autoComplete="one-time-code"
                    hint="Enter the current 6 digits from your authenticator app, including any leading zero."
                  />
                </label>
                <button disabled={task.busy}>Activate account</button>
              </form>
            ) : (
              <form
                className="stack"
                onSubmit={(e) => {
                  const token = field(form(e), "token");
                  task.run(async () => {
                    const result = await read(api.POST("/admin/auth/enroll", { body: { token } }));
                    start({ token, secret: result.secret });
                  });
                }}
              >
                <label>
                  Invitation token
                  <GuidedInput
                    pattern="[A-Za-z0-9_\x2D]{43}"
                    minLength={43}
                    maxLength={43}
                    hint="Paste the 43-character token from your admin invitation."
                    name="token"
                    type="password"
                    autoComplete="off"
                    required
                  />
                </label>
                <button disabled={task.busy}>Set up authenticator</button>
              </form>
            )}
            <Notice text={task.error} />
          </div>
        )
      )}
    </details>
  );
}
function ShopReview({ done }: { done: () => void }) {
  const queue = useLoad("pending", () =>
    read(api.GET("/admin/shops", { params: { query: { status: "pending_verification" } } })),
  );
  const task = useAction();
  const update = () => {
    queue.refresh();
    done();
  };
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Shop applications</h2>
        <button className="quiet" onClick={queue.refresh}>
          Refresh applications
        </button>
      </div>
      <Notice text={queue.error || task.error} />
      {queue.value?.shops.length === 0 && <p>No applications waiting.</p>}
      {queue.value?.shops.map((s) => {
        const params = { path: { id: s.shopId } };
        return (
          <article key={s.shopId} className="row stack">
            <h3>{s.name}</h3>
            <p>
              {s.addressText} · {s.ownerPhone}
            </p>
            <div className="line">
              <button
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    await read(api.POST("/admin/shops/{id}/approve", { params }));
                    update();
                  })
                }
              >
                Approve shop
              </button>
              <form
                className="line"
                onSubmit={(e) => {
                  const reason = field(form(e), "reason");
                  task.run(async () => {
                    await read(api.POST("/admin/shops/{id}/reject", { params, body: { reason } }));
                    update();
                  });
                }}
              >
                <input
                  aria-label="Reason for rejection"
                  name="reason"
                  placeholder="Reason for rejection (5–500 characters)"
                  maxLength={500}
                  required
                  minLength={5}
                />
                <button className="danger" disabled={task.busy}>
                  Reject
                </button>
              </form>
            </div>
          </article>
        );
      })}
    </section>
  );
}
function Dashboard({ canReview }: { canReview: boolean }) {
  const result = useLoad("metrics", () => read(api.GET("/admin/dashboard")));
  const d = result.value;
  const metrics = d
    ? [
        ["Orders today", d.orders.placedToday],
        ["Active orders", d.orders.active],
        ["Buyers today", d.customers?.uniqueBuyersToday],
        ["Open issues", d.openIssues],
        ["Shops pending", d.operations?.shopsPending],
        ["Paused shops", d.operations?.shopsPaused],
        ["Pending fines", d.operations?.pendingFines],
        ["Driver applications", d.operations?.driversPending],
        ["Recently online", d.operations?.driversOnlineRecent],
        ["Pending refunds", d.finance?.pendingRefunds],
        ["Failed refunds", d.finance?.failedRefunds],
        ["Payouts ready", d.finance?.readyPayouts],
        ["Captured today", d.finance && asMoney(d.finance.grossCapturedTodayPaise)],
        ["Awaiting refund", d.finance && asMoney(d.finance.pendingRefundPaise)],
      ]
    : [];
  return (
    <div className="stack">
      <div className="line spread">
        <h2>Today in Gogamukh</h2>
        <button onClick={result.refresh} className="quiet">
          Refresh metrics
        </button>
      </div>
      <Notice text={result.error} />
      <div className="tiles">
        {metrics.map(
          ([label, value]) =>
            value !== undefined && (
              <article className="panel" key={label}>
                <small>{label}</small>
                <div className="metric">{value}</div>
              </article>
            ),
        )}
      </div>
      {canReview && <Dispatch />}
      {canReview && <ShopReview done={result.refresh} />}
    </div>
  );
}
function asMoney(paise: string) {
  const digits = paise.padStart(3, "0");
  return "₹" + BigInt(digits.slice(0, -2)).toLocaleString("en-IN") + "." + digits.slice(-2);
}
export default function Admin() {
  const me = useLoad("admin", async () => {
    try {
      return await read(api.GET("/admin/auth/me"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  });
  const task = useAction();
  const roles = me.value?.roles ?? [];
  return (
    <div className="stack">
      <h1>Admin desk</h1>
      <Notice text={me.error || task.error} />
      {me.value === null ? (
        <div className="columns">
          <Credentials done={me.refresh} />
          <Enrollment />
        </div>
      ) : (
        me.value && (
          <>
            <div className="line spread">
              <p>Signed in · {roles.join(", ")}</p>
              <button
                className="quiet"
                onClick={() =>
                  task.run(async () => {
                    try {
                      await read(api.POST("/admin/auth/logout"));
                    } catch (e) {
                      if (!(e instanceof ApiError && e.status === 401)) throw e;
                    }
                    me.refresh();
                  })
                }
                disabled={task.busy}
              >
                Sign out of admin
              </button>
            </div>
            <details>
              <summary>Refresh verification</summary>
              <Credentials reauth done={me.refresh} />
            </details>
            <Dashboard canReview={roles.includes("super") || roles.includes("operations")} />
            {(roles.includes("super") || roles.includes("operations")) && <DriverReviews/>}
            {(roles.includes("super") || roles.includes("finance")) && <Destinations/>}
            {(roles.includes("super") || roles.includes("finance")) && <Settlements />}
            {(roles.includes("super")||roles.includes("operations")||roles.includes("support")) && <SupportQueue/>}
          </>
        )
      )}
    </div>
  );
}

function AssignDriver({ id, done }: { id: string; done: () => void }) {
  const params = { path: { id } };
  const task = useAction();
  const { value, error, refresh } = useLoad(id, () =>
    read(api.GET("/admin/dispatch/{id}/drivers", { params })),
  );
  return (
    <section className="stack">
      <div className="line spread">
        <strong>Eligible drivers</strong>
        <button className="quiet" onClick={refresh}>Refresh list</button>
      </div>
      <Notice text={task.error || error} />
      {value?.length === 0 && <p>No eligible drivers online. Refresh or offer again.</p>}
      {value?.map((d) => (
        <div className="line spread" key={d.id}>
          <span>{d.name || "Driver"} · {d.id.slice(0, 8)} · {d.metres} m to pickup</span>
          <button
            disabled={task.busy}
            onClick={() => {
              if (!confirm("Assign this trip to " + (d.name || d.id) + "?")) return;
              void task.run(async () => {
                try {
                  await read(api.POST("/admin/dispatch/{id}/assign", {
                    params, body: { driverId: d.id },
                  }));
                } finally {
                  done();
                  refresh();
                }
              });
            }}
          >
            Assign driver
          </button>
        </div>
      ))}
    </section>
  );
}

function Dispatch() {
  const [selected, select] = useState("");
  const { value, error, refresh } = useLoad("dispatch", () => read(api.GET("/admin/dispatch")));
  const task = useAction();
  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden) refresh();
    }, 10000);
    return () => clearInterval(t);
  }, [refresh]);
  return (
    <section className="panel stack">
      <div className="line spread">
        <h2>Live dispatch</h2>
        <button className="quiet" onClick={refresh}>
          Refresh trips
        </button>
      </div>
      <Notice text={error || task.error} />
      {value?.length === 0 && <p>No open trips</p>}
      {value?.map((t) => (
        <div key={t.id} className="stack">
          <strong>
            {t.escalatedAt ? "No driver accepted" : t.status.replace("_", " ")} · Round {t.round}
          </strong>
          <small>Order {t.orderId}</small>
          {t.driverId && <small>Driver {t.driverId}</small>}
          {t.escalatedAt && (
            <>
              <button className="quiet" onClick={() => select(selected === t.id ? "" : t.id)}>
                {selected === t.id ? "Hide drivers" : "Choose a driver"}
              </button>
              {selected === t.id && <AssignDriver id={t.id} done={refresh} />}
            </>
          )}
          {t.escalatedAt && (
            <button
              disabled={task.busy}
              onClick={() =>
                task.run(async () => {
                  await read(
                    api.POST("/admin/dispatch/{id}/retry", { params: { path: { id: t.id } } }),
                  );
                  refresh();
                })
              }
            >
              Offer again
            </button>
          )}
        </div>
      ))}
    </section>
  );
}

function SupportQueue(){
 const {value,error,refresh}=useLoad('support',()=>read(api.GET('/admin/support')));
 const task=useAction();
 return <section className="panel stack"><div className="line spread"><h2>Customer and driver support</h2><button className="quiet" onClick={refresh}>Refresh queue</button></div>
 <Notice text={error||task.error}/>{value?.length===0&&<p>No unanswered requests.</p>}
 {value?.map(t=><form className="stack" key={t.id} onSubmit={e=>{
 const response=field(form(e),'response');
 void task.run(async()=>{await read(api.POST('/admin/support/{id}/answer',{params:{path:{id:t.id}},body:{response}}));refresh()})
 }}><strong>{t.audience} · {t.topic}</strong><p>{t.message}</p>
 <label>Reply (2–1,000 characters)<textarea required minLength={2} maxLength={1000} name="response"/></label>
 <button disabled={task.busy}>Answer and close</button></form>)}</section>
}
