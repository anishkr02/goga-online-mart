"use client";

import { GuidedInput } from "@/components/forms/GuidedInput";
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
  LayoutDashboard,
  MapPin,
  Package,
  PackageCheck,
  Plus,
  Power,
  RefreshCw,
  ShoppingBag,
  Store,
  Wallet,
  XCircle,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { api, read, rupees, ApiError } from "@/lib/nijomart/client";
import { useDevice, useLoad, useAction, form, field, Login, Pager } from "../shared";
import "./seller.css";

type View = "overview" | "orders" | "products" | "fines" | "finance";

const navigation: { id: View; label: string; icon: typeof LayoutDashboard; disabled?: boolean }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "orders", label: "Orders", icon: ShoppingBag },
  { id: "products", label: "Products", icon: Package },
  { id: "fines", label: "Fines & notices", icon: ClipboardList },
  { id: "finance", label: "Finance", icon: Wallet, disabled: true },
];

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
  mode: string;
  placed_at: string;
  slot_start: string | null;
  slot_end?: string | null;
  items?: { name: string; qty: number; unitPricePaise: number }[];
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

export default function Seller() {
  const { user } = useDevice();
  return (
    <div className="seller-page">
      {user ? (
        <Desk key={user.userId} />
      ) : user === null ? (
        <SellerSignIn />
      ) : (
        <div className="seller-card seller-application">
          <div className="seller-empty"><RefreshCw size={24} /><strong>Checking your account</strong><p>Loading your seller workspace…</p></div>
        </div>
      )}
    </div>
  );
}

function SellerSignIn() {
  return (
    <div className="seller-application">
      <div className="seller-heading">
        <div><div className="seller-eyebrow">NijoMart partner portal</div><h1 className="seller-title">Seller sign in</h1><p className="seller-subtitle">Manage your shop, orders and products in one place.</p></div>
      </div>
      <div className="seller-card"><Login /></div>
      <div className="seller-card" style={{ marginTop: 12 }}>
        <div className="seller-shop-id"><span className="seller-shop-mark"><Store size={20}/></span><div><strong>Partner workspace</strong><p className="seller-subtitle">Use the phone number registered with your NijoMart shop.</p></div></div>
      </div>
    </div>
  );
}

function Desk() {
  const shop = useLoad("seller-shop", async () => {
    try {
      return await read(api.GET("/seller/shop"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  });
  const task = useAction();
  const current = shop.value as Shop | null | undefined;

  return (
    <div>
      <header className="seller-heading">
        <div>
          <div className="seller-eyebrow">NijoMart · Seller workspace</div>
          <h1 className="seller-title">Your business, at a glance.</h1>
          <p className="seller-subtitle">A clear view of what needs your attention today.</p>
        </div>
        <div className="seller-actions">
          <button className="seller-btn secondary" onClick={shop.refresh}><RefreshCw size={14}/> Refresh</button>
        </div>
      </header>
      {shop.error && <div className="seller-notice">{shop.error}</div>}
      {current?.status === "approved" ? (
        <SellerWorkspace shop={current} />
      ) : current?.status === "pending_verification" ? (
        <ApplicationStatus shop={current} />
      ) : current?.status === "rejected" ? (
        <ApplicationForm refresh={shop.refresh} task={task} rejection={current.rejectionReason ?? undefined} />
      ) : current === null ? (
        <ApplicationForm refresh={shop.refresh} task={task} />
      ) : (
        <div className="seller-card seller-empty"><RefreshCw size={24}/><strong>Loading shop details</strong><p>Your seller workspace will appear here.</p></div>
      )}
    </div>
  );
}

function ApplicationStatus({ shop }: { shop: Shop }) {
  return (
    <div className="seller-application seller-card">
      <div className="seller-empty">
        <Clock3 size={30}/>
        <strong>Application under review</strong>
        <p>Your shop application has been received. The NijoMart team will review it before you can manage products and accept orders.</p>
        <div style={{ marginTop: 14 }}><span className="seller-status pending">Pending verification</span></div>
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
      <p className="seller-subtitle" style={{ margin: "8px 0 18px" }}>Share your shop details. Your dashboard will become available after approval.</p>
      {rejection && <div className="seller-notice" style={{ marginBottom: 14 }}>Previous application: {rejection}</div>}
      {task.error && <div className="seller-notice">{task.error}</div>}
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
          <label>Shop name< input name="name" minLength={2} maxLength={80} required placeholder="Enter your shop name" /></label>
          <label>Shop address< input name="address" minLength={5} maxLength={500} required placeholder="Full shop address" /></label>
          <label>Latitude< input name="lat" type="number" step="any" min={-90} max={90} required placeholder="e.g. 27.5" /></label>
          <label>Longitude< input name="lng" type="number" step="any" min={-180} max={180} required placeholder="e.g. 94.5" /></label>
        </div>
        <div><button className="seller-btn" disabled={task.busy}>Submit application <ArrowRight size={15}/></button></div>
      </form>
    </div>
  );
}

function SellerWorkspace({ shop }: { shop: Shop }) {
  const [view, setView] = useState<View>("overview");
  const orders = useLoad("seller-orders", () => read(api.GET("/seller/orders")));
  const products = useLoad("seller-products", () => read(api.GET("/seller/products", { params: { query: { offset: 0, limit: 100 } } })));
  const fines = useLoad("seller-fines", () => read(api.GET("/seller/fines")));
  const task = useAction();

  const orderRows = (orders.value ?? []) as Order[];
  const productRows = (products.value?.products ?? []) as Product[];
  const fineRows = (fines.value ?? []) as Fine[];
  const needsAction = orderRows.filter((item) => item.status === "awaiting_shop").length;
  const preparing = orderRows.filter((item) => item.status === "accepted").length;
  const ready = orderRows.filter((item) => item.status === "ready_for_pickup").length;
  const restock = productRows.filter((item) => item.stock.isLow);
  const refreshAll = () => { orders.refresh(); products.refresh(); fines.refresh(); };

  async function changeOrder(order: Order, action: "accept" | "ready" | "reject" | "cancel", reason?: string) {
    const params = { path: { id: order.id } };
    if (action === "accept" || action === "ready") {
      await read(action === "accept"
        ? api.POST("/seller/orders/{id}/accept", { params })
        : api.POST("/seller/orders/{id}/ready", { params }));
    } else {
      await read(action === "reject"
        ? api.POST("/seller/orders/{id}/reject", { params, body: { reason: reason ?? "" } })
        : api.POST("/seller/orders/{id}/cancel", { params, body: { reason: reason ?? "" } }));
    }
    orders.refresh();
  }

  const openViews = navigation.filter((item) => !item.disabled);
  return (
    <div className="seller-workspace">
      <aside className="seller-sidebar" aria-label="Seller navigation">
        <div className="seller-sidebar-label">Workspace</div>
        <nav className="seller-nav">
          {navigation.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.id} type="button" disabled={item.disabled}
                aria-current={view === item.id ? "page" : undefined}
                onClick={() => setView(item.id)}>
                <Icon size={17}/>{item.label}
                {item.disabled && <span className="soon">Soon</span>}
              </button>
            );
          })}
        </nav>
        <div className="seller-sidebar-foot">
          <strong style={{ color: "var(--seller-green)" }}>Need help?</strong><br/>
          Contact the NijoMart operations team for shop or order support.
        </div>
      </aside>

      <div className="seller-content">
        <section className="seller-shopbar">
          <div className="seller-shop-id">
            <span className="seller-shop-mark"><Store size={21}/></span>
            <div style={{ minWidth: 0 }}>
              <h2>{shop.name}</h2>
              <p><MapPin size={11} style={{ display: "inline", verticalAlign: "middle" }}/> {shop.addressText}</p>
            </div>
          </div>
          <div className="seller-actions">
            <span className={"seller-status " + (shop.isOpen ? "" : "closed")}>{shop.isOpen ? "Shop is open" : "Shop is closed"}</span>
            <button className="seller-btn secondary small" disabled={task.busy}
              onClick={() => task.run(async () => {
                await read(api.PATCH("/seller/shop", { body: { isOpen: !shop.isOpen } }));
                refreshAll();
                window.location.reload();
              })}>
              <Power size={13}/>{shop.isOpen ? "Close shop" : "Open shop"}
            </button>
          </div>
        </section>

        {view === "overview" && (
          <Overview shop={shop} orderRows={orderRows} productRows={productRows} productTotal={products.value?.total}
            needsAction={needsAction} preparing={preparing} ready={ready} restock={restock}
            loading={!orders.value || !products.value} errors={[orders.error, products.error, fines.error].filter(Boolean).join(" ")}
            onView={setView} onRefresh={refreshAll} onOrderAction={(order, action) => task.run(() => changeOrder(order, action))}
            busy={task.busy}/>
        )}
        {view === "orders" && (
          <OrdersPanel orders={orderRows} loading={!orders.value} error={orders.error} busy={task.busy}
            refresh={orders.refresh} onAction={(order, action, reason) => task.run(() => changeOrder(order, action, reason))}/>
        )}
        {view === "products" && (
          <ProductsPanel products={products.value?.products ?? []} total={products.value?.total ?? 0}
            loading={!products.value} error={products.error} refresh={products.refresh}/>
        )}
        {view === "fines" && <FinesPanel fines={fineRows} loading={!fines.value} error={fines.error} refresh={fines.refresh}/>}
        {view === "finance" && (
          <div className="seller-card seller-finance-placeholder">
            <div><Wallet size={28}/><strong>Seller finance is being prepared</strong><p>Statements and payout history will appear here when the seller finance API is available.</p></div>
          </div>
        )}
      </div>
    </div>
  );
}

function Overview({
  shop, orderRows, productRows, productTotal, needsAction, preparing, ready, restock, loading, errors, onView, onRefresh, onOrderAction, busy,
}: {
  shop: Shop; orderRows: Order[]; productRows: Product[]; productTotal?: number;
  needsAction: number; preparing: number; ready: number; restock: Product[];
  loading: boolean; errors: string; onView: (view: View) => void; onRefresh: () => void;
  onOrderAction: (order: Order, action: "accept" | "ready") => void; busy: boolean;
}) {
  const currentOrders = useMemo(() => [...orderRows].sort((a,b) => Date.parse(b.placed_at) - Date.parse(a.placed_at)).slice(0,5), [orderRows]);
  return (
    <>
      <div className="seller-heading" style={{ margin: "2px 0 0" }}>
        <div><div className="seller-eyebrow">Business overview</div><h2 className="seller-card-title" style={{ fontSize: 23, marginTop: 5 }}>Good day. Here’s your shop summary.</h2><p className="seller-subtitle">Your live operational activity from NijoMart.</p></div>
        <button className="seller-btn secondary small" onClick={onRefresh}><RefreshCw size={13}/> Refresh data</button>
      </div>
      {errors && <div className="seller-notice">{errors}</div>}
      <div className="seller-grid">
        <StatCard icon={<ShoppingBag size={17}/>} value={loading ? "—" : needsAction} label="New orders" note="Waiting for your response" tone="amber"/>
        <StatCard icon={<Clock3 size={17}/>} value={loading ? "—" : preparing} label="Being prepared" note="Accepted orders not yet ready" tone="blue"/>
        <StatCard icon={<PackageCheck size={17}/>} value={loading ? "—" : ready} label="Ready for pickup" note="Waiting for delivery partner"/>
        <StatCard icon={<Boxes size={17}/>} value={loading ? "—" : (productTotal ?? 0)} label="Listed products" note="Products in your catalogue"/>
      </div>
      <div className="seller-panels">
        <section className="seller-card">
          <div className="seller-card-head">
            <div><h3 className="seller-card-title">Orders needing attention</h3><p className="seller-card-desc">Review incoming orders and update their progress.</p></div>
            <button className="seller-link" onClick={() => onView("orders")}>All orders <ChevronRight size={14}/></button>
          </div>
          {currentOrders.length ? currentOrders.map((order) => (
            <OrderRow key={order.id} order={order} busy={busy} onAction={onOrderAction}/>
          )) : (
            <div className="seller-empty"><ShoppingBag size={24}/><strong>No active orders right now</strong><p>New customer orders will appear here as soon as they are placed.</p></div>
          )}
        </section>
        <div className="seller-section">
          <section className="seller-card">
            <div className="seller-card-head"><div><h3 className="seller-card-title">Quick actions</h3><p className="seller-card-desc">Common tasks for your shop.</p></div></div>
            <div className="seller-quick-list">
              <button className="seller-quick" onClick={() => onView("products")}><span className="seller-quick-icon"><Plus size={16}/></span><span><strong>Add a product</strong><small>Update your catalogue</small></span><ChevronRight size={15}/></button>
              <button className="seller-quick" onClick={() => onView("orders")}><span className="seller-quick-icon"><ClipboardList size={16}/></span><span><strong>Manage orders</strong><small>Accept and prepare orders</small></span><ChevronRight size={15}/></button>
              <button className="seller-quick" onClick={() => onView("fines")}><span className="seller-quick-icon"><ClipboardList size={16}/></span><span><strong>Fines & notices</strong><small>Review shop notices</small></span><ChevronRight size={15}/></button>
            </div>
          </section>
          <section className="seller-card">
            <div className="seller-card-head"><div><h3 className="seller-card-title">Stock watch</h3><p className="seller-card-desc">Items that may need restocking.</p></div><button className="seller-link" onClick={() => onView("products")}>Inventory <ChevronRight size={14}/></button></div>
            {restock.length ? restock.slice(0,4).map((product) => (
              <div className="seller-order" key={product.productId}>
                <div><div className="seller-order-name">{product.name}</div><div className="seller-order-meta">{product.stock.available} available · threshold {product.stock.lowStockThreshold}</div></div>
                <span className="seller-pill waiting"><AlertTriangle size={11}/> Low</span>
              </div>
            )) : (
              <div className="seller-empty" style={{ padding: "17px 8px" }}><CheckCircle2 size={22}/><strong>No low-stock alerts</strong><p>{productTotal && productTotal > 100 ? "Showing the first 100 products only." : "Your tracked products are above their stock thresholds."}</p></div>
            )}
            {productTotal !== undefined && productTotal > 100 && <p className="seller-card-desc">Stock watch checks the first 100 catalogue entries. Review Inventory for the complete list.</p>}
          </section>
        </div>
      </div>
    </>
  );
}

function StatCard({ icon, value, label, note, tone }: { icon: ReactNode; value: string | number; label: string; note: string; tone?: "amber" | "blue" }) {
  return (
    <div className="seller-stat">
      <div className="seller-stat-top"><span className={"seller-stat-icon " + (tone ?? "")}>{icon}</span></div>
      <div className="seller-stat-value">{value}</div>
      <div className="seller-stat-label">{label}</div>
      <div className="seller-stat-note">{note}</div>
    </div>
  );
}

function OrderRow({ order, busy, onAction }: { order: Order; busy: boolean; onAction: (order: Order, action: "accept" | "ready") => void }) {
  const waiting = order.status === "awaiting_shop";
  const ready = order.status === "ready_for_pickup";
  const statusText = waiting ? "Needs response" : ready ? "Ready for pickup" : "Preparing";
  const statusClass = waiting ? "waiting" : ready ? "ready" : "progress";
  const itemCount = order.items?.reduce((sum, item) => sum + item.qty, 0) ?? 0;
  const timestamp = order.slot_start ? formatDate(order.slot_start) : formatDate(order.placed_at);
  return (
    <div className="seller-order">
      <div>
        <div className="seller-order-name">Order #{order.order_no}</div>
        <div className="seller-order-meta"><span>{itemCount} items</span><span>{order.mode === "on_demand" ? "On-demand" : "Scheduled"}</span><span>{timestamp}</span></div>
        <div style={{ marginTop: 7 }}><span className={"seller-pill " + statusClass}>{statusText}</span></div>
      </div>
      <div className="seller-order-actions">
        {waiting && <button className="seller-btn small" disabled={busy} onClick={() => onAction(order, "accept")}>Accept order</button>}
        {order.status === "accepted" && <button className="seller-btn small" disabled={busy} onClick={() => onAction(order, "ready")}>Mark ready</button>}
        {ready && <span className="seller-pill ready"><CheckCircle2 size={11}/> Ready</span>}
      </div>
    </div>
  );
}

function OrdersPanel({ orders, loading, error, busy, refresh, onAction }: {
  orders: Order[]; loading: boolean; error?: string; busy: boolean; refresh: () => void;
  onAction: (order: Order, action: "accept" | "ready" | "reject" | "cancel", reason?: string) => void;
}) {
  const [reasons, setReasons] = useState<Record<string,string>>({});
  const list = useMemo(() => [...orders].sort((a,b) => Date.parse(b.placed_at) - Date.parse(a.placed_at)), [orders]);
  return (
    <section className="seller-section">
      <div className="seller-toolbar"><div><div className="seller-eyebrow">Operations</div><h2 className="seller-card-title" style={{ fontSize: 24, marginTop: 5 }}>Order management</h2><p className="seller-subtitle">Handle each shop order from acceptance to pickup.</p></div><button className="seller-btn secondary small" onClick={refresh}><RefreshCw size={13}/> Refresh</button></div>
      {error && <div className="seller-notice">{error}</div>}
      {loading ? <div className="seller-card seller-empty"><RefreshCw size={22}/><strong>Loading orders</strong><p>Fetching your active orders.</p></div>
       : list.length === 0 ? <div className="seller-card seller-empty"><ShoppingBag size={26}/><strong>No active orders</strong><p>When customers place orders from your shop, they will appear here.</p></div>
       : list.map((order) => {
         const waiting = order.status === "awaiting_shop";
         const ready = order.status === "ready_for_pickup";
         const reason = reasons[order.id] ?? "";
         return (
           <article className="seller-card" key={order.id}>
             <div className="seller-card-head">
               <div><h3 className="seller-card-title">Order #{order.order_no}</h3><p className="seller-card-desc">{formatDate(order.placed_at)} · {order.mode === "on_demand" ? "On-demand" : "Scheduled delivery"}</p></div>
               <span className={"seller-pill " + (waiting ? "waiting" : ready ? "ready" : "progress")}>{waiting ? "Needs response" : ready ? "Ready for pickup" : "Preparing"}</span>
             </div>
             {order.slot_start && <p className="seller-card-desc"><CalendarDays size={12} style={{ display: "inline", verticalAlign: "middle" }}/> Delivery window: {formatDate(order.slot_start)}</p>}
             <div className="seller-table-wrap"><table className="seller-table"><thead><tr><th>Item</th><th>Quantity</th><th>Unit price</th></tr></thead><tbody>
               {(order.items ?? []).map((item,index) => <tr key={order.id + "-" + index}><td>{item.name}</td><td>{item.qty}</td><td>{rupees(item.unitPricePaise)}</td></tr>)}
             </tbody></table></div>
             <div className="seller-actions" style={{ marginTop: 12 }}>
               {waiting && <><button className="seller-btn" disabled={busy} onClick={() => onAction(order,"accept")}>Accept order</button><button className="seller-btn danger" disabled={busy || !reason.trim()} onClick={() => onAction(order,"reject",reason)}>Reject order</button></>}
               {order.status === "accepted" && <><button className="seller-btn" disabled={busy} onClick={() => onAction(order,"ready")}>Mark ready for pickup</button><button className="seller-btn danger" disabled={busy || !reason.trim()} onClick={() => onAction(order,"cancel",reason)}>Cancel order</button></>}
               {ready && <span className="seller-pill ready"><CheckCircle2 size={12}/> Waiting for delivery partner</span>}
             </div>
             {(waiting || order.status === "accepted") && <label style={{ marginTop: 12 }}>Reason (required only when rejecting or cancelling)
               <input value={reason} maxLength={300} onChange={(event) => setReasons((current) => ({ ...current, [order.id]: event.target.value }))} placeholder="Enter a clear reason if you cannot fulfil this order"/>
             </label>}
           </article>
         );
       })}
    </section>
  );
}

function ProductsPanel({ products, total, loading, error, refresh }: { products: Product[]; total: number; loading: boolean; error?: string; refresh: () => void }) {
  const [offset, setOffset] = useState(0);
  const [showAdd, setShowAdd] = useState(false);
  const [categories, setCategories] = useState<{categoryId:string;name:string}[]>([]);
  const [categoriesError, setCategoriesError] = useState("");
  const [notice, setNotice] = useState("");
  const task = useAction();
  const pageSize = 12;
  const data = useLoad("seller-products-" + offset, () => read(api.GET("/seller/products", { params: { query: { offset, limit: pageSize } } })));
  const cat = useLoad("seller-categories", () => read(api.GET("/seller/categories")));
  const current = (data.value?.products ?? []) as Product[];
  const count = data.value?.total ?? total;
  return (
    <section className="seller-section">
      <div className="seller-toolbar"><div><div className="seller-eyebrow">Catalogue</div><h2 className="seller-card-title" style={{ fontSize: 24, marginTop: 5 }}>Products & inventory</h2><p className="seller-subtitle">Manage product details, pricing and available stock.</p></div><div className="seller-actions"><button className="seller-btn secondary small" onClick={() => { refresh(); data.refresh(); }}><RefreshCw size={13}/> Refresh</button><button className="seller-btn small" onClick={() => setShowAdd((value) => !value)}><Plus size={14}/> Add product</button></div></div>
      {(error || data.error || cat.error || task.error) && <div className="seller-notice">{error || data.error || cat.error || task.error}</div>}
      {notice && <div className="seller-success">{notice}</div>}
      {showAdd && (
        <div className="seller-card">
          <div className="seller-card-head"><div><h3 className="seller-card-title">Add a product</h3><p className="seller-card-desc">Enter accurate details so customers can find the right item.</p></div><button type="button" className="seller-link" onClick={() => setShowAdd(false)}>Close <XCircle size={14}/></button></div>
          <form className="seller-form" onSubmit={(event) => {
            const d = form(event);
            task.run(async () => {
              await read(api.POST("/seller/products", { body: {
                name: field(d,"name"), categoryId: field(d,"category"),
                pricePaise: Math.round(Number(d.get("price"))*100),
                mrpPaise: field(d,"mrp") ? Math.round(Number(d.get("mrp"))*100) : undefined,
                quantity: Number(d.get("stock")),
                unitLabel: field(d,"unit") || undefined,
                sku: field(d,"sku") || undefined,
                description: field(d,"description") || undefined,
              }}));
              setNotice("Product added successfully."); setShowAdd(false); refresh(); data.refresh();
            });
          }}>
            <div className="seller-form-grid">
              <label>Product name<input name="name" required minLength={2} maxLength={120} placeholder="e.g. Assam tea 250 g"/></label>
              <label>Category<select name="category" required defaultValue=""><option value="" disabled>Select category</option>{cat.value?.categories.map((item) => <option key={item.categoryId} value={item.categoryId}>{item.name}</option>)}</select></label>
              <label>Selling price (₹)<input name="price" type="number" min=".01" step=".01" required placeholder="0.00"/></label>
              <label>MRP (₹)<input name="mrp" type="number" min=".01" step=".01" placeholder="Optional"/></label>
              <label>Unit / pack size<input name="unit" maxLength={30} placeholder="e.g. 250 g, 1 piece"/></label>
              <label>Initial stock<input name="stock" type="number" min="0" max={1000000} required defaultValue="0"/></label>
              <label>SKU (optional)<input name="sku" maxLength={40} placeholder="Your product code"/></label>
              <label>Short description<input name="description" maxLength={1000} placeholder="Product details"/></label>
            </div>
            <div><button className="seller-btn" disabled={task.busy}><Plus size={14}/> Save product</button></div>
          </form>
        </div>
      )}
      <div className="seller-card">
        <div className="seller-card-head"><div><h3 className="seller-card-title">Your catalogue <span style={{ color:"#87938a",font:"600 12px Arial" }}>({count})</span></h3><p className="seller-card-desc">Availability and stock are synced with NijoMart.</p></div></div>
        {loading || !data.value ? <div className="seller-empty"><RefreshCw size={22}/><strong>Loading products</strong><p>Fetching your catalogue.</p></div> : current.length === 0 ? <div className="seller-empty"><Package size={25}/><strong>No products yet</strong><p>Add your first product to start building your shop catalogue.</p></div> : (
          <div className="seller-table-wrap"><table className="seller-table"><thead><tr><th>Product</th><th>Price</th><th>Available</th><th>Status</th><th>Action</th></tr></thead><tbody>
            {current.map((product) => <ProductRow key={product.productId} product={product} busy={task.busy} onUpdated={() => { refresh(); data.refresh(); }}/>)}
          </tbody></table></div>
        )}
        <div className="seller-pager" style={{ marginTop: 13 }}><span>{count ? offset+1 : 0}–{Math.min(offset+pageSize,count)} of {count} products</span><div className="seller-actions"><button className="seller-btn secondary small" disabled={!offset} onClick={() => setOffset(Math.max(0,offset-pageSize))}>Previous</button><button className="seller-btn secondary small" disabled={offset+pageSize>=count} onClick={() => setOffset(offset+pageSize)}>Next</button></div></div>
      </div>
    </section>
  );
}

function ProductRow({ product, busy, onUpdated }: { product: Product; busy: boolean; onUpdated: () => void }) {
  const [price, setPrice] = useState((product.pricePaise/100).toFixed(2));
  const task = useAction();
  return (
    <tr>
      <td><div className="seller-product-name">{product.imageUrl ? <img className="seller-product-image" src={product.imageUrl} alt="" /> : <span className="seller-product-image"><Package size={16}/></span>}<span><strong>{product.name}</strong><small>{product.categoryName}{product.unitLabel ? " · "+product.unitLabel : ""}</small></span></div></td>
      <td><form style={{ display:"flex", gap:5, alignItems:"center", minWidth:120 }} onSubmit={(event) => { form(event); task.run(async () => { await read(api.PATCH("/seller/products/{id}", { params: { path:{id:product.productId} }, body:{ pricePaise:Math.round(Number(price)*100) } })); onUpdated(); }); }}><input aria-label={"Price for "+product.name} type="number" min=".01" step=".01" value={price} onChange={(event) => setPrice(event.target.value)} style={{ minWidth:82, padding:"7px" }}/><button className="seller-btn small" disabled={busy || task.busy}>Save</button></form></td>
      <td><span className={product.stock.isLow ? "seller-pill waiting" : "seller-pill"}>{product.stock.available} available</span></td>
      <td><span className={"seller-pill "+(product.isActive && product.isAvailable ? "ready" : "waiting")}>{product.isActive && product.isAvailable ? "Visible" : "Hidden"}</span></td>
      <td><button className="seller-btn secondary small" disabled={busy || task.busy} onClick={() => task.run(async () => { await read(api.PATCH("/seller/products/{id}", { params:{path:{id:product.productId}}, body:{isAvailable:!product.isAvailable} })); onUpdated(); })}>{product.isAvailable ? "Hide" : "Show"}</button></td>
    </tr>
  );
}

function FinesPanel({ fines, loading, error, refresh }: { fines: Fine[]; loading: boolean; error?: string; refresh: () => void }) {
  const [explanations, setExplanations] = useState<Record<string,string>>({});
  const task = useAction();
  return (
    <section className="seller-section">
      <div className="seller-toolbar"><div><div className="seller-eyebrow">Shop notices</div><h2 className="seller-card-title" style={{ fontSize:24, marginTop:5 }}>Fines & notices</h2><p className="seller-subtitle">Review cases and submit an explanation where available.</p></div><button className="seller-btn secondary small" onClick={refresh}><RefreshCw size={13}/> Refresh</button></div>
      {(error || task.error) && <div className="seller-notice">{error || task.error}</div>}
      {loading ? <div className="seller-card seller-empty"><RefreshCw size={22}/><strong>Loading notices</strong><p>Fetching your shop notices.</p></div> : fines.length === 0 ? <div className="seller-card seller-empty"><BadgeCheck size={27}/><strong>No fines or notices</strong><p>There are no active cases requiring your attention.</p></div> : fines.map((fine) => {
        const canExplain = fine.status === "pending" && Date.parse(fine.explain_until) > Date.now();
        return (
          <article className="seller-card" key={fine.shop_order_id}>
            <div className="seller-card-head"><div><h3 className="seller-card-title">{rupees(fine.amount_paise)}</h3><p className="seller-card-desc">Shop order {fine.shop_order_id.slice(0,8)} · {fine.status}</p></div><span className={"seller-pill "+(fine.status === "pending" ? "waiting" : "progress")}>{fine.status}</span></div>
            <p className="seller-subtitle">{fine.reason}</p>
            {fine.seller_explanation && <div className="seller-alert neutral"><strong>Your submitted explanation</strong>{fine.seller_explanation}</div>}
            {canExplain && <form className="seller-form" onSubmit={(event) => { const d = form(event); task.run(async () => { await read(api.POST("/seller/orders/{id}/explain", { params:{path:{id:fine.shop_order_id}}, body:{reason:field(d,"reason")} })); refresh(); }); }}>
              <label>Submit an explanation<input name="reason" required maxLength={300} placeholder="Explain what happened (up to 300 characters)" value={explanations[fine.shop_order_id] ?? ""} onChange={(event) => setExplanations((current) => ({...current,[fine.shop_order_id]:event.target.value}))}/></label>
              <div><button className="seller-btn small" disabled={task.busy}>Submit explanation</button></div>
            </form>}
          </article>
        );
      })}
    </section>
  );
}

function formatDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Time not available";
  return new Intl.DateTimeFormat("en-IN", { day:"2-digit", month:"short", hour:"2-digit", minute:"2-digit", timeZone:"Asia/Kolkata" }).format(date);
}
