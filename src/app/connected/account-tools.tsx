"use client";
import { useState } from "react";
import { api, read } from "@/lib/nijomart/client";
import { field, form, Notice, useAction, useLoad } from "./shared";

export function Support({ driver = false }: { driver?: boolean }) {
  const path = driver ? "/driver/support" : "/customer/support";
  const { value, error, refresh } = useLoad(path, () => read(api.GET(path)));
  const task = useAction();
  return (
    <section className="panel stack">
      <h2>Help centre</h2>
      <form
        className="stack"
        onSubmit={(e) => {
          const el = e.currentTarget,
            data = form(e);
          void task.run(async () => {
            await read(
              api.POST(path, {
                body: {
                  topic: field(data, "topic") as
                    "account" | "order" | "payment" | "safety" | "other",
                  message: field(data, "message"),
                },
              }),
            );
            el.reset();
            refresh();
          });
        }}
      >
        <label>
          Topic
          <select name="topic">
            {["order", "payment", "account", "safety", "other"].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </label>
        <label>
          Message
          <textarea name="message" required minLength={5} maxLength={1000} />
        </label>
        <small>
          5–1,000 characters. Never include a password, OTP or bank details. For emergencies contact
          local emergency services directly.
        </small>
        <button disabled={task.busy}>Send request</button>
      </form>
      <Notice text={task.error || error} />
      <div className="line spread">
        <strong>My requests</strong>
        <button className="quiet" onClick={refresh}>
          Refresh
        </button>
      </div>
      {value?.map((t) => (
        <article className="stack" key={t.id}>
          <small>
            {t.topic} · {new Date(t.createdAt).toLocaleDateString()}
          </small>
          <p>{t.message}</p>
          <strong>{t.response || "Awaiting reply"}</strong>
        </article>
      ))}
    </section>
  );
}
export function Profile() {
  const { value: v, error, refresh } = useLoad("account", () => read(api.GET("/account/profile")));
  const devices = useLoad("sessions", () => read(api.GET("/account/sessions")));
  const task = useAction();
  const [saved, set] = useState(false);
  return (
    <section className="panel stack">
      <h2>My details</h2>
      <Notice text={task.error || error || devices.error} />
      {v && (
        <>
          <p>
            {v.phone} · {v.email || "No email"} {v.emailVerified ? " · Verified" : ""}
          </p>
          <form
            className="stack"
            onChange={() => set(false)}
            onSubmit={(e) => {
              const data = form(e);
              void task.run(async () => {
                await read(
                  api.PUT("/account/profile", {
                    body: {
                      displayName: field(data, "name"),
                      language: field(data, "language") as "en" | "hi" | "as",
                      promotions: data.has("promotions"),
                      trackViews: data.has("trackViews"),
                    },
                  }),
                );
                refresh();
                set(true);
              });
            }}
          >
            <label>
              Display name
              <input name="name" required maxLength={80} defaultValue={v.displayName} />
            </label>
            <label>
              Preferred language
              <select name="language" defaultValue={v.language}>
                <option value="en">English</option>
                <option value="hi">Hindi</option>
                <option value="as">Assamese</option>
              </select>
            </label>
            <label className="line">
              <input
                type="checkbox"
                name="promotions"
                defaultChecked={v.promotions}
                style={{ width: "auto" }}
              />
              Receive offers
            </label>
            <label className="line">
              <input
                type="checkbox"
                name="trackViews"
                defaultChecked={v.trackViews}
                style={{ width: "auto" }}
              />
              Remember recently viewed products
            </label>
            <small>
              Turning history off clears previous views. Preferences apply to this account.
            </small>
            <button disabled={task.busy}>Save preferences</button>
            {saved && <p role="status">Preferences saved</p>}
          </form>
        </>
      )}
      <h2>Signed-in devices</h2>
      {devices.value?.map((s) => (
        <div key={s.id} className="line spread">
          <p>
            {s.current ? "This device" : "Other session"} · {new Date(s.lastSeen).toLocaleString()}
          </p>
          {!s.current && (
            <button
              className="quiet"
              disabled={task.busy}
              onClick={() =>
                task.run(async () => {
                  await read(
                    api.DELETE("/account/sessions/{id}", { params: { path: { id: s.id } } }),
                  );
                  devices.refresh();
                })
              }
            >
              Sign out device
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
