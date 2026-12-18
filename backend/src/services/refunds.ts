import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';
import type { PaymentGateway } from './gateway.js';
import { postLedger } from './ledger.js';
import { releaseOrderStock } from './stock.js';

interface OrderRow {
  id: string;
  status: string;
  payment_status: string;
  grace_until: Date | null;
}

interface RefundRow {
  request_key:string;
  id: string;
  order_id: string;
  payment_id: string;
  amount_paise: string;
  gateway_order_id: string;
  gateway_payment_id: string;
}

export class RefundService {
  constructor(
    private readonly pool: Pool,
    private readonly gateway: PaymentGateway | undefined,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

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

  /**
   * Customer cancel. Allowed during the grace time, or later while no driver is
   * assigned. Never once goods have left a shop.
   */
  async cancelOrder(customerId: string, orderId: string) {
    await this.transaction(async (client) => {
      const res = await client.query<OrderRow>(
        `SELECT "id", "status", "payment_status", "grace_until" FROM "orders"
         WHERE "id" = $1 AND "customer_id" = $2 FOR UPDATE`,
        [orderId, customerId],
      );
      const order = res.rows[0];
      if (!order) throw new HttpError(404, 'Order not found');
      if (order.status === 'cancelled') return; // a repeated tap changes nothing
      if (order.status === 'completed') throw this.tooLate();
      if (order.status === 'placed') await this.checkStillCancellable(client, order);

      await client.query(
        `UPDATE "orders" SET "status" = 'cancelled', "cancelled_at" = $2,
           "cancel_reason" = 'customer_cancel' WHERE "id" = $1`,
        [orderId, new Date(this.nowFn())],
      );
      await client.query(
        `UPDATE "shop_orders" SET "status" = 'cancelled' WHERE "order_id" = $1 AND status<>'rejected'`,
        [orderId],
      );
      await client.query(`UPDATE "deliveries" SET "status" = 'cancelled' WHERE "order_id" = $1`, [
        orderId,
      ]);
      await releaseOrderStock(client, orderId);

      await reserveRefund(client, orderId, customerId);
    });

    // Try to send the money now. The background sweep retries if this fails.
    await this.processRefunds(orderId).catch((err) => this.logFailure(orderId, err));
    return this.summary(orderId);
  }

  private tooLate(): HttpError {
    return new HttpError(409, 'This order can no longer be cancelled');
  }

  private async checkStillCancellable(client: PoolClient, order: OrderRow): Promise<void> {
    const res = await client.query<{ left_shop: boolean; driver: boolean }>(
      `SELECT
         EXISTS (SELECT 1 FROM "shop_orders" WHERE "order_id" = $1
                 AND "status" IN ('picked_up','delivered'))
         OR EXISTS (SELECT 1 FROM "deliveries" WHERE "order_id" = $1
                 AND (attempt_no=2 OR "status" IN ('picked_up','on_the_way','delivered','failed'))) AS "left_shop",
         EXISTS (SELECT 1 FROM "deliveries" d LEFT JOIN "trips" t ON t."id" = d."trip_id"
                 WHERE d."order_id" = $1
                   AND (d."status" = 'assigned' OR t."status" IN ('assigned','in_progress'))
                ) AS "driver"`,
      [order.id],
    );
    const { left_shop: leftShop, driver } = res.rows[0]!;
    const inGrace = order.grace_until !== null && this.nowFn() <= order.grace_until.getTime();
    if (leftShop || (driver && !inGrace)) throw this.tooLate();
  }

  private async summary(orderId: string) {
    const res = await this.pool.query<{ status: string; payment_status: string }>(
      'SELECT "status", "payment_status" FROM "orders" WHERE "id" = $1',
      [orderId],
    );
    const refunds = await this.pool.query<{ status: string; amount_paise: string }>(
      'SELECT "status", "amount_paise" FROM "refunds" WHERE "order_id" = $1 ORDER BY "created_at"',
      [orderId],
    );
    return {
      orderId,
      status: res.rows[0]!.status,
      paymentStatus: res.rows[0]!.payment_status,
      refunds: refunds.rows.map((r) => ({ status: r.status, amountPaise: Number(r.amount_paise) })),
    };
  }

  private logFailure(id: string, err: unknown): void {
    console.error('Refund attempt failed', id, err instanceof Error ? err.message : err);
  }

  /**
   * Send every automatic refund that is still open. Safe to repeat: the gateway
   * is given our refund id, so the same refund is never paid twice.
   */
  async retry(client: PoolClient,id:string,reason:string) {
    const gateway=this.gateway;
    if(!gateway?.checkRefund) throw new HttpError(503,'Provider lookup unavailable');
    const r=(await client.query(`SELECT r.*,coalesce(r.request_key,r.id) key,p.gateway_order_id,p.gateway_payment_id
      FROM refunds r JOIN payments p ON p.id=r.payment_id AND p.order_id=r.order_id
      WHERE r.id=$1 AND r.status='failed' AND p.status='captured' AND p.gateway=$2
      AND r.reason IN ('customer_cancel','other','shop_rejected','failed_delivery')
      AND p.amount_paise >= (SELECT sum(amount_paise) FROM refunds WHERE payment_id=p.id)
      FOR UPDATE OF p,r`,[id,gateway.name])).rows[0];
    if(!r) throw new HttpError(409,'No eligible failed refund');
    const status=await gateway.checkRefund({refundId:r.key,gatewayOrderId:r.gateway_order_id,
      gatewayPaymentId:r.gateway_payment_id,amountPaise:Number(r.amount_paise)});
    if(status.status!=='failed'||status.gatewayRefundId!==r.gateway_refund_id)
      throw new HttpError(409,'Reconcile provider status first');
    const next=await client.query(`UPDATE refunds SET request_key=gen_random_uuid(),status='requested',
      gateway_refund_id=NULL WHERE id=$1 RETURNING request_key`,[id]);
    return {reason,previous:r.key,providerId:r.gateway_refund_id,requestKey:next.rows[0].request_key};
  }

  async processRefunds(orderId?: string): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) return;
    const due = await this.pool.query<RefundRow>(
      `SELECT coalesce(r.request_key,r.id) request_key,r."id", r."order_id", r."payment_id", r."amount_paise",
              p."gateway_order_id", p."gateway_payment_id"
       FROM "refunds" r JOIN "payments" p ON p."id" = r."payment_id"
       WHERE r."status" IN ('requested','processing') AND r."reason" IN ('customer_cancel','other','shop_rejected','failed_delivery')
         AND p."gateway" = $1 AND ($2::uuid IS NULL OR r."order_id" = $2::uuid)
       ORDER BY r."updated_at" LIMIT 100`,
      [gateway.name, orderId ?? null],
    );
    for (const refund of due.rows) {
      try {
        await this.send(gateway, refund);
      } catch (err) {
        this.logFailure(refund.id, err);
      }
    }
  }

  private async send(gateway: PaymentGateway, refund: RefundRow): Promise<void> {
    // Saved before calling out, so a crash leaves a visible "processing" refund.
    const claimed=await this.pool.query(
      `UPDATE refunds SET status='processing' WHERE id=$1 AND status IN ('requested','processing')
         AND coalesce(request_key,id)=$2`, [refund.id,refund.request_key]);
    if(!claimed.rowCount)return;
    const amountPaise = Number(refund.amount_paise);
    const result = await gateway.refund({
      refundId: refund.request_key,
      gatewayOrderId: refund.gateway_order_id,
      gatewayPaymentId: refund.gateway_payment_id,
      amountPaise,
    });

    await this.transaction(async (client) => {
      const orderRes = await client.query<{ status: string }>(
        'SELECT "status" FROM "orders" WHERE "id" = $1 FOR UPDATE',
        [refund.order_id],
      );
      const updated = await client.query(
        `UPDATE "refunds" SET "status" = $2::refund_status, "gateway_refund_id" = $3
         WHERE "id" = $1 AND "status" = 'processing' AND coalesce(request_key,id)=$4`,
        [
          refund.id,
          result.status === 'pending' ? 'processing' : result.status,
          result.gatewayRefundId,refund.request_key,
        ],
      );
      if (updated.rowCount !== 1 || result.status !== 'completed') return;

      await postLedger(client, {
        kind: 'refund_paid',
        orderId: refund.order_id,
        key: `refund:${refund.id}`,
        debit: 'CUSTOMER_REFUND_PAYABLE',
        credit: 'GATEWAY_CLEARING',
        amountPaise,
      });
      await client.query(
        `UPDATE payments SET status='refunded' WHERE id=$1 AND amount_paise=
        (SELECT sum(amount_paise) FROM refunds WHERE payment_id=$1 AND status='completed')`,
        [refund.payment_id],
      );
      await client.query(
        `UPDATE orders SET payment_status='partially_refunded'
        WHERE id=$1 AND EXISTS (
          SELECT 1 FROM refunds WHERE id=$2 AND reason IN ('shop_rejected','failed_delivery'))`,
        [refund.order_id, refund.id],
      );
      // An extra payment refunded on a live order leaves that order "paid".
      if (orderRes.rows[0]!.status === 'cancelled') {
        await client.query(
          `UPDATE "orders" SET "payment_status" = 'refunded' WHERE "id" = $1
             AND NOT EXISTS (SELECT 1 FROM "payments"
                             WHERE "order_id" = $1 AND "status" = 'captured')`,
          [refund.order_id],
        );
      }
    });
  }
}

// Caller holds the parent order lock. Count queued refunds too, including
// failed attempts that still represent a liability in the ledger.
export async function reserveRefund(
  client: PoolClient,
  orderId: string,
  actor: string | null,
  shop?: { id: string; amount?: number },
) {
  const paid = await client.query<{ id: string; remaining: string }>(
    `
 SELECT p.id,p.amount_paise-coalesce((select sum(amount_paise) from refunds where payment_id=p.id),0) remaining
 FROM payments p WHERE p.order_id=$1 AND p.status='captured'
 AND NOT EXISTS(SELECT 1 FROM refunds WHERE payment_id=p.id AND reason IN ('other','customer_cancel'))
 FOR UPDATE`,
    [orderId],
  );
  if (shop && paid.rowCount !== 1) throw new Error('Expected one primary capture');
  for (const payment of paid.rows) {
    const amountPaise = shop?.amount ?? Number(payment.remaining);
    if (amountPaise <= 0 || amountPaise > Number(payment.remaining))
      throw new Error('Invalid refund balance');
    await client.query(
      `INSERT INTO refunds(order_id,payment_id,amount_paise,reason,requested_by,shop_order_id)
 VALUES($1,$2,$3,$4,$5,$6)`,
      [
        orderId,
        payment.id,
        amountPaise,
        shop ? 'shop_rejected' : 'customer_cancel',
        actor,
        shop?.id ?? null,
      ],
    );
    await postLedger(client, {
      kind: 'order_cancelled',
      orderId,
      key: shop ? 'reject:' + shop.id : 'cancel:' + payment.id,
      debit: 'ORDER_HOLD',
      credit: 'CUSTOMER_REFUND_PAYABLE',
      amountPaise,
    });
  }
}
