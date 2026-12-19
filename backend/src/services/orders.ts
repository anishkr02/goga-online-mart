import { windowRules, windowsOn } from './windows.js';
import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';
import {
  hashCart,
  type CreateQuoteInput,
  type PricingSnapshot,
  type QuoteService,
} from './quotes.js';
import type { SettingsService } from './settings.js';

export interface PlaceOrderInput {
  quoteId: string;
  deliveryAddressText: string;
  deliveryLat: number;
  deliveryLng: number;
  items: CreateQuoteInput['items'];
  slotStart?: string;
  slotEnd?: string;
}

import { isDeepStrictEqual } from 'node:util';

interface QuoteRow {
  load_snapshot: unknown;
  mode: CreateQuoteInput['mode'];
  farthest_shop_id: string;
  distance_m: number;
  distance_source: string;
  town_pricing: boolean;
  basket_paise: string;
  delivery_fee_paise: string;
  extra_pickup_fee_paise: string;
  platform_fee_paise: string;
  gst_paise: string;
  cart_hash: string;
  expires_at: Date;
  used_by_order_id: string | null;
}

interface OrderRow {
  id: string;
  order_no: string;
  quote_id: string;
  status: string;
  payment_status: string;
  total_payable_paise: string;
}

type Priced = Awaited<ReturnType<QuoteService['price']>>;

interface Line {
  productId: string;
  shopId: string;
  name: string;
  qty: number;
  unitPrice: number;
  mrp: number | null;
  lineTotal: number;
  commissionBp: number;
  commission: number;
  hotFood: boolean;
}

/** One line per product, so stock is reserved exactly once per product. */
function toLines(priced: Priced): Line[] {
  const byProduct = new Map<string, Line>();
  for (const { qty, product } of priced.lines) {
    const existing = byProduct.get(product.id);
    const totalQty = (existing?.qty ?? 0) + qty;
    const unitPrice = Number(product.price_paise);
    const mrp = product.mrp_paise === null ? null : Number(product.mrp_paise);
    const commissionBp =
      product.commission_zero_at_mrp && mrp === unitPrice ? 0 : product.commission_bp;
    const lineTotal = unitPrice * totalQty;
    byProduct.set(product.id, {
      productId: product.id,
      shopId: product.shop_id,
      name: product.name,
      qty: totalQty,
      unitPrice,
      mrp,
      lineTotal,
      commissionBp,
      // Whole paise, rounded down per line.
      commission: Number((BigInt(lineTotal) * BigInt(commissionBp)) / 10_000n),
      hotFood: product.product_hot_food || product.category_hot_food,
    });
  }
  // A fixed order keeps two carts from deadlocking on the same stock rows.
  return [...byProduct.values()].sort((a, b) => a.productId.localeCompare(b.productId));
}

function toResponse(row: OrderRow) {
  return {
    orderId: row.id,
    orderNo: Number(row.order_no),
    status: row.status,
    paymentStatus: row.payment_status,
    totalPayablePaise: Number(row.total_payable_paise),
  };
}

export class OrderService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly quotes: QuoteService,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  async placeOrder(customerId: string, idempotencyKey: string, input: PlaceOrderInput) {
    // Read settings before the transaction so it never needs a second connection.
    const snapshot = await this.settings.getSnapshot();
    const windows = await windowRules(this.settings);
    const slotMaxDays = await this.settings.getPositiveIntSetting('orders.slot_max_days_ahead');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await this.placeInTransaction(
        client,
        customerId,
        idempotencyKey,
        input,
        snapshot,
        { ...windows, maxDays: slotMaxDays },
      );
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      if ((err as { code?: string }).code === '23505') {
        throw new HttpError(409, 'Order already being placed, please check your orders');
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async placeInTransaction(
    client: PoolClient,
    customerId: string,
    idempotencyKey: string,
    input: PlaceOrderInput,
    snapshot: PricingSnapshot,
    slotRules: Awaited<ReturnType<typeof windowRules>> & { maxDays: number },
  ) {
    // Locking the quote makes a double tap wait for the first request.
    const quoteRes = await client.query<QuoteRow>(
      `SELECT "mode", "farthest_shop_id", "distance_m", "distance_source", "town_pricing",
              "basket_paise", "delivery_fee_paise", "extra_pickup_fee_paise",
              "platform_fee_paise", "gst_paise", "cart_hash", "expires_at", "used_by_order_id", load_snapshot
       FROM "delivery_quotes" WHERE "id" = $1 AND "customer_id" = $2 FOR UPDATE`,
      [input.quoteId, customerId],
    );
    const existing = await client.query<OrderRow>(
      `SELECT "id", "order_no", "quote_id", "status", "payment_status", "total_payable_paise"
       FROM "orders" WHERE "customer_id" = $1 AND "idempotency_key" = $2`,
      [customerId, idempotencyKey],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].quote_id !== input.quoteId) {
        throw new HttpError(422, 'Idempotency key already used');
      }
      return { created: false, order: toResponse(existing.rows[0]) };
    }

    const quote = quoteRes.rows[0];
    if (!quote) throw new HttpError(404, 'Quote not found');
    if (quote.used_by_order_id) throw new HttpError(409, 'Quote already used');
    if (quote.expires_at.getTime() <= this.nowFn()) {
      throw new HttpError(409, 'Quote expired, please review');
    }
    const cart: CreateQuoteInput = {
      mode: quote.mode,
      deliveryLat: input.deliveryLat,
      deliveryLng: input.deliveryLng,
      items: input.items,
    };
    if (hashCart(cart) !== quote.cart_hash) {
      throw new HttpError(409, 'Cart changed, please review');
    }
    const slot = this.checkSlot(quote.mode, input, slotRules);

    // Hold prices and shop status still until this order is saved.
    await client.query(
      `SELECT p."id" FROM "products" p JOIN "shops" s ON s."id" = p."shop_id"
       JOIN categories c ON c.id=p.category_id WHERE p."id" = ANY($1::uuid[]) ORDER BY p."id" FOR SHARE OF p, s, c`,
      [input.items.map((item) => item.productId)],
    );
    const priced = await this.quotes.price(customerId, cart, client, snapshot, {
      farthestShopId: quote.farthest_shop_id,
      meters: quote.distance_m,
      source: quote.distance_source,
      townPricing: quote.town_pricing,
    });
    if (!isDeepStrictEqual(priced.load, quote.load_snapshot))
      throw new HttpError(409, 'Delivery requirements changed, request a new quote');
    if (!priced.load.checkoutAllowed)
      throw new HttpError(422, 'Delivery arrangement required before payment');
    if (
      priced.itemsTotalPaise !== Number(quote.basket_paise) ||
      priced.deliveryFeePaise !== Number(quote.delivery_fee_paise) ||
      priced.extraPickupFeePaise !== Number(quote.extra_pickup_fee_paise) ||
      priced.platformFeePaise !== Number(quote.platform_fee_paise) ||
      priced.gstPaise !== Number(quote.gst_paise)
    ) {
      throw new HttpError(409, 'Prices changed, please review');
    }

    const lines = toLines(priced);
    const orderRes = await client.query<OrderRow>(
      `INSERT INTO "orders"
         ("customer_id", "mode", "has_hot_food", "delivery_address_text", "delivery_lat",
          "delivery_lng", "zone_id", "quote_id", "rule_version", "distance_m", "town_pricing",
          "items_total_paise", "platform_fee_paise", "delivery_fee_paise",
          "extra_pickup_fee_paise", "gst_paise", "total_payable_paise",
          "slot_start", "slot_end", "idempotency_key", load_snapshot)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
       RETURNING "id", "order_no", "quote_id", "status", "payment_status", "total_payable_paise"`,
      [
        customerId,
        quote.mode,
        priced.hasHotFood,
        input.deliveryAddressText,
        input.deliveryLat,
        input.deliveryLng,
        priced.zoneId,
        input.quoteId,
        snapshot.pricingRules.version,
        priced.distanceM,
        priced.townPricing,
        priced.itemsTotalPaise,
        priced.platformFeePaise,
        priced.deliveryFeePaise,
        priced.extraPickupFeePaise,
        priced.gstPaise,
        priced.totalPayablePaise,
        slot.start,
        slot.end,
        idempotencyKey,
        priced.load,
      ],
    );
    const order = orderRes.rows[0]!;

    const shopOrderIds = new Map<string, string>();
    for (const shopId of priced.shopIds) {
      const shopLines = lines.filter((line) => line.shopId === shopId);
      const items = shopLines.reduce((sum, line) => sum + line.lineTotal, 0);
      const commission = shopLines.reduce((sum, line) => sum + line.commission, 0);
      const res = await client.query<{ id: string }>(
        `INSERT INTO "shop_orders"
           ("order_id", "shop_id", "items_total_paise", "commission_paise", "seller_payable_paise")
         VALUES ($1, $2, $3, $4, $5) RETURNING "id"`,
        [order.id, shopId, items, commission, items - commission],
      );
      shopOrderIds.set(shopId, res.rows[0]!.id);
    }

    for (const line of lines) {
      const shopOrderId = shopOrderIds.get(line.shopId)!;
      await client.query(
        `INSERT INTO "order_items"
           ("shop_order_id", "product_id", "name_snapshot", "qty", "unit_price_paise",
            "mrp_paise", "line_total_paise", "commission_bp", "commission_paise", "is_hot_food")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          shopOrderId,
          line.productId,
          line.name,
          line.qty,
          line.unitPrice,
          line.mrp,
          line.lineTotal,
          line.commissionBp,
          line.commission,
          line.hotFood,
        ],
      );
      await this.reserveStock(client, customerId, shopOrderId, line);
    }

    await client.query('UPDATE "delivery_quotes" SET "used_by_order_id" = $1 WHERE "id" = $2', [
      order.id,
      input.quoteId,
    ]);
    return { created: true, order: toResponse(order) };
  }

  private async reserveStock(
    client: PoolClient,
    customerId: string,
    shopOrderId: string,
    line: Line,
  ): Promise<void> {
    const tracked = await client.query<{ track_stock: boolean }>(
      'SELECT "track_stock" FROM "products" WHERE "id" = $1',
      [line.productId],
    );
    if (!tracked.rows[0]!.track_stock) return;

    // The condition makes two buyers of the last item safe: only one update matches.
    const stock = await client.query<{ quantity_available: number; quantity_reserved: number }>(
      `UPDATE "inventory"
       SET "quantity_available" = "quantity_available" - $2,
           "quantity_reserved" = "quantity_reserved" + $2
       WHERE "product_id" = $1 AND "quantity_available" >= $2
       RETURNING "quantity_available", "quantity_reserved"`,
      [line.productId, line.qty],
    );
    const after = stock.rows[0];
    if (!after) throw new HttpError(409, 'Not enough stock, please review');

    await client.query(
      `INSERT INTO "inventory_movements"
         ("product_id", "actor_id", "movement_type", "available_delta", "reserved_delta",
          "available_after", "reserved_after", "shop_order_id")
       VALUES ($1, $2, 'reserve', $3, $4, $5, $6, $7)`,
      [
        line.productId,
        customerId,
        -line.qty,
        line.qty,
        after.quantity_available,
        after.quantity_reserved,
        shopOrderId,
      ],
    );
  }

  private checkSlot(
    mode: CreateQuoteInput['mode'],
    input: PlaceOrderInput,
    rules: Awaited<ReturnType<typeof windowRules>> & { maxDays: number },
  ): { start: Date | null; end: Date | null } {
    if (mode === 'on_demand') return { start: null, end: null };
    const start = new Date(input.slotStart ?? '');
    const end = new Date(input.slotEnd ?? '');
    const length = end.getTime() - start.getTime();
    if (
      !(length > 0) ||
      length > rules.maxMinutes * 60_000 ||
      start.getTime() < this.nowFn() + rules.cutoff * 60000 ||
      !windowsOn(start, rules).some((w) => +w.start === +start && +w.end === +end) ||
      start.getTime() > this.nowFn() + rules.maxDays * 86_400_000
    ) {
      throw new HttpError(422, 'Choose a valid delivery slot');
    }
    return { start, end };
  }
}
