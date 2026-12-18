BEGIN;
UPDATE settings SET value='120'::jsonb WHERE key IN (
  'dispatch.on_demand.nearest_seconds','dispatch.on_demand.all_seconds',
  'dispatch.default.nearest_seconds','dispatch.default.all_seconds'
);
COMMIT;
