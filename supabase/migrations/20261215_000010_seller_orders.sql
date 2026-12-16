BEGIN;
ALTER TABLE shops ADD COLUMN failure_paused_at timestamptz,
  ADD CHECK (failure_paused_at IS NULL OR NOT is_open);
ALTER TABLE shop_orders ADD COLUMN failure_exemption text;
ALTER TABLE orders ADD COLUMN window_moved boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX refunds_shop_rejection ON refunds(shop_order_id) WHERE reason='shop_rejected';
CREATE INDEX seller_due ON shop_orders(order_id) WHERE status IN ('awaiting_shop','accepted');
CREATE TABLE shop_fines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops,
  shop_order_id uuid NOT NULL UNIQUE REFERENCES shop_orders,
  strike_id uuid NOT NULL UNIQUE REFERENCES strikes,
  amount_paise integer NOT NULL CHECK (amount_paise BETWEEN 1 AND 5000),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','waived','deducted')),
  seller_explanation text, explain_until timestamptz NOT NULL,
  admin_remark text, reviewed_by uuid REFERENCES users, reviewed_at timestamptz,
  deducted_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
  CHECK(status='pending' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)),
  CHECK((status='deducted') = (deducted_at IS NOT NULL))
);
ALTER TABLE shop_fines ENABLE ROW LEVEL SECURITY;
INSERT INTO settings(key,value) VALUES
 ('windows.slots','["08:00","10:00","12:00","15:30","18:00"]'),
 ('windows.cutoff_minutes','60'), ('seller.timeout_minutes','10'),
 ('seller.failure_days','7'), ('seller.fine_from','3'), ('seller.pause_from','5'),
 ('seller.window_fine_paise','2000'), ('seller.on_demand_fine_paise','4000')
ON CONFLICT(key) DO NOTHING;
-- Replace only the old default. Exact configured endpoints are also mandatory.
UPDATE settings SET value='210' WHERE key='orders.slot_max_minutes' AND value='120'::jsonb;
COMMIT;
