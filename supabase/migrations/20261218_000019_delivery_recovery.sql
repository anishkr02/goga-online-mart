BEGIN;
ALTER TABLE orders ADD COLUMN last_shop_removed_at timestamptz;
ALTER TABLE shop_orders ADD COLUMN prep_minutes integer NOT NULL DEFAULT 0 CHECK (prep_minutes BETWEEN 0 AND 20),
 ADD COLUMN wait_flagged_at timestamptz;
CREATE INDEX shop_ready_deadline ON shop_orders(accepted_at) WHERE status='accepted';
ALTER TABLE deliveries ADD COLUMN attempt_no integer NOT NULL DEFAULT 1 CHECK(attempt_no IN (1,2));
ALTER TABLE delivery_attempts ADD COLUMN retry_until timestamptz,
 ADD COLUMN retry_paid_at timestamptz, ADD COLUMN resolved_at timestamptz;
ALTER TABLE refunds ADD COLUMN request_key uuid;
CREATE UNIQUE INDEX refund_request_key ON refunds(request_key);
CREATE UNIQUE INDEX failed_delivery_refund ON refunds(order_id) WHERE reason='failed_delivery';
ALTER TABLE order_items ADD COLUMN perishable boolean NOT NULL DEFAULT false;
UPDATE order_items i SET perishable=i.is_hot_food OR p.is_hot_food OR p.is_perishable
 FROM products p WHERE p.id=i.product_id;
CREATE FUNCTION snapshot_perishable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 SELECT NEW.is_hot_food OR p.is_hot_food OR p.is_perishable INTO NEW.perishable
 FROM products p WHERE p.id=NEW.product_id;
 RETURN NEW;
END;
$$;
CREATE TRIGGER snapshot_perishable BEFORE INSERT ON order_items
 FOR EACH ROW EXECUTE FUNCTION snapshot_perishable();
CREATE TABLE delivery_returns(
 attempt_id uuid REFERENCES delivery_attempts(id),
 item_id uuid REFERENCES order_items(id),
 state text NOT NULL CHECK(state IN ('pending','returned','disposed')),
 confirmed_by uuid REFERENCES users(id), confirmed_at timestamptz,
 PRIMARY KEY(attempt_id,item_id)
);
ALTER TABLE delivery_returns ENABLE ROW LEVEL SECURITY;
-- Pre-upgrade offers must not bypass the new acceptance and preparation gates.
-- Preserve eligible searches, including their deadlines. Retire incompatible
-- searches so prior (trip, driver, round) records cannot suppress fresh offers.
UPDATE trips t SET status='cancelled',cancel_reason='Awaiting seller acceptance',cancelled_at=now()
 FROM deliveries d WHERE d.trip_id=t.id AND d.mode='on_demand' AND d.status='offered'
 AND t.status='offered' AND EXISTS (SELECT FROM shop_orders s WHERE s.order_id=d.order_id
 AND s.status='awaiting_shop');
UPDATE trip_offers f SET status='withdrawn' FROM trips t WHERE f.trip_id=t.id
 AND t.cancel_reason='Awaiting seller acceptance' AND f.status IN ('offered','seen');
UPDATE deliveries d SET status='pending_dispatch',trip_id=NULL FROM trips t
 WHERE d.trip_id=t.id AND t.cancel_reason='Awaiting seller acceptance' AND d.status='offered';
COMMIT;
