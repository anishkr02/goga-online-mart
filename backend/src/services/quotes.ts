import { planLoad, type LoadProduct } from './delivery-load.js';
import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import {
  deliveryFeePaise,
  gstPaise,
  orderTotals,
  platformFeePaise,
} from '../pricing/fees.js';
import {
  StraightLineProvider,
  type DistanceProvider,
  type GeoPoint,
} from '../pricing/distance.js';
import { pointInPolygon, parseGeoJsonPolygon } from '../pricing/zones.js';
import type { DeliveryMode } from '../pricing/rules.js';
import type { SettingsService } from './settings.js';

export type PricingSnapshot = Awaited<ReturnType<SettingsService['getSnapshot']>>;

/** Values already fixed by a quote, so an order never calls the maps provider again. */
export interface KnownDistance {
  farthestShopId: string;
  meters: number;
  source: string;
  townPricing: boolean;
}

export interface QuoteItemInput {
  productId: string;
  qty: number;
}

export interface CreateQuoteInput {
  mode: DeliveryMode;
  deliveryLat: number;
  deliveryLng: number;
  items: QuoteItemInput[];
}

interface ProductRow extends LoadProduct {
  id: string;
  shop_id: string;
  shop_lat: number;
  shop_lng: number;
  seller_user_id: string;
  name: string;
  price_paise: string;
  mrp_paise: string | null;
  product_hot_food: boolean;
  category_hot_food: boolean;
  is_perishable: boolean;
  is_active: boolean;
  is_available: boolean;
  shop_active: boolean;
  shop_open: boolean;
  onboarding_status: string;
  category_id: string;
  commission_bp: number;
  commission_zero_at_mrp: boolean;
}

interface ZoneRow {
  id: string;
  polygon: unknown;
  is_town_core: boolean;
  max_distance_window_m: number;
  max_distance_on_demand_m: number;
  max_distance_food_m: number | null;
}

function dbInteger(value: string | number, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid database integer for ${field}`);
  }
  return parsed;
}

function roundCoordinate(value: number): number {
  const rounded = Number(value.toFixed(5));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function hashCart(input: CreateQuoteInput): string {
  const items = input.items
    .map(({ productId, qty }) => ({ productId, qty }))
    .sort((a, b) => a.productId.localeCompare(b.productId) || a.qty - b.qty);
  const canonical = JSON.stringify({
    items,
    mode: input.mode,
    deliveryLat: roundCoordinate(input.deliveryLat),
    deliveryLng: roundCoordinate(input.deliveryLng),
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export class QuoteService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly distanceProvider?: DistanceProvider,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async createQuote(customerId: string, input: CreateQuoteInput) {
    const snapshot = await this.settings.getSnapshot();
    const validMinutes = await this.settings.getPositiveIntSetting('quote.valid_minutes');
    const priced = await this.price(customerId, input, this.pool, snapshot);
    const expiresAt = new Date(this.nowFn() + validMinutes * 60_000);
    const quoteRes = await this.pool.query<{ id: string }>(
      `INSERT INTO "delivery_quotes"
         ("customer_id", "mode", "shop_ids", "farthest_shop_id",
          "delivery_lat", "delivery_lng", "zone_id", "distance_m",
          "distance_source", "town_pricing", "delivery_fee_paise",
          "extra_pickup_fee_paise", "platform_fee_paise", "gst_paise",
          "basket_paise", "rule_version", "cart_hash", "expires_at", load_snapshot)
       VALUES ($1, $2, $3::uuid[], $4, $5, $6, $7, $8, $9, $10,
               $11, $12, $13, $14, $15, $16, $17, $18, $19)
       RETURNING "id"`,
      [
        customerId,
        input.mode,
        priced.shopIds,
        priced.farthestShopId,
        input.deliveryLat,
        input.deliveryLng,
        priced.zoneId,
        priced.distanceM,
        priced.distanceSource,
        priced.townPricing,
        priced.deliveryFeePaise,
        priced.extraPickupFeePaise,
        priced.platformFeePaise,
        priced.gstPaise,
        priced.itemsTotalPaise,
        snapshot.pricingRules.version,
        hashCart(input),
        expiresAt,
        priced.load,
      ],
    );

    return {
      load: priced.load,
      additionalTripFeePaise: priced.additionalTripFeePaise,
      quoteId: quoteRes.rows[0]!.id,
      expiresAt: expiresAt.toISOString(),
      mode: input.mode,
      distanceM: priced.distanceM,
      townPricing: priced.townPricing,
      itemsTotalPaise: priced.itemsTotalPaise,
      platformFeePaise: priced.platformFeePaise,
      deliveryFeePaise: priced.deliveryFeePaise,
      extraPickupFeePaise: priced.extraPickupFeePaise,
      gstPaise: priced.gstPaise,
      totalPayablePaise: priced.totalPayablePaise,
      ruleVersion: snapshot.pricingRules.version,
    };
  }

  /** Validate a cart and price it from the database. Used by quotes and by orders. */
  async price(
    customerId: string,
    input: CreateQuoteInput,
    db: Pool | PoolClient,
    snapshot: PricingSnapshot,
    known?: KnownDistance,
  ) {
    const zonesRes = await db.query<ZoneRow>(
      `SELECT "id", "polygon", "is_town_core", "max_distance_window_m",
              "max_distance_on_demand_m", "max_distance_food_m"
       FROM "zones" WHERE "is_active" = true
       ORDER BY "is_town_core" DESC, "id" ASC`,
    );

    const productsRes = await db.query<ProductRow>(
      `SELECT p."id", p."shop_id", s."lat" AS "shop_lat", s."lng" AS "shop_lng",
              s."seller_user_id", p."name", p."price_paise", p."mrp_paise",
              p."is_hot_food" AS "product_hot_food", c."is_hot_food" AS "category_hot_food",
              p.packed_weight_g, p.handling, c.delivery_class, c.default_weight_g,
              p."is_perishable", p."is_active", p."is_available",
              s."is_active" AS "shop_active", s."is_open" AS "shop_open",
              s."onboarding_status", p."category_id", c."commission_bp",
              c."commission_zero_at_mrp"
       FROM "products" p
       JOIN "shops" s ON s."id" = p."shop_id"
       JOIN "categories" c ON c."id" = p."category_id"
       WHERE p."id" = ANY($1::uuid[])`,
      [input.items.map((item) => item.productId)],
    );
    const productById = new Map(productsRes.rows.map((row) => [row.id, row]));
    const products = input.items.map((item) => productById.get(item.productId));
    if (
      products.some(
        (product) =>
          !product ||
          !product.is_active ||
          !product.is_available ||
          product.is_perishable ||
          !product.shop_active ||
          !product.shop_open ||
          product.onboarding_status !== 'approved',
      )
    ) {
      throw new HttpError(422, 'Unable to quote this cart');
    }
    const validProducts = products.filter(
      (product): product is ProductRow => product !== undefined,
    );
    if (validProducts.length !== products.length) {
      throw new HttpError(422, 'Unable to quote this cart');
    }
    if (validProducts.some((product) => product.seller_user_id === customerId)) {
      throw new HttpError(422, 'Unable to quote this cart');
    }
    const ownShopRes = await db.query(
      `SELECT 1 FROM "shop_members"
       WHERE "user_id" = $1 AND "member_role" = 'owner' AND "is_active" = true
         AND "shop_id" = ANY($2::uuid[]) LIMIT 1`,
      [customerId, validProducts.map((product) => product.shop_id)],
    );
    if (ownShopRes.rows.length > 0) {
      throw new HttpError(422, 'Unable to quote this cart');
    }

    const shopsById = new Map<string, { id: string; point: GeoPoint }>();
    for (const product of validProducts) {
      shopsById.set(product.shop_id, {
        id: product.shop_id,
        point: { lat: product.shop_lat, lng: product.shop_lng },
      });
    }
    const shops = [...shopsById.values()].sort((a, b) => a.id.localeCompare(b.id));
    const hasHotFood = validProducts.some(
      (product) => product.product_hot_food || product.category_hot_food,
    );
    if (
      (hasHotFood && input.mode !== 'on_demand') ||
      (hasHotFood && shops.length !== 1)
    ) {
      throw new HttpError(422, 'Unable to quote this cart');
    }

    const customerPoint = { lat: input.deliveryLat, lng: input.deliveryLng };
    const zones = zonesRes.rows.map((row) => ({
      ...row,
      polygon: parseGeoJsonPolygon(row.polygon),
    }));
    const customerZone = zones.find((zone) =>
      pointInPolygon(customerPoint, zone.polygon),
    );
    if (!customerZone) {
      throw new HttpError(422, 'outside delivery area');
    }

    let farthest: { shopId: string; point: GeoPoint; meters: number; source: string };
    if (known) {
      const shop = shops.find((candidate) => candidate.id === known.farthestShopId);
      if (!shop) {
        throw new HttpError(409, 'Cart changed, please review');
      }
      farthest = { shopId: shop.id, point: shop.point, meters: known.meters, source: known.source };
    } else {
      const provider =
        this.distanceProvider ??
        new StraightLineProvider(
          await this.settings.getSetting(
            'batch.straight_line_factor',
            z.number().positive(),
          ),
        );
      const shopDistances = await Promise.all(
        shops.map(async (shop) => ({
          shop,
          distance: await provider.distance(shop.point, customerPoint),
        })),
      );
      const picked = shopDistances.reduce((current, candidate) =>
        candidate.distance.meters > current.distance.meters ? candidate : current,
      );
      farthest = {
        shopId: picked.shop.id,
        point: picked.shop.point,
        meters: picked.distance.meters,
        source: picked.distance.source,
      };
    }
    const townCore = zones.find((zone) => zone.is_town_core);
    const townPricing = known
      ? known.townPricing
      : townCore !== undefined &&
        pointInPolygon(customerPoint, townCore.polygon) &&
        pointInPolygon(farthest.point, townCore.polygon);

    const maxDistance = hasHotFood
      ? customerZone.max_distance_food_m ?? customerZone.max_distance_on_demand_m
      : input.mode === 'window'
        ? customerZone.max_distance_window_m
        : customerZone.max_distance_on_demand_m;
    if (farthest.meters > maxDistance) {
      throw new HttpError(422, 'One or more shops are too far from this delivery pin. Check your pin or choose a closer shop.');
    }

    let itemsTotalPaise = 0n;
    for (let index = 0; index < input.items.length; index += 1) {
      const item = input.items[index]!;
      const product = validProducts[index]!;
      itemsTotalPaise +=
        BigInt(dbInteger(product.price_paise, 'price_paise')) * BigInt(item.qty);
    }
    if (itemsTotalPaise > BigInt(Number.MAX_SAFE_INTEGER)) throw new HttpError(422, 'Basket exceeds numeric range');
    const lines = input.items.map((item, index) => ({ qty: item.qty, product: validProducts[index]! }));
    const fleet = await db.query<{vehicle_type: string; max_load_g: number}>(
      'SELECT vehicle_type, max_load_g FROM vehicle_config WHERE max_load_g IS NOT NULL ORDER BY vehicle_type' +
      (known ? ' FOR SHARE' : ''),
    );
    const load = planLoad(lines, fleet.rows);
    const itemsTotal = dbInteger(itemsTotalPaise.toString(), 'items total');
    const platformFee = platformFeePaise(snapshot.pricingRules.rules, itemsTotal);
    const baseDeliveryFee = deliveryFeePaise(
      snapshot.pricingRules.rules,
      input.mode,
      farthest.meters,
      townPricing,
    );
    const extraPickupFeeBigInt =
      BigInt(snapshot.pricingRules.rules.extra_pickup_fee_paise) *
      BigInt(shops.length - 1);
    // Provisional split estimate only. Never charge before split fulfilment is available.
    const additionalTripFeePaise = load.trips === null ? null : (load.trips - 1) * baseDeliveryFee;
    const deliveryFeeBigInt = BigInt(baseDeliveryFee) + extraPickupFeeBigInt + BigInt(additionalTripFeePaise ?? 0);
    if (deliveryFeeBigInt + itemsTotalPaise > BigInt(Number.MAX_SAFE_INTEGER))
      throw new HttpError(422, 'Quote exceeds numeric range');
    const extraPickupFee = Number(extraPickupFeeBigInt);
    const deliveryFee = Number(deliveryFeeBigInt);
    if (!Number.isSafeInteger(extraPickupFee)) {
      throw new RangeError('Extra pickup fee exceeds the safe integer range');
    }
    if (!Number.isSafeInteger(deliveryFee)) {
      throw new RangeError('Delivery fee exceeds the safe integer range');
    }
    // An unregistered business must not collect GST.
    const gst = process.env.GST_REGISTERED === 'false' ? 0 : gstPaise(snapshot.pricingRules.rules, platformFee, deliveryFee);
    const totals = orderTotals({
      itemsTotal,
      platformFee,
      deliveryFee,
      extraPickupFee,
      gst,
    });
    return {
      lines, load, additionalTripFeePaise,
      shopIds: shops.map((shop) => shop.id),
      hasHotFood,
      farthestShopId: farthest.shopId,
      zoneId: customerZone.id,
      distanceM: farthest.meters,
      distanceSource: farthest.source,
      townPricing,
      itemsTotalPaise: itemsTotal,
      platformFeePaise: platformFee,
      deliveryFeePaise: deliveryFee,
      extraPickupFeePaise: extraPickupFee,
      gstPaise: gst,
      totalPayablePaise: totals.total,
    };
  }
}
