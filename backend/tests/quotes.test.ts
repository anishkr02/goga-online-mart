import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app.js';
import { generateOpaqueToken, hmacSha256Hex } from '../src/services/crypto.js';
import {
  FakeProvider,
  distanceKey,
  type DistanceResult,
  type GeoPoint,
} from '../src/pricing/distance.js';
import { parsePricingRules } from '../src/pricing/rules.js';
import { parseGeoJsonPolygon, pointInPolygon } from '../src/pricing/zones.js';
import type { SettingsService } from '../src/services/settings.js';
import { createScratchDatabase, type ScratchDatabase } from './helpers/db.js';

const AUTH_PEPPER = 'test-auth-pepper-0123456789abcdef';
const CUSTOMER_POINT = { lat: 27.5, lng: 94.5 };
const BROAD_POLYGON = {
  type: 'Polygon',
  coordinates: [[[94, 27], [95, 27], [95, 28], [94, 28], [94, 27]]],
};
const CORE_POLYGON = {
  type: 'Polygon',
  coordinates: [[[94.4, 27.4], [94.6, 27.4], [94.6, 27.6], [94.4, 27.6], [94.4, 27.4]]],
};

interface TestUser {
  id: string;
  token: string;
  sessionId: string;
}

interface TestShop {
  id: string;
  sellerId: string;
  point: GeoPoint;
}

describe('delivery quote endpoint (real Postgres)', () => {
  let db: ScratchDatabase;
  let app: FastifyInstance;
  let nowMs: number;
  let fakeDistances: Map<string, DistanceResult>;
  let settingsService: SettingsService | undefined;

  beforeEach(async () => {
    vi.stubEnv('GST_REGISTERED', 'true');
    db = await createScratchDatabase(true);
    nowMs = Date.now();
    fakeDistances = new Map();
    await db.pool.query(
      `INSERT INTO "zones"
         ("name", "polygon", "is_town_core", "max_distance_window_m",
          "max_distance_on_demand_m", "max_distance_food_m")
       VALUES
         ('Delivery area', $1::jsonb, false, 7000, 8000, NULL),
         ('Town core', $2::jsonb, true, 7000, 8000, NULL)`,
      [JSON.stringify(BROAD_POLYGON), JSON.stringify(CORE_POLYGON)],
    );
    app = await createApp();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await db.cleanup();
  });

  async function createApp(useFakeProvider = true, googleRoutesApiKey?: string): Promise<FastifyInstance> {
    return db.registerApp(
      await buildApp({
        pool: db.pool,
        googleRoutesApiKey,
        corsOrigin: 'http://localhost:3000',
        otpPepper: 'test-otp-pepper-0123456789abcdef',
        authTokenPepper: AUTH_PEPPER,
        logLevel: 'silent',
        nowFn: () => nowMs,
        ...(useFakeProvider
          ? { distanceProvider: new FakeProvider(fakeDistances) }
          : {}),
        registerExtraRoutes: (_instance, deps) => {
          settingsService = deps.settings;
        },
      }),
    );
  }

  async function createUser(options: {
    phone: string;
    active?: boolean;
    deleted?: boolean;
    expiresAt?: Date;
    revoked?: boolean;
  }): Promise<TestUser> {
    const user = await db.pool.query<{ id: string }>(
      `INSERT INTO "users" ("phone", "phone_verified_at", "is_active", "deleted_at")
       VALUES ($1, now(), $2, $3) RETURNING "id"`,
      [
        options.phone,
        options.active ?? true,
        options.deleted ? new Date(nowMs) : null,
      ],
    );
    const token = generateOpaqueToken();
    const session = await db.pool.query<{ id: string }>(
      `INSERT INTO "device_sessions"
         ("user_id", "device_id_hash", "refresh_hash", "expires_at", "revoked_at")
       VALUES ($1, $2, $3, $4, $5) RETURNING "id"`,
      [
        user.rows[0]!.id,
        hmacSha256Hex(AUTH_PEPPER, `device-${options.phone}`),
        hmacSha256Hex(AUTH_PEPPER, token),
        options.expiresAt ?? new Date(nowMs + 86_400_000),
        options.revoked ? new Date(nowMs) : null,
      ],
    );
    return { id: user.rows[0]!.id, token, sessionId: session.rows[0]!.id };
  }

  async function createShop(
    sellerId: string,
    point: GeoPoint = CUSTOMER_POINT,
    active = true,
  ): Promise<TestShop> {
    const result = await db.pool.query<{ id: string }>(
      `INSERT INTO "shops"
         ("seller_user_id", "name", "address_text", "lat", "lng", "is_active",
          "is_open", "onboarding_status")
       VALUES ($1, $2, 'Test', $3, $4, $5, true, 'approved') RETURNING "id"`,
      [
        sellerId,
        `Shop ${generateOpaqueToken().slice(0, 12)}`,
        point.lat,
        point.lng,
        active,
      ],
    );
    return { id: result.rows[0]!.id, sellerId, point };
  }

  async function createProduct(
    shop: TestShop,
    options: {
      category?: string;
      price?: number;
      mrp?: number | null;
      hotFood?: boolean;
      perishable?: boolean;
      active?: boolean;
    } = {},
  ): Promise<string> {
    const category = await db.pool.query<{ id: string }>(
      'SELECT "id" FROM "categories" WHERE "slug" = $1',
      [options.category ?? 'pharmacy'],
    );
    const result = await db.pool.query<{ id: string }>(
      `INSERT INTO "products"
         ("shop_id", "category_id", "name", "price_paise", "mrp_paise",
          "is_hot_food", "is_perishable", "is_active")
       VALUES ($1, $2, 'Test product', $3, $4, $5, $6, $7)
       RETURNING "id"`,
      [
        shop.id,
        category.rows[0]!.id,
        options.price ?? 30000,
        options.mrp ?? null,
        options.hotFood ?? false,
        options.perishable ?? false,
        options.active ?? true,
      ],
    );
    return result.rows[0]!.id;
  }

  function setFakeDistance(
    shop: TestShop,
    meters: number,
    source: DistanceResult['source'] = 'maps',
  ): void {
    fakeDistances.set(distanceKey(shop.point, CUSTOMER_POINT), { meters, source });
  }

  function quotePayload(
    productIds: string[],
    options: {
      mode?: 'window' | 'on_demand';
      lat?: number;
      lng?: number;
      includeClientPrice?: boolean;
    } = {},
  ) {
    return {
      mode: options.mode ?? 'window',
      deliveryLat: options.lat ?? CUSTOMER_POINT.lat,
      deliveryLng: options.lng ?? CUSTOMER_POINT.lng,
      items: productIds.map((productId) => ({
        productId,
        qty: 1,
        ...(options.includeClientPrice ? { pricePaise: 1 } : {}),
      })),
    };
  }

  it('quotes DB prices, persists the quote snapshot, and passes the orders total constraint', async () => {
    const customer = await createUser({ phone: '+919876500001' });
    const seller = await createUser({ phone: '+919876500002' });
    const shop = await createShop(seller.id, CUSTOMER_POINT);
    const productId = await createProduct(shop, {
      category: 'pharmacy',
      price: 30000,
    });
    setFakeDistance(shop, 1000);

    const response = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([productId], {
        mode: 'window',
        lat: CUSTOMER_POINT.lat,
        lng: CUSTOMER_POINT.lng,
        includeClientPrice: true,
      }),
    });
    expect(response.statusCode).toBe(200);
    const quote = response.json<{
      quoteId: string;
      expiresAt: string;
      distanceM: number;
      townPricing: boolean;
      itemsTotalPaise: number;
      platformFeePaise: number;
      deliveryFeePaise: number;
      extraPickupFeePaise: number;
      gstPaise: number;
      totalPayablePaise: number;
      ruleVersion: number;
    }>();
    expect(quote).toMatchObject({
      distanceM: 1000,
      townPricing: true,
      itemsTotalPaise: 30000,
      platformFeePaise: 900,
      deliveryFeePaise: 2000,
      extraPickupFeePaise: 0,
      gstPaise: 522,
      totalPayablePaise: 33422,
      ruleVersion: 1,
    });
    // Guide vector: at 1,000 m in town, window delivery is 2,000 paise.
    // Hand total: 30,000 + 900 + 2,000 + round((900 + 2,000) * 18%) 522 = 33,422.
    expect(new Date(quote.expiresAt).getTime() - nowMs).toBe(600_000);

    const stored = await db.pool.query<{
      rule_version: number;
      distance_source: string;
      cart_hash: string;
      basket_paise: string;
      expires_at: Date;
      farthest_shop_id: string;
      zone_id: string;
    }>(
      `SELECT "rule_version", "distance_source", "cart_hash", "basket_paise",
              "expires_at", "farthest_shop_id", "zone_id"
       FROM "delivery_quotes" WHERE "id" = $1`,
      [quote.quoteId],
    );
    expect(stored.rows[0]).toMatchObject({
      rule_version: 1,
      distance_source: 'maps',
      basket_paise: '30000',
      farthest_shop_id: shop.id,
    });
    expect(stored.rows[0]!.cart_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.rows[0]!.expires_at.getTime()).toBe(new Date(quote.expiresAt).getTime());

    const orderFields = [
      customer.id,
      quote.quoteId,
      quote.ruleVersion,
      stored.rows[0]!.zone_id,
      quote.distanceM,
      quote.townPricing,
      quote.itemsTotalPaise,
      quote.platformFeePaise,
      quote.deliveryFeePaise,
      quote.gstPaise,
      quote.totalPayablePaise,
    ];
    const insertOrder = (total: number) =>
      db.pool.query(
        `INSERT INTO "orders"
           ("customer_id", "mode", "delivery_address_text", "delivery_lat", "delivery_lng",
            "zone_id", "quote_id", "rule_version", "distance_m", "town_pricing",
            "items_total_paise", "platform_fee_paise", "delivery_fee_paise", "gst_paise",
            "total_payable_paise", "slot_start", "slot_end")
         VALUES ($1, 'window', 'Test', $12, $13, $4, $2, $3, $5, $6, $7, $8, $9, $10,
                 $11, now(), now())`,
        [
          orderFields[0],
          orderFields[1],
          orderFields[2],
          orderFields[3],
          orderFields[4],
          orderFields[5],
          orderFields[6],
          orderFields[7],
          orderFields[8],
          orderFields[9],
          total,
          CUSTOMER_POINT.lat,
          CUSTOMER_POINT.lng,
        ],
      );
    await insertOrder(quote.totalPayablePaise);
    await expect(insertOrder(quote.totalPayablePaise + 1)).rejects.toThrow();
  });

  it('uses the farthest shop and adds configured per-shop pickup amounts to the separate quote field', async () => {
    const customer = await createUser({ phone: '+919876500003' });
    const seller = await createUser({ phone: '+919876500004' });
    const shops = await Promise.all([
      createShop(seller.id, { lat: 27.5, lng: 94.51 }),
      createShop(seller.id, { lat: 27.5, lng: 94.52 }),
      createShop(seller.id, { lat: 27.5, lng: 94.53 }),
    ]);
    const shopPoints = shops.map((shop) => shop.point);
    expect(new Set(shopPoints.map((point) => `${point.lat},${point.lng}`)).size).toBe(3);
    const townCore = parseGeoJsonPolygon(CORE_POLYGON);
    expect(shopPoints.every((point) => pointInPolygon(point, townCore))).toBe(true);
    const products = await Promise.all(
      shops.map((shop) => createProduct(shop, { category: 'pharmacy', price: 10000 })),
    );
    setFakeDistance(shops[0]!, 500);
    setFakeDistance(shops[1]!, 1000);
    setFakeDistance(shops[2]!, 800);

    const first = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload(products),
    });
    expect(first.statusCode).toBe(200);
    const firstQuote = first.json<{
      quoteId: string;
      distanceM: number;
      deliveryFeePaise: number;
      extraPickupFeePaise: number;
      totalPayablePaise: number;
    }>();
    expect(firstQuote).toMatchObject({
      distanceM: 1000,
      deliveryFeePaise: 2000,
      extraPickupFeePaise: 0,
      totalPayablePaise: 33422,
    });
    expect(firstQuote.distanceM).toBe(1000);
    expect(firstQuote.deliveryFeePaise).not.toBe(1500);
    // Three 10,000-paise products total 30,000; the guide gives 2,000 for 1,000 m town window.
    // Hand total: 30,000 + 900 + 2,000 + 522 GST = 33,422.
    const farthestShop = await db.pool.query<{ farthest_shop_id: string }>(
      'SELECT "farthest_shop_id" FROM "delivery_quotes" WHERE "id" = $1',
      [firstQuote.quoteId],
    );
    expect(farthestShop.rows[0]!.farthest_shop_id).toBe(shops[1]!.id);

    const currentRules = await db.pool.query<{ rules: unknown }>(
      'SELECT "rules" FROM "pricing_rules" WHERE "is_active" = true',
    );
    const changedRules = {
      ...parsePricingRules(currentRules.rows[0]!.rules),
      extra_pickup_fee_paise: 500,
    };
    await db.pool.query(
      'UPDATE "pricing_rules" SET "is_active" = false WHERE "is_active" = true',
    );
    await db.pool.query(
      `INSERT INTO "pricing_rules" ("version", "is_active", "rules", "note")
       VALUES (2, true, $1::jsonb, 'test version')`,
      [JSON.stringify(changedRules)],
    );
    await settingsService!.reload();

    const second = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload(products),
    });
    expect(second.statusCode).toBe(200);
    const secondQuote = second.json<{
      quoteId: string;
      distanceM: number;
      deliveryFeePaise: number;
      extraPickupFeePaise: number;
      gstPaise: number;
      totalPayablePaise: number;
      ruleVersion: number;
    }>();
    expect(secondQuote).toMatchObject({
      distanceM: 1000,
      deliveryFeePaise: 3000,
      extraPickupFeePaise: 1000,
      gstPaise: 702,
      totalPayablePaise: 34602,
      ruleVersion: 2,
    });
    // The test-only rule is 500 paise per additional shop: 500 * (3 - 1) = 1,000.
    // Hand total: 30,000 + 900 + (2,000 base + 1,000 extra) + 702 GST = 34,602.
    const savedSecondQuote = await db.pool.query<{
      delivery_fee_paise: string;
      extra_pickup_fee_paise: string;
      gst_paise: string;
    }>(
      `SELECT "delivery_fee_paise"::text, "extra_pickup_fee_paise"::text, "gst_paise"::text
       FROM "delivery_quotes" WHERE "id" = $1`,
      [secondQuote.quoteId],
    );
    expect(savedSecondQuote.rows[0]).toEqual({
      delivery_fee_paise: '3000',
      extra_pickup_fee_paise: '1000',
      gst_paise: '702',
    });
  });

  it('enforces product availability, hot-food restrictions, delivery zones, and distance limits', async () => {
    const customer = await createUser({ phone: '+919876500005' });
    const seller = await createUser({ phone: '+919876500006' });
    const shop = await createShop(seller.id);
    setFakeDistance(shop, 1000);

    const inactiveProduct = await createProduct(shop, { active: false });
    const perishableProduct = await createProduct(shop, { perishable: true, active: false });
    const inactiveShop = await createShop(seller.id, { lat: 27.51, lng: 94.51 }, false);
    const productFromInactiveShop = await createProduct(inactiveShop);
    const hotFood = await createProduct(shop, { category: 'hot-food' });
    for (const productId of [
      inactiveProduct,
      perishableProduct,
      productFromInactiveShop,
    ]) {
      const response = await app.inject({
        method: 'POST',
        url: '/quotes',
        headers: { authorization: `Bearer ${customer.token}` },
        payload: quotePayload([productId]),
      });
      expect(response.statusCode).toBe(422);
    }

    const hotWindow = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([hotFood], { mode: 'window' }),
    });
    expect(hotWindow.statusCode).toBe(422);
    const validHot = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([hotFood], { mode: 'on_demand' }),
    });
    expect(validHot.statusCode).toBe(200);

    const secondShop = await createShop(seller.id, { lat: 27.51, lng: 94.51 });
    setFakeDistance(secondShop, 1200);
    const otherFood = await createProduct(secondShop, { category: 'hot-food' });
    const mixedHot = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([hotFood, otherFood], { mode: 'on_demand' }),
    });
    expect(mixedHot.statusCode).toBe(422);

    const outside = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([hotFood], { mode: 'on_demand', lat: 28.5 }),
    });
    expect(outside.statusCode).toBe(422);
    expect(outside.json()).toEqual({ error: 'outside delivery area' });

    setFakeDistance(shop, 8001);
    const tooFar = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([hotFood], { mode: 'on_demand' }),
    });
    expect(tooFar.statusCode).toBe(422);
  });

  it('requires both shop and customer in the town core and honors straight-line settings', async () => {
    const customer = await createUser({ phone: '+919876500007' });
    const seller = await createUser({ phone: '+919876500008' });
    const outsideCoreShop = await createShop(seller.id, { lat: 27.5, lng: 94.7 });
    const productId = await createProduct(outsideCoreShop);
    setFakeDistance(outsideCoreShop, 1000);

    const response = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([productId]),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      distanceM: 1000,
      townPricing: false,
      deliveryFeePaise: 2500,
    });

    const defaultApp = await createApp(false);
    const nearbyOutsideCore = await createShop(seller.id, { lat: 27.5, lng: 94.60001 });
    const nearbyProductId = await createProduct(nearbyOutsideCore);
    const straightLine = await defaultApp.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${customer.token}` },
      payload: quotePayload([nearbyProductId], {
        lat: 27.5,
        lng: 94.59999,
      }),
    });
    expect(straightLine.statusCode).toBe(200);
    expect(straightLine.json<{ distanceM: number }>().distanceM).toBeGreaterThan(0);
    const stored = await db.pool.query<{ distance_source: string }>(
      'SELECT "distance_source" FROM "delivery_quotes" ORDER BY "created_at" DESC LIMIT 1',
    );
    expect(stored.rows[0]!.distance_source).toBe('fallback_straight_line_x1_3');
  });

  it('allows sellers to quote other shops but rejects own-shop products and invalid sessions', async () => {
    const sellerA = await createUser({ phone: '+919876500009' });
    const sellerB = await createUser({ phone: '+919876500010' });
    const shopA = await createShop(sellerA.id);
    const shopB = await createShop(sellerB.id, { lat: 27.51, lng: 94.51 });
    const productA = await createProduct(shopA);
    const productB = await createProduct(shopB);
    setFakeDistance(shopA, 1000);
    setFakeDistance(shopB, 1000);

    const fromAnotherShop = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${sellerB.token}` },
      payload: quotePayload([productA]),
    });
    expect(fromAnotherShop.statusCode).toBe(200);

    const ownShop = await app.inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${sellerB.token}` },
      payload: quotePayload([productB]),
    });
    expect(ownShop.statusCode).toBe(422);
    expect(ownShop.json()).toEqual({ error: 'Unable to quote this cart' });
    expect((await app.inject({ method: 'POST', url: '/quotes', payload: quotePayload([productA]) })).statusCode).toBe(401);

    const revoked = await createUser({ phone: '+919876500011', revoked: true });
    const expired = await createUser({
      phone: '+919876500012',
      expiresAt: new Date(nowMs - 1),
    });
    const inactive = await createUser({ phone: '+919876500013', active: false });
    const deleted = await createUser({ phone: '+919876500014', deleted: true });
    for (const user of [revoked, expired, inactive, deleted]) {
      const response = await app.inject({
        method: 'POST',
        url: '/quotes',
        headers: { authorization: `Bearer ${user.token}` },
        payload: quotePayload([productA]),
      });
      expect(response.statusCode).toBe(401);
    }
  });

  it('uses one road lookup per shop, saves the farthest and reuses the quote on order placement', async () => {
    const request = vi.fn<typeof fetch>(async (_, options) => {
      const lng = JSON.parse(String(options?.body)).origin.location.latLng.longitude;
      return Response.json({ routes: [{ distanceMeters: lng === 94.51 ? 4100 : 2300 }] });
    });
    vi.stubGlobal('fetch', request);
    const maps = await createApp(false, 'mock-only');
    const customer = await createUser({ phone: '+919876500090' });
    const seller = await createUser({ phone: '+919876500091' });
    const a = await createShop(seller.id, { lat: 27.5, lng: 94.51 });
    const b = await createShop(seller.id, { lat: 27.5, lng: 94.52 });
    const ids = await Promise.all([createProduct(a), createProduct(a), createProduct(b)]);
    await db.pool.query('UPDATE inventory SET quantity_available = 5');
    const payload = quotePayload(ids, { mode: 'on_demand' });
    const headers = { authorization: `Bearer ${customer.token}` };
    const result = await maps.inject({ method: 'POST', url: '/quotes', headers, payload });
    expect(result.statusCode).toBe(200);
    expect(result.json().distanceM).toBe(4100);
    const quoteId = result.json().quoteId;
    const stored = await db.pool.query(
      'SELECT distance_source, farthest_shop_id FROM delivery_quotes WHERE id=$1', [quoteId],
    );
    expect(stored.rows[0]).toEqual({ distance_source: 'maps', farthest_shop_id: a.id });
    expect(request).toHaveBeenCalledTimes(2);
    const order = await maps.inject({
      method: 'POST', url: '/orders', headers: { ...headers, 'idempotency-key': 'maps-checkout' },
      payload: { ...payload, quoteId, deliveryAddressText: 'Market road' },
    });
    expect(order.statusCode).toBe(201);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('blocks unreachable and over-limit routes and saves a fallback only during an outage', async () => {
    const request = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({ routes: [{ distanceMeters: 7001 }] }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', request);
    const maps = await createApp(false, 'mock-only');
    const customer = await createUser({ phone: '+919876500092' });
    const seller = await createUser({ phone: '+919876500093' });
    const shop = await createShop(seller.id, { lat: 27.5, lng: 94.51 });
    const payload = quotePayload([await createProduct(shop)]);
    const quote = () => maps.inject({
      method: 'POST', url: '/quotes', payload,
      headers: { authorization: `Bearer ${customer.token}` },
    });
    expect((await quote()).statusCode).toBe(422);
    expect((await quote()).statusCode).toBe(422);
    expect((await quote()).statusCode).toBe(200);
    const stored = await db.pool.query('SELECT distance_source FROM delivery_quotes');
    expect(stored.rows).toEqual([{ distance_source: 'fallback_straight_line_x1_3' }]);
  });
});
