"use client";
import Image from "next/image";
import { Checkout } from "./checkout";
import { useState, useEffect } from "react";
import { ShoppingBag, BookOpen, ShoppingBasket, Utensils, MapPin } from "lucide-react";
import { AssameseHeritagePavilion } from "@/components/brand/AssameseMotifs";
import { api, read, rupees } from "@/lib/nijomart/client";
import { Login, useDevice, useLoad, Notice, form, field, Pager } from "./shared";

export type CartItem = { productId: string; qty: number };
export type Pin = { lat: number; lng: number };
export default function Market() {
  const { user } = useDevice();
  const [cart, setCart] = useState<CartItem[]>([]),
    [ready, setReady] = useState(false);
  const [query, setQuery] = useState(""),
    [shop, setShop] = useState(""),
    [category, setCategory] = useState(""),
    [offset, setOffset] = useState(0);
  const [pin, setPin] = useState({ lat: 27.5, lng: 94.5 });
  useEffect(() => {
    try {
      const items = JSON.parse(sessionStorage.getItem("nm.cart") || "[]");
      if (
        Array.isArray(items) &&
        items.every(
          (i) =>
            typeof i.productId === "string" && Number.isInteger(i.qty) && i.qty > 0 && i.qty <= 99,
        )
      )
        setCart(items);
    } catch {
    } finally {
      setReady(true);
    }
  }, []);
  useEffect(() => {
    if (ready) sessionStorage.setItem("nm.cart", JSON.stringify(cart));
  }, [ready, cart]);
  const shops = useLoad(JSON.stringify(pin), () =>
    read(api.GET("/catalogue/shops", { params: { query: { ...pin, limit: 50 } } })),
  );
  const categories = useLoad("categories", () => read(api.GET("/catalogue/categories")));
  const filter = {
    ...pin,
    shopId: shop || undefined,
    categoryId: category || undefined,
    q: query || undefined,
    limit: 12,
    offset,
  };
  const products = useLoad(JSON.stringify(filter), () =>
    read(api.GET("/catalogue/products", { params: { query: filter } })),
  );
  const preview = useLoad(JSON.stringify(cart), () =>
    cart.length
      ? read(api.POST("/catalogue/cart/preview", { body: { items: cart } }))
      : Promise.resolve(null),
  );
  function change(productId: string, qty: number) {
    setCart((items) => [
      ...items.filter((i) => i.productId !== productId),
      ...(qty > 0 ? [{ productId, qty }] : []),
    ]);
  }
  return (
    <>
      <section className="hero">
        <div>
          <small>Gogamukh · Assam</small>
          <h1>
            Our shops.
            <br />
            One basket.
          </h1>
          <p>Browse local stores and check delivery to your pin.</p>
        </div>
        <AssameseHeritagePavilion className="landscape" />
      </section>
      <div className="columns">
        <section className="stack">
          <details className="panel">
            <summary>
              <MapPin size={18} /> Delivery pin · {pin.lat}, {pin.lng}{" "}
              {shops.value?.deliveryArea?.inside === false ? " · Outside delivery area" : ""}
            </summary>
            <form
              className="line"
              onSubmit={(e) => {
                const d = form(e);
                setPin({ lat: Number(d.get("lat")), lng: Number(d.get("lng")) });
                setOffset(0);
              }}
            >
              <label>
                Latitude
                <input
                  required
                  type="number"
                  step="any"
                  min="-90"
                  max="90"
                  name="lat"
                  defaultValue={pin.lat}
                />
              </label>
              <label>
                Longitude
                <input
                  required
                  type="number"
                  step="any"
                  min="-180"
                  max="180"
                  name="lng"
                  defaultValue={pin.lng}
                />
              </label>
              <button>Update pin</button>
            </form>
          </details>
          <form
            className="line"
            onSubmit={(e) => {
              setQuery(field(form(e), "q"));
              setOffset(0);
            }}
          >
            <input
              aria-label="Search products"
              name="q"
              minLength={2}
              maxLength={60}
              type="search"
              placeholder="Search products (2–60 characters)"
            />
            <button>Search</button>
            <select
              aria-label="Category"
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">All categories</option>
              {categories.value?.categories.map((c) => (
                <option value={c.categoryId} key={c.categoryId}>
                  {c.name}
                </option>
              ))}
            </select>
          </form>
          <div className="line">
            {[{ shopId: "", name: "All shops", isOpen: true }, ...(shops.value?.shops ?? [])].map(
              (s) => (
                <button
                  key={s.shopId}
                  className={shop === s.shopId ? "" : "quiet"}
                  onClick={() => {
                    setShop(s.shopId);
                    setOffset(0);
                  }}
                >
                  {s.name}
                  {s.isOpen ? "" : " · Closed"}
                </button>
              ),
            )}
          </div>
          <Notice text={products.error || shops.error || categories.error} />
          {!products.value && !products.error && <p>Loading products…</p>}
          {products.value?.total === 0 && (
            <p>No matching products. Check your filters or local sample data.</p>
          )}
          <div className="tiles">
            {products.value?.products.map((p) => {
              const qty = cart.find((x) => x.productId === p.productId)?.qty ?? 0;
              const Icon = p.hotFood
                ? Utensils
                : p.category.name.includes("Books")
                  ? BookOpen
                  : ShoppingBasket;
              return (
                <article className="panel product" key={p.productId}>
                  <div className={"art " + (Icon === BookOpen ? "gold" : "")}>
                    {p.imageUrl?.startsWith("https://") ? (
                      <Image
                        width={240}
                        height={150}
                        unoptimized
                        src={p.imageUrl}
                        alt=""
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <Icon size={40} strokeWidth={1.4} />
                    )}
                  </div>
                  <small>{p.shop.name}</small>
                  <h3>{p.name}</h3>
                  <p>{p.unitLabel}</p>
                  <div className="line spread">
                    <strong>{rupees(p.pricePaise)}</strong>
                    <button
                      aria-label={"Add " + p.name}
                      disabled={!p.canOrder || qty >= 99 || (!qty && cart.length >= 50)}
                      onClick={() => change(p.productId, qty + 1)}
                    >
                      {!p.shop.isOpen
                        ? "Closed"
                        : !p.canOrder
                          ? "Sold out"
                          : qty
                            ? "Add · " + qty
                            : "Add +"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
          <Pager
            step={12}
            offset={offset}
            total={products.value?.total ?? 0}
            onChange={setOffset}
          />
        </section>
        <aside className="stack">
          <section className="panel stack">
            <h2>
              <ShoppingBag /> Your basket
            </h2>
            {!cart.length && <p>Add products from one or more shops.</p>}
            <Notice text={preview.error} />
            {cart.map((i) => {
              const line = preview.value?.lines.find((l) => l.productId === i.productId);
              return (
                <div className="row" key={i.productId}>
                  <strong>{line && "name" in line ? line.name : "Item"}</strong>
                  <div className="line">
                    <button
                      className="quiet"
                      aria-label="Decrease quantity"
                      onClick={() => change(i.productId, i.qty - 1)}
                    >
                      −
                    </button>
                    {i.qty}
                    <button
                      className="quiet"
                      aria-label="Increase quantity"
                      disabled={i.qty >= 99}
                      onClick={() => change(i.productId, i.qty + 1)}
                    >
                      +
                    </button>
                    {line && "pricePaise" in line && rupees(line.pricePaise * i.qty)}
                  </div>
                  {line?.reason && <Notice text={line.reason} />}
                </div>
              );
            })}
            {preview.value && (
              <>
                <strong>Items · {rupees(preview.value.itemsTotalPaise)}</strong>
                <Notice text={preview.value.issues.join(", ")} />
              </>
            )}
          </section>
          {user === null && <Login />}
          {user && (
            <Checkout
              key={user.userId}
              userId={user.userId}
              items={cart}
              pin={pin}
              hot={!!preview.value?.hasHotFood}
              allowed={
                !!preview.value &&
                !preview.value.issues.length &&
                preview.value.lines.every((l) => l.canOrder)
              }
              clear={() => setCart([])}
            />
          )}
        </aside>
      </div>
    </>
  );
}
