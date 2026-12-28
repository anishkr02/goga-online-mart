"use client";
import { useBrowserState } from "@/lib/browser-state";
import { useEffect, useState } from "react";
import type { operations } from "@/lib/nijomart/schema";
import { api, read, ApiError, rupees } from "@/lib/nijomart/client";
import { form, field, Notice, useAction, useLoad } from "./shared";
import type { CartItem, Pin } from "./page";

type Quote = operations["postQuotes"]["responses"][200]["content"]["application/json"];
type Body = operations["postOrders"]["requestBody"]["content"]["application/json"];
type Attempt = { body: Body; key: string };
type Gateway = (options: { mode: "sandbox" }) => {
  checkout: (args: {
    paymentSessionId: string;
    redirectTarget: "_modal";
  }) => Promise<{ error?: unknown }>;
};
async function sandbox(paymentSessionId: string) {
  const browser = window as Window & { Cashfree?: Gateway };
  if (!browser.Cashfree)
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://sdk.cashfree.com/js/v3/cashfree.js";
      script.onload = () => resolve();
      script.onerror = () =>
        reject(new Error("Unable to load Cashfree. Check order status before retrying."));
      document.head.append(script);
    });
  if (!browser.Cashfree) throw Error("Cashfree SDK unavailable.");
  const result = await browser
    .Cashfree({ mode: "sandbox" })
    .checkout({ paymentSessionId, redirectTarget: "_modal" });
  if (result?.error) throw Error("Checkout did not finish. Check payment status before retrying.");
}
function Payment({ id, close }: { id: string; close: () => void }) {
  const task = useAction();
  const [mock, setMock] = useState(false);
  const params = { path: { id } };
  const status = useLoad(id, () => read(api.GET("/orders/{id}/payment", { params })));
  const pending = status.value?.status === "pending_payment";
  const pay = () =>
    task.run(async () => {
      try {
        const current = await read(api.GET("/orders/{id}/payment", { params }));
        if (current.status !== "pending_payment") return;
        const result = await read(api.POST("/orders/{id}/pay", { params }));
        if ("paymentUrl" in result && result.paymentUrl.startsWith("mock://")) setMock(true);
        else if (
          "provider" in result &&
          result.provider === "cashfree_sandbox" &&
          result.environment === "sandbox"
        )
          await sandbox(result.paymentSessionId);
        else throw Error("Unsupported development checkout provider.");
      } finally {
        status.refresh();
      }
    });
  return (
    <section className="panel stack">
      <h2>Your order</h2>
      <small>{id}</small>
      {status.value && (
        <p role="status" className="success">
          {status.value.status.replaceAll("_", " ")} ·{" "}
          {status.value.paymentStatus.replaceAll("_", " ")}
        </p>
      )}
      <Notice text={status.error || task.error} />
      {pending && !mock && (
        <button disabled={task.busy} onClick={pay}>
          Start payment
        </button>
      )}
      {pending && mock && (
        <>
          <p>Mock checkout only. Run this in the backend terminal, then refresh.</p>
          <code>npm run mock:pay -- {id}</code>
        </>
      )}
      <button className="quiet" disabled={task.busy} onClick={status.refresh}>
        Check payment status
      </button>
      {status.value?.status === "placed" && (
        <a href="/connected/account">Track order and get delivery code after pickup</a>
      )}
      {(pending || status.value?.status === "placed") && (
        <button
          className="danger"
          disabled={task.busy}
          onClick={() => {
            if (confirm("Cancel this order?"))
              task.run(async () => {
                await read(api.POST("/orders/{id}/cancel", { params }));
                status.refresh();
              });
          }}
        >
          Cancel order
        </button>
      )}
      {!pending && status.value && (
        <button className="quiet" onClick={close}>
          Continue shopping
        </button>
      )}
    </section>
  );
}
function label(value: string) {
  return new Date(value).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}
function QuoteForm({
  items,
  pin,
  hot,
  submit,
  busy,
}: {
  items: CartItem[];
  pin: Pin;
  hot: boolean;
  submit: (a: Attempt) => void;
  busy: boolean;
}) {
  const task = useAction();
  const [quote, setQuote] = useState<Quote>(),
    [slot, select] = useState("");
  const windows = useLoad("slots", () => read(api.GET("/delivery/windows")));
  const deliveryLat = pin.lat,
    deliveryLng = pin.lng;
  const windowSlot = windows.value?.slots.find((w) => w.slotStart === slot);
  return (
    <form
      className="panel stack"
      onSubmit={(e) => {
        const d = form(e);
        if (!quote) {
          task.run(async () => {
            setQuote(
              await read(
                api.POST("/quotes", {
                  body: { items, deliveryLat, deliveryLng, mode: slot ? "window" : "on_demand" },
                }),
              ),
            );
          });
          return;
        }
        submit({
          key: crypto.randomUUID(),
          body: {
            quoteId: quote.quoteId,
            deliveryAddressText: field(d, "address"),
            deliveryLat,
            deliveryLng,
            items,
            ...windowSlot,
          },
        });
      }}
    >
      <h2>Delivery</h2>
      <label>
        Address (5–500 characters)
        <textarea
          name="address"
          defaultValue={pin.addressText}
          minLength={5}
          maxLength={500}
          required
          placeholder="Street, house and landmark"
        />
      </label>
      <label>
        Delivery time · IST
        <select
          disabled={task.busy || busy || hot}
          value={slot}
          onChange={(e) => {
            select(e.target.value);
            setQuote(undefined);
          }}
        >
          <option value="">On demand</option>
          {windows.value?.slots.map((s) => (
            <option key={s.slotStart} value={s.slotStart}>
              {label(s.slotStart)} – {label(s.slotEnd)}
            </option>
          ))}
        </select>
      </label>
      {hot && <p>Hot food is available on demand only.</p>}
      <Notice text={task.error || windows.error} />
      {quote && (
        <>
          <div>
            Items · {rupees(quote.itemsTotalPaise)}
            <br />
            Delivery · {rupees(quote.deliveryFeePaise)}
            <br />
            Platform · {rupees(quote.platformFeePaise)}
            <br />
            GST · {rupees(quote.gstPaise)}
          </div>
          <strong>Payable · {rupees(quote.totalPayablePaise)}</strong>
          <small>Quote valid until {label(quote.expiresAt)} IST</small>
          <button
            className="quiet"
            type="button"
            disabled={busy}
            onClick={() => setQuote(undefined)}
          >
            Change quote
          </button>
        </>
      )}
      <button disabled={task.busy || busy}>{quote ? "Place order" : "Get quote"}</button>
    </form>
  );
}
export function Checkout({
  userId,
  items,
  pin,
  hot,
  allowed,
  clear,
}: {
  userId: string;
  items: CartItem[];
  pin: Pin;
  hot: boolean;
  allowed: boolean;
  clear: () => void;
}) {
  const task = useAction();
  const storage = "nm.checkout." + userId;
  const [current, set, hydrated] = useBrowserState<{ order?: string; attempt?: Attempt }>(
    storage, {}, () => JSON.parse(sessionStorage.getItem(storage) || "{}"),
  );
  function save(value: { order?: string; attempt?: Attempt }) {
    sessionStorage.setItem(storage, JSON.stringify(value));
    set(value);
  }
  function submit(attempt: Attempt) {
    task.run(async () => {
      save({ attempt });
      try {
        const order = await read(
          api.POST("/orders", {
            params: { header: { "Idempotency-Key": attempt.key } },
            body: attempt.body,
          }),
        );
        save({ order: order.orderId });
        clear();
      } catch (e) {
        if (
          e instanceof ApiError &&
          [400, 404, 409, 422].includes(e.status) &&
          !e.message.includes("already being placed")
        )
          save({});
        throw e;
      }
    });
  }
  if (!hydrated || !current) return null;
  return (
    <>
      <Notice text={task.error} />
      {current.order ? (
        <Payment id={current.order} close={() => save({})} />
      ) : current.attempt ? (
        <section className="panel stack">
          <p>
            {task.busy
              ? "Placing your order…"
              : "Order confirmation pending. Retry with the original details."}
          </p>
          <button disabled={task.busy} onClick={() => submit(current.attempt!)}>
            Retry order
          </button>
        </section>
      ) : (
        allowed && (
          <QuoteForm
            key={JSON.stringify([items, pin])}
            items={items}
            pin={pin}
            hot={hot}
            submit={submit}
            busy={task.busy}
          />
        )
      )}
    </>
  );
}

export function DeliveryCode({ id }: { id: string }) {
  const task = useAction();
  const [result, set] = useState<{ code: string; expiresAt: string }>();
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(
      () => set(undefined),
      Math.max(0, Date.parse(result.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [result]);
  return (
    <section className="stack">
      <p>After pickup, show the code only when you receive your order.</p>
      {result ? (
        <>
          <strong>Delivery code · {result.code}</strong>
          <small>Expires at {new Date(result.expiresAt).toLocaleTimeString()}</small>
          <button className="quiet" onClick={() => set(undefined)}>
            Hide code
          </button>
        </>
      ) : (
        <button
          disabled={task.busy}
          onClick={() =>
            task.run(async () =>
              set(await read(api.POST("/orders/{id}/delivery-code", { params: { path: { id } } }))),
            )
          }
        >
          Show delivery code
        </button>
      )}
      <Notice text={task.error} />
    </section>
  );
}
