import type { operations } from "@/lib/nijomart/schema";
import { api, read } from "@/lib/nijomart/client";
import { LAUNCH_CATEGORIES, type LaunchCategory } from "./categories";

type Ok<Op extends keyof operations> = operations[Op] extends {
  responses: { 200: { content: { "application/json": infer Body } } };
}
  ? Body
  : never;

export type Shop = Ok<"getCatalogueShops">["shops"][number];
export type Product = Ok<"getCatalogueProducts">["products"][number];
export type Preview = Ok<"postCatalogueCartPreview">;
export type Quote = Ok<"postQuotes">;
export type Order = Ok<"getCustomerOrders">[number];
export type SavedAddress = Ok<"getCustomerAddresses">[number];
export type Claims = Ok<"getCustomerOrdersByIdClaims">;
export type Pin = { lat: number; lng: number };
export type Sort = "relevance" | "price_asc" | "price_desc" | "newest";

/* The backend allows a limited number of requests a minute for each visitor, so
   answers that rarely change are kept for a short time. */
const MAX_CACHED_QUERIES = 96;
const memory = new Map<string, { at: number; value: Promise<unknown> }>();
function remember<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
  const hit = memory.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as Promise<T>;
  // Replace expired entries and evict oldest searches on long sessions.
  memory.delete(key);
  if (memory.size >= MAX_CACHED_QUERIES) {
    const oldest = memory.keys().next().value;
    if (oldest !== undefined) memory.delete(oldest);
  }
  const value = load();
  memory.set(key, { at: Date.now(), value });
  value.catch(() => {
    if (memory.get(key)?.value === value) memory.delete(key);
  });
  return value;
}
export function forget() {
  memory.clear();
}

export type Aisle = LaunchCategory & { id: string; ids: Set<string> };

/** The five launch categories, joined to the backend's IDs (children included). */
export function loadAisles(): Promise<Aisle[]> {
  return remember("aisles", 10 * 60_000, async () => {
    const { categories } = await read(api.GET("/catalogue/categories"));
    return LAUNCH_CATEGORIES.flatMap((launch) => {
      const node = categories.find((c) => c.slug === launch.slug);
      if (!node) return [];
      const ids = new Set<string>();
      const walk = (n: { categoryId: string; children?: unknown }) => {
        ids.add(n.categoryId);
        if (Array.isArray(n.children)) n.children.forEach(walk);
      };
      walk(node);
      return [{ ...launch, id: node.categoryId, ids }];
    });
  });
}
export function aisleOf(aisles: Aisle[] | undefined, categoryId: string) {
  return aisles?.find((a) => a.ids.has(categoryId));
}

const pinQuery = (pin?: Pin) => (pin ? { lat: pin.lat, lng: pin.lng } : {});

/** Shops that sell something in a launch category. */
export function loadShops(pin?: Pin): Promise<{ shops: Shop[]; inside: boolean | null }> {
  return remember("shops" + JSON.stringify(pin ?? null), 60_000, async () => {
    const [aisles, page] = await Promise.all([
      loadAisles(),
      read(api.GET("/catalogue/shops", { params: { query: { ...pinQuery(pin), limit: 50 } } })),
    ]);
    return {
      shops: page.shops.filter((s) => s.categories.some((c) => aisleOf(aisles, c.categoryId))),
      inside: page.deliveryArea?.inside ?? null,
    };
  });
}

export async function isInsideArea(pin: Pin): Promise<boolean> {
  const page = await read(
    api.GET("/catalogue/shops", { params: { query: { ...pinQuery(pin), limit: 1 } } }),
  );
  if (typeof page.deliveryArea?.inside !== "boolean") throw Error("Delivery area unavailable. Please retry.");
  return page.deliveryArea.inside;
}

const PAGE = 50;
const MAX_PAGES = 4;

/** Products in the five launch categories, in the backend's own order. */
export function loadProducts(q: {
  pin?: Pin;
  shopId?: string;
  aisle?: string;
  search?: string;
  sort?: Sort;
  inStock?: boolean;
  count: number;
}): Promise<{ products: Product[]; more: boolean }> {
  return remember("products" + JSON.stringify(q), 30_000, async () => {
    const aisles = await loadAisles();
    const aisle = aisles.find((a) => a.slug === q.aisle);
    if (q.aisle && !aisle) return { products: [], more: false };
    const found: Product[] = [];
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const answer = await read(
        api.GET("/catalogue/products", {
          params: {
            query: {
              ...pinQuery(q.pin),
              shopId: q.shopId,
              categoryId: aisle?.id,
              q: q.search,
              sort: q.sort ?? "relevance",
              inStock: q.inStock ? "true" : "false",
              limit: PAGE,
              offset: page * PAGE,
            },
          },
        }),
      );
      found.push(...answer.products.filter((p) => aisleOf(aisles, p.category.categoryId)));
      const last = (page + 1) * PAGE >= answer.total;
      if (last || found.length > q.count)
        return { products: found.slice(0, q.count), more: found.length > q.count };
    }
    return { products: found.slice(0, q.count), more: false };
  });
}

/** Whole rupees without paise, other amounts with two decimals. */
export function money(paise: number | string): string {
  const value = Number(paise) / 100;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(value);
}

const IST = "Asia/Kolkata";
export const dayKey = (d: Date | string) =>
  new Date(d).toLocaleDateString("en-CA", { timeZone: IST });
export function dayName(d: Date | string): string {
  const key = dayKey(d);
  if (key === dayKey(new Date())) return "Today";
  if (key === dayKey(new Date(Date.now() + 86_400_000))) return "Tomorrow";
  return new Date(d).toLocaleDateString("en-IN", {
    timeZone: IST,
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}
export function clock(d: Date | string): string {
  return new Date(d)
    .toLocaleTimeString("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true })
    .replace(":00", "")
    .toLowerCase();
}
/** "3:30 to 6 pm" */
export function span(start: string, end: string): string {
  const [a, b] = [clock(start), clock(end)];
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} to ${b}` : `${a} to ${b}`;
}
export function shopTime(hhmm: string | null): string | null {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}${m ? ":" + String(m).padStart(2, "0") : ""} ${h < 12 ? "am" : "pm"}`;
}
