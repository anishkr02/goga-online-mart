BEGIN;
ALTER TABLE trips ADD COLUMN offer_round integer NOT NULL DEFAULT 0 CHECK(offer_round BETWEEN 0 AND 3),
 ADD COLUMN round_until timestamptz, ADD COLUMN escalated_at timestamptz;
CREATE UNIQUE INDEX driver_one_live_trip ON trips(driver_id) WHERE status IN ('assigned','in_progress');
CREATE UNIQUE INDEX one_delivery_credit ON driver_earnings(delivery_attempt_id) WHERE kind='delivery';
ALTER TABLE delivery_otps ADD COLUMN expires_at timestamptz;
INSERT INTO settings(key,value,description) VALUES
 ('dispatch.radius_m','3000','Initial pickup radius in estimated road metres'),
 ('dispatch.wide_radius_m','7000','Final pickup radius in estimated road metres');

-- Both seller and customer cancellations must release a live assignment.
CREATE FUNCTION stop_cancelled_trip() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE trips SET status='cancelled',cancelled_at=now(),cancel_reason='Order cancelled'
 WHERE id=NEW.trip_id AND status IN ('offered','assigned','proposed');
 UPDATE trip_offers SET status='withdrawn' WHERE trip_id=NEW.trip_id AND status IN ('offered','seen');
 RETURN NEW;
END;
$$;
CREATE TRIGGER cancel_dispatch AFTER UPDATE OF status ON deliveries FOR EACH ROW
 WHEN (NEW.status='cancelled' AND OLD.status<>'cancelled') EXECUTE FUNCTION stop_cancelled_trip();
COMMIT;
