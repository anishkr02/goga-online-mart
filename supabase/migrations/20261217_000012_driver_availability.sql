-- An online location belongs to one authenticated device session.
ALTER TABLE driver_locations_current
  ADD COLUMN session_id uuid REFERENCES device_sessions(id) ON DELETE CASCADE;

-- Login, logout and password reset can all reuse the same device row.
-- A new bearer must explicitly opt in before sharing location again.
CREATE FUNCTION clear_driver_presence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM driver_locations_current WHERE driver_id = OLD.user_id AND session_id = OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER clear_driver_presence_on_session_change
AFTER UPDATE OF refresh_hash, revoked_at ON device_sessions
FOR EACH ROW WHEN (OLD.refresh_hash IS DISTINCT FROM NEW.refresh_hash OR NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION clear_driver_presence();
