"use client";
import { useBrowserState } from "@/lib/browser-state";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { Art, Awning, paintFor } from "@/components/market/art";
import { dayKey, dayName, money, span, type Quote } from "@/components/market/data";
import { looks, store, useAction, useLoad, useMarket } from "@/components/market/state";
import { Empty, Icon, Notice, PageHead, Stepper } from "@/components/market/ui";
import { api, ApiError, read } from "@/lib/nijomart/client";
import type { operations } from "@/lib/nijomart/schema";

type OrderBody = operations["postOrders"]["requestBody"]["content"]["application/json"];
type Attempt = { key: string; body: OrderBody };

const REASONS: Record<string, string> = {
  shop_closed: "The shop is closed right now",
  sold_out: "Sold out",
  not_enough_stock: "The shop does not have this many",
  unavailable: "No longer available",
};
const NOW = "now";

export default function BasketPage() {
  const { cart, ready, user, place, clearCart, setQty } = useMarket();
  const router = useRouter();
  const place$ = place ? { deliveryLat: place.lat, deliveryLng: place.lng } : null;
  const [pickedDay, pickDay] = useState("");
  const [pickedSlot, pickSlot] = useState("");
  const order = useAction();
  const seen = useMemo(() => (ready ? looks() : {}), [ready]);
  const attemptKey = user ? "nm.market.order." + user.userId : "";

  /* If the connection dropped while ordering, finish that same order. The key
     stops the backend from ever creating it twice. */
  const [attempt, setAttempt] = useBrowserState<Attempt | null>(attemptKey, null, () =>
    store.get<Attempt>("session", attemptKey),
  );
  function keepAttempt(a: Attempt | null) {
    store.set("session", attemptKey, a);
    setAttempt(a);
  }

  const cartKey = JSON.stringify(cart);
  const preview = useLoad(ready && cart.length ? cartKey : "", () =>
    read(api.POST("/catalogue/cart/preview", { body: { items: cart } })),
  );
  const [lastPreview, keepPreview] = useState(preview.value);
  if (preview.value && lastPreview !== preview.value) keepPreview(preview.value);
  const shown = preview.value ?? lastPreview;
  const lines = cart.map((item) => ({ item, line: shown?.lines.find((l) => l.productId === item.productId) }));
  const shops = useMemo(() => {
    const groups = new Map<string, { id: string; name: string; lines: typeof lines }>();
    for (const row of lines) {
      const shop = row.line && "shop" in row.line && row.line.shop ? row.line.shop : { shopId: "", name: "Checking…" };
      const g = groups.get(shop.shopId) ?? { id: shop.shopId, name: shop.name, lines: [] };
      g.lines.push(row);
      groups.set(shop.shopId, g);
    }
    return [...groups.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartKey, shown]);
  const good = !!preview.value && !preview.value.issues.length && preview.value.lines.every((l) => l.canOrder);

  const windows = useLoad(user ? "slots" : "", () => read(api.GET("/delivery/windows")));
  const slots = windows.value?.slots ?? [];
  const days = [...new Set(slots.map((s) => dayKey(s.slotStart)))];
  const day = pickedDay === NOW || days.includes(pickedDay) ? pickedDay : (days[0] ?? (windows.value ? NOW : ""));
  const daySlots = slots.filter((s) => dayKey(s.slotStart) === day);
  const slot = daySlots.find((s) => s.slotStart === pickedSlot) ?? daySlots[0];
  const mode = day === NOW ? "on_demand" : "window";

  const quoteKey = good && user && place$ && day ? JSON.stringify([cartKey, place$, mode]) : "";
  const quote = useLoad<Quote>(quoteKey, () =>
    read(api.POST("/quotes", { body: { items: cart, ...place$!, mode } })),
  );
  const refreshQuote = quote.refresh;
  const expires = quote.value?.expiresAt;
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(refreshQuote, Math.max(5_000, Date.parse(expires) - Date.now() - 15_000));
    return () => clearTimeout(timer);
  }, [expires, refreshQuote]);

  function place_(a: Attempt) {
    void order.run(async () => {
      keepAttempt(a);
      try {
        const made = await read(
          api.POST("/orders", { params: { header: { "Idempotency-Key": a.key } }, body: a.body }),
        );
        keepAttempt(null);
        clearCart();
        router.push("/orders/" + made.orderId + "?pay=1");
      } catch (e) {
        if (e instanceof ApiError && [400, 404, 409, 422].includes(e.status) && !e.message.includes("already being placed")) {
          keepAttempt(null);
          preview.refresh();
          windows.refresh();
          refreshQuote();
        }
        throw e;
      }
    });
  }
  function start() {
    if (!quote.value || !place) return;
    place_({
      key: crypto.randomUUID(),
      body: {
        quoteId: quote.value.quoteId,
        deliveryAddressText: place.addressText,
        deliveryLat: place.lat,
        deliveryLng: place.lng,
        items: cart,
        ...(mode === "window" && slot ? { slotStart: slot.slotStart, slotEnd: slot.slotEnd } : {}),
      },
    });
  }

  if (attempt)
    return (
      <>
        <PageHead title="Your basket" />
        <main className="nj-main nj-wrap nj-narrow nj-section nj-stack">
          <h2>{order.busy ? "Placing your order…" : "We are not sure your order went through"}</h2>
          {!order.busy && <p>The connection dropped. Press the button to finish the same order. You will not be charged twice.</p>}
          <Notice text={order.error} />
          <button type="button" className="nj-btn" disabled={order.busy} onClick={() => place_(attempt)}>
            Finish my order
          </button>
        </main>
      </>
    );
  if (ready && !cart.length)
    return (
      <>
        <PageHead title="Your basket" />
        <main className="nj-main nj-wrap">
          <Empty art="gift" title="Your basket is empty">
            <p>Walk down the street and pick something.</p>
            <Link className="nj-btn" href="/browse">Start shopping</Link>
          </Empty>
        </main>
      </>
    );

  const q = quote.value;
  const shopCount = shops.filter((s) => s.id).length;
  return (
    <>
      <PageHead title="Your basket" />
      <main className="nj-main nj-wrap">
        <div className="nj-basket" style={{ paddingTop: 18 }}>
          <div className="nj-stack">
            <Notice text={preview.error} retry={preview.refresh} />
            {shops.map((shop) => {
              const paint = paintFor(shop.id);
              return (
                <section className="nj-parcel" key={shop.id}>
                  <Awning color={paint.wall} pale={paint.pale} count={15} height={14} />
                  <h2>{shop.id ? <Link href={"/shops/" + shop.id}>{shop.name}</Link> : shop.name}</h2>
                  {shop.lines.map(({ item, line }) => {
                    const known = line && "name" in line ? line : undefined;
                    return (
                      <div className="nj-row" key={item.productId}>
                        <div className="nj-row-art" style={{ backgroundColor: seen[item.productId]?.tint }}>
                          {seen[item.productId]?.image?.startsWith("https://") ? (
                            <Image fill unoptimized sizes="64px" src={seen[item.productId].image!} alt="" referrerPolicy="no-referrer" />
                          ) : (
                            <Art name={seen[item.productId]?.art ?? "gift"} />
                          )}
                        </div>
                        <div className="nj-row-text">
                          <b>{known?.name ?? "This item"}</b>
                          <span>{known?.pricePaise ? money(known.pricePaise * item.qty) : ""}</span>
                          {line?.reason && <span className="nj-bad"> {REASONS[line.reason] ?? "Cannot be ordered now"}</span>}
                          {line?.reason && (
                            <button type="button" className="nj-btn-text" onClick={() => setQty(item.productId, 0)}>Remove</button>
                          )}
                        </div>
                        <Stepper id={item.productId} name={known?.name ?? "item"} />
                      </div>
                    );
                  })}
                </section>
              );
            })}
            {preview.value?.issues.includes("hot_food_needs_one_shop") && (
              <Notice text="Hot food must be ordered from one shop at a time." />
            )}
          </div>

          <div className="nj-stack">
            {user === null && (
              <div className="nj-panel nj-stack">
                <h2>One small step</h2>
                <p>Join or log in to choose a delivery time and pay. Your basket stays here.</p>
                <Link className="nj-btn" href="/join?next=/basket">Join or log in</Link>
              </div>
            )}
            {user && (
              <>
                <Link className="nj-link" href="/address?next=/basket">
                  <Icon name="pin" />
                  <span>
                    <b>{place ? "Deliver to " + place.label : "Where should we come?"}</b>
                    {place ? place.addressText : "Add your address to see the delivery fee"}
                  </span>
                  <b style={{ color: "var(--deep)" }}>{place ? "Change" : "Add"}</b>
                </Link>
                <div className="nj-stack" style={{ gap: 10 }}>
                  <h2>When should we come?</h2>
                  <Notice text={windows.error} retry={windows.refresh} />
                  <div className="nj-chips" role="group" aria-label="Day">
                    {days.map((d) => (
                      <button key={d} type="button" className="nj-chip" aria-pressed={day === d} onClick={() => { pickDay(d); pickSlot(""); }}>
                        {dayName(d + "T06:00:00Z")}
                      </button>
                    ))}
                    {windows.value && (
                      <button type="button" className="nj-chip" aria-pressed={day === NOW} onClick={() => pickDay(NOW)}>
                        As soon as possible
                      </button>
                    )}
                  </div>
                  {day === NOW ? (
                    <p className="nj-soft">A driver comes for your order only, so the delivery fee is higher.</p>
                  ) : (
                    <div className="nj-slots" role="group" aria-label="Time">
                      {daySlots.map((s) => (
                        <button key={s.slotStart} type="button" className="nj-chip" aria-pressed={slot?.slotStart === s.slotStart} onClick={() => pickSlot(s.slotStart)}>
                          {span(s.slotStart, s.slotEnd)}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
            <div className="nj-stack" style={{ gap: 10 }}>
              <h2>Your bill</h2>
              <dl className="nj-bill">
                <div>
                  <dt>Items{shopCount > 1 ? ` from ${shopCount} shops` : ""}</dt>
                  <dd>{shown ? money(q?.itemsTotalPaise ?? shown.itemsTotalPaise) : "…"}</dd>
                </div>
                {q && (
                  <>
                    <div><dt>Delivery</dt><dd>{money(q.deliveryFeePaise)}</dd></div>
                    <div><dt>Platform fee</dt><dd>{money(q.platformFeePaise)}</dd></div>
                    <div><dt>GST on fees</dt><dd>{money(q.gstPaise)}</dd></div>
                    <div className="nj-total"><dt>Total</dt><dd>{money(q.totalPayablePaise)}</dd></div>
                  </>
                )}
              </dl>
              {!q && user && place && good && !quote.error && <p className="nj-soft" role="status">Working out your delivery fee…</p>}
              <Notice text={quote.error} retry={quote.refresh} />
              {q && !q.load.checkoutAllowed && <Notice text="This order is too big for one trip. Please remove something, or ask us for help." />}
              <Notice text={order.error} />
            </div>
            {user && (
              <>
                <button
                  type="button"
                  className="nj-btn"
                  disabled={!q || !q.load.checkoutAllowed || !good || order.busy || (mode === "window" && !slot)}
                  onClick={start}
                >
                  {q ? `Pay ${money(q.totalPayablePaise)} online` : place ? "Pay online" : "Add your address first"}
                </button>
                <p className="nj-soft nj-small" style={{ textAlign: "center" }}>
                  You can cancel for free until a driver takes your order.
                </p>
              </>
            )}
          </div>
        </div>
      </main>
    </>
  );
}
