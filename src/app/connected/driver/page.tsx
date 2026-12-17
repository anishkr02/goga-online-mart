"use client";
import {Register,VerifyEmail,Verification} from "./verification";
import {Dashboard} from "./dashboard";

import { useEffect, useState } from "react";
import { GuidedInput, mobileHint } from "@/components/forms/GuidedInput";
import { api, read } from "@/lib/nijomart/client";
import { Login, field, form, Notice, useAction, useDevice, useLoad } from "../shared";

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
  const { value, error, refresh } = useLoad("driver", () => read(api.GET("/driver/availability")));
  const task = useAction();
  const [confirmed, confirm] = useState(false);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden && value?.online) refresh();
    }, 5000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [value?.online, refresh]);

  async function checkIn() {
    if (!confirmed) return;
    if (!window.isSecureContext || !navigator.geolocation)
      throw Error("Open Driver Desk directly in Chrome using the USB link on 127.0.0.1.");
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

  if (error)
    return (
      <>
        <Notice text={error} />
        <p>Sign out above and sign in with your driver password.</p><VerifyEmail done={refresh}/>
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
      <Notice text={task.error} />
      {value.status === "approved" && value.emailVerified && <Work online={value.online} />}
      {value.online ? (
        <>
          <p>
            Availability expires {value.maxAgeSeconds} seconds after check-in. No background
            tracking.
          </p>
          <button
            disabled={task.busy}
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
            Send one location to your local server for {value.maxAgeSeconds} seconds of
            availability. This browser cannot detect simulated locations.
          </p>
          <label className="line">
            <input
              style={{ width: "auto" }}
              type="checkbox"
              checked={confirmed}
              disabled={task.busy}
              onChange={(e) => confirm(e.target.checked)}
            />
            I’m using my real location for this test.
          </label>
          <button
            id="driver-check-in"
            disabled={!confirmed || task.busy}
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
    </>
  );
}

export default function DriverPreview() {
  const { user, refresh } = useDevice();
  const [registered,setRegistered]=useState(false);
  const task = useAction();
  return (
    <section className="panel stack" style={{ maxWidth: 480, margin: "1rem auto" }}>
      <small>LOCAL TEST · BROWSER PREVIEW</small>
      <h1>Driver desk</h1>
      {!user&&<details><summary>New driver · verify phone</summary><Login purpose="driver_register"/></details>}
      {!user&&<VerifyEmail done={refresh}/>}
      {registered&&user&&<p>Check the backend terminal for your mock email link. Verify below, then sign out and sign in with your driver password.</p>}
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
          <p>Use the local demo driver account.</p>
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
    </section>
  );
}

function Work({ online }: { online: boolean }) {
  const task = useAction();
  const { value, error, refresh } = useLoad("work", () => read(api.GET("/driver/work")));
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
      <Notice text={error || task.error} />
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
      {error && <button onClick={refresh}>Refresh trips</button>}
    </div>
  );
}
