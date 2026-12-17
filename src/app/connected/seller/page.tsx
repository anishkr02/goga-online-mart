"use client";
import { GuidedInput } from "@/components/forms/GuidedInput";
import { useState } from "react";
import { api, read, rupees, ApiError } from "@/lib/nijomart/client";
import { useDevice, useLoad, useAction, form, field, Notice, Login, Pager } from "../shared";

export default function Seller() {
  const { user } = useDevice();
  return (
    <>
      <h1>Seller desk</h1>
      {user ? <Desk key={user.userId} /> : user === null ? <Login /> : <p>Checking session…</p>}
    </>
  );
}
function Desk() {
  const shop = useLoad("shop", async () => {
    try {
      return await read(api.GET("/seller/shop"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return null;
      throw e;
    }
  });
  const task = useAction();
  const [view, select] = useState("Products");
  const s = shop.value;
  return (
    <div className="stack">
      <Notice text={shop.error || task.error} />
      {s && (
        <div className="panel line spread">
          <div>
            <h2>{s.name}</h2>
            <p>
              {s.addressText} · {s.status.replaceAll("_", " ")} · {s.isOpen ? "Open" : "Closed"}
            </p>
            <Notice text={s.rejectionReason ?? undefined} />
          </div>
          {s.status === "approved" && (
            <button
              disabled={task.busy}
              onClick={() =>
                task.run(async () => {
                  await read(api.PATCH("/seller/shop", { body: { isOpen: !s.isOpen } }));
                  shop.refresh();
                })
              }
            >
              {s.isOpen ? "Close shop" : "Open shop"}
            </button>
          )}
          <button className="quiet" onClick={shop.refresh}>
            Refresh shop
          </button>
        </div>
      )}
      {(s === null || s?.status === "rejected") && (
        <form
          className="panel stack"
          onSubmit={(e) => {
            const data = form(e);
            task.run(async () => {
              await read(
                api.POST("/seller/apply", {
                  body: {
                    name: field(data, "name"),
                    addressText: field(data, "address"),
                    lat: Number(data.get("lat")),
                    lng: Number(data.get("lng")),
                  },
                }),
              );
              shop.refresh();
            });
          }}
        >
          <h2>Apply to sell</h2>
          <label>
            Shop name
            <GuidedInput
              name="name"
              minLength={2}
              maxLength={80}
              required
              hint="Use 2–80 characters."
            />
          </label>
          <label>
            Shop address
            <GuidedInput
              name="address"
              minLength={5}
              maxLength={500}
              required
              hint="Use 5–500 characters."
            />
          </label>
          <div className="line">
            <label>
              Latitude (−90 to 90)
              <input type="number" step="any" name="lat" min={-90} max={90} required />
            </label>
            <label>
              Longitude (−180 to 180)
              <input type="number" name="lng" min={-180} max={180} step="any" required />
            </label>
          </div>
          <button disabled={task.busy}>Submit application</button>
        </form>
      )}
      {s?.status === "pending_verification" && (
        <p>Waiting for admin approval. Refresh the shop to check progress.</p>
      )}
      {(s?.status === "approved" || s === null) && (
        <>
          <div className="line">
            {(s ? ["Products", "Orders", "Fines"] : ["Orders"]).map((v) => (
              <button key={v} className={view === v ? "" : "quiet"} onClick={() => select(v)}>
                {v}
              </button>
            ))}
          </div>
          {view === "Products" && s ? (
            <Inventory />
          ) : view === "Fines" ? (
            <Fines />
          ) : view === "Orders" ? (
            <Orders />
          ) : null}
        </>
      )}
    </div>
  );
}
function Inventory() {
  const [offset, set] = useState(0),
    [notice, say] = useState("");
  const cats = useLoad("categories", () => read(api.GET("/seller/categories")));
  const data = useLoad(String(offset), () =>
    read(api.GET("/seller/products", { params: { query: { offset, limit: 12 } } })),
  );
  const task = useAction();
  return (
    <div className="stack">
      <Notice text={task.error || data.error || cats.error} />
      {notice && (
        <p className="success" role="status">
          {notice}
        </p>
      )}
      <details className="panel">
        <summary>Add a product</summary>
        <form
          className="stack"
          onSubmit={(e) => {
            const f = e.currentTarget,
              d = form(e);
            task.run(async () => {
              say("");
              await read(
                api.POST("/seller/products", {
                  body: {
                    name: field(d, "name"),
                    categoryId: field(d, "category"),
                    pricePaise: Math.round(Number(d.get("price")) * 100),
                    quantity: Number(d.get("stock")),
                    unitLabel: field(d, "unit") || undefined,
                  },
                }),
              );
              say("Product added.");
              f.reset();
              set(0);
              data.refresh();
            });
          }}
        >
          <div className="line">
            <label>
              Product name
              <GuidedInput
                name="name"
                minLength={2}
                maxLength={120}
                required
                hint="Use 2–120 characters."
              />
            </label>
            <label>
              Category
              <select name="category" required>
                {cats.value?.categories.map((c) => (
                  <option key={c.categoryId} value={c.categoryId}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="line">
            <label>
              Price (₹0.01–10,00,000)
              <input name="price" type="number" step="0.01" min=".01" max={1000000} required />
            </label>
            <label>
              Unit
              <GuidedInput
                maxLength={30}
                hint="Optional · Up to 30 characters."
                name="unit"
                placeholder="500 g"
              />
            </label>
            <label>
              Initial stock (0–10,00,000)
              <input name="stock" type="number" min="0" max={1000000} defaultValue="0" required />
            </label>
          </div>
          <button disabled={task.busy}>Create product</button>
        </form>
      </details>
      <h2>Inventory</h2>
      {data.value?.total === 0 && <p>Add your first product above.</p>}
      {data.value?.products.map((p) => {
        const params = { path: { id: p.productId } };
        return (
          <article
            className="panel stack"
            key={p.productId + ":" + p.stock.onHand + ":" + p.pricePaise}
          >
            <div className="line spread">
              <h3>{p.name}</h3>
              <small>
                {p.stock.available} available · {p.stock.reserved} reserved ·{" "}
                {rupees(p.sellerReceivesPaise)} per unit after commission
              </small>
            </div>
            <div className="line">
              <form
                className="line"
                onSubmit={(e) => {
                  const d = form(e);
                  task.run(async () => {
                    say("");
                    await read(
                      api.PATCH("/seller/products/{id}", {
                        params,
                        body: { pricePaise: Math.round(Number(d.get("price")) * 100) },
                      }),
                    );
                    say("Price updated.");
                    data.refresh();
                  });
                }}
              >
                <label>
                  Price (₹0.01–10,00,000)
                  <input
                    name="price"
                    required
                    type="number"
                    step=".01"
                    min=".01"
                    max={1000000}
                    defaultValue={p.pricePaise / 100}
                  />
                </label>
                <button disabled={task.busy}>Save price</button>
              </form>
              <form
                className="line"
                onSubmit={(e) => {
                  const d = form(e);
                  task.run(async () => {
                    say("");
                    await read(
                      api.PUT("/seller/products/{id}/stock", {
                        params,
                        body: { onHand: Number(d.get("stock")) },
                      }),
                    );
                    say("Stock updated.");
                    data.refresh();
                  });
                }}
              >
                <label>
                  On hand
                  <input
                    name="stock"
                    required
                    type="number"
                    min={p.stock.reserved}
                    max={1000000}
                    defaultValue={p.stock.onHand}
                  />
                </label>
                <button disabled={task.busy}>Save stock</button>
              </form>
              <button
                className="quiet"
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    say("");
                    await read(
                      api.PATCH("/seller/products/{id}", {
                        params,
                        body: { isAvailable: !p.isAvailable },
                      }),
                    );
                    data.refresh();
                  })
                }
              >
                {p.isAvailable ? "Hide product" : "Show product"}
              </button>
            </div>
          </article>
        );
      })}
      <Pager step={12} offset={offset} total={data.value?.total ?? 0} onChange={set} />
    </div>
  );
}
function Orders() {
  const data = useLoad("orders", () => read(api.GET("/seller/orders")));
  const task = useAction();
  return (
    <section className="stack">
      <div className="line spread">
        <h2>Active orders</h2>
        <button onClick={data.refresh}>Refresh orders</button>
      </div>
      <Notice text={data.error || task.error} />
      {data.value?.length === 0 && <p>No active orders.</p>}
      {data.value?.map((o) => {
        const params = { path: { id: o.id } };
        const waiting = o.status === "awaiting_shop";
        return (
          <article key={o.id} className="panel stack">
            <h3>
              Order #{o.order_no} · {o.status.replaceAll("_", " ")}
            </h3>
            <p>
              {o.mode.replace("_", " ")}{" "}
              {o.slot_start &&
                new Date(o.slot_start).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}
            </p>
            {o.items?.map((line, i) => (
              <div key={i}>
                {line.qty} × {line.name} · {rupees(line.unitPricePaise * line.qty)}
              </div>
            ))}
            {o.status !== "ready_for_pickup" && (
              <button
                disabled={task.busy}
                onClick={() =>
                  task.run(async () => {
                    if (waiting) await read(api.POST("/seller/orders/{id}/accept", { params }));
                    else await read(api.POST("/seller/orders/{id}/ready", { params }));
                    data.refresh();
                  })
                }
              >
                {waiting ? "Accept order" : "Mark ready"}
              </button>
            )}
            <details>
              <summary>{waiting ? "Reject order" : "Cancel before pickup"}</summary>
              <form
                className="line"
                onSubmit={(e) => {
                  const body = { reason: field(form(e), "reason") };
                  if (
                    !confirm(
                      "This will reject your part of the order and may trigger a refund. Continue?",
                    )
                  )
                    return;
                  task.run(async () => {
                    if (waiting)
                      await read(api.POST("/seller/orders/{id}/reject", { params, body }));
                    else await read(api.POST("/seller/orders/{id}/cancel", { params, body }));
                    data.refresh();
                  });
                }}
              >
                <input
                  name="reason"
                  aria-label="Reason"
                  placeholder="Reason"
                  required
                  maxLength={300}
                />
                <button disabled={task.busy} className="danger">
                  Confirm
                </button>
              </form>
            </details>
          </article>
        );
      })}
    </section>
  );
}
function Fines() {
  const data = useLoad("fines", () => read(api.GET("/seller/fines")));
  const task = useAction();
  return (
    <>
      <Notice text={task.error || data.error} />
      {data.value?.length === 0 && <p>No fines.</p>}
      {data.value?.map((f) => (
        <article key={f.shop_order_id} className="panel stack">
          <h3>
            {rupees(f.amount_paise)} · {f.status}
          </h3>
          <p>{f.reason}</p>
          <p>{f.seller_explanation}</p>
          {f.status === "pending" && Date.parse(f.explain_until) > Date.now() && (
            <form
              className="line"
              onSubmit={(e) => {
                const d = form(e);
                task.run(async () => {
                  await read(
                    api.POST("/seller/orders/{id}/explain", {
                      params: { path: { id: f.shop_order_id } },
                      body: { reason: field(d, "reason") },
                    }),
                  );
                  data.refresh();
                });
              }}
            >
              <input aria-label="Explanation" name="reason" required maxLength={300} />
              <button disabled={task.busy}>Send explanation</button>
            </form>
          )}
        </article>
      ))}
    </>
  );
}
