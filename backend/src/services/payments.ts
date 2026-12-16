import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';
import type { PaymentGateway } from './gateway.js';
import { postLedger } from './ledger.js';
import type { SettingsService } from './settings.js';
import { releaseOrderStock } from './stock.js';

interface Capture {
  gatewayOrderId: string;
  gatewayPaymentId: string;
  amountPaise: number;
}

interface OrderRow {
  id: string;
  status: string;
  payment_status: string;
  total_payable_paise: string;
  created_at: Date;
}

const ORDER_COLUMNS = '"id", "status", "payment_status", "total_payable_paise", "created_at"';

export class PaymentService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: SettingsService,
    private readonly gateway: PaymentGateway | undefined,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  private requireGateway(): PaymentGateway {
    if (!this.gateway) throw new HttpError(503, 'Payments are not available');
    return this.gateway;
  }

  private async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  private async unpaidMinutes(): Promise<number> {
    return this.settings.getPositiveIntSetting('orders.unpaid_cancel_minutes');
  }

  /** Start (or return) the single open payment attempt for an order. */
  async startPayment(customerId: string, orderId: string) {
    const gateway = this.requireGateway();
    const minutes = await this.unpaidMinutes();
    return this.transaction(async (client) => {
      const orderRes = await client.query<OrderRow>(
        `SELECT ${ORDER_COLUMNS} FROM "orders"
         WHERE "id" = $1 AND "customer_id" = $2 FOR UPDATE`,
        [orderId, customerId],
      );
      const order = orderRes.rows[0];
      if (!order) throw new HttpError(404, 'Order not found');
      if (
        order.status !== 'pending_payment' ||
        order.created_at.getTime() + minutes * 60_000 <= this.nowFn()
      ) {
        throw new HttpError(409, 'This order can no longer be paid');
      }

      const amountPaise = Number(order.total_payable_paise);
      const existing = (await client.query<{ gateway: string; gateway_order_id: string }>(
        "SELECT gateway, gateway_order_id FROM payments WHERE order_id=$1 AND status='created'",
        [orderId],
      )).rows[0];
      if (existing && existing.gateway !== gateway.name) {
        throw new HttpError(409, 'An earlier payment is still open');
      }
      const customer = await client.query<{ phone: string }>('SELECT phone FROM users WHERE id=$1', [customerId]);
      const created = await gateway.createOrder({
        orderId, amountPaise, customerId, customerPhone: customer.rows[0]!.phone,
        existingGatewayOrderId: existing?.gateway_order_id,
      });
      if (existing && created.gatewayOrderId !== existing.gateway_order_id) {
        throw new HttpError(409, 'Payment reference changed');
      }
      await client.query(
        `INSERT INTO "payments" ("order_id", "gateway", "gateway_order_id", "amount_paise")
         VALUES ($1, $2, $3, $4)
         ON CONFLICT ("order_id") WHERE "status" = 'created' DO NOTHING`,
        [orderId, gateway.name, created.gatewayOrderId, amountPaise],
      );
      return { orderId, amountPaise, ...created };
    });
  }

  /** Order payment state for its customer. Asks the gateway if still unknown. */
  async getStatus(customerId: string, orderId: string) {
    const read = () =>
      this.pool.query<OrderRow>(
        `SELECT ${ORDER_COLUMNS} FROM "orders" WHERE "id" = $1 AND "customer_id" = $2`,
        [orderId, customerId],
      );
    let order = (await read()).rows[0];
    if (!order) throw new HttpError(404, 'Order not found');
    if (order.status === 'pending_payment' && this.gateway) {
      // A gateway outage must not break this page; the next check tries again.
      await this.poll(orderId).catch(() => undefined);
      order = (await read()).rows[0]!;
    }
    return { orderId, status: order.status, paymentStatus: order.payment_status };
  }

  /** Ask the gateway about an order's open payment and apply a capture if found. */
  private async poll(orderId: string): Promise<void> {
    const gateway = this.gateway;
    const res = await this.pool.query<{ gateway: string; gateway_order_id: string }>(
      "SELECT gateway, gateway_order_id FROM payments WHERE order_id=$1 AND status='created'",
      [orderId],
    );
    const open = res.rows[0];
    if (!open) return;
    if (!gateway || gateway.name !== open.gateway || !open.gateway_order_id) {
      throw new HttpError(503, 'Original payment provider unavailable');
    }
    const gatewayOrderId = open.gateway_order_id;
    const status = await gateway.fetchStatus(gatewayOrderId);
    if (status.status !== 'captured') return;
    await this.transaction((client) =>
      this.applyCapture(client, gateway.name, { gatewayOrderId, ...status }),
    );
  }

  /** Gateway webhook. Only a correctly signed message is ever trusted. */
  async handleWebhook(rawBody: Buffer, signature: string | undefined, timestamp?: string) {
    const gateway = this.requireGateway();
    if (!signature || !gateway.verifySignature(rawBody, signature, timestamp)) {
      throw new HttpError(401, 'Unauthorized');
    }
    let event;
    try {
      event = gateway.parseEvent(rawBody);
    } catch {
      throw new HttpError(400, 'Invalid event');
    }

    // The event record and its effect are saved together, so a crash can be retried.
    return this.transaction(async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO "webhook_events"
           ("gateway", "event_id", "payload", "signature_ok", "processed_at")
         VALUES ($1, $2, $3::jsonb, true, now())
         ON CONFLICT ("gateway", "event_id") DO NOTHING RETURNING "id"`,
        [gateway.name, event.eventId, JSON.stringify(event)],
      );
      if (!inserted.rows[0]) return { result: 'duplicate' };
      if (event.type !== 'captured') return { result: 'noted' };
      const result = await this.applyCapture(client, gateway.name, event);
      if (result === 'unknown_order') {
        await client.query('UPDATE "webhook_events" SET "error" = $2 WHERE "id" = $1', [
          inserted.rows[0].id,
          'unknown gateway order',
        ]);
      }
      return { result };
    });
  }

  /**
   * Record money received. It confirms a waiting order with the exact amount;
   * anything else (late, paid twice, wrong amount) is marked for refund.
   */
  private async applyCapture(client: PoolClient, gatewayName: string, capture: Capture) {
    const found = await client.query<{ order_id: string }>(
      `SELECT "order_id" FROM "payments"
       WHERE "gateway" = $1 AND "gateway_order_id" = $2 LIMIT 1`,
      [gatewayName, capture.gatewayOrderId],
    );
    const orderId = found.rows[0]?.order_id;
    if (!orderId) return 'unknown_order';

    const orderRes = await client.query<OrderRow>(
      `SELECT ${ORDER_COLUMNS} FROM "orders" WHERE "id" = $1 FOR UPDATE`,
      [orderId],
    );
    const order = orderRes.rows[0]!;
    const seen = await client.query(
      'SELECT 1 FROM "payments" WHERE "gateway" = $1 AND "gateway_payment_id" = $2',
      [gatewayName, capture.gatewayPaymentId],
    );
    if (seen.rows.length > 0) return 'duplicate';

    const open = await client.query<{ id: string; amount_paise: string }>(
      `SELECT "id", "amount_paise" FROM "payments"
       WHERE "order_id" = $1 AND "gateway" = $2 AND "status" = 'created' FOR UPDATE`,
      [orderId, gatewayName],
    );
    const openId = open.rows[0]?.id;
    const values = [
      capture.gatewayPaymentId,
      capture.amountPaise,
      new Date(this.nowFn()),
    ];
    const saved = openId
      ? await client.query<{ id: string }>(
          `UPDATE "payments" SET "status" = 'captured', "gateway_payment_id" = $1,
             "amount_paise" = $2, "captured_at" = $3
           WHERE "id" = $4 RETURNING "id"`,
          [...values, openId],
        )
      : await client.query<{ id: string }>(
          `INSERT INTO "payments"
             ("gateway_payment_id", "amount_paise", "captured_at", "order_id", "gateway",
              "gateway_order_id", "status")
           VALUES ($1, $2, $3, $4, $5, $6, 'captured') RETURNING "id"`,
          [...values, orderId, gatewayName, capture.gatewayOrderId],
        );
    const paymentId = saved.rows[0]!.id;

    const confirms =
      order.status === 'pending_payment' &&
      capture.amountPaise === Number(order.total_payable_paise);
    await postLedger(client, {
      kind: 'customer_payment',
      orderId,
      key: `capture:${gatewayName}:${capture.gatewayPaymentId}`,
      debit: 'GATEWAY_CLEARING',
      credit: confirms ? 'ORDER_HOLD' : 'CUSTOMER_REFUND_PAYABLE',
      amountPaise: capture.amountPaise,
    });

    if (confirms) {
      const graceSeconds = await client.query<{ value: number }>(
        `SELECT "value" FROM "settings" WHERE "key" = 'orders.cancel_grace_seconds'`,
      );
      await client.query(
        `UPDATE "orders" SET "status" = 'placed', "payment_status" = 'paid',
           "placed_at" = $2, "grace_until" = $3 WHERE "id" = $1`,
        [
          orderId,
          new Date(this.nowFn()),
          new Date(this.nowFn() + Number(graceSeconds.rows[0]!.value) * 1000),
        ],
      );
      return 'confirmed';
    }

    await client.query(
      `INSERT INTO "refunds" ("order_id", "payment_id", "amount_paise", "reason")
       VALUES ($1, $2, $3, 'other')`,
      [orderId, paymentId, capture.amountPaise],
    );
    if (order.status === 'cancelled') {
      await client.query(`UPDATE "orders" SET "payment_status" = 'paid' WHERE "id" = $1`, [
        orderId,
      ]);
    }
    return 'refund_due';
  }

  /** Cancel orders left unpaid too long and free their stock. */
  async cancelUnpaidOrders(): Promise<number> {
    const minutes = await this.unpaidMinutes();
    const cutoff = new Date(this.nowFn() - minutes * 60_000);
    const due = await this.pool.query<{ id: string }>(
      `SELECT "id" FROM "orders"
       WHERE "status" = 'pending_payment' AND "created_at" <= $1
       ORDER BY "created_at" LIMIT 100`,
      [cutoff],
    );
    let cancelled = 0;
    for (const { id } of due.rows) {
      try {
        // Ask the gateway first. If it cannot answer, keep the order and retry later.
        await this.poll(id);
        if (await this.cancelOne(id)) cancelled += 1;
      } catch (err) {
        console.error('Unpaid order check failed', id, err instanceof Error ? err.message : err);
      }
    }
    return cancelled;
  }

  private async cancelOne(orderId: string): Promise<boolean> {
    return this.transaction(async (client) => {
      const res = await client.query(
        `UPDATE "orders" SET "status" = 'cancelled', "cancelled_at" = $2,
           "cancel_reason" = 'payment_timeout'
         WHERE "id" = $1 AND "status" = 'pending_payment'`,
        [orderId, new Date(this.nowFn())],
      );
      if (res.rowCount !== 1) return false;
      await client.query(
        `UPDATE "shop_orders" SET "status" = 'cancelled' WHERE "order_id" = $1`,
        [orderId],
      );
      await releaseOrderStock(client, orderId);
      return true;
    });
  }
}

