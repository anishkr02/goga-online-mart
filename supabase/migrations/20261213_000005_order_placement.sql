-- NijoMart migration 5: safe retry key for orders and delivery slot limits.
BEGIN;

ALTER TABLE orders ADD COLUMN idempotency_key text
  CONSTRAINT orders_idempotency_key_length CHECK (length(idempotency_key) BETWEEN 8 AND 64);
CREATE UNIQUE INDEX orders_customer_idempotency_uq
  ON orders (customer_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- Placeholder rules until the real window slots are decided.
INSERT INTO settings (key, value, description) VALUES
  ('orders.slot_max_minutes',    '120', 'Longest delivery window slot'),
  ('orders.slot_max_days_ahead', '2',   'How far ahead a slot may start')
ON CONFLICT (key) DO NOTHING;

COMMIT;
