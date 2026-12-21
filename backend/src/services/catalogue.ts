import type { Pool } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { parseGeoJsonPolygon, pointInPolygon } from '../pricing/zones.js';
import type { SettingsService } from './settings.js';

export type ProductSort = 'relevance' | 'price_asc' | 'price_desc' | 'newest' | 'name';

export interface Pin {
  lat: number;
  lng: number;
}

// A shop or product is public only while its shop is approved, active and not paused.
export const SHOP_VISIBLE = `s."onboarding_status" = 'approved' AND s."is_active" = true
  AND s."failure_paused_at" IS NULL`;
// Perishables are never sold, and a seller can switch a product off.
export const PRODUCT_VISIBLE = `p."is_active" = true AND p."is_available" = true
  AND p."is_perishable" = false`;

// "In stock" when stock is not tracked. Exact counts never leave the server.
export const STOCK = `CASE WHEN NOT p."track_stock" THEN 'in_stock'
  WHEN COALESCE(i."quantity_available", 0) <= 0 THEN 'sold_out'
  WHEN i."quantity_available" <= i."low_stock_threshold" THEN 'low'
  ELSE 'in_stock' END`;

const EARTH_RADIUS_M = 6_371_000;

function hhmm(value: string | null): string | null {
  return value ? value.slice(0, 5) : null;
}

/** Escape LIKE wildcards so a search for "%" finds nothing instead of everything. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

interface Zone {
  polygon: ReturnType<typeof parseGeoJsonPolygon>;
  max_distance_window_m: number;
  max_distance_on_demand_m: number;
  max_distance_food_m: number | null;
}

export class CatalogueService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
  ) {}

  private async factor(): Promise<number> {
    return this.settings.getSetting('batch.straight_line_factor', z.number().positive());
  }

  /** Same straight-line estimate as the quote's fallback, so numbers stay close. */
  private distanceSql(pin: Pin | undefined, params: unknown[], factor: number): string {
    if (!pin) return 'NULL::int';
    params.push(pin.lat, pin.lng, factor);
    const lat = `$${params.length - 2}::float8`;
    const lng = `$${params.length - 1}::float8`;
    const f = `$${params.length}::float8`;
    return `CEIL(${EARTH_RADIUS_M} * 2 * ASIN(SQRT(LEAST(1,
      POWER(SIN(RADIANS(s."lat" - ${lat}) / 2), 2) +
      COS(RADIANS(${lat})) * COS(RADIANS(s."lat")) *
      POWER(SIN(RADIANS(s."lng" - ${lng}) / 2), 2)))) * ${f})::int`;
  }

  private descendants(params: unknown[], categoryId: string): string {
    params.push(categoryId);
    return `(WITH RECURSIVE t AS (
        SELECT "id" FROM "categories" WHERE "id" = $${params.length}::uuid
        UNION ALL SELECT c."id" FROM "categories" c JOIN t ON c."parent_id" = t."id")
      SELECT "id" FROM t)`;
  }

  private async zoneFor(pin: Pin | undefined): Promise<Zone | null | undefined> {
    if (!pin) return undefined;
    const res = await this.pool.query<Zone & { polygon: unknown }>(
      `SELECT "polygon", "max_distance_window_m", "max_distance_on_demand_m",
              "max_distance_food_m" FROM "zones" WHERE "is_active" = true
       ORDER BY "is_town_core" DESC, "id"`,
    );
    for (const row of res.rows) {
      const polygon = parseGeoJsonPolygon(row.polygon);
      if (pointInPolygon(pin, polygon)) return { ...row, polygon };
    }
    return null;
  }

  private reach(zone: Zone | null | undefined, distanceM: number | null) {
    if (zone === undefined || distanceM === null) return null;
    if (zone === null) return { window: false, onDemand: false, food: false };
    return {
      window: distanceM <= zone.max_distance_window_m,
      onDemand: distanceM <= zone.max_distance_on_demand_m,
      food: distanceM <= (zone.max_distance_food_m ?? zone.max_distance_on_demand_m),
    };
  }

  async categories() {
    const res = await this.pool.query<{
      id: string;
      parent_id: string | null;
      name: string;
      slug: string;
      is_hot_food: boolean;
    }>(`SELECT "id", "parent_id", "name", "slug", "is_hot_food" FROM "categories" ORDER BY "name"`);
    type Node = { categoryId: string; name: string; slug: string; hotFood: boolean; children: Node[] };
    const nodes = new Map<string, Node>();
    for (const row of res.rows) {
      nodes.set(row.id, {
        categoryId: row.id,
        name: row.name,
        slug: row.slug,
        hotFood: row.is_hot_food,
        children: [],
      });
    }
    const roots: Node[] = [];
    for (const row of res.rows) {
      const parent = row.parent_id ? nodes.get(row.parent_id) : undefined;
      (parent ? parent.children : roots).push(nodes.get(row.id)!);
    }
    return { categories: roots };
  }

  private shopColumns(distance: string) {
    return `s."id", s."name", s."description", s."logo_url", s."cover_url", s."landmark",
      s."address_text", s."is_open", s."opening_time", s."closing_time",
      s."lat", s."lng", ${distance} AS "distance_m",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('categoryId', k."id", 'name', k."name")
                                 ORDER BY k."name")
                FROM (SELECT DISTINCT c."id", c."name" FROM "products" p
                      JOIN "categories" c ON c."id" = p."category_id"
                      WHERE p."shop_id" = s."id" AND ${PRODUCT_VISIBLE}) k), '[]'::jsonb) AS "categories"`;
  }

  private toShop(row: Record<string, any>, zone: Zone | null | undefined) {
    const distance = row.distance_m as number | null;
    return {
      shopId: row.id as string,
      name: row.name as string,
      description: row.description as string | null,
      logoUrl: row.logo_url as string | null,
      coverUrl: row.cover_url as string | null,
      landmark: row.landmark as string | null,
      addressText: row.address_text as string,
      isOpen: row.is_open as boolean,
      opensAt: hhmm(row.opening_time),
      closesAt: hhmm(row.closing_time),
      approxDistanceM: distance,
      reach: this.reach(zone, distance),
      categories: row.categories as { categoryId: string; name: string }[],
    };
  }

  async shops(q: {
    pin?: Pin;
    categoryId?: string;
    search?: string;
    limit: number;
    offset: number;
  }) {
    const factor = await this.factor();
    const zone = await this.zoneFor(q.pin);
    const params: unknown[] = [];
    const distance = this.distanceSql(q.pin, params, factor);
    const where = [SHOP_VISIBLE];
    if (q.search) {
      params.push(likePattern(q.search));
      where.push(`s."name" ILIKE $${params.length} ESCAPE '\\'`);
    }
    if (q.categoryId) {
      where.push(`EXISTS (SELECT 1 FROM "products" p WHERE p."shop_id" = s."id"
        AND ${PRODUCT_VISIBLE} AND p."category_id" IN ${this.descendants(params, q.categoryId)})`);
    }
    params.push(q.limit, q.offset);
    const res = await this.pool.query(
      `SELECT ${this.shopColumns(distance)}, count(*) OVER () AS "total"
       FROM "shops" s WHERE ${where.join(' AND ')}
       ORDER BY s."is_open" DESC, "distance_m" ASC NULLS LAST, lower(s."name"), s."id"
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      deliveryArea: zone === undefined ? null : { inside: zone !== null },
      shops: res.rows.map((row) => this.toShop(row, zone)),
      total: res.rows[0] ? Number(res.rows[0].total) : 0,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async shop(shopId: string, pin?: Pin) {
    const factor = await this.factor();
    const zone = await this.zoneFor(pin);
    const params: unknown[] = [];
    const distance = this.distanceSql(pin, params, factor);
    params.push(shopId);
    const res = await this.pool.query(
      `SELECT ${this.shopColumns(distance)} FROM "shops" s
       WHERE s."id" = $${params.length}::uuid AND ${SHOP_VISIBLE}`,
      params,
    );
    if (!res.rows[0]) throw new HttpError(404, 'Shop not found');
    return {
      deliveryArea: zone === undefined ? null : { inside: zone !== null },
      ...this.toShop(res.rows[0], zone),
    };
  }

  private productColumns(distance: string) {
    return `p."id", p."name", p."description", p."image_url", p."unit_label",
      p."price_paise", p."mrp_paise", p."is_hot_food" OR c."is_hot_food" AS "hot_food",
      ${STOCK} AS "stock", s."id" AS "shop_id", s."name" AS "shop_name", s."is_open",
      c."id" AS "category_id", c."name" AS "category_name",
      ${distance} AS "distance_m"`;
  }

  private static readonly FROM = `FROM "products" p
    JOIN "shops" s ON s."id" = p."shop_id"
    JOIN "categories" c ON c."id" = p."category_id"
    LEFT JOIN "inventory" i ON i."product_id" = p."id"`;

  private toProduct(row: Record<string, any>) {
    const price = Number(row.price_paise);
    const mrp = row.mrp_paise === null ? null : Number(row.mrp_paise);
    return {
      productId: row.id as string,
      name: row.name as string,
      description: row.description as string | null,
      imageUrl: row.image_url as string | null,
      unitLabel: row.unit_label as string | null,
      pricePaise: price,
      mrpPaise: mrp,
      discountPercent: mrp !== null && mrp > price ? Math.floor(((mrp - price) * 100) / mrp) : 0,
      hotFood: row.hot_food as boolean,
      stock: row.stock as 'in_stock' | 'low' | 'sold_out',
      canOrder: (row.is_open as boolean) && row.stock !== 'sold_out',
      category: { categoryId: row.category_id as string, name: row.category_name as string },
      shop: {
        shopId: row.shop_id as string,
        name: row.shop_name as string,
        isOpen: row.is_open as boolean,
        approxDistanceM: row.distance_m as number | null,
      },
    };
  }

  async products(q: {
    shopId?: string;
    categoryId?: string;
    search?: string;
    sort: ProductSort;
    inStock: boolean;
    pin?: Pin;
    limit: number;
    offset: number;
  }) {
    const factor = await this.factor();
    const params: unknown[] = [];
    const distance = this.distanceSql(q.pin, params, factor);
    const where = [SHOP_VISIBLE, PRODUCT_VISIBLE];
    if (q.shopId) {
      params.push(q.shopId);
      where.push(`p."shop_id" = $${params.length}::uuid`);
    }
    if (q.search) {
      params.push(likePattern(q.search));
      where.push(`p."name" ILIKE $${params.length} ESCAPE '\\'`);
    }
    if (q.categoryId) {
      where.push(`p."category_id" IN ${this.descendants(params, q.categoryId)}`);
    }
    if (q.inStock) where.push(`${STOCK} <> 'sold_out'`);
    const order: Record<ProductSort, string> = {
      relevance: `s."is_open" DESC, (${STOCK} = 'sold_out') ASC, lower(p."name")`,
      price_asc: 'p."price_paise" ASC',
      price_desc: 'p."price_paise" DESC',
      newest: 'p."created_at" DESC',
      name: 'lower(p."name")',
    };
    params.push(q.limit, q.offset);
    const res = await this.pool.query(
      `SELECT ${this.productColumns(distance)}, count(*) OVER () AS "total"
       ${CatalogueService.FROM} WHERE ${where.join(' AND ')}
       ORDER BY ${order[q.sort]}, p."id"
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return {
      products: res.rows.map((row) => this.toProduct(row)),
      total: res.rows[0] ? Number(res.rows[0].total) : 0,
      limit: q.limit,
      offset: q.offset,
    };
  }

  async product(productId: string, pin?: Pin) {
    const factor = await this.factor();
    const params: unknown[] = [];
    const distance = this.distanceSql(pin, params, factor);
    params.push(productId);
    const res = await this.pool.query(
      `SELECT ${this.productColumns(distance)} ${CatalogueService.FROM}
       WHERE p."id" = $${params.length}::uuid AND ${SHOP_VISIBLE} AND ${PRODUCT_VISIBLE}`,
      params,
    );
    if (!res.rows[0]) throw new HttpError(404, 'Product not found');
    return this.toProduct(res.rows[0]);
  }

  /**
   * Current price and availability for a cart held on the phone. Prices here are
   * for display only: POST /quotes and POST /orders always re-price on the server.
   */
  async previewCart(items: { productId: string; qty: number }[]) {
    const ids = [...new Set(items.map((item) => item.productId))];
    const res = await this.pool.query(
      `SELECT ${this.productColumns('NULL::int')}, COALESCE(i."quantity_available", 0) AS "available",
              p."track_stock"
       ${CatalogueService.FROM}
       WHERE p."id" = ANY($1::uuid[]) AND ${SHOP_VISIBLE} AND ${PRODUCT_VISIBLE}`,
      [ids],
    );
    const found = new Map<string, Record<string, any>>(res.rows.map((row) => [row.id, row]));

    let itemsTotalPaise = 0;
    const shopsWithHotFood = new Set<string>();
    let hasHotFood = false;
    const lines = items.map((item) => {
      const row = found.get(item.productId);
      if (!row) {
        return { productId: item.productId, qty: item.qty, canOrder: false, reason: 'unavailable' };
      }
      const product = this.toProduct(row);
      let reason: string | null = null;
      if (!product.shop.isOpen) reason = 'shop_closed';
      else if (product.stock === 'sold_out') reason = 'sold_out';
      else if (row.track_stock && item.qty > Number(row.available)) reason = 'not_enough_stock';
      if (product.hotFood) {
        hasHotFood = true;
        shopsWithHotFood.add(product.shop.shopId);
      }
      if (reason === null) itemsTotalPaise += product.pricePaise * item.qty;
      if (!Number.isSafeInteger(itemsTotalPaise)) throw new HttpError(422, 'Basket exceeds numeric range');
      return {
        productId: item.productId,
        qty: item.qty,
        name: product.name,
        pricePaise: product.pricePaise,
        mrpPaise: product.mrpPaise,
        hotFood: product.hotFood,
        stock: product.stock,
        shop: { shopId: product.shop.shopId, name: product.shop.name, isOpen: product.shop.isOpen },
        canOrder: reason === null,
        reason,
      };
    });
    const shopIds = new Set(
      lines.flatMap((line) => ('shop' in line && line.shop ? [line.shop.shopId] : [])),
    );
    const issues: string[] = [];
    if (hasHotFood && shopIds.size > 1) issues.push('hot_food_needs_one_shop');
    return { lines, itemsTotalPaise, hasHotFood, issues };
  }
}
