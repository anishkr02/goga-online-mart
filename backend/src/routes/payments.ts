import {adminGuard} from '../middleware/admin.js';
import {auditedChange} from './admin-reviews.js';
import {returnConfirmation,adminConfirmReturned,closeAttempt,confirmGoods,evidence} from '../services/recovery.js';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import { createRequireRole } from '../middleware/auth.js';
import type { PaymentService } from '../services/payments.js';
import type { RefundService } from '../services/refunds.js';

const paramsSchema = z.object({ id: z.string().uuid() });

export function registerPaymentRoutes(
  app: FastifyInstance,
  deps: {
    pool: Pool;
    authTokenPepper: string;
    service: PaymentService;
    refunds: RefundService;
    nowFn: () => number;
  },
): void {
  const requireCustomer = createRequireRole(
    deps.pool,
    deps.authTokenPepper,
    ['customer'],
    deps.nowFn,
  );

  const {pool,authTokenPepper,nowFn}=deps;
  const ops={preHandler:adminGuard(pool,authTokenPepper,nowFn,['operations'],true)};
  const reason=z.object({reason:z.string().trim().min(5).max(500)}).strict();
  app.get('/admin/attempts',{preHandler:adminGuard(pool,authTokenPepper,nowFn,['operations'])},async()=>
    (await pool.query(`SELECT a.id,d.order_id,a.reported_at,a.status,a.failure_kind,a.retry_until,a.retry_paid_at,
      (SELECT count(*)::int FROM delivery_returns WHERE attempt_id=a.id AND state='pending') AS pending,
      (SELECT count(*)::int FROM delivery_returns WHERE attempt_id=a.id AND state='pending' AND escalated_at IS NOT NULL) AS escalated,
      COALESCE((SELECT json_agg(json_build_object('shopOrderId',i.shop_order_id,'itemId',i.id,
        'name',i.name_snapshot,'qty',i.qty) ORDER BY i.shop_order_id,i.id)
        FROM delivery_returns r JOIN order_items i ON i.id=r.item_id
        WHERE r.attempt_id=a.id AND r.state='pending' AND r.escalated_at IS NOT NULL AND NOT i.perishable),
        '[]'::json) AS "confirmableItems"
      FROM delivery_attempts a JOIN deliveries d ON d.id=a.delivery_id
      WHERE a.reported_at IS NOT NULL AND a.resolved_at IS NULL AND a.status IN ('in_progress','failed_customer_unavailable')
      ORDER BY (SELECT count(*) FROM delivery_returns WHERE attempt_id=a.id AND state='pending' AND escalated_at IS NOT NULL) DESC,a.reported_at`)).rows);
  app.get('/seller/returns',{preHandler:requireCustomer},async req=>
    (await pool.query(`SELECT r.attempt_id,i.shop_order_id,i.name_snapshot,i.qty,i.perishable FROM delivery_returns r
      JOIN order_items i ON i.id=r.item_id JOIN shop_orders s ON s.id=i.shop_order_id
      JOIN shop_members m ON m.shop_id=s.shop_id AND m.is_active AND m.user_id=$1
      WHERE r.state='pending'`,[req.auth!.userId])).rows);
  app.post('/admin/refunds/:id/retry',{preHandler:adminGuard(pool,authTokenPepper,nowFn,['finance'],true)},async req=>{
    const {id}=paramsSchema.parse(req.params);
    await auditedChange(pool,req.auth!.userId,'refund',id,'admin.refund.retry',
      c=>deps.refunds.retry(c,id,reason.parse(req.body).reason));
    return {ok:true};
  });
  app.post('/admin/attempts/:id/close',ops,async req=>{
    const {id}=paramsSchema.parse(req.params);
    await auditedChange(pool,req.auth!.userId,'delivery_attempt',id,'admin.unavailable.close',
      c=>closeAttempt(c,id,evidence.parse(req.body),new Date(nowFn())));
    return {ok:true};
  });
  app.post('/admin/attempts/:id/confirm-returns',ops,async req=>{
    const {id}=paramsSchema.parse(req.params);
    const actor=req.auth!.userId;
    const body=returnConfirmation.parse(req.body);
    await auditedChange(pool,actor,'delivery_attempt',id,'admin.returns.confirm',
      async c=>({...await adminConfirmReturned(c,id,actor,new Date(nowFn()),body),reason:body.reason}));
    return {ok:true};
  });
  for(const dispose of [true,false]){
    app.post(dispose?'/admin/attempts/:id/dispose':'/seller/attempts/:id/return',
      dispose?ops:{preHandler:requireCustomer},async req=>{
        const {id}=paramsSchema.parse(req.params);
        const actor=req.auth!.userId;
        await auditedChange(pool,actor,'delivery_attempt',id,dispose?'admin.disposal':'seller.return',
          async c=>({...await confirmGoods(c,id,actor,dispose,new Date(nowFn())),...(dispose?reason.parse(req.body):{})}));
        return {ok:true};
      });
  }
  app.post('/orders/:id/reattempt',{preHandler:requireCustomer},async req=>
    deps.service.startReattempt(req.auth!.userId,paramsSchema.parse(req.params).id));

  app.post('/orders/:id/pay', { preHandler: [requireCustomer] }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return deps.service.startPayment(request.auth!.userId, id);
  });

  app.get('/orders/:id/payment', { preHandler: [requireCustomer] }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return deps.service.getStatus(request.auth!.userId, id);
  });

  app.post('/orders/:id/cancel', { preHandler: [requireCustomer] }, async (request) => {
    const { id } = paramsSchema.parse(request.params);
    return deps.refunds.cancelOrder(request.auth!.userId, id);
  });

  // Separate scope: the signature is checked against the exact bytes received.
  void app.register(async (scope) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) =>
      done(null, body),
    );
    scope.post('/webhooks/payments', async (request) => {
      const timestamp = request.headers['x-webhook-timestamp'];
      const header = request.headers['x-webhook-signature'];
      return deps.service.handleWebhook(
        Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
        typeof header === 'string' ? header : undefined,
        typeof timestamp === 'string' ? timestamp : undefined,
      );
    });
  });
}

