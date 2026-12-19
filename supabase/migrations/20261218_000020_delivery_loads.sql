-- Existing products stay listed. Checkout resolves weight before accepting payment.
ALTER TABLE categories
  ADD COLUMN delivery_class text NOT NULL DEFAULT 'weight_based'
    CHECK (delivery_class IN ('standard','weight_based','special')),
  ADD COLUMN default_weight_g integer,
  ADD CONSTRAINT category_weight_rule CHECK (
    (delivery_class='standard' AND default_weight_g IS NOT NULL AND default_weight_g>0)
    OR (delivery_class<>'standard' AND default_weight_g IS NULL));
UPDATE categories SET delivery_class='standard', default_weight_g=CASE slug
  WHEN 'fashion' THEN 300 WHEN 'books' THEN 500 WHEN 'beauty' THEN 250
  WHEN 'pharmacy' THEN 100 WHEN 'hot-food' THEN 500
  WHEN 'footwear' THEN 800 WHEN 'stationery' THEN 100 WHEN 'mobile-accessories' THEN 150 END
WHERE slug IN ('fashion','books','beauty','pharmacy','hot-food','footwear','stationery','mobile-accessories');
UPDATE categories SET delivery_class='special' WHERE slug IN ('large-appliances','furniture','long-loads');
ALTER TABLE products ADD COLUMN packed_weight_g integer CHECK (packed_weight_g>0),
  ADD COLUMN handling text CHECK (handling IN ('oversized','fragile','long_load','goods_vehicle'));
ALTER TABLE vehicle_config ADD COLUMN max_load_g integer CHECK (max_load_g>0);
UPDATE vehicle_config SET max_load_g=CASE vehicle_type::text
 WHEN 'cycle' THEN 8000 WHEN 'bike' THEN 15000 WHEN 'scooty' THEN 15000 WHEN 'tum_tum' THEN 60000 END;
ALTER TABLE delivery_quotes ADD COLUMN load_snapshot jsonb;
ALTER TABLE orders ADD COLUMN load_snapshot jsonb;
