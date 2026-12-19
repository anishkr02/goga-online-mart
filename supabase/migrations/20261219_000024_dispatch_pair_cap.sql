-- A preview may simulate a pair. Live offers continue to use single orders.
INSERT INTO settings(key,value,description) VALUES
  ('dispatch.preview_max_orders','2','Scheduled preview limit. Set to 1 to reject all pairs.');
