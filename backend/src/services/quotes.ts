import crypto from 'node:crypto';
import type { Pool } from 'pg';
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

interface ProductRow {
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

function hashCart(input: CreateQuoteInput): string {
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
    const [validMinutes, zonesRes] = await Promise.all([
      this.settings.getPositiveIntSetting('quote.valid_minutes'),
      this.pool.query<ZoneRow>(
        `SELECT "id", "polygon", "is_town_core", "max_distance_window_m",
                "max_distance_on_demand_m", "max_distance_food_m"
         FROM "zones" WHERE "is_active" = true
         ORDER BY "is_town_core" DESC, "id" ASC`,
      ),
    ]);

    const productsRes = await this.pool.query<ProductRow>(
      `SELECT p."id", p."shop_id", s."lat" AS "shop_lat", s."lng" AS "shop_lng",
              s."seller_user_id", p."name", p."price_paise", p."mrp_paise",
              p."is_hot_food" AS "product_hot_food", c."is_hot_food" AS "category_hot_food",
              p."is_perishable", p."is_active", p."is_available",
              s."is_active" AS "shop_active", c."commission_bp",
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
          !product.shop_active,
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
    const farthest = shopDistances.reduce((current, candidate) =>
      candidate.distance.meters > current.distance.meters ? candidate : current,
    );
    const townCore = zones.find((zone) => zone.is_town_core);
    const townPricing =
      townCore !== undefined &&
      pointInPolygon(customerPoint, townCore.polygon) &&
      pointInPolygon(farthest.shop.point, townCore.polygon);

    const maxDistance = hasHotFood
      ? customerZone.max_distance_food_m ?? customerZone.max_distance_on_demand_m
      : input.mode === 'window'
        ? customerZone.max_distance_window_m
        : customerZone.max_distance_on_demand_m;
    if (farthest.distance.meters > maxDistance) {
      throw new HttpError(422, 'Unable to quote this cart');
    }

    let itemsTotalPaise = 0n;
    for (let index = 0; index < input.items.length; index += 1) {
      const item = input.items[index]!;
      const product = validProducts[index]!;
      itemsTotalPaise +=
        BigInt(dbInteger(product.price_paise, 'price_paise')) * BigInt(item.qty);
    }
    const itemsTotal = dbInteger(itemsTotalPaise.toString(), 'items total');
    const platformFee = platformFeePaise(snapshot.pricingRules.rules, itemsTotal);
    const baseDeliveryFee = deliveryFeePaise(
      snapshot.pricingRules.rules,
      input.mode,
      farthest.distance.meters,
      townPricing,
    );
    const extraPickupFeeBigInt =
      BigInt(snapshot.pricingRules.rules.extra_pickup_fee_paise) *
      BigInt(shops.length - 1);
    const deliveryFeeBigInt = BigInt(baseDeliveryFee) + extraPickupFeeBigInt;
    const extraPickupFee = Number(extraPickupFeeBigInt);
    const deliveryFee = Number(deliveryFeeBigInt);
    if (!Number.isSafeInteger(extraPickupFee)) {
      throw new RangeError('Extra pickup fee exceeds the safe integer range');
    }
    if (!Number.isSafeInteger(deliveryFee)) {
      throw new RangeError('Delivery fee exceeds the safe integer range');
    }
    const gst = gstPaise(snapshot.pricingRules.rules, platformFee, deliveryFee);
    const totals = orderTotals({
      itemsTotal,
      platformFee,
      deliveryFee,
      extraPickupFee,
      gst,
    });
    const expiresAt = new Date(this.nowFn() + validMinutes * 60_000);
    const cartHash = hashCart(input);
    const quoteRes = await this.pool.query<{ id: string }>(
      `INSERT INTO "delivery_quotes"
         ("customer_id", "mode", "shop_ids", "farthest_shop_id",
          "delivery_lat", "delivery_lng", "zone_id", "distance_m",
          "distance_source", "town_pricing", "delivery_fee_paise",
          "extra_pickup_fee_paise", "platform_fee_paise", "gst_paise",
          "basket_paise", "rule_version", "cart_hash", "expires_at")
       VALUES ($1, $2, $3::uuid[], $4, $5, $6, $7, $8, $9, $10,
               $11, $12, $13, $14, $15, $16, $17, $18)
       RETURNING "id"`,
      [
        customerId,
        input.mode,
        shops.map((shop) => shop.id),
        farthest.shop.id,
        input.deliveryLat,
        input.deliveryLng,
        customerZone.id,
        farthest.distance.meters,
        farthest.distance.source,
        townPricing,
        deliveryFee,
        extraPickupFee,
        platformFee,
        gst,
        itemsTotal,
        snapshot.pricingRules.version,
        cartHash,
        expiresAt,
      ],
    );

    return {
      quoteId: quoteRes.rows[0]!.id,
      expiresAt: expiresAt.toISOString(),
      mode: input.mode,
      distanceM: farthest.distance.meters,
      townPricing,
      itemsTotalPaise: itemsTotal,
      platformFeePaise: platformFee,
      deliveryFeePaise: deliveryFee,
      extraPickupFeePaise: extraPickupFee,
      gstPaise: gst,
      totalPayablePaise: totals.total,
      ruleVersion: snapshot.pricingRules.version,
    };
  }
}
