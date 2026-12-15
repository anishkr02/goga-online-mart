-- NijoMart migration 9: product details a seller can fill in (columns only, no new tables).
BEGIN;

ALTER TABLE products
  ADD COLUMN description text CHECK (description IS NULL OR char_length(description) <= 1000),
  ADD COLUMN image_url   text CHECK (image_url IS NULL OR (image_url ~ '^https://' AND char_length(image_url) <= 500)),
  ADD COLUMN sku         text CHECK (sku IS NULL OR char_length(sku) BETWEEN 1 AND 40),
  ADD COLUMN unit_label  text CHECK (unit_label IS NULL OR char_length(unit_label) BETWEEN 1 AND 30);

-- The seller's own code is unique inside one shop, ignoring capital letters.
CREATE UNIQUE INDEX products_shop_sku_key ON products (shop_id, lower(sku)) WHERE sku IS NOT NULL;

COMMIT;
