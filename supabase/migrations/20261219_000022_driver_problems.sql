-- Stage 5P: drivers report problems on a live trip. A report never releases the driver or
-- changes the order; operations reviews it and uses the existing release or recovery tools.
CREATE TABLE driver_problem_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id         uuid NOT NULL REFERENCES trips(id),
  driver_id       uuid NOT NULL REFERENCES users(id),
  category        text NOT NULL CHECK (category IN (
    'vehicle_breakdown','accident_medical','wrong_shop_location','shop_closed',
    'shop_refusing_handover','excessive_prep_delay','customer_unreachable',
    'incorrect_address','unsafe_conditions','other')),
  note            text CHECK (note IS NULL OR char_length(note) BETWEEN 5 AND 500),
  urgent          boolean NOT NULL,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_by     uuid REFERENCES users(id),
  resolved_at     timestamptz,
  resolution_note text CHECK (resolution_note IS NULL OR char_length(resolution_note) BETWEEN 5 AND 500),
  CHECK (category <> 'other' OR note IS NOT NULL),
  CHECK ((status = 'open') = (resolved_at IS NULL))
);
-- One open report per trip and category prevents duplicate alerts.
CREATE UNIQUE INDEX driver_problem_open_once ON driver_problem_reports (trip_id, category) WHERE status = 'open';
CREATE INDEX driver_problem_queue ON driver_problem_reports (status, urgent DESC, created_at);
ALTER TABLE driver_problem_reports ENABLE ROW LEVEL SECURITY;
