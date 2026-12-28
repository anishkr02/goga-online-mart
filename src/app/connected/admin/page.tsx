"use client";
import { Pager, useLocalPage } from "./pagination";
import Link from "next/link";
import { DriverReviews, Destinations } from "./reviews";
import { Settlements } from "./settlements";
import { OnboardingPanel, PhoneVerificationsPanel, ThrottleClearPanel } from "./onboarding";
import { AttemptsPanel, FinesPanel, IssuesPanel, OrdersPanel, RefundsPanel } from "./operations";
import { AuditLogPanel, DailyReportPanel, SellerBillsPanel, SettingsPanel } from "./finance";
import { CustomerLoginCodesPanel, RecoveryCasesPanel } from "./recovery";
import { GuidedInput } from "@/components/forms/GuidedInput";
import { useEffect, useState } from "react";
import { api, read, ApiError } from "@/lib/nijomart/client";
import { Login, useDevice, useLoad, useAction, form, field, Notice } from "../shared";
import { DriverPayoutsPanel, OffboardingPanel, PayoutDestinationsPanel } from "./driver-money";
import "./admin.css";
import { useLiveLoad } from "../driver/live";

type AdminTab = "overview" | "onboarding" | "recovery" | "phones" | "orders" | "dispatch" | "attempts" | "issues" | "fines" | "refunds" | "shops" | "drivers" | "finance" | "payouts" | "leaving" | "reports" | "support" | "settings" | "audit" | "security";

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
  const local = useLocalPage(queue.value?.shops);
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
      <Pager label="Shop reviews" {...local} count={local.rows?.length} disabled={task.busy} />
      {local.rows?.map((s) => {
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
                onClick={() => {
                  if (!confirm("Approve " + s.name + "?")) return;
                  void task.run(async () => {
                    await read(api.POST("/admin/shops/{id}/approve", { params }));
                    update();
                  });
                }}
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
  const [tab, setTab] = useState<AdminTab>("overview");
  const task = useAction();
  const roles = me.value?.roles ?? [];
  const canOps = roles.includes("super") || roles.includes("operations");
  const canFinance = roles.includes("super") || roles.includes("finance");
  const canSupport = canOps || roles.includes("support");

  const tabs: { id: AdminTab; label: string; show: boolean }[] = [
    { id: "overview", label: "Overview", show: true },
    { id: "onboarding", label: "Onboarding", show: canOps },
    { id: "recovery", label: "Recovery & codes", show: canOps },
    { id: "phones", label: "Verify phones", show: canOps },
    { id: "orders", label: "Orders", show: canOps },
    { id: "dispatch", label: "Dispatch", show: canOps },
    { id: "attempts", label: "Attempts", show: canOps },
    { id: "issues", label: "Issues", show: canOps || canSupport },
    { id: "fines", label: "Fines", show: canOps },
    { id: "refunds", label: "Refunds", show: canFinance || canOps },
    { id: "shops", label: "Shops", show: canOps },
    { id: "drivers", label: "Drivers", show: canOps },
    { id: "payouts", label: "Driver payouts", show: canFinance },
    { id: "leaving", label: "Leaving", show: canOps || canFinance },
    { id: "finance", label: "Finance", show: canFinance },
    { id: "reports", label: "Reports", show: canFinance },
    { id: "support", label: "Support", show: canSupport },
    { id: "settings", label: "Settings", show: roles.includes("super") },
    { id: "audit", label: "Audit log", show: roles.includes("super") },
    { id: "security", label: "Security", show: true },
  ];

  return (
    <div className="admin-page">
      <header className="adm-top">
        <div className="adm-top-inner">
          <Link href="/" className="adm-brand" aria-label="NijoMart home">
            <strong>NijoMart</strong>
            <span>Gogamukh · Admin Desk</span>
          </Link>
          <div className="adm-top-actions">
            <Link href="/" className="adm-top-btn">Back to market</Link>
            {me.value && (
              <button
                type="button"
                className="adm-top-btn"
                disabled={task.busy}
                onClick={() =>
                  void task.run(async () => {
                    try {
                      await read(api.POST("/admin/auth/logout"));
                    } catch (e) {
                      if (!(e instanceof ApiError && e.status === 401)) throw e;
                    }
                    me.refresh();
                  })
                }
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>
      <div className="adm-awning" aria-hidden="true" />
      <main className="adm-main">
        <Notice text={me.error || task.error} />
        {me.value === null ? (
          <div className="stack">
            <h1>Admin sign in</h1>
            <div className="columns">
              <Credentials done={me.refresh} />
              <Enrollment />
            </div>
          </div>
        ) : (
          me.value && (
            <div className="adm-workspace">
              <aside className="adm-sidebar" aria-label="Admin navigation">
                <div className="adm-sidebar-label">Admin desk</div>
                <nav className="adm-nav">
                  {tabs
                    .filter((t) => t.show)
                    .map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        aria-current={tab === t.id ? "page" : undefined}
                        onClick={() => setTab(t.id)}
                      >
                        {t.label}
                      </button>
                    ))}
                </nav>
              </aside>
              <div className="adm-content">
                <div className="line spread">
                  <p>Signed in · <strong>{roles.join(", ")}</strong></p>
                </div>
                {tab !== "security" && (
                  <details className="panel">
                    <summary>Action says “Forbidden”? Verify again</summary>
                    <p>Some actions need an authenticator code from the last few minutes. Verify here, then retry. You stay on this screen.</p>
                    <Credentials reauth done={me.refresh} />
                  </details>
                )}
                {tab === "overview" && <Dashboard canReview={canOps} />}
                {tab === "onboarding" && canOps && <OnboardingPanel />}
                {tab === "recovery" && canOps && (
                  <div className="stack">
                    <RecoveryCasesPanel />
                    <CustomerLoginCodesPanel />
                  </div>
                )}
                {tab === "phones" && canOps && <PhoneVerificationsPanel />}
                {tab === "orders" && canOps && <OrdersPanel />}
                {tab === "dispatch" && canOps && <Dispatch />}
                {tab === "attempts" && canOps && <AttemptsPanel />}
                {tab === "issues" && (canOps || canSupport) && <IssuesPanel />}
                {tab === "fines" && canOps && <FinesPanel />}
                {tab === "refunds" && (canFinance || canOps) && <RefundsPanel />}
                {tab === "shops" && canOps && <ShopReview done={me.refresh} />}
                {tab === "drivers" && canOps && <DriverReviews />}
                {tab === "finance" && canFinance && (
                  <div className="stack">
                    <SellerBillsPanel />
                    <Destinations />
                    <Settlements />
                  </div>
                )}
                {tab === "payouts" && canFinance && (
                  <div className="stack">
                    <PayoutDestinationsPanel />
                    <DriverPayoutsPanel />
                  </div>
                )}
                {tab === "leaving" && (canOps || canFinance) && <OffboardingPanel canOps={canOps} canFinance={canFinance} />}
                {tab === "reports" && canFinance && <DailyReportPanel />}
                {tab === "support" && canSupport && <SupportQueue />}
                {tab === "settings" && roles.includes("super") && <SettingsPanel />}
                {tab === "audit" && roles.includes("super") && <AuditLogPanel />}
                {tab === "security" && (
                  <div className="stack">
                    {canOps && <ThrottleClearPanel />}
                    <details className="panel" open>
                      <summary>Refresh admin verification</summary>
                      <div className="stack" style={{ marginTop: 12 }}>
                        <Credentials reauth done={me.refresh} />
                      </div>
                    </details>
                  </div>
                )}
              </div>
            </div>
          )
        )}
      </main>
      <footer className="adm-foot">NijoMart · Gogamukh, Dhemaji, Assam</footer>
    </div>
  );
}

function AssignDriver({ id, done }: { id: string; done: () => void }) {
  const params = { path: { id } };
  const task = useAction();
  const { value, error, refresh } = useLoad(id, () =>
    read(api.GET("/admin/dispatch/{id}/drivers", { params })),
  );
  const local = useLocalPage(value);
  return (
    <section className="stack">
      <div className="line spread">
        <strong>Eligible drivers</strong>
        <button className="quiet" onClick={refresh}>Refresh list</button>
      </div>
      <Notice text={task.error || error} />
      {value?.length === 0 && <p>No eligible drivers online. Refresh or offer again.</p>}
      <Pager label="Eligible drivers" {...local} count={local.rows?.length} disabled={task.busy} />
      {local.rows?.map((d) => (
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
  const { value, error, refresh } = useLiveLoad(
    () => read(api.GET("/admin/dispatch")),
    () => window.location.reload(),
  );
  const local = useLocalPage(value);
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
      <Notice text={error && value ? "Could not refresh. Showing the last loaded trips. Actions are paused." : error} />
      <Notice text={task.error} />
      {value?.length === 0 && <p>No open trips</p>}
      <Pager label="Live dispatch" {...local} count={local.rows?.length} disabled={task.busy} />
      {local.rows?.map((t) => (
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
              {selected === t.id && (
                <fieldset className="stack adm-actions" disabled={!!error}>
                  <AssignDriver id={t.id} done={refresh} />
                </fieldset>
              )}
            </>
          )}
          {t.escalatedAt && (
            <button
              disabled={task.busy || !!error}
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
  const local = useLocalPage(value);
 const task=useAction();
 return <section className="panel stack"><div className="line spread"><h2>Customer and driver support</h2><button className="quiet" onClick={refresh}>Refresh queue</button></div>
 <Notice text={error||task.error}/>{value?.length===0&&<p>No unanswered requests.</p>}
 <Pager label="Support requests" {...local} count={local.rows?.length} disabled={task.busy} />
      {local.rows?.map(t=><form className="stack" key={t.id} onSubmit={e=>{
 const response=field(form(e),'response');
 void task.run(async()=>{await read(api.POST('/admin/support/{id}/answer',{params:{path:{id:t.id}},body:{response}}));refresh()})
 }}><strong>{t.audience} · {t.topic}</strong><p>{t.message}</p>
 <label>Reply (2–1,000 characters)<textarea required minLength={2} maxLength={1000} name="response"/></label>
 <button disabled={task.busy}>Answer and close</button></form>)}</section>
}
