-- NijoMart migration 6: payment lookups. One open payment attempt per order.
BEGIN;

CREATE UNIQUE INDEX payments_one_open_per_order ON payments (order_id) WHERE status = 'created';
CREATE INDEX payments_gateway_order_idx ON payments (gateway, gateway_order_id);

COMMIT;
