-- Synthetic local pilot data. Never apply to a shared or production database.
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'nijomart_staging' THEN RAISE EXCEPTION 'Local staging only'; END IF;
END $$;
INSERT INTO zones(name,polygon,is_town_core,max_distance_window_m,max_distance_on_demand_m)
SELECT 'LOCAL TEST ONLY','{"type":"Polygon","coordinates":[[[94.31,27.43],[94.32,27.43],[94.32,27.44],[94.31,27.44],[94.31,27.43]]]}',false,7000,8000
WHERE NOT EXISTS(SELECT 1 FROM zones WHERE name='LOCAL TEST ONLY');
INSERT INTO users(phone) VALUES('+919000000109') ON CONFLICT DO NOTHING;
INSERT INTO shops(seller_user_id,name,address_text,lat,lng,is_open,onboarding_status)
SELECT id,'Local test shop','Fixture',27.43508,94.31567,true,'approved'
FROM users WHERE phone='+919000000109' AND NOT EXISTS(SELECT 1 FROM shops WHERE name='Local test shop');
WITH added AS (
  INSERT INTO products(shop_id,category_id,name,price_paise)
  SELECT s.id,c.id,'Local test item',30000 FROM shops s,categories c
  WHERE s.name='Local test shop' AND c.slug='pharmacy'
    AND NOT EXISTS(SELECT 1 FROM products WHERE shop_id=s.id AND name='Local test item')
  RETURNING id
) SELECT id FROM added;
UPDATE inventory SET quantity_available=10 WHERE quantity_available=0 AND product_id IN
  (SELECT p.id FROM products p JOIN shops s ON p.shop_id=s.id WHERE s.name='Local test shop' AND p.name='Local test item')
  AND NOT EXISTS (SELECT 1 FROM orders);
COMMIT;
