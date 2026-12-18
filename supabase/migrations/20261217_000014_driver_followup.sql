BEGIN;
-- Availability explicitly records GPS capture time. Do not replace it with database write time.
DROP TRIGGER trg_driver_locations_current_updated_at ON driver_locations_current;
ALTER TABLE trips ADD COLUMN last_response_at timestamptz;
-- Existing assignments get a full interval to respond after the upgrade.
UPDATE trips SET last_response_at=now() WHERE status='assigned';
CREATE INDEX trips_checkin_due ON trips (last_response_at) WHERE status='assigned';
ALTER TABLE delivery_attempts ADD COLUMN reported_at timestamptz;
CREATE UNIQUE INDEX one_live_attempt ON delivery_attempts(delivery_id) WHERE status='in_progress';
COMMIT;
