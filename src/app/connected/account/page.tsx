"use client";
import { useEffect, useState } from "react";
import { api, read, rupees } from "@/lib/nijomart/client";
import { Login, useDevice, useLoad, useAction, Notice, form, field } from "../shared";
import { Profile, Support } from "../account-tools";
import { DeliveryCode } from "../checkout";
import type { CartItem } from "../page";

function basket(items: { id: string; qty: number }[]) {
  const cart: CartItem[] = JSON.parse(sessionStorage.getItem("nm.cart") || "[]");
  for (const i of items) {
    const line = cart.find((x) => x.productId === i.id);
    if (line) line.qty += i.qty;
    else cart.push({ productId: i.id, qty: i.qty });
  }
  if (cart.length > 50 || cart.some((x) => x.qty > 99))
    throw Error("Basket limit reached. Reduce the quantities in Market first.");
  sessionStorage.setItem("nm.cart", JSON.stringify(cart));
  location.assign(new URL("/connected", window.location.origin));
}
function Orders() {
  const [offset, set] = useState(0);
  const { value, error, refresh } = useLoad(String(offset), () =>
    read(api.GET("/customer/orders", { params: { query: { limit: 10, offset } } })),
  );
  const task = useAction();
  const active = value?.some((o) => ["placed", "pending_payment"].includes(o.status));
  useEffect(() => {
    if (active) {
      const t = setInterval(() => {
        if (!document.hidden) refresh();
      }, 10000);
      return () => clearInterval(t);
    }
  }, [active, refresh]);
  return (
    <section className="stack">
      <div className="line spread">
        <h2>My orders</h2>
        <button className="quiet" onClick={refresh}>
          Refresh
        </button>
      </div>
      <Notice text={error || task.error} />
      {!value && !error && <p>Looking up your orders…</p>}
      {!value?.length && value && (
        <p>
          {offset
            ? "No older orders."
            : "No orders for this phone number. Sign in with the number used at checkout to see earlier orders."}
        </p>
      )}
      {value?.map((o) => (
        <article className="panel stack" key={o.id}>
          <div className="line spread">
            <h3>Order #{o.number}</h3>
            <strong>{rupees(Number(o.total))}</strong>
          </div>
          <small>
            {new Date(o.createdAt).toLocaleString()} · {o.mode.replaceAll("_", " ")}
          </small>
          <strong>
            {o.status.replaceAll("_", " ")} · {o.paymentStatus}{" "}
            {o.delivery && " · " + o.delivery.replaceAll("_", " ")}
          </strong>
          {o.slotStart && o.slotEnd && (
            <p>
              {new Date(o.slotStart).toLocaleString()} – {new Date(o.slotEnd).toLocaleTimeString()}
            </p>
          )}
          {o.shops.map((s) => (
            <div key={s.id}>
              <strong>
                {s.name} · {s.status}
              </strong>
              {s.items.map((i) => (
                <div className="line spread" key={i.id}>
                  <span>
                    {i.qty} × {i.name}
                  </span>
                  {rupees(Number(i.total))}
                </div>
              ))}
            </div>
          ))}
          {o.refunds.map((r, i) => (
            <p key={i}>
              Refund · {rupees(Number(r.amount))} · {r.status} · {r.reason}
            </p>
          ))}
          {o.canShowCode ? (
            <DeliveryCode id={o.id} />
          ) : (
            o.status === "placed" && <p>Delivery code unlocks after all pickups.</p>
          )}
          {o.stars ? (
            <p>Your rating · {o.stars}/5</p>
          ) : (
            o.status === "completed" && (
              <form
                className="stack"
                onSubmit={(e) => {
                  const d = form(e),
                    tag = field(d, "tag");
                  void task.run(async () => {
                    await read(
                      api.POST("/customer/orders/{id}/feedback", {
                        params: { path: { id: o.id } },
                        body: {
                          stars: Number(d.get("stars")),
                          tags: tag ? [tag] : [],
                          comment: field(d, "comment"),
                        },
                      }),
                    );
                    refresh();
                  });
                }}
              >
                <label>
                  Rate delivery
                  <select name="stars">
                    {[5, 4, 3, 2, 1].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Reason (required for 1–2 stars)
                  <input name="tag" maxLength={40} />
                </label>
                <label>
                  Comment (optional, up to 500 characters)
                  <textarea name="comment" maxLength={500} />
                </label>
                <button disabled={task.busy}>Send rating</button>
              </form>
            )
          )}
          <button
            className="quiet"
            onClick={() => task.run(async () => basket(o.shops.flatMap((s) => s.items)))}
          >
            Buy again at current prices
          </button>
          <small>Order ID · {o.id}</small>
        </article>
      ))}
      <div className="line">
        {offset > 0 && <button onClick={() => set(offset - 10)}>Newer</button>}
        {value?.length === 10 && <button onClick={() => set(offset + 10)}>Older</button>}
      </div>
    </section>
  );
}
function Saved() {
  const { value: v, error, refresh } = useLoad("saved", () => read(api.GET("/customer/saved")));
  const task = useAction();
  function remove(call: () => Promise<unknown>) {
    void task.run(async () => {
      await call();
      refresh();
    });
  }
  return (
    <section className="stack">
      <Notice text={error || task.error} />
      {(["wishlist", "later", "recent"] as const).map((k) => {
        const items = k === "recent" ? v?.recent : v?.products.filter((x) => x.collection === k);
        return (
          <section key={k} className="panel stack">
            <h2>
              {{ wishlist: "Wishlist", later: "Saved for later", recent: "Recently viewed" }[k]}
            </h2>
            {items?.length === 0 && (
              <p>
                {k === "recent"
                  ? "Enable viewing history in Profile, then open product details in Market."
                  : "Nothing saved here yet."}
              </p>
            )}
            {items?.map((i) => (
              <div className="stack" key={i.id}>
                <strong>
                  {i.name} · {rupees(Number(i.pricePaise))}
                </strong>
                <p>
                  {i.shop} · {i.stock.replaceAll("_", " ")}
                </p>
                <div className="line">
                  <button
                    disabled={i.stock === "sold_out"}
                    onClick={() => task.run(async () => basket([{ id: i.id, qty: 1 }]))}
                  >
                    Add to basket
                  </button>
                  {k !== "recent" && (
                    <button
                      className="quiet"
                      onClick={() =>
                        remove(() =>
                          read(
                            api.DELETE("/customer/saved/{id}", {
                              params: { path: { id: i.id }, query: { collection: k } },
                            }),
                          ),
                        )
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            ))}
            {k === "recent" && !!items?.length && (
              <button
                className="quiet"
                onClick={() => remove(() => read(api.DELETE("/customer/recent")))}
              >
                Clear history
              </button>
            )}
          </section>
        );
      })}
      <section className="panel stack">
        <h2>Favourite shops</h2>
        {v?.shops.length === 0 && <p>Choose a shop in Market to save it.</p>}
        {v?.shops.map((s) => (
          <div className="line spread" key={s.id}>
            <a href={"/connected?shop=" + s.id}>
              {s.name} · {s.isOpen ? "Open" : "Closed"}
            </a>
            <button
              className="quiet"
              onClick={() =>
                remove(() =>
                  read(api.DELETE("/customer/favourites/{id}", { params: { path: { id: s.id } } })),
                )
              }
            >
              Remove
            </button>
          </div>
        ))}
      </section>
    </section>
  );
}
function Addresses({ userId }: { userId: string }) {
  const {
    value: v,
    error,
    refresh,
  } = useLoad("addresses", () => read(api.GET("/customer/addresses")));
  const task = useAction(),
    [edit, set] = useState("");
  const a = v?.find((x) => x.id === edit);
  return (
    <section className="stack">
      <h2>Address book</h2>
      <Notice text={error || task.error} />
      {v?.map((x) => (
        <article className="panel stack" key={x.id}>
          <h3>
            {x.label}
            {x.isDefault ? " · Default" : ""}
          </h3>
          <p>
            {x.addressText} {x.landmark}
          </p>
          <div className="line">
            <button
              onClick={() => {
                sessionStorage.setItem(
                  "nm.pin",
                  JSON.stringify({
                    lat: Number(x.lat),
                    lng: Number(x.lng),
                    addressText: x.addressText,
                    userId,
                  }),
                );
                location.assign(new URL("/connected", window.location.origin));
              }}
            >
              Deliver here
            </button>
            <button className="quiet" onClick={() => set(x.id)}>
              Edit
            </button>
            <button
              className="quiet"
              disabled={task.busy}
              onClick={() => {
                if (confirm("Remove this address?"))
                  void task.run(async () => {
                    await read(
                      api.DELETE("/customer/addresses/{id}", { params: { path: { id: x.id } } }),
                    );
                    sessionStorage.removeItem("nm.pin");
                    set("");
                    refresh();
                  });
              }}
            >
              Delete
            </button>
          </div>
        </article>
      ))}
      <form
        key={edit}
        className="panel stack"
        onSubmit={(e) => {
          const el = e.currentTarget,
            d = form(e),
            body = {
              label: field(d, "label"),
              addressText: field(d, "address"),
              landmark: field(d, "landmark"),
              lat: Number(d.get("lat")),
              lng: Number(d.get("lng")),
              isDefault: d.has("default"),
            };
          void task.run(async () => {
            if (edit)
              await read(
                api.PUT("/customer/addresses/{id}", { params: { path: { id: edit } }, body }),
              );
            else await read(api.POST("/customer/addresses", { body }));
            el.reset();
            set("");
            sessionStorage.removeItem("nm.pin");
            refresh();
          });
        }}
      >
        <h3>{edit ? "Edit address" : "New address"}</h3>
        <label>
          Label (home, work)
          <input required maxLength={40} name="label" defaultValue={a?.label} />
        </label>
        <label>
          Address (5–500 characters)
          <textarea
            required
            minLength={5}
            maxLength={500}
            name="address"
            defaultValue={a?.addressText}
          />
        </label>
        <label>
          Landmark (optional)
          <input name="landmark" maxLength={120} defaultValue={a?.landmark} />
        </label>
        <div className="line">
          <label>
            Latitude
            <input
              type="number"
              step="any"
              min="-90"
              max="90"
              required
              name="lat"
              defaultValue={a?.lat}
            />
          </label>
          <label>
            Longitude
            <input
              type="number"
              step="any"
              min="-180"
              max="180"
              required
              name="lng"
              defaultValue={a?.lng}
            />
          </label>
        </div>
        <label className="line">
          <input
            style={{ width: "auto" }}
            type="checkbox"
            name="default"
            defaultChecked={a?.isDefault}
          />
          Default address
        </label>
        <button disabled={task.busy}>Save address</button>
        {edit && (
          <button type="button" className="quiet" onClick={() => set("")}>
            Cancel edit
          </button>
        )}
      </form>
    </section>
  );
}
function Rewards() {
  const { value: v, error } = useLoad("rewards", () => read(api.GET("/customer/rewards")));
  return (
    <section className="panel stack">
      <Notice text={error} />
      <h2>Rewards</h2>
      {v?.progress.map((p) => (
        <p key={p.mode}>
          {p.mode} · {p.count} orders
        </p>
      ))}
      {v?.rewards.length === 0 && <p>No rewards yet.</p>}
      {v?.rewards.map((r) => (
        <p key={r.id}>
          {r.mode} · {r.status}{" "}
          {r.expiresAt && " · expires " + new Date(r.expiresAt).toLocaleDateString()}
        </p>
      ))}
      <h2>Reported issues</h2>
      {v?.issues.length === 0 && <p>No issues reported.</p>}
      {v?.issues.map((i) => (
        <p key={i.id}>
          {i.reason} · {i.status} · Order {i.orderId}
        </p>
      ))}
    </section>
  );
}
export default function Account() {
  const { user } = useDevice(),
    [tab, set] = useState("Orders");
  return (
    <>
      <h1>My account</h1>
      {user === null ? (
        <Login />
      ) : (
        user && (
          <div key={user.userId} className="stack">
            <div className="line">
              {["Orders", "Saved", "Addresses", "Rewards", "Profile", "Help"].map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t}
                  className={tab === t ? "" : "quiet"}
                  onClick={() => set(t)}
                >
                  {t}
                </button>
              ))}
            </div>
            {tab === "Orders" ? (
              <Orders />
            ) : tab === "Saved" ? (
              <Saved />
            ) : tab === "Addresses" ? (
              <Addresses userId={user.userId} />
            ) : tab === "Rewards" ? (
              <Rewards />
            ) : tab === "Profile" ? (
              <Profile />
            ) : (
              <Support />
            )}
          </div>
        )
      )}
    </>
  );
}
