"use client";
import { useBrowserState, useClock } from "@/lib/browser-state";

import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  Boxes,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Clock3,
  ClipboardList,
  History,
  LayoutDashboard,
  MapPin,
  Package,
  PackageCheck,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  Store,
  Wallet,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api, read, rupees, ApiError } from "@/lib/nijomart/client";
import { useDevice, useLoad, useAction, form, field } from "../shared";
import "./seller.css";

type View = "overview" | "orders" | "products" | "returns" | "fines" | "finance";
type OrderAction = "accept" | "ready" | "reject" | "cancel";

const navigation: { id: View; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "orders", label: "Orders", icon: ShoppingBag },
  { id: "products", label: "Products", icon: Package },
  { id: "returns", label: "Returns", icon: RotateCcw },
  { id: "fines", label: "Fines & notices", icon: ClipboardList },
  { id: "finance", label: "Finance", icon: Wallet },
];

/** How often the order list is refreshed while the page is visible. */
const ORDER_POLL_MS = 30_000;
/** Backend limits (backend/src/routes/products.ts). */
const MAX_PRICE_RUPEES = 1_000_000;
const MAX_STOCK = 1_000_000;

type Shop = {
  name: string;
  addressText: string;
  status: string;
  isOpen: boolean;
  rejectionReason?: string | null;
};

type Order = {
  id: string;
  order_no: number | string;
  status: "awaiting_shop" | "accepted" | "ready_for_pickup" | string;
  mode: "window" | "on_demand" | string;
  placed_at: string;
  slot_start: string | null;
  slot_end?: string | null;
  items_total_paise?: number | string;
  seller_payable_paise?: number | string;
  items?: { name: string; qty: number; unitPricePaise: number }[] | null;
};

type Product = {
  productId: string;
  categoryName: string;
  name: string;
  imageUrl: string | null;
  sku: string | null;
  unitLabel: string | null;
  pricePaise: number;
  mrpPaise: number | null;
  sellerReceivesPaise: number;
  isActive: boolean;
  isAvailable: boolean;
  stock: { onHand: number; available: number; reserved: number; lowStockThreshold: number; isLow: boolean };
};

type Fine = {
  shop_order_id: string;
  amount_paise: number;
  status: string;
  reason: string;
  seller_explanation: string | null;
  explain_until: string;
};

const applicationLabels: Record<string, { title: string; text: string }> = {
  pending_verification: {
    title: "Application under review",
    text: "Your shop application has been received. The NijoMart team will review it before you can manage products and accept orders.",
  },
  draft: {
    title: "Application not yet submitted",
    text: "Your shop has been created but the application is not complete. Contact the NijoMart operations team to finish onboarding.",
  },
  agreement_signed: {
    title: "Agreement signed",
    text: "Thank you for signing the partner agreement. The NijoMart team will help you complete the remaining onboarding steps.",
  },
  catalog_setup: {
    title: "Catalogue set-up in progress",
    text: "Your catalogue is being prepared. Your dashboard will open once the NijoMart team approves the shop.",
  },
};

/* ---------- Order helpers ---------- */

const statusRank: Record<string, number> = { awaiting_shop: 0, accepted: 1, ready_for_pickup: 2 };

/** The time the backend uses for this order's next deadline (seller-orders service). */
function dueAt(order: Order) {
  return Date.parse(order.mode === "window" && order.slot_start ? order.slot_start : order.placed_at);
}

/** Orders that need a response first, then the oldest deadline first. */
function byUrgency(a: Order, b: Order) {
  return (statusRank[a.status] ?? 3) - (statusRank[b.status] ?? 3) || dueAt(a) - dueAt(b);
}

function orderStatus(order: Order) {
  if (order.status === "awaiting_shop") return { text: "Needs response", tone: "waiting" };
  if (order.status === "ready_for_pickup") return { text: "Ready for pickup", tone: "ready" };
  return { text: "Preparing", tone: "progress" };
}

function deadlineText(order: Order) {
  if (order.status === "awaiting_shop") {
    return order.mode === "window" && order.slot_start
      ? `Respond before ${formatDate(order.slot_start)}`
      : "Respond quickly. Unanswered orders are rejected automatically.";
  }
  if (order.status === "accepted" && order.mode === "window" && order.slot_start) {
    return `Have it ready for the ${formatDate(order.slot_start)} delivery window`;
  }
  return null;
}

const actionDone: Record<OrderAction, string> = {
  accept: "accepted",
  ready: "marked ready for pickup",
  reject: "rejected",
  cancel: "cancelled",
};

/* ---------- Page ---------- */

export default function Seller() {
  const { user, refresh } = useDevice();
  const signOutTask = useAction();
  return (
    <div className="seller-page">
      <header className="seller-top">
        <div className="seller-top-inner">
          <Link href="/" className="seller-brand" aria-label="NijoMart home">
            <strong>NijoMart</strong>
            <span>Gogamukh · Seller Desk</span>
          </Link>
          <div className="seller-top-actions">
            <Link href="/" className="seller-top-btn">
              Back to market
            </Link>
            {user && (
              <button
                type="button"
                className="seller-top-btn"
                disabled={signOutTask.busy}
                onClick={() =>
                  void signOutTask.run(async () => {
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
      <div className="seller-awning" aria-hidden="true" />
      <main className="seller-main">
        {user ? (
          <Desk key={user.userId} />
        ) : user === null ? (
          <SellerSignIn />
        ) : (
          <div className="seller-card seller-application">
            <div className="seller-empty"><RefreshCw size={24} /><strong>Checking your account</strong><p>Loading your seller workspace…</p></div>
          </div>
        )}
      </main>
      <footer className="seller-foot">
        NijoMart · Gogamukh, Dhemaji, Assam
      </footer>
    </div>
  );
}

type SellerAuthMode = "password" | "pin" | "activate";

function sellerDeviceId() {
  const key = "nm.seller.device";
  try {
    const existing = localStorage.getItem(key);
    if (existing) return existing;
    const made = Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    localStorage.setItem(key, made);
    return made;
  } catch {
    return crypto.randomUUID();
  }
}

function SellerSignIn() {
  const { refresh } = useDevice();
  const activation = () => new URLSearchParams(location.search).get("code")?.trim() || "";
  const [mode, setMode] = useBrowserState<SellerAuthMode>("seller-mode", "password", () =>
    activation() ? "activate" : "password",
  );
  const [loginId, setLoginId] = useBrowserState("nm.seller.loginId", "", () =>
    localStorage.getItem("nm.seller.loginId") || "",
  );
  const [code, setCode] = useBrowserState("seller-code", "", activation);
  const [showPassword, setShowPassword] = useState(false);
  const [info, setInfo] = useState("");
  const task = useAction();


  function rememberLoginId(value: string) {
    setLoginId(value);
    try {
      localStorage.setItem("nm.seller.loginId", value);
    } catch {
      // ignore storage errors
    }
  }

  function switchMode(next: SellerAuthMode) {
    setInfo("");
    setMode(next);
  }

  return (
    <div className="seller-application">
      <div className="seller-heading">
        <div>
          <div className="seller-eyebrow">NijoMart partner portal</div>
          <h1 className="seller-title">
            {mode === "activate" ? "Activate seller account" : "Seller sign in"}
          </h1>
          <p className="seller-subtitle">
            {mode === "activate"
              ? "Enter the one-time activation code issued by the NijoMart admin team."
              : mode === "pin"
                ? "Use your seller login ID and 4-digit PIN on this trusted device."
                : "Sign in with your seller login ID and password."}
          </p>
        </div>
      </div>

      <div className="seller-card seller-section">
        <div className="seller-actions" role="tablist" aria-label="Seller sign in method">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "password"}
            className={mode === "password" ? "seller-btn small" : "seller-btn secondary small"}
            onClick={() => switchMode("password")}
          >
            Login ID &amp; password
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "pin"}
            className={mode === "pin" ? "seller-btn small" : "seller-btn secondary small"}
            onClick={() => switchMode("pin")}
          >
            Quick PIN
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "activate"}
            className={mode === "activate" ? "seller-btn small" : "seller-btn secondary small"}
            onClick={() => switchMode("activate")}
          >
            Activate account
          </button>
        </div>

        {info && <div className="seller-success" role="status">{info}</div>}

        {mode === "password" && (
          <form
            className="seller-form"
            onSubmit={(e) => {
              const data = form(e);
              void task.run(async () => {
                setInfo("");
                const id = field(data, "loginId").toLowerCase();
                if (!/^[a-z]([a-z0-9]|[._-][a-z0-9])*$/.test(id) || id.length < 5 || id.length > 24) {
                  throw Error("Enter a valid seller login ID (5–24 lowercase letters, digits, ., _, or -).");
                }
                const password = String(data.get("password") ?? "");
                if (!password) throw Error("Enter your password.");
                const pin = field(data, "pin");
                if (pin && !/^\d{4}$/.test(pin)) {
                  throw Error("Quick PIN must be exactly 4 digits.");
                }
                rememberLoginId(id);
                await read(
                  api.POST("/auth/seller/login", {
                    body: {
                      loginId: id,
                      password,
                      deviceId: sellerDeviceId(),
                      ...(pin ? { pin } : {}),
                    },
                  }),
                );
                refresh();
              });
            }}
          >
            <label>
              Seller login ID
              <input
                name="loginId"
                required
                minLength={5}
                maxLength={24}
                autoComplete="username"
                placeholder="e.g. gogamukh.books"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
              />
            </label>
            <label>
              Password
              <input
                name="password"
                type={showPassword ? "text" : "password"}
                required
                maxLength={128}
                autoComplete="current-password"
              />
            </label>
            <label>
              Set or update 4-digit quick PIN (optional)
              <input
                name="pin"
                type={showPassword ? "text" : "password"}
                inputMode="numeric"
                maxLength={4}
                autoComplete="off"
                placeholder="4 digits for quick unlock on this device"
              />
            </label>
            <div>
              <button
                type="button"
                className="seller-link"
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? "Hide password & PIN" : "Show password & PIN"}
              </button>
            </div>
            {task.error && <div className="seller-notice" role="alert">{task.error}</div>}
            <button className="seller-btn" disabled={task.busy}>
              {task.busy ? "Signing in…" : "Sign in to seller desk"}
            </button>
          </form>
        )}

        {mode === "pin" && (
          <form
            className="seller-form"
            onSubmit={(e) => {
              const data = form(e);
              void task.run(async () => {
                setInfo("");
                const id = field(data, "loginId").toLowerCase();
                if (!/^[a-z]([a-z0-9]|[._-][a-z0-9])*$/.test(id) || id.length < 5 || id.length > 24) {
                  throw Error("Enter a valid seller login ID (5–24 characters).");
                }
                const pin = field(data, "pin");
                if (!/^\d{4}$/.test(pin)) throw Error("Enter your 4-digit PIN.");
                rememberLoginId(id);
                try {
                  await read(
                    api.POST("/auth/seller/login/pin", {
                      body: { loginId: id, pin },
                    }),
                  );
                } catch (err) {
                  if (err instanceof ApiError && err.status === 401 && err.message.toLowerCase().includes("password")) {
                    setMode("password");
                    setInfo("This device needs a password sign-in first to trust it for PIN login.");
                    return;
                  }
                  throw err;
                }
                refresh();
              });
            }}
          >
            <label>
              Seller login ID
              <input
                name="loginId"
                required
                minLength={5}
                maxLength={24}
                autoComplete="username"
                placeholder="e.g. gogamukh.books"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
              />
            </label>
            <label>
              4-digit PIN
              <input
                name="pin"
                type={showPassword ? "text" : "password"}
                inputMode="numeric"
                required
                maxLength={4}
                autoComplete="off"
                placeholder="••••"
              />
            </label>
            <div>
              <button
                type="button"
                className="seller-link"
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? "Hide PIN" : "Show PIN"}
              </button>
            </div>
            {task.error && <div className="seller-notice" role="alert">{task.error}</div>}
            <button className="seller-btn" disabled={task.busy}>
              {task.busy ? "Verifying PIN…" : "Sign in with PIN"}
            </button>
          </form>
        )}

        {mode === "activate" && (
          <form
            className="seller-form"
            onSubmit={(e) => {
              const data = form(e);
              void task.run(async () => {
                setInfo("");
                const rawCode = field(data, "code");
                if (rawCode.length < 16 || rawCode.length > 40) {
                  throw Error("Enter the activation code given by the NijoMart admin team (16–40 characters).");
                }
                const password = String(data.get("password") ?? "");
                if (password.length < 8 || password.length > 128) {
                  throw Error("Use 8–128 characters for your password.");
                }
                if (
                  !/\p{Lu}/u.test(password) ||
                  !/\p{Ll}/u.test(password) ||
                  !/\p{N}/u.test(password) ||
                  !/[^\p{L}\p{N}\s\p{C}]/u.test(password)
                ) {
                  throw Error("Password needs an uppercase letter, a lowercase letter, a number and a special character.");
                }
                if (/^(.)\1+$/.test(password)) {
                  throw Error("Do not repeat the same character for your password.");
                }
                const pin = field(data, "pin");
                if (!/^\d{4}$/.test(pin)) {
                  throw Error("Choose a 4-digit quick PIN.");
                }
                await read(
                  api.POST("/auth/operator/activate", {
                    body: {
                      code: rawCode,
                      password,
                      pin,
                      deviceId: sellerDeviceId(),
                    },
                  }),
                );
                refresh();
              });
            }}
          >
            <label>
              Admin-issued activation code
              <input
                name="code"
                required
                minLength={16}
                maxLength={40}
                autoComplete="off"
                placeholder="Paste your one-time activation code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <label>
              Create password
              <input
                name="password"
                type={showPassword ? "text" : "password"}
                required
                minLength={8}
                maxLength={128}
                autoComplete="new-password"
              />
              <small className="seller-hint">
                8–128 characters with uppercase, lowercase, number and special character.
              </small>
            </label>
            <label>
              Choose a 4-digit quick PIN
              <input
                name="pin"
                type={showPassword ? "text" : "password"}
                inputMode="numeric"
                required
                maxLength={4}
                autoComplete="off"
                placeholder="Avoid simple PINs like 1234"
              />
            </label>
            <div>
              <button
                type="button"
                className="seller-link"
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? "Hide password & PIN" : "Show password & PIN"}
              </button>
            </div>
            {task.error && <div className="seller-notice" role="alert">{task.error}</div>}
            <button className="seller-btn" disabled={task.busy}>
              {task.busy ? "Activating…" : "Activate & sign in"}
            </button>
          </form>
        )}
      </div>

      <div className="seller-card seller-gap">
        <div className="seller-shop-id">
          <span className="seller-shop-mark"><Store size={20}/></span>
          <div>
            <strong>Partner workspace</strong>
            <p className="seller-subtitle">
              Accounts are created and approved by the NijoMart admin team. Use your activation code the first time, then sign in with your login ID.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

function Desk() {
  const { refresh } = useDevice();
  const signOutTask = useAction();
  const shop = useLoad("seller-shop", async () => {
    try {
      return await read(api.GET("/seller/shop"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      if (error instanceof ApiError && error.status === 403) return "forbidden" as const;
      throw error;
    }
  });
  const task = useAction();
  const current = shop.value === "forbidden" ? undefined : (shop.value as Shop | null | undefined);

  if (shop.value === "forbidden") {
    return (
      <div className="seller-application seller-card">
        <div className="seller-empty">
          <Store size={28} />
          <strong>Seller sign in required</strong>
          <p>
            You are currently signed in with a customer or driver account. Sign out to open the Seller Desk with your seller login ID, Quick PIN, or activation code.
          </p>
          <div className="seller-actions seller-gap" style={{ justifyContent: "center" }}>
            <button
              type="button"
              className="seller-btn"
              disabled={signOutTask.busy}
              onClick={() =>
                void signOutTask.run(async () => {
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
              Sign out &amp; sign in as seller
            </button>
            <Link href="/" className="seller-btn secondary">
              Back to market
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <section className="seller-heading">
        <div>
          <div className="seller-eyebrow">NijoMart · Seller workspace</div>
          <h1 className="seller-title">Your business, at a glance.</h1>
          <p className="seller-subtitle">A clear view of what needs your attention today.</p>
        </div>
        <div className="seller-actions">
          <button className="seller-btn secondary" onClick={shop.refresh}><RefreshCw size={14}/> Refresh</button>
        </div>
      </section>
      {shop.error && <div className="seller-notice" role="alert">{shop.error}</div>}
      {current?.status === "approved" ? (
        <SellerWorkspace shop={current} refreshShop={shop.refresh} />
      ) : current?.status === "rejected" ? (
        <ApplicationForm refresh={shop.refresh} task={task} rejection={current.rejectionReason ?? undefined} />
      ) : current === null ? (
        <ApplicationForm refresh={shop.refresh} task={task} />
      ) : current ? (
        <ApplicationStatus shop={current} />
      ) : shop.error ? null : (
        <div className="seller-card seller-empty"><RefreshCw size={24}/><strong>Loading shop details</strong><p>Your seller workspace will appear here.</p></div>
      )}
    </div>
  );
}

function ApplicationStatus({ shop }: { shop: Shop }) {
  const label = applicationLabels[shop.status] ?? {
    title: "Shop not active yet",
    text: `Your shop status is "${shop.status.replaceAll("_", " ")}". Contact the NijoMart operations team if you need help.`,
  };
  return (
    <div className="seller-application seller-card">
      <div className="seller-empty">
        <Clock3 size={30}/>
        <strong>{label.title}</strong>
        <p>{label.text}</p>
        <div className="seller-gap"><span className="seller-status pending">{shop.status.replaceAll("_", " ")}</span></div>
      </div>
      <div className="seller-alert neutral"><strong>{shop.name}</strong>{shop.addressText}</div>
    </div>
  );
}

function ApplicationForm({ refresh, task, rejection }: { refresh: () => void; task: ReturnType<typeof useAction>; rejection?: string }) {
  return (
    <div className="seller-application seller-card">
      <div className="seller-eyebrow">Get started</div>
      <h2 className="seller-card-title">Register your shop</h2>
      <p className="seller-subtitle seller-intro">Share your shop details. Your dashboard will become available after approval.</p>
      {rejection && <div className="seller-notice seller-gap-bottom">Previous application: {rejection}</div>}
      {task.error && <div className="seller-notice" role="alert">{task.error}</div>}
      <form className="seller-form" onSubmit={(event) => {
        const data = form(event);
        task.run(async () => {
          await read(api.POST("/seller/apply", { body: {
            name: field(data, "name"),
            addressText: field(data, "address"),
            lat: Number(data.get("lat")),
            lng: Number(data.get("lng")),
          }}));
          refresh();
        });
      }}>
        <div className="seller-form-grid">
          <label>Shop name<input name="name" minLength={2} maxLength={80} required placeholder="Enter your shop name" /></label>
          <label>Shop address<input name="address" minLength={5} maxLength={500} required placeholder="Full shop address" /></label>
          <label>Latitude<input name="lat" type="number" step="any" min={-90} max={90} required placeholder="e.g. 27.5" /></label>
          <label>Longitude<input name="lng" type="number" step="any" min={-180} max={180} required placeholder="e.g. 94.5" /></label>
        </div>
        <div><button className="seller-btn" disabled={task.busy}>Submit application <ArrowRight size={15}/></button></div>
      </form>
    </div>
  );
}

function SellerWorkspace({ shop, refreshShop }: { shop: Shop; refreshShop: () => void }) {
  const [view, setView] = useState<View>("overview");
  const [notice, setNotice] = useState("");
  const orders = useLoad("seller-orders", () => read(api.GET("/seller/orders")));
  const products = useLoad("seller-products", () => read(api.GET("/seller/products", { params: { query: { offset: 0, limit: 100 } } })));
  const fines = useLoad("seller-fines", () => read(api.GET("/seller/fines")));
  const returns = useLoad("seller-returns", () => read(api.GET("/seller/returns")));
  const task = useAction();

  // Keep the order list current so new orders show up without a manual refresh.
  const refreshOrders = orders.refresh;
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") refreshOrders(); };
    const timer = window.setInterval(tick, ORDER_POLL_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refreshOrders]);

  const orderRows = useMemo(() => [...((orders.value ?? []) as Order[])].sort(byUrgency), [orders.value]);
  const productRows = (products.value?.products ?? []) as Product[];
  const fineRows = (fines.value ?? []) as Fine[];
  const needsAction = orderRows.filter((item) => item.status === "awaiting_shop").length;
  const preparing = orderRows.filter((item) => item.status === "accepted").length;
  const ready = orderRows.filter((item) => item.status === "ready_for_pickup").length;
  const restock = productRows.filter((item) => item.stock.isLow);
  const pendingFines = fineRows.filter((item) => item.status === "pending").length;
  const pendingReturns = (returns.value ?? []).length;
  const refreshAll = () => { orders.refresh(); products.refresh(); fines.refresh(); returns.refresh(); };

  function runOrder(order: Order, action: OrderAction, reason?: string, onDone?: () => void) {
    setNotice("");
    return task.run(async () => {
      const params = { path: { id: order.id } };
      try {
        if (action === "accept") await read(api.POST("/seller/orders/{id}/accept", { params }));
        else if (action === "ready") await read(api.POST("/seller/orders/{id}/ready", { params }));
        else if (action === "reject") await read(api.POST("/seller/orders/{id}/reject", { params, body: { reason: reason ?? "" } }));
        else await read(api.POST("/seller/orders/{id}/cancel", { params, body: { reason: reason ?? "" } }));
      } finally {
        // The order may have changed on the server even if this request failed (e.g. deadline passed).
        orders.refresh();
      }
      setNotice(`Order #${order.order_no} ${actionDone[action]}.`);
      onDone?.();
    });
  }

  return (
    <div className="seller-workspace">
      <aside className="seller-sidebar" aria-label="Seller navigation">
        <div className="seller-sidebar-label">Workspace</div>
        <nav className="seller-nav">
          {navigation.map((item) => {
            const Icon = item.icon;
            const badge = item.id === "orders" ? needsAction : item.id === "fines" ? pendingFines : item.id === "returns" ? pendingReturns : 0;
            return (
              <button key={item.id} type="button"
                aria-current={view === item.id ? "page" : undefined}
                onClick={() => { setView(item.id); setNotice(""); }}>
                <Icon size={17}/>{item.label}
                {badge > 0 && <span className="seller-badge" aria-label={`${badge} need attention`}>{badge}</span>}
              </button>
            );
          })}
        </nav>
        <div className="seller-sidebar-foot">
          <strong>Need help?</strong><br/>
          Contact the NijoMart operations team for shop or order support.
        </div>
      </aside>

      <div className="seller-content">
        <section className="seller-shopbar">
          <div className="seller-shop-id">
            <span className="seller-shop-mark"><Store size={21}/></span>
            <div className="seller-shrink">
              <h2>{shop.name}</h2>
              <p><MapPin size={11} className="seller-inline-icon"/> {shop.addressText}</p>
            </div>
          </div>
          <div className="seller-actions">
            <span className={"seller-status " + (shop.isOpen ? "" : "closed")}>{shop.isOpen ? "Shop is open" : "Shop is closed"}</span>
            <button className="seller-btn secondary small" disabled={task.busy}
              onClick={() => {
                setNotice("");
                task.run(async () => {
                  await read(api.PATCH("/seller/shop", { body: { isOpen: !shop.isOpen } }));
                  refreshShop();
                  setNotice(shop.isOpen ? "Your shop is now closed to new orders." : "Your shop is now open for orders.");
                });
              }}>
              <Power size={13}/>{shop.isOpen ? "Close shop" : "Open shop"}
            </button>
          </div>
        </section>

        {task.error && <div className="seller-notice" role="alert">{task.error}</div>}
        {notice && <div className="seller-success" role="status">{notice}</div>}

        {view === "overview" && (
          <Overview orderRows={orderRows} productTotal={products.value?.total}
            needsAction={needsAction} preparing={preparing} ready={ready} restock={restock}
            loading={!orders.value || !products.value} errors={[orders.error, products.error, fines.error].filter(Boolean).join(" ")}
            onView={setView} onRefresh={refreshAll} onOrderAction={(order, action) => runOrder(order, action)}
            busy={task.busy}/>
        )}
        {view === "orders" && (
          <OrdersPanel orders={orderRows} loading={!orders.value} error={orders.error} busy={task.busy}
            refresh={orders.refresh} onAction={runOrder}/>
        )}
        {view === "products" && <ProductsPanel onCatalogueChanged={products.refresh}/>}
        {view === "returns" && <ReturnsPanel rows={returns.value ?? []} loading={!returns.value} error={returns.error} refresh={returns.refresh} />}
        {view === "fines" && <FinesPanel fines={fineRows} loading={!fines.value} error={fines.error} refresh={fines.refresh}/>}
        {view === "finance" && <FinancePanel />}
      </div>
    </div>
  );
}

function Overview({
  orderRows, productTotal, needsAction, preparing, ready, restock, loading, errors, onView, onRefresh, onOrderAction, busy,
}: {
  orderRows: Order[]; productTotal?: number;
  needsAction: number; preparing: number; ready: number; restock: Product[];
  loading: boolean; errors: string; onView: (view: View) => void; onRefresh: () => void;
  onOrderAction: (order: Order, action: "accept" | "ready") => void; busy: boolean;
}) {
  // orderRows is already sorted by urgency, so the top five are the ones that matter most.
  const attention = orderRows.filter((order) => order.status !== "ready_for_pickup").slice(0, 5);
  return (
    <>
      <div className="seller-heading seller-heading-tight">
        <div><div className="seller-eyebrow">Business overview</div><h2 className="seller-card-title seller-section-title">{greeting()}. Here’s your shop summary.</h2><p className="seller-subtitle">Your live operational activity from NijoMart.</p></div>
        <button className="seller-btn secondary small" onClick={onRefresh}><RefreshCw size={13}/> Refresh data</button>
      </div>
      {errors && <div className="seller-notice" role="alert">{errors}</div>}
      <div className="seller-grid">
        <StatCard icon={<ShoppingBag size={17}/>} value={loading ? "—" : needsAction} label="New orders" note="Waiting for your response" tone="amber" onClick={() => onView("orders")}/>
        <StatCard icon={<Clock3 size={17}/>} value={loading ? "—" : preparing} label="Being prepared" note="Accepted orders not yet ready" tone="blue" onClick={() => onView("orders")}/>
        <StatCard icon={<PackageCheck size={17}/>} value={loading ? "—" : ready} label="Ready for pickup" note="Waiting for delivery partner" onClick={() => onView("orders")}/>
        <StatCard icon={<Boxes size={17}/>} value={loading ? "—" : (productTotal ?? 0)} label="Listed products" note="Products in your catalogue" onClick={() => onView("products")}/>
      </div>
      <div className="seller-panels">
        <section className="seller-card">
          <div className="seller-card-head">
            <div><h3 className="seller-card-title">Orders needing attention</h3><p className="seller-card-desc">Most urgent first. Review incoming orders and update their progress.</p></div>
            <button className="seller-link" onClick={() => onView("orders")}>All orders <ChevronRight size={14}/></button>
          </div>
          {loading ? (
            <div className="seller-empty"><RefreshCw size={22}/><strong>Loading orders</strong></div>
          ) : attention.length ? attention.map((order) => (
            <OrderRow key={order.id} order={order} busy={busy} onAction={onOrderAction}/>
          )) : (
            <div className="seller-empty"><ShoppingBag size={24}/><strong>Nothing needs your attention</strong><p>New customer orders will appear here as soon as they are placed.</p></div>
          )}
        </section>
        <div className="seller-section">
          <section className="seller-card">
            <div className="seller-card-head"><div><h3 className="seller-card-title">Quick actions</h3><p className="seller-card-desc">Common tasks for your shop.</p></div></div>
            <div className="seller-quick-list">
              <button className="seller-quick" onClick={() => onView("products")}><span className="seller-quick-icon"><Plus size={16}/></span><span><strong>Add a product</strong><small>Update your catalogue</small></span><ChevronRight size={15}/></button>
              <button className="seller-quick" onClick={() => onView("orders")}><span className="seller-quick-icon"><ShoppingBag size={16}/></span><span><strong>Manage orders</strong><small>Accept and prepare orders</small></span><ChevronRight size={15}/></button>
              <button className="seller-quick" onClick={() => onView("fines")}><span className="seller-quick-icon"><ClipboardList size={16}/></span><span><strong>Fines & notices</strong><small>Review shop notices</small></span><ChevronRight size={15}/></button>
            </div>
          </section>
          <section className="seller-card">
            <div className="seller-card-head"><div><h3 className="seller-card-title">Stock watch</h3><p className="seller-card-desc">Items that may need restocking.</p></div><button className="seller-link" onClick={() => onView("products")}>Inventory <ChevronRight size={14}/></button></div>
            {restock.length ? restock.slice(0,4).map((product) => (
              <div className="seller-order" key={product.productId}>
                <div><div className="seller-order-name">{product.name}</div><div className="seller-order-meta">{product.stock.available} available · alert at {product.stock.lowStockThreshold}</div></div>
                <span className="seller-pill waiting"><AlertTriangle size={11}/> Low</span>
              </div>
            )) : (
              <div className="seller-empty seller-empty-tight"><CheckCircle2 size={22}/><strong>No low-stock alerts</strong><p>Your tracked products are above their stock alert levels.</p></div>
            )}
            {productTotal !== undefined && productTotal > 100 && <p className="seller-card-desc">Stock watch checks the first 100 catalogue entries. Review Products for the complete list.</p>}
          </section>
        </div>
      </div>
    </>
  );
}

function StatCard({ icon, value, label, note, tone, onClick }: { icon: ReactNode; value: string | number; label: string; note: string; tone?: "amber" | "blue"; onClick?: () => void }) {
  return (
    <button type="button" className="seller-stat" onClick={onClick}>
      <div className="seller-stat-top"><span className={"seller-stat-icon " + (tone ?? "")}>{icon}</span></div>
      <div className="seller-stat-value">{value}</div>
      <div className="seller-stat-label">{label}</div>
      <div className="seller-stat-note">{note}</div>
    </button>
  );
}

function OrderRow({ order, busy, onAction }: { order: Order; busy: boolean; onAction: (order: Order, action: "accept" | "ready") => void }) {
  const status = orderStatus(order);
  const itemCount = order.items?.reduce((sum, item) => sum + item.qty, 0) ?? 0;
  const deadline = deadlineText(order);
  return (
    <div className="seller-order">
      <div>
        <div className="seller-order-name">Order #{order.order_no}</div>
        <div className="seller-order-meta">
          <span>{itemCount} {itemCount === 1 ? "item" : "items"}</span>
          <span>{order.mode === "on_demand" ? "On-demand" : "Scheduled"}</span>
          <span>Placed {formatDate(order.placed_at)}</span>
        </div>
        {deadline && <div className="seller-due"><Clock3 size={11}/> {deadline}</div>}
        <div className="seller-gap-small"><span className={"seller-pill " + status.tone}>{status.text}</span></div>
      </div>
      <div className="seller-order-actions">
        {order.status === "awaiting_shop" && <button className="seller-btn small" disabled={busy} onClick={() => onAction(order, "accept")}>Accept order</button>}
        {order.status === "accepted" && <button className="seller-btn small" disabled={busy} onClick={() => onAction(order, "ready")}>Mark ready</button>}
      </div>
    </div>
  );
}

function OrdersPanel({ orders, loading, error, busy, refresh, onAction }: {
  orders: Order[]; loading: boolean; error?: string; busy: boolean; refresh: () => void;
  onAction: (order: Order, action: OrderAction, reason?: string, onDone?: () => void) => void;
}) {
  const [reasons, setReasons] = useState<Record<string,string>>({});
  const clearReason = (id: string) => setReasons((current) => {
    const next = { ...current };
    delete next[id];
    return next;
  });
  return (
    <section className="seller-section">
      <div className="seller-toolbar"><div><div className="seller-eyebrow">Operations</div><h2 className="seller-card-title seller-section-title">Order management</h2><p className="seller-subtitle">Most urgent first. Handle each shop order from acceptance to pickup.</p></div><button className="seller-btn secondary small" onClick={refresh}><RefreshCw size={13}/> Refresh</button></div>
      {error && <div className="seller-notice" role="alert">{error}</div>}
      {loading ? <div className="seller-card seller-empty"><RefreshCw size={22}/><strong>Loading orders</strong><p>Fetching your active orders.</p></div>
       : orders.length === 0 ? <div className="seller-card seller-empty"><ShoppingBag size={26}/><strong>No active orders</strong><p>When customers place orders from your shop, they will appear here. This list refreshes automatically.</p></div>
       : orders.map((order) => {
         const waiting = order.status === "awaiting_shop";
         const accepted = order.status === "accepted";
         const ready = order.status === "ready_for_pickup";
         const status = orderStatus(order);
         const deadline = deadlineText(order);
         const reason = reasons[order.id] ?? "";
         const reasonId = "reason-" + order.id;
         return (
           <article className={"seller-card" + (waiting ? " seller-card-urgent" : "")} key={order.id}>
             <div className="seller-card-head">
               <div><h3 className="seller-card-title">Order #{order.order_no}</h3><p className="seller-card-desc">Placed {formatDate(order.placed_at)} · {order.mode === "on_demand" ? "On-demand" : "Scheduled delivery"}</p></div>
               <span className={"seller-pill " + status.tone}>{status.text}</span>
             </div>
             {order.slot_start && <p className="seller-card-desc"><CalendarDays size={12} className="seller-inline-icon"/> Delivery window: {formatDate(order.slot_start)}{order.slot_end ? ` – ${formatTime(order.slot_end)}` : ""}</p>}
             {deadline && <div className="seller-due"><Clock3 size={11}/> {deadline}</div>}
             <div className="seller-table-wrap"><table className="seller-table"><thead><tr><th>Item</th><th>Quantity</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>
               {(order.items ?? []).map((item,index) => <tr key={order.id + "-" + index}><td>{item.name}</td><td>{item.qty}</td><td>{rupees(item.unitPricePaise)}</td><td>{rupees(item.unitPricePaise * item.qty)}</td></tr>)}
             </tbody></table></div>
             {order.items_total_paise !== undefined && (
               <div className="seller-totals">
                 <span>Items total <strong>{rupees(Number(order.items_total_paise))}</strong></span>
                 {order.seller_payable_paise !== undefined && <span>You receive <strong>{rupees(Number(order.seller_payable_paise))}</strong></span>}
               </div>
             )}
             {(waiting || accepted || ready) && (
               <div className="seller-actions seller-gap">
                 {waiting && <button className="seller-btn" disabled={busy} onClick={() => onAction(order,"accept")}>Accept order</button>}
                 {accepted && <button className="seller-btn" disabled={busy} onClick={() => onAction(order,"ready")}>Mark ready for pickup</button>}
                 {ready && <span className="seller-pill ready"><CheckCircle2 size={12}/> Waiting for delivery partner</span>}
                 <button className="seller-btn danger" disabled={busy || !reason.trim()}
                   title={reason.trim() ? undefined : "Enter a reason first"}
                   onClick={() => onAction(order, waiting ? "reject" : "cancel", reason.trim(), () => clearReason(order.id))}>
                   {waiting ? "Reject order" : "Cancel order"}
                 </button>
               </div>
             )}
             {(waiting || accepted || ready) && <label className="seller-gap" htmlFor={reasonId}>Reason (required to {waiting ? "reject" : "cancel"})
               <input id={reasonId} value={reason} maxLength={300} onChange={(event) => setReasons((current) => ({ ...current, [order.id]: event.target.value }))} placeholder="Enter a clear reason if you cannot fulfil this order"/>
             </label>}
           </article>
         );
       })}
    </section>
  );
}

function ProductsPanel({ onCatalogueChanged }: { onCatalogueChanged: () => void }) {
  const [offset, setOffset] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [notice, setNotice] = useState("");
  const [previewCategory, setPreviewCategory] = useState("");
  const [previewPrice, setPreviewPrice] = useState("");
  const [previewMrp, setPreviewMrp] = useState("");
  const [previewResult, setPreviewResult] = useState<{ commissionBp: number; commissionPaise: number; sellerReceivesPaise: number } | null>(null);
  const previewTask = useAction();
  const task = useAction();
  const pageSize = 12;
  const data = useLoad("seller-products-" + offset, () => read(api.GET("/seller/products", { params: { query: { offset, limit: pageSize } } })));
  const cat = useLoad("seller-categories", () => read(api.GET("/seller/categories")));
  const current = (data.value?.products ?? []) as Product[];
  const count = data.value?.total ?? 0;
  const reload = () => { data.refresh(); onCatalogueChanged(); };
  const save = (message: string, fn: () => Promise<unknown>) => {
    setNotice("");
    return task.run(async () => {
      await fn();
      setNotice(message);
      reload();
    });
  };

  return (
    <section className="seller-section">
      <div className="seller-toolbar"><div><div className="seller-eyebrow">Catalogue</div><h2 className="seller-card-title seller-section-title">Products & inventory</h2><p className="seller-subtitle">Manage product details, pricing and available stock.</p></div><div className="seller-actions"><button className="seller-btn secondary small" onClick={reload}><RefreshCw size={13}/> Refresh</button><button className="seller-btn small" onClick={() => setShowAdd((value) => !value)}><Plus size={14}/> Add product</button></div></div>
      {(data.error || cat.error || task.error) && <div className="seller-notice" role="alert">{task.error || data.error || cat.error}</div>}
      {notice && <div className="seller-success" role="status">{notice}</div>}
      {showAdd && (
        <div className="seller-card">
          <div className="seller-card-head"><div><h3 className="seller-card-title">Add a product</h3><p className="seller-card-desc">Enter accurate details so customers can find the right item.</p></div><button type="button" className="seller-link" onClick={() => setShowAdd(false)}>Close <XCircle size={14}/></button></div>
          <form className="seller-form" onSubmit={(event) => {
            const d = form(event);
            const target = event.currentTarget;
            const mrp = field(d, "mrp");
            const price = Math.round(Number(d.get("price")) * 100);
            if (mrp && Math.round(Number(mrp) * 100) < price) {
              setNotice("");
              task.run(async () => { throw new Error("MRP cannot be lower than the selling price."); });
              return;
            }
            save("Product added successfully.", async () => {
              await read(api.POST("/seller/products", { body: {
                name: field(d,"name"), categoryId: field(d,"category"),
                pricePaise: price,
                mrpPaise: mrp ? Math.round(Number(mrp) * 100) : undefined,
                quantity: Number(d.get("stock")),
                unitLabel: field(d,"unit") || undefined,
                sku: field(d,"sku") || undefined,
                description: field(d,"description") || undefined,
              }}));
              target.reset();
              setPreviewPrice("");
              setPreviewMrp("");
              setPreviewResult(null);
              setShowAdd(false);
            });
          }}>
            <div className="seller-form-grid">
              <label>Product name<input name="name" required minLength={2} maxLength={120} placeholder="e.g. Assam tea 250 g"/></label>
              <label>Category<select name="category" required value={previewCategory} onChange={(e) => { setPreviewCategory(e.target.value); setPreviewResult(null); }}><option value="" disabled>{cat.value ? "Select category" : "Loading categories…"}</option>{cat.value?.categories.map((item) => <option key={item.categoryId} value={item.categoryId}>{item.name}</option>)}</select></label>
              <label>Selling price (₹)<input name="price" type="number" min=".01" max={MAX_PRICE_RUPEES} step=".01" required placeholder="0.00" value={previewPrice} onChange={(e) => { setPreviewPrice(e.target.value); setPreviewResult(null); }}/></label>
              <label>MRP (₹)<input name="mrp" type="number" min=".01" max={MAX_PRICE_RUPEES} step=".01" placeholder="Optional" value={previewMrp} onChange={(e) => { setPreviewMrp(e.target.value); setPreviewResult(null); }}/></label>
              <label>Unit / pack size<input name="unit" maxLength={30} placeholder="e.g. 250 g, 1 piece"/></label>
              <label>Initial stock<input name="stock" type="number" min="0" max={MAX_STOCK} step="1" required defaultValue="0"/></label>
              <label>SKU (optional)<input name="sku" maxLength={40} placeholder="Your product code"/></label>
              <label>Short description<input name="description" maxLength={1000} placeholder="Product details"/></label>
            </div>
            {previewTask.error && <div className="seller-notice" role="alert">{previewTask.error}</div>}
            {previewResult && (
              <div className="seller-preview-box" role="status">
                <span>Commission ({(previewResult.commissionBp / 100).toFixed(2)}%): <strong>{rupees(previewResult.commissionPaise)}</strong></span>
                <span>You receive: <strong>{rupees(previewResult.sellerReceivesPaise)}</strong></span>
              </div>
            )}
            <div className="seller-actions">
              <button className="seller-btn" disabled={task.busy}><Plus size={14}/> Save product</button>
              <button
                type="button"
                className="seller-btn secondary"
                disabled={previewTask.busy || !previewCategory || !previewPrice || Number(previewPrice) <= 0}
                onClick={() =>
                  void previewTask.run(async () => {
                    const pricePaise = Math.round(Number(previewPrice) * 100);
                    const mrpPaise = previewMrp ? Math.round(Number(previewMrp) * 100) : undefined;
                    const res = await read(
                      api.POST("/seller/products/preview-price", {
                        body: { categoryId: previewCategory, pricePaise, mrpPaise },
                      }),
                    );
                    setPreviewResult(res);
                  })
                }
              >
                {previewTask.busy ? "Calculating…" : "Preview payout"}
              </button>
            </div>
          </form>
        </div>
      )}
      <div className="seller-card">
        <div className="seller-card-head"><div><h3 className="seller-card-title">Your catalogue <span className="seller-count">({count})</span></h3><p className="seller-card-desc">Availability and stock are synced with NijoMart. Reserved units belong to open orders.</p></div></div>
        {!data.value ? <div className="seller-empty"><RefreshCw size={22}/><strong>Loading products</strong><p>Fetching your catalogue.</p></div> : current.length === 0 ? <div className="seller-empty"><Package size={25}/><strong>No products yet</strong><p>Add your first product to start building your shop catalogue.</p></div> : (
          <div className="seller-table-wrap"><table className="seller-table seller-products"><thead><tr><th>Product</th><th>Price</th><th>Stock on hand</th><th>Status</th><th>Action</th></tr></thead><tbody>
            {current.map((product) => (
              <ProductRow
                // Remount when the server values change so the inputs never show stale numbers.
                key={`${product.productId}:${product.pricePaise}:${product.stock.onHand}`}
                product={product} busy={task.busy} save={save}/>
            ))}
          </tbody></table></div>
        )}
        {count > pageSize && (
          <div className="seller-pager"><span>{offset+1}–{Math.min(offset+pageSize,count)} of {count} products</span><div className="seller-actions"><button className="seller-btn secondary small" disabled={!offset} onClick={() => setOffset(Math.max(0,offset-pageSize))}>Previous</button><button className="seller-btn secondary small" disabled={offset+pageSize>=count} onClick={() => setOffset(offset+pageSize)}>Next</button></div></div>
        )}
      </div>
    </section>
  );
}

function ProductRow({ product, busy, save }: {
  product: Product; busy: boolean;
  save: (message: string, fn: () => Promise<unknown>) => Promise<void>;
}) {
  const params = { path: { id: product.productId } };
  const visible = product.isActive && product.isAvailable;
  const [showHistory, setShowHistory] = useState(false);
  return (
    <>
      <tr>
        <td><div className="seller-product-name">
          {product.imageUrl
            // Seller images come from arbitrary hosts, so next/image would need a remote allow-list.
            // eslint-disable-next-line @next/next/no-img-element
            ? <img className="seller-product-image" src={product.imageUrl} alt="" />
            : <span className="seller-product-image"><Package size={16}/></span>}
          <span><strong>{product.name}</strong><small>{product.categoryName}{product.unitLabel ? " · "+product.unitLabel : ""}{product.sku ? " · SKU "+product.sku : ""}</small></span>
        </div></td>
        <td>
          <form className="seller-inline-form" onSubmit={(event) => {
            const d = form(event);
            save(`Price updated for ${product.name}.`, () => read(api.PATCH("/seller/products/{id}", { params, body: { pricePaise: Math.round(Number(d.get("price")) * 100) } })));
          }}>
            <input name="price" aria-label={"Price for "+product.name} type="number" required min=".01" max={MAX_PRICE_RUPEES} step=".01" defaultValue={(product.pricePaise/100).toFixed(2)}/>
            <button className="seller-btn small" disabled={busy}>Save</button>
          </form>
          <small className="seller-hint">You receive {rupees(product.sellerReceivesPaise)}</small>
        </td>
        <td>
          <form className="seller-inline-form" onSubmit={(event) => {
            const d = form(event);
            save(`Stock updated for ${product.name}.`, () => read(api.PUT("/seller/products/{id}/stock", { params, body: { onHand: Number(d.get("stock")) } })));
          }}>
            <input name="stock" aria-label={"Stock on hand for "+product.name} type="number" required min={product.stock.reserved} max={MAX_STOCK} step="1" defaultValue={product.stock.onHand}/>
            <button className="seller-btn small" disabled={busy}>Save</button>
          </form>
          <small className={"seller-hint" + (product.stock.isLow ? " low" : "")}>
            {product.stock.available} available · {product.stock.reserved} reserved{product.stock.isLow ? " · low" : ""}
          </small>
        </td>
        <td><span className={"seller-pill "+(visible ? "ready" : "waiting")}>{visible ? "Visible" : product.isActive ? "Hidden" : "Inactive"}</span></td>
        <td>
          <div className="seller-actions">
            {product.isActive ? (
              <button className="seller-btn secondary small" disabled={busy}
                onClick={() => save(product.isAvailable ? `${product.name} is now hidden from customers.` : `${product.name} is now visible to customers.`,
                  () => read(api.PATCH("/seller/products/{id}", { params, body: { isAvailable: !product.isAvailable } })))}>
                {product.isAvailable ? "Hide" : "Show"}
              </button>
            ) : (
              <button className="seller-btn secondary small" disabled={busy}
                onClick={() => save(`${product.name} has been reactivated.`,
                  () => read(api.PATCH("/seller/products/{id}", { params, body: { isActive: true } })))}>
                Reactivate
              </button>
            )}
            <button
              type="button"
              className="seller-btn secondary small"
              onClick={() => setShowHistory((v) => !v)}
            >
              <History size={13} /> {showHistory ? "Close" : "History"}
            </button>
          </div>
        </td>
      </tr>
      {showHistory && <StockHistoryRow productId={product.productId} />}
    </>
  );
}

function StockHistoryRow({ productId }: { productId: string }) {
  const history = useLoad("stock-history-" + productId, () =>
    read(api.GET("/seller/products/{id}/stock-history", { params: { path: { id: productId }, query: { limit: 10 } } })),
  );
  const rows = history.value?.movements ?? [];
  return (
    <tr className="seller-history-row">
      <td colSpan={5}>
        {history.error ? (
          <div className="seller-notice" role="alert">{history.error}</div>
        ) : !history.value ? (
          <small className="seller-subtitle">Loading stock history…</small>
        ) : rows.length === 0 ? (
          <small className="seller-subtitle">No stock changes recorded yet.</small>
        ) : (
          <div className="seller-history-list">
            {rows.map((m) => (
              <div className="seller-history-item" key={m.movementId}>
                <span>
                  <strong>{m.availableDelta > 0 ? `+${m.availableDelta}` : m.availableDelta}</strong>{" "}
                  · {m.type.replaceAll("_", " ")} (available {m.availableAfter}, reserved {m.reservedAfter})
                  {m.note ? ` · ${m.note}` : ""}
                </span>
                <span className="seller-subtitle">{formatDate(m.createdAt)}</span>
              </div>
            ))}
          </div>
        )}
      </td>
    </tr>
  );
}

type ReturnRow = {
  attempt_id: string;
  shop_order_id: string;
  name_snapshot: string;
  qty: number;
  perishable: boolean;
};

function ReturnsPanel({
  rows, loading, error, refresh,
}: {
  rows: ReturnRow[]; loading: boolean; error?: string; refresh: () => void;
}) {
  const task = useAction();
  const [notice, setNotice] = useState("");
  const grouped = useMemo(() => {
    const map = new Map<string, { attemptId: string; shopOrderId: string; items: ReturnRow[] }>();
    for (const row of rows) {
      const entry = map.get(row.attempt_id) ?? { attemptId: row.attempt_id, shopOrderId: row.shop_order_id, items: [] };
      entry.items.push(row);
      map.set(row.attempt_id, entry);
    }
    return [...map.values()];
  }, [rows]);

  return (
    <section className="seller-section">
      <div className="seller-toolbar">
        <div>
          <div className="seller-eyebrow">Failed deliveries</div>
          <h2 className="seller-card-title seller-section-title">Pending returns</h2>
          <p className="seller-subtitle">Confirm when returned items from undelivered orders arrive back at your shop.</p>
        </div>
        <button className="seller-btn secondary small" onClick={refresh}><RefreshCw size={13}/> Refresh</button>
      </div>
      {(error || task.error) && <div className="seller-notice" role="alert">{task.error || error}</div>}
      {notice && <div className="seller-success" role="status">{notice}</div>}
      {loading ? (
        <div className="seller-card seller-empty"><RefreshCw size={22}/><strong>Loading returns</strong></div>
      ) : grouped.length === 0 ? (
        <div className="seller-card seller-empty">
          <RotateCcw size={26}/>
          <strong>No pending returns</strong>
          <p>When a delivery cannot be completed and items are heading back to your shop, they will appear here.</p>
        </div>
      ) : (
        grouped.map((g) => (
          <article className="seller-card" key={g.attemptId}>
            <div className="seller-card-head">
              <div>
                <h3 className="seller-card-title">Return #{g.attemptId.slice(0, 8)}</h3>
                <p className="seller-card-desc">Shop order {g.shopOrderId.slice(0, 8)} · {g.items.length} line item(s)</p>
              </div>
              <span className="seller-pill waiting">Awaiting receipt</span>
            </div>
            <div className="seller-table-wrap">
              <table className="seller-table">
                <thead><tr><th>Item</th><th>Qty</th><th>Type</th></tr></thead>
                <tbody>
                  {g.items.map((item, idx) => (
                    <tr key={`${g.attemptId}-${idx}`}>
                      <td>{item.name_snapshot}</td>
                      <td>{item.qty}</td>
                      <td><span className={"seller-pill " + (item.perishable ? "danger" : "progress")}>{item.perishable ? "Perishable" : "Standard"}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="seller-actions seller-gap">
              <button
                className="seller-btn small"
                disabled={task.busy}
                onClick={() => {
                  setNotice("");
                  void task.run(async () => {
                    await read(api.POST("/seller/attempts/{id}/return", { params: { path: { id: g.attemptId } } }));
                    setNotice(`Return #${g.attemptId.slice(0, 8)} marked as received.`);
                    refresh();
                  });
                }}
              >
                <CheckCircle2 size={14}/> Confirm items received
              </button>
            </div>
          </article>
        ))
      )}
    </section>
  );
}

function FinancePanel() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const next = useLoad("seller-bill-next", () => read(api.GET("/seller/bills/next")));
  const list = useLoad("seller-bills", () => read(api.GET("/seller/bills", { params: { query: { limit: 25, offset: 0 } } })));
  const detail = useLoad(selectedId ? "seller-bill-" + selectedId : "", () =>
    read(api.GET("/seller/bills/{id}", { params: { path: { id: selectedId! } } })),
  );
  const bills = list.value?.bills ?? [];
  const refreshAll = () => { next.refresh(); list.refresh(); if (selectedId) detail.refresh(); };

  return (
    <section className="seller-section">
      <div className="seller-toolbar">
        <div>
          <div className="seller-eyebrow">Payouts &amp; statements</div>
          <h2 className="seller-card-title seller-section-title">Seller finance</h2>
          <p className="seller-subtitle">Track your upcoming settlement and review past payout bills.</p>
        </div>
        <button className="seller-btn secondary small" onClick={refreshAll}><RefreshCw size={13}/> Refresh</button>
      </div>

      {(next.error || list.error) && <div className="seller-notice" role="alert">{next.error || list.error}</div>}

      {next.value && (
        <div className="seller-card">
          <div className="seller-card-head">
            <div>
              <h3 className="seller-card-title">Next payout preview</h3>
              <p className="seller-card-desc">
                Cutoff {formatDate(next.value.cutoff)} · Due {formatDate(next.value.due)}
              </p>
            </div>
            <span className={"seller-pill " + (next.value.destinationVerified ? "ready" : "waiting")}>
              {next.value.destinationVerified ? "Bank verified" : "Bank unverified"}
            </span>
          </div>
          <div className="seller-grid">
            <StatCard icon={<Wallet size={17}/>} value={rupees(Number(next.value.billable.amount))} label="Billable" note={`${next.value.billable.count} delivered order(s)`} />
            <StatCard icon={<Clock3 size={17}/>} value={rupees(Number(next.value.waiting.amount))} label="Waiting" note={`${next.value.waiting.count} order(s) settling`} tone="blue" />
            <StatCard icon={<AlertTriangle size={17}/>} value={rupees(Number(next.value.held.amount))} label="On hold" note={`${next.value.held.count} item(s) held`} tone="amber" />
            <StatCard icon={<CalendarDays size={17}/>} value={formatDate(next.value.deliveredBy)} label="Delivered by" note="Included in this cycle" />
          </div>
        </div>
      )}

      <div className="seller-card">
        <div className="seller-card-head">
          <div>
            <h3 className="seller-card-title">Payout bills</h3>
            <p className="seller-card-desc">Click any bill to inspect order lines and refund adjustments.</p>
          </div>
        </div>
        {!list.value ? (
          <div className="seller-empty"><RefreshCw size={22}/><strong>Loading bills</strong></div>
        ) : bills.length === 0 ? (
          <div className="seller-empty">
            <Wallet size={26}/>
            <strong>No payout bills yet</strong>
            <p>Completed settlement bills will appear here after your first payout cycle.</p>
          </div>
        ) : (
          <div className="seller-table-wrap">
            <table className="seller-table">
              <thead><tr><th>Cutoff</th><th>Gross</th><th>Deductions</th><th>Net payout</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                {bills.map((b) => (
                  <tr key={b.id}>
                    <td>{formatDate(b.cutoff)}</td>
                    <td>{rupees(Number(b.gross))}</td>
                    <td>{rupees(Number(b.deductions))}</td>
                    <td><strong>{rupees(Number(b.net))}</strong></td>
                    <td>
                      <span className={"seller-pill " + (b.state === "paid" ? "ready" : b.overdue ? "danger" : b.state === "cancelled" ? "progress" : "waiting")}>
                        {b.overdue && b.state === "due" ? "overdue" : b.state}
                      </span>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="seller-btn secondary small"
                        onClick={() => setSelectedId((cur) => (cur === b.id ? null : b.id))}
                      >
                        {selectedId === b.id ? "Hide" : "View"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedId && (
        <div className="seller-card">
          <div className="seller-card-head">
            <div>
              <h3 className="seller-card-title">Bill details</h3>
              <p className="seller-card-desc">Bill ID {selectedId.slice(0, 8)}{detail.value?.reference ? ` · Ref ${detail.value.reference}` : ""}</p>
            </div>
            <button type="button" className="seller-link" onClick={() => setSelectedId(null)}>Close <XCircle size={14}/></button>
          </div>
          {detail.error ? (
            <div className="seller-notice" role="alert">{detail.error}</div>
          ) : !detail.value ? (
            <div className="seller-empty"><RefreshCw size={22}/><strong>Loading bill lines</strong></div>
          ) : (
            <div className="seller-table-wrap">
              <table className="seller-table">
                <thead><tr><th>Type</th><th>Shop</th><th>Order</th><th>Amount</th><th>Note</th></tr></thead>
                <tbody>
                  {detail.value.lines.map((line, i) => (
                    <tr key={`${selectedId}-${i}`}>
                      <td><span className={"seller-pill " + (line.type === "refund" ? "danger" : "ready")}>{line.type}</span></td>
                      <td>{line.shopName ?? "—"}</td>
                      <td>{line.orderId ? line.orderId.slice(0, 8) : "—"}</td>
                      <td><strong>{rupees(Number(line.amount))}</strong></td>
                      <td>{line.reason ?? (line.deliveredAt ? `Delivered ${formatDate(line.deliveredAt)}` : "—")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function FinesPanel({ fines, loading, error, refresh }: { fines: Fine[]; loading: boolean; error?: string; refresh: () => void }) {
  const now = useClock();
  const [notice, setNotice] = useState("");
  const task = useAction();
  return (
    <section className="seller-section">
      <div className="seller-toolbar"><div><div className="seller-eyebrow">Shop notices</div><h2 className="seller-card-title seller-section-title">Fines & notices</h2><p className="seller-subtitle">Review cases and submit an explanation where available.</p></div><button className="seller-btn secondary small" onClick={refresh}><RefreshCw size={13}/> Refresh</button></div>
      {(error || task.error) && <div className="seller-notice" role="alert">{task.error || error}</div>}
      {notice && <div className="seller-success" role="status">{notice}</div>}
      {loading ? <div className="seller-card seller-empty"><RefreshCw size={22}/><strong>Loading notices</strong><p>Fetching your shop notices.</p></div> : fines.length === 0 ? <div className="seller-card seller-empty"><BadgeCheck size={27}/><strong>No fines or notices</strong><p>There are no active cases requiring your attention.</p></div> : fines.map((fine) => {
        const canExplain = fine.status === "pending" && !fine.seller_explanation && Date.parse(fine.explain_until) > now;
        return (
          <article className="seller-card" key={fine.shop_order_id}>
            <div className="seller-card-head"><div><h3 className="seller-card-title">{rupees(Number(fine.amount_paise))}</h3><p className="seller-card-desc">Shop order {fine.shop_order_id.slice(0,8)}{fine.status === "pending" ? ` · explain by ${formatDate(fine.explain_until)}` : ""}</p></div><span className={"seller-pill "+(fine.status === "pending" ? "waiting" : "progress")}>{fine.status.replaceAll("_", " ")}</span></div>
            <p className="seller-subtitle">{fine.reason}</p>
            {fine.seller_explanation && <div className="seller-alert neutral"><strong>Your submitted explanation</strong>{fine.seller_explanation}</div>}
            {canExplain && <form className="seller-form seller-gap" onSubmit={(event) => {
              const d = form(event);
              const target = event.currentTarget;
              setNotice("");
              task.run(async () => {
                await read(api.POST("/seller/orders/{id}/explain", { params:{path:{id:fine.shop_order_id}}, body:{reason:field(d,"reason")} }));
                target.reset();
                setNotice("Explanation submitted. The NijoMart team will review it.");
                refresh();
              });
            }}>
              <label>Submit an explanation<input name="reason" required minLength={1} maxLength={300} placeholder="Explain what happened (up to 300 characters)"/></label>
              <div><button className="seller-btn small" disabled={task.busy}>Submit explanation</button></div>
            </form>}
          </article>
        );
      })}
    </section>
  );
}

/* ---------- Formatting ---------- */

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "time not available";
  return new Intl.DateTimeFormat("en-IN", { day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit", timeZone:"Asia/Kolkata" }).format(date);
}

function formatTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", { hour:"2-digit", minute:"2-digit", timeZone:"Asia/Kolkata" }).format(date);
}

function greeting() {
  const hour = Number(new Intl.DateTimeFormat("en-IN", { hour: "numeric", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(new Date()));
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}
