-- Stage 5M/5N: customer refusal is a distinct failure kind, and returned goods that a seller
-- has not confirmed within the deadline are escalated to operations. Nothing is refunded
-- automatically on escalation.
ALTER TABLE delivery_attempts
  ADD COLUMN failure_kind text NOT NULL DEFAULT 'unavailable' CHECK (failure_kind IN ('unavailable','refused'));
ALTER TABLE delivery_returns
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN escalated_at timestamptz;
CREATE INDEX delivery_returns_pending ON delivery_returns (created_at) WHERE state = 'pending' AND escalated_at IS NULL;
INSERT INTO settings(key,value,description)
  VALUES ('failed.return_confirm_hours','24','Hours a seller has to confirm returned goods before operations is alerted');
