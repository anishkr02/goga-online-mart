-- NijoMart migration 7: the system can never create two automatic refunds
-- for the same payment.
BEGIN;

CREATE UNIQUE INDEX refunds_one_automatic_per_payment
  ON refunds (payment_id) WHERE reason IN ('customer_cancel','other');

COMMIT;
