"use client";
import { useBrowserState } from "@/lib/browser-state";
import Link from "next/link";
import "./driver.css";
import {Register,VerifyEmail,Verification} from "./verification";
import {Dashboard} from "./dashboard";
import {PayoutDetails,Leaving} from "./money";
import { useLiveLoad } from "./live";
import { ForgotPassword } from "./recover";

import { useEffect, useState } from "react";
import { GuidedInput, mobileHint } from "@/components/forms/GuidedInput";
import { api, read } from "@/lib/nijomart/client";
import { Login, field, form, Notice, useAction, useDevice } from "../shared";

function browserId() {
  const key = "nm.driver.browser";
  let id = localStorage.getItem(key);
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    localStorage.setItem(key, id);
  }
  return id;
}

function Availability() {
  const session = useDevice();
  const { value, error, refresh } = useLiveLoad(() => read(api.GET("/driver/availability")), session.refresh);
  const task = useAction();
  const [confirmed, confirm] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden && (value?.online || error)) refresh();
    }, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [value?.online, error, refresh]);

  async function checkIn() {
    if (!confirmed) return;
    if (!window.isSecureContext || !navigator.geolocation)
      throw Error("Location needs a secure page. Open Driver Desk over https in your phone’s browser.");
    const position = await new Promise<GeolocationPosition>((resolve, reject) =>
      navigator.geolocation.getCurrentPosition(
        resolve,
        async ({ code }) => {
          if (code === 1) {
            const permission = await navigator.permissions
              ?.query({ name: "geolocation" })
              .catch(() => undefined);
            if (permission?.state === "denied") {
              reject(
                Error(
                  "Location blocked. Tap the icon beside the address, open Permissions and allow Location for this site. Then reload.",
                ),
              );
            } else {
              reject(
                Error(
                  "Location request dismissed or blocked. Close floating windows and bubbles, then try again and tap Allow.",
                ),
              );
            }
          } else if (code === 2) {
            reject(
              Error(
                "Position unavailable. Turn on phone Location, move near a window or outdoors and try again.",
              ),
            );
          } else if (code === 3) {
            reject(
              Error(
                "No location fix within 30 seconds. Keep Chrome open and retry where you have a clear view of the sky.",
              ),
            );
          } else {
            reject(Error("Location failed. Reload the page and try again."));
          }
        },
        { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 },
      ),
    );
    if (document.hidden || !document.getElementById("driver-check-in"))
      throw Error("Keep the page open while checking in.");
    const { latitude, longitude, accuracy } = position.coords;
    await read(
      api.PUT("/driver/availability", {
        body: {
          lat: latitude,
          lng: longitude,
          accuracyM: accuracy,
          capturedAt: new Date(position.timestamp).toISOString(),
          mocked: false,
        },
      }),
    );
    confirm(false);
    refresh();
  }

  if (error && !value)
    return (
      <>
        <Notice text={error} />
        <p>If this keeps happening, sign out above and sign in again.</p><VerifyEmail done={refresh}/>
        <button onClick={refresh}>Retry</button>
      </>
    );
  if (!value) return <p>Checking availability…</p>;
  return (
    <>
      <h2 aria-live="polite">{value.online ? "Online" : "Offline"}</h2>
      <p>
        Approval · {value.status}
        <br />
        Email · {value.emailVerified ? "Verified" : "Unverified"}
        <br />
        Vehicle · {value.vehicleType} · {value.bagCapacity} bag units
      </p>
      <Notice text={error ? "Could not refresh. Showing the last loaded details and retrying." : ""} />
      <Notice text={task.error} />
      {!value.emailVerified && (
        <>
          <ResendEmail />
          <VerifyEmail done={refresh} />
        </>
      )}
      {value.status === "approved" && value.emailVerified && <Work online={value.online} />}
      {value.online ? (
        <>
          <p>
            Availability expires {value.maxAgeSeconds} seconds after check-in. No background
            tracking.
          </p>
          <button
            disabled={task.busy || !!error}
            onClick={() =>
              task.run(async () => {
                await read(api.DELETE("/driver/availability"));
                refresh();
              })
            }
          >
            Go offline
          </button>
        </>
      ) : value.status === "approved" && value.emailVerified ? (
        <>
          <p>
            Share your location once to stay online for {value.maxAgeSeconds} seconds.
          </p>
          <label className="line">
            <input
              style={{ width: "auto" }}
              type="checkbox"
              checked={confirmed}
              disabled={task.busy}
              onChange={(e) => confirm(e.target.checked)}
            />
            I’m at my real location now.
          </label>
          <button
            id="driver-check-in"
            disabled={!confirmed || task.busy || !!error}
            onClick={() => task.run(checkIn)}
          >
            {task.busy ? "Checking location…" : "Go online once"}
          </button>
        </>
      ) : (
        <p>Verify your email and wait for approval before going online.</p>
      )}
      <button className="quiet" disabled={task.busy} onClick={refresh}>
        Refresh status
      </button>
      <Verification done={refresh}/>
      <Dashboard/>
      {value.status === "approved" && value.emailVerified && <PayoutDetails />}
      <Leaving />
    </>
  );
}

function Activate({ done }: { done: () => void }) {
  const task = useAction();
  const [code, setCode, hydrated] = useBrowserState("driver-code", "", () =>
    new URLSearchParams(location.search).get("code") || "",
  );
  const [open, setOpen] = useBrowserState("driver-open", false, () =>
    Boolean(new URLSearchParams(location.search).get("code")),
  );
  useEffect(() => {
    if (!hydrated) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has("code")) return;
    // Keep the one-time code out of the address bar and history.
    url.searchParams.delete("code");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }, [hydrated]);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>I have an activation code</summary>
      <form
        className="stack"
        onSubmit={(e) => {
          const data = form(e);
          void task.run(async () => {
            const password = String(data.get("password"));
            if (password !== String(data.get("again"))) throw Error("The two passwords do not match.");
            const result = await read(
              api.POST("/auth/operator/activate", {
                body: { code: code.trim(), password, pin: field(data, "pin"), deviceId: browserId() },
              }),
            );
            if (result.role === "seller") {
              window.location.assign(new URL("/connected/seller", window.location.origin));
              return;
            }
            done();
          });
        }}
      >
        <label>
          Activation code from NijoMart
          <input required value={code} onChange={(e) => setCode(e.target.value)} minLength={16} maxLength={40} autoComplete="off" />
        </label>
        <label>
          New driver password
          <input required name="password" type="password" minLength={8} maxLength={128} autoComplete="new-password" />
        </label>
        <label>
          Type the password again
          <input required name="again" type="password" minLength={8} maxLength={128} autoComplete="new-password" />
        </label>
        <small>At least 8 characters with a capital, a small letter, a number and a symbol. Not your phone number.</small>
        <label>
          4-digit PIN
          <input required name="pin" type="password" inputMode="numeric" pattern="\d{4}" maxLength={4} autoComplete="off" />
        </label>
        <Notice text={task.error} />
        <button disabled={task.busy}>{task.busy ? "Activating…" : "Activate and sign in"}</button>
      </form>
    </details>
  );
}

function ResendEmail() {
  const task = useAction();
  const [sent, setSent] = useState(false);
  return (
    <>
      <button
        type="button"
        className="quiet"
        disabled={task.busy}
        onClick={() =>
          void task.run(async () => {
            await read(api.POST("/driver/email/resend"));
            setSent(true);
          })
        }
      >
        Send the verification email again
      </button>
      {sent && <p role="status">Requested. Check your email. At most three are sent in an hour.</p>}
      <Notice text={task.error} />
    </>
  );
}

export default function DriverPreview() {
  const { user, refresh } = useDevice();
  const [registered,setRegistered]=useState(false);
  const task = useAction();
  return (
    <div className="nj-driver">
      <header className="nj-driver-top">
        <div className="nj-driver-top-inner">
          <Link href="/" className="nj-driver-brand" aria-label="NijoMart home">
            <strong>NijoMart</strong>
            <span>Gogamukh · Delivery Partner</span>
          </Link>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <Link href="/" className="nj-driver-back">
              Back to market
            </Link>
            {user && (
              <button
                type="button"
                className="nj-driver-back"
                style={{ border: 0, cursor: "pointer", fontFamily: "inherit" }}
                disabled={task.busy}
                onClick={() =>
                  void task.run(async () => {
                    try {
                      await read(api.POST("/auth/logout"));
                    } catch {
                      // ignore already signed-out state
                    }
                    refresh();
                    window.location.reload();
                  })
                }
              >
                Sign out
              </button>
            )}
          </div>
        </div>
      </header>
      <div className="nj-driver-awning" aria-hidden="true" />
      <main className="nj-driver-main">
        <section className="nj-driver-card stack">
          <span className="nj-driver-pill">Driver Desk</span>
          <h1>Deliver with NijoMart</h1>
      {(user === null || (user && !user.roles.includes("driver"))) && <Activate done={refresh} />}
      {!user&&<details><summary>New driver · verify phone</summary><p>If this says “Forbidden”, phone sign-up is closed. Ask NijoMart to onboard you, then use your activation code.</p><Login purpose="driver_register"/></details>}
      {!user&&<VerifyEmail done={refresh}/>}
      {registered&&user&&<p>Check your email for the verification link. Verify below, then sign out and sign in with your driver password.</p>}
      {user&&!user.roles.includes("driver")&&!registered&&<Register done={()=>{setRegistered(true);refresh()}}/>}
      {user === undefined ? (
        <p>Checking session…</p>
      ) : user && (registered||!user.roles.includes("driver")) ? (
        <VerifyEmail done={refresh}/>
      ) : user ? (
        <Availability key={user.userId} />
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            const data = form(e);
            void task.run(async () => {
              await read(
                api.POST("/driver/login", {
                  body: {
                    phone: field(data, "phone"),
                    password: String(data.get("password")),
                    deviceId: browserId(),
                  },
                }),
              );
              refresh();
            });
          }}
        >
          <label>
            Mobile number
            <GuidedInput required mobile name="phone" hint={mobileHint} />
          </label>
          <label>
            Driver password
            <GuidedInput
              required
              name="password"
              type="password"
              autoComplete="current-password"
              minLength={8}
              maxLength={128}
              hint="Enter 8–128 characters."
            />
          </label>
          <Notice text={task.error} />
          <button disabled={task.busy}>{task.busy ? "Signing in…" : "Sign in as driver"}</button>
        </form>
      )}
      {user === null && <ForgotPassword />}
        </section>
      </main>
      <footer className="nj-driver-foot">
        NijoMart · Gogamukh, Dhemaji, Assam
      </footer>
    </div>
  );
}

function Work({ online }: { online: boolean }) {
  const task = useAction();
  const session = useDevice();
  const { value, error, refresh } = useLiveLoad(() => read(api.GET("/driver/work")), session.refresh);
  const [now, setNow] = useState(Date.now);
  const active = value?.active;
  const activeId = active?.id;
  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) {
        setNow(Date.now());
      }
    }, 1000);
    const poll = setInterval(() => {
      if (!document.hidden && (online || activeId)) refresh();
    }, 4000);
    return () => {
      clearInterval(timer);
      clearInterval(poll);
    };
  }, [online, activeId, refresh]);
  const run = (action: () => Promise<unknown>) =>
    task.run(async () => {
      try {
        await action();
      } finally {
        refresh();
      }
    });
  return (
    <div className="stack">
      <Notice text={error && value ? "Could not refresh your trip. Retrying. Actions are paused." : error} />
      <Notice text={task.error} />
      <fieldset className="stack nj-driver-actions" disabled={!!error}>
      {value && <small>Delivery earnings · ₹{(Number(value.earnedPaise) / 100).toFixed(2)}</small>}
      {active ? (
        <>
          <h2>Current trip</h2>
          <p>Estimated pay · ₹{(Number(active.payPaise) / 100).toFixed(2)}</p>
 {active.status==='assigned'&&active.respondBy&&<>
 <small>Before pickup, check in by {new Date(active.respondBy).toLocaleTimeString()} to keep this trip. Fresh location updates also count.</small>
 <button disabled={task.busy} onClick={()=>run(()=>read(api.POST('/driver/trips/{id}/check-in',{params:{path:{id:active.id}}})))}>I’m still on this trip</button></>}
 {active.stops.some(s=>s.kind==='dropoff'&&s.ready)&&(active.reported?<p>Customer unavailable report sent for review. If the customer arrives, confirm delivery normally.</p>:active.arrivedAt?<><p>Arrival recorded at {new Date(active.arrivedAt).toLocaleTimeString()}. If no customer arrives, wait 10 minutes and refresh location before reporting.</p>
 <button className="quiet" disabled={task.busy} onClick={()=>run(()=>read(api.POST('/driver/trips/{id}/unavailable',{params:{path:{id:active.id}}})))}>Report unavailable customer</button></>:<button className="quiet" disabled={task.busy} onClick={()=>run(()=>read(api.POST('/driver/trips/{id}/arrive',{params:{path:{id:active.id}}})))}>Mark arrival at customer pin</button>)}
          {active.stops.map((stop) => (
            <article className="panel stack" key={stop.id}>
              <small>{stop.kind === "pickup" ? "PICKUP" : "DELIVERY"}</small>
              <strong>{stop.label}</strong>
              <small>
                {stop.lat}, {stop.lng}
              </small>
              <a
                href={`https://www.google.com/maps/dir/?api=1&destination=${stop.lat},${stop.lng}`}
                target="_blank"
                rel="noreferrer"
              >
                Open directions
              </a>
              {stop.kind === "pickup" ? (
                <button
                  disabled={!stop.ready || task.busy}
                  onClick={() => {
                    if (confirm("Have you collected the items from this shop?"))
                      void run(() =>
                        read(
                          api.POST("/driver/stops/{id}/pickup", {
                            params: { path: { id: stop.id } },
                          }),
                        ),
                      );
                  }}
                >
                  {stop.ready ? "Confirm pickup" : "Waiting for shop"}
                </button>
              ) : stop.ready ? (
                <form
                  className="stack"
                  onSubmit={(e) => {
                    const code = field(form(e), "code");
                    void run(() =>
                      read(
                        api.POST("/driver/trips/{id}/deliver", {
                          params: { path: { id: active.id } },
                          body: { code },
                        }),
                      ),
                    );
                  }}
                >
                  <label>
                    Delivery code
                    <GuidedInput
                      name="code"
                      required
                      digits={6}
                      hint="Ask for the six digits only at handover."
                      autoComplete="off"
                    />
                  </label>
                  <button disabled={task.busy}>Confirm delivery</button>
                </form>
              ) : (
                <small>Collect all pickups first.</small>
              )}
            </article>
          ))}
          {active.status === "assigned" && (
            <button
              className="danger"
              disabled={task.busy}
              onClick={() => {
                if (confirm("Release this trip for another driver?"))
                  void run(() =>
                    read(
                      api.POST("/driver/trips/{id}/release", {
                        params: { path: { id: active.id } },
                      }),
                    ),
                  );
              }}
            >
              Release trip
            </button>
          )}
        </>
      ) : online && value ? (
        <>
          <h2>Delivery offers</h2>
          {!value.offers.length && <p>Waiting for nearby orders…</p>}
          {value.offers.map((f) => {
            const seconds = Math.ceil((Date.parse(f.expiresAt) - now) / 1000);
            const params = { path: { id: f.id } };
            return (
              <article className="panel stack" key={f.id}>
                <strong>
                  ₹{(Number(f.payPaise) / 100).toFixed(2)} · {f.kind.replace("_", " ")}
                </strong>
                <p>
                  {f.bags} bag units · {(f.distanceM / 1000).toFixed(1)} km order distance
                </p>
                <button
                  disabled={task.busy || seconds <= 0}
                  onClick={() =>
                    run(() => read(api.POST("/driver/offers/{id}/accept", { params })))
                  }
                >
                  {seconds > 0 ? "Accept · " + seconds + "s" : "Expired"}
                </button>
                <button
                  className="quiet"
                  disabled={task.busy || seconds <= 0}
                  onClick={() =>
                    run(() => read(api.POST("/driver/offers/{id}/reject", { params })))
                  }
                >
                  Decline
                </button>
              </article>
            );
          })}
        </>
      ) : null}
      </fieldset>
      {error && <button onClick={refresh}>Refresh trips</button>}
    </div>
  );
}
