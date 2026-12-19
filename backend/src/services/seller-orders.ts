import {depart} from './fulfilment.js';
import { checkShopDecision } from './shop-review-policy.js';
import type { Pool, PoolClient } from 'pg';
import { HttpError } from '../errors.js';
import { reserveRefund, type RefundService } from './refunds.js';
import { releaseOrderStock } from './stock.js';
import type { SettingsService } from './settings.js';
import { windowRules, windowsOn } from './windows.js';

type Action = 'accept' | 'ready' | 'reject' | 'cancel' | 'timeout';
type Row = {
  id: string;
  shop_id: string;
  order_id: string;
  status: string;
  items_total_paise: string;
  mode: 'window' | 'on_demand';
  slot_start: Date | null;
  placed_at: Date;
  accepted_at: Date | null;
  failure_exemption: string | null;
  window_moved: boolean;
};
async function audit(
  c: PoolClient,
  actor: string | null,
  id: string,
  action: string,
  entity = 'shop_order',
) {
  await c.query(
    'INSERT INTO audit_logs(actor_id,action,entity_type,entity_id) VALUES($1,$2,$3,$4)',
    [actor, action, entity, id],
  );
}
export class SellerOrders {
  constructor(
    private pool: Pool,
    private settings: SettingsService,
    private refunds: RefundService,
    private clock = Date.now,
  ) {}
  private async tx<T>(fn: (c: PoolClient) => Promise<T>) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const result = await fn(c);
      await c.query('COMMIT');
      return result;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  }
  async list(actor: string) {
    const q = await this.pool.query(
      `SELECT so.id,so.shop_id,so.status,so.items_total_paise,so.seller_payable_paise,
 m.member_role,so.accepted_at,so.prep_minutes,
 CASE WHEN o.mode='on_demand' AND so.status='accepted'
      THEN coalesce(so.accepted_at,o.placed_at) + interval '20 minutes' END AS ready_deadline,
 o.order_no,o.mode,o.slot_start,o.slot_end,o.placed_at,o.window_moved,
 (SELECT json_agg(json_build_object('name',name_snapshot,'qty',qty,'unitPricePaise',unit_price_paise))
 FROM order_items WHERE shop_order_id=so.id AND (NOT perishable OR NOT EXISTS(
 SELECT FROM deliveries WHERE order_id=o.id AND attempt_no=2))) items
 FROM shop_orders so JOIN orders o ON o.id=so.order_id JOIN shop_members m ON m.shop_id=so.shop_id
 WHERE m.user_id=$1 AND m.is_active AND o.status='placed' AND o.payment_status IN ('paid','partially_refunded')
 AND so.status IN ('awaiting_shop','accepted','ready_for_pickup') ORDER BY o.placed_at,so.id`,
      [actor],
    );
    return q.rows.map(({ seller_payable_paise, ...order }) =>
      order.member_role === 'staff' ? order : { ...order, seller_payable_paise },
    );
  }
  async exempt(actor: string, id: string, reason: string) {
    const { days } = await this.policy();
    return this.tx(async (c) => {
      const result = await c.query(
        `UPDATE shop_orders SET failure_exemption=$2 WHERE id=$1 RETURNING shop_id`,
        [id, reason],
      );
      if (!result.rowCount) throw new HttpError(404, 'Shop order not found');
      const shop = result.rows[0].shop_id;
      await checkShopDecision(c, actor, shop);
      const finalFine = await c.query(
        `SELECT status FROM shop_fines WHERE shop_order_id=$1 FOR UPDATE`, [id],
      );
      if (['approved','deducted'].includes(finalFine.rows[0]?.status)) throw new HttpError(409, 'Fine already finalized');
      await c.query(
        `UPDATE strikes SET status='waived' WHERE subject_type='shop' AND subject_id=$1 AND ref_type='shop_order' AND ref_id=$2 AND status='active'`,
        [shop, id],
      );
      const now = new Date(this.clock());
      await c.query(
        `UPDATE shop_fines SET status='waived',admin_remark=$2,reviewed_by=$3,reviewed_at=$4 WHERE shop_order_id=$1 AND status='pending'`,
        [id, reason, actor, now],
      );
      await c.query(
        `UPDATE shops SET strikes_count=(SELECT count(*) FROM strikes WHERE subject_type='shop' AND subject_id=$1 AND status='active' AND created_at>$2 AND created_at<=$3) WHERE id=$1`,
        [shop, new Date(+now - days * 86400000), now],
      );
      await audit(c, actor, id, 'admin.failure_exemption');
      return { id, exempt: true };
    });
  }
  async explain(actor: string, id: string, reason: string) {
    return this.tx(async (c) => {
      const r = await c.query(
        `UPDATE shop_fines f SET seller_explanation=$3 WHERE f.shop_order_id=$1 AND f.status='pending' AND f.explain_until>$4
 AND EXISTS (SELECT 1 FROM shop_members WHERE shop_id=f.shop_id AND user_id=$2 AND is_active AND member_role IN ('owner','manager'))`,
        [id, actor, reason, new Date(this.clock())],
      );
      if (!r.rowCount) throw new HttpError(404, 'Open fine not found');
      await audit(c, actor, id, 'seller.explanation');
      return { id, submitted: true };
    });
  }
  async reopen(actor: string, id: string) {
    return this.tx(async (c) => {
      await checkShopDecision(c, actor, id);
      const result = await c.query(
        `UPDATE shops SET failure_paused_at=null,is_open=true WHERE id=$1
 AND failure_paused_at IS NOT NULL AND is_active AND onboarding_status='approved'`,
        [id],
      );
      if (!result.rowCount) throw new HttpError(409, 'Shop cannot be reopened');
      await audit(c, actor, id, 'admin.reopen', 'shop');
      return { id, isOpen: true };
    });
  }
  private async policy() {
    const n = (key: string) => this.settings.getPositiveIntSetting(key);
    return {
      windows: await windowRules(this.settings),
      timeout: await n('seller.timeout_minutes'),
      grace: await n('waiting.window_not_ready_minutes'),
      days: await n('seller.failure_days'),
      fine: await n('seller.fine_from'),
      pause: await n('seller.pause_from'),
      window: await n('seller.window_fine_paise'),
      on_demand: await n('seller.on_demand_fine_paise'),
    };
  }
  async change(actor: string | null, id: string, action: Action, reason?: string, prepMinutes = 0) {
    const p = await this.policy();
    const result = await this.tx(async (c) => {
      // Serialize against customer cancellation and the other shops on this order.
      const order = await c.query(
        `SELECT id FROM orders WHERE id=(SELECT order_id FROM shop_orders WHERE id=$1)
 AND status='placed' AND payment_status IN ('paid','partially_refunded') FOR UPDATE`,
        [id],
      );
      if (!order.rowCount) throw new HttpError(404, 'Active order not found');
      const r = (
        await c.query<Row>(
          `SELECT so.accepted_at,so.failure_exemption,so.id,so.order_id,so.shop_id,so.status,so.items_total_paise,o.mode,o.slot_start,o.placed_at,o.window_moved
 FROM shop_orders so JOIN orders o ON o.id=so.order_id WHERE so.id=$1 FOR UPDATE OF so`,
          [id],
        )
      ).rows[0]!;
      if ((await c.query("SELECT FROM deliveries WHERE order_id=$1 AND attempt_no=2",[r.order_id])).rowCount)
        throw new HttpError(409,'Returned items already reserved for reattempt');
      if (action !== 'timeout') {
        const role = (
          await c.query(
            `SELECT member_role FROM shop_members WHERE shop_id=$1 AND user_id=$2 AND is_active FOR SHARE`,
            [r.shop_id, actor],
          )
        ).rows[0]?.member_role;
        if (!role || (['reject', 'cancel'].includes(action) && role === 'staff'))
          throw new HttpError(403, 'No permission for this shop');
      }
      const now = new Date(this.clock());
      const pending = r.status === 'awaiting_shop';
      const due =
        r.mode === 'window'
          ? +r.slot_start! + (pending ? 0 : p.grace * 60000)
          : pending ? +r.placed_at + p.timeout * 60000 : +(r.accepted_at ?? r.placed_at) + 1200000;
      const expired = (pending || r.status === 'accepted') && +now >= due;
      if (action === 'timeout') {
        if (!expired) return { id, status: r.status };
        // Only move a delivery when all remaining shops are unanswered. Never delay a confirmed pickup.
        if (pending && r.slot_start && !r.window_moved) {
          const slots = windowsOn(r.slot_start, p.windows);
          const next = slots.find((w) => +w.start > +r.slot_start!);
          if (
            next &&
            +next.start > +now &&
            +next.end - +next.start <= p.windows.maxMinutes * 60000
          ) {
            const moved = await c.query(
              `UPDATE orders SET window_moved=true,slot_start=$2,slot_end=$3 WHERE id=$1
 AND NOT EXISTS(SELECT 1 FROM shop_orders WHERE order_id=$1 AND status NOT IN ('awaiting_shop','rejected','cancelled'))
 AND NOT EXISTS(SELECT 1 FROM deliveries WHERE order_id=$1 AND status<>'cancelled')`,
              [r.order_id, next.start, next.end],
            );
            if (moved.rowCount) {
              await audit(c, null, id, 'seller.window_moved');
              return { id, status: r.status, moved: true };
            }
          }
        }
        reason = pending ? 'No seller response' : 'Missed readiness deadline';
      } else {
        if (expired) throw new HttpError(409, 'Seller deadline passed');
        if (action === 'accept' || action === 'ready') {
          const target = action === 'accept' ? 'accepted' : 'ready_for_pickup';
          if (r.status === target) return { id, status: target };
          if (r.status !== (action === 'accept' ? 'awaiting_shop' : 'accepted'))
            throw new HttpError(409, 'Invalid order transition');
          await c.query(
            `UPDATE shop_orders SET status=$2,accepted_at=coalesce(accepted_at,$3),ready_at=$4,prep_minutes=CASE WHEN accepted_at IS NULL THEN $5 ELSE prep_minutes END WHERE id=$1`,
            [id, target, now, action === 'ready' ? now : null, prepMinutes],
          );
          await audit(c, actor, id, 'seller.' + action);
          return { id, status: target };
        }
        if (action === 'reject' ? !pending : !['accepted', 'ready_for_pickup'].includes(r.status))
          throw new HttpError(409, 'Invalid order transition');
      }
      await c.query(`UPDATE shop_orders SET status='rejected',rejected_reason=$2 WHERE id=$1`, [
        id,
        reason,
      ]);
      if (r.mode === 'on_demand') {
        await c.query('UPDATE orders SET last_shop_removed_at=$2 WHERE id=$1', [r.order_id,now]);
      }
      await c.query(`DELETE FROM trip_stops s USING deliveries d WHERE d.trip_id=s.trip_id
        AND s.shop_order_id=$1 AND s.completed_at IS NULL`,[id]);
      await releaseOrderStock(c, r.order_id, id);
      await depart(c,r.order_id);
      const last = await c.query(
        `UPDATE orders SET status='cancelled',cancelled_at=$2,cancel_reason='All shops rejected'
 WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM shop_orders WHERE order_id=$1 AND status NOT IN ('rejected','cancelled'))`,
        [r.order_id, now],
      );
      if (last.rowCount)
        await c.query("UPDATE deliveries SET status='cancelled' WHERE order_id=$1", [r.order_id]);
      await reserveRefund(c, r.order_id, actor, {
        id,
        amount: last.rowCount ? undefined : Number(r.items_total_paise),
      });
      if (r.failure_exemption) {
        await audit(c, actor, id, 'seller.' + action);
        return { id, status: 'rejected', refundOrder: r.order_id };
      }
      // Serialize strikes on different orders of the same shop.
      await c.query('SELECT id FROM shops WHERE id=$1 FOR UPDATE', [r.shop_id]);
      const since = new Date(+now - p.days * 86400000);
      const strike = await c.query(
        `INSERT INTO strikes(subject_type,subject_id,reason,ref_type,ref_id,created_at,expires_at,created_by)
 VALUES('shop',$1,$2,'shop_order',$3,$4,$5,$6) RETURNING id`,
        [r.shop_id, reason, id, now, new Date(+now + p.days * 86400000), actor],
      );
      const failures = Number(
        (
          await c.query(
            `SELECT count(*) n FROM strikes WHERE subject_type='shop' AND subject_id=$1 AND status='active'
 AND created_at>$2 AND created_at<=$3`,
            [r.shop_id, since, now],
          )
        ).rows[0].n,
      );
      await c.query(
        `UPDATE shops SET strikes_count=$2, failure_paused_at=CASE WHEN $3 THEN coalesce(failure_paused_at,$4) ELSE failure_paused_at END,
 is_open=CASE WHEN $3 THEN false ELSE is_open END WHERE id=$1`,
        [r.shop_id, failures, failures >= p.pause, now],
      );
      if (failures >= p.fine)
        await c.query(
          `INSERT INTO shop_fines(shop_id,shop_order_id,strike_id,amount_paise,reason,created_at,explain_until)
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [
            r.shop_id,
            id,
            strike.rows[0].id,
            Math.min(5000, p[r.mode]),
            reason,
            now,
            new Date(+now + 86400000),
          ],
        );
      await audit(c, actor, id, 'seller.' + action);
      return { id, status: 'rejected', refundOrder: r.order_id };
    });
    if (result.refundOrder)
      await this.refunds
        .processRefunds(result.refundOrder)
        .catch(() => console.error('Refund queued for retry', id));
    return { id, status: result.status };
  }
  async sweep() {
    const p = await this.policy();
    const rows = await this.pool.query(
      `SELECT so.id FROM shop_orders so JOIN orders o ON o.id=so.order_id
 WHERE o.status='placed' AND o.payment_status IN ('paid','partially_refunded') AND (
 (so.status='awaiting_shop' AND CASE WHEN o.mode='window' THEN o.slot_start ELSE o.placed_at+$2*interval '1 minute' END <= $1)
 OR (so.status='accepted' AND o.mode='on_demand' AND coalesce(so.accepted_at,o.placed_at)+interval '20 minutes'<=$1)
 OR (so.status='accepted' AND o.mode='window' AND o.slot_start+$3*interval '1 minute'<=$1)) ORDER BY o.placed_at`,
      [new Date(this.clock()), p.timeout, p.grace],
    );
    for (const row of rows.rows) {
      try {
        await this.change(null, row.id, 'timeout');
      } catch (e) {
        if (!(e instanceof HttpError)) console.error('Seller timeout failed', row.id, e);
      }
    }
  }
}
