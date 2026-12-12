-- ============================================================================
-- AVISHAN MART — PHASE 2: BUSINESS CATEGORIES, SHOP TYPES & PRODUCT ATTRIBUTES
-- Separates:
--   1. Business Categories (10 approved main categories)
--   2. Shop Types (store format)
--   3. Product Categories & Subcategories (with structured attributes)
--   4. Pre-packed Grocery Rules (no weighing-machine items, no raw meat/fish)
-- ============================================================================

-- 1. Shop Types Table
CREATE TABLE IF NOT EXISTS public.shop_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code VARCHAR(40) UNIQUE NOT NULL,
  name VARCHAR(120) NOT NULL,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.shop_types ENABLE ROW LEVEL SECURITY;
CREATE POLICY shop_types_public_read ON public.shop_types
  FOR SELECT USING (is_active = TRUE OR public.is_admin());

-- 2. Extend Shops with Business Category, Shop Type & Secondary Tags
ALTER TABLE public.shops
  ADD COLUMN IF NOT EXISTS primary_business_category_id UUID REFERENCES public.categories(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS shop_type_id UUID REFERENCES public.shop_types(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS secondary_business_tags JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 3. Extend Products with Pre-packed Rules & Structured Category Attributes
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS package_size VARCHAR(60),
  ADD COLUMN IF NOT EXISTS is_prepacked BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS product_attributes JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 4. Seed Approved Shop Types
INSERT INTO public.shop_types (code, name, description, is_active)
VALUES
  ('general_store', 'General Store / Kirana', 'Multi-category neighbourhood store selling packaged groceries, stationery and daily essentials', TRUE),
  ('supermarket', 'Mini-Mart / Supermarket', 'Self-service packaged grocery and household retail store', TRUE),
  ('restaurant_kitchen', 'Restaurant / Cloud Kitchen', 'Prepared food, cooked meals and hot food establishment', TRUE),
  ('pharmacy_chemist', 'Pharmacy / Chemist', 'Licensed retail pharmacy and healthcare store', TRUE),
  ('fashion_boutique', 'Fashion, Footwear & Handloom Store', 'Apparel, traditional weaves, footwear and accessories shop', TRUE),
  ('beauty_store', 'Beauty & Personal Care Store', 'Cosmetics, skincare and personal grooming store', TRUE),
  ('electronics_mobile', 'Mobile & Electronics Store', 'Mobile phones, accessories, gadgets and appliances', TRUE),
  ('home_furniture', 'Home, Kitchen & Furniture Store', 'Kitchenware, home decor and furniture showroom', TRUE),
  ('hardware_electrical', 'Hardware & Electrical Store', 'Tools, paints, plumbing, electrical and building supplies', TRUE),
  ('books_stationery', 'Bookstore & Stationery Shop', 'Books, school supplies and office stationery', TRUE),
  ('gifts_handicrafts', 'Gifts, Toys & Handicrafts Shop', 'Gift items, toys, flowers and local handicrafts', TRUE)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    is_active = TRUE;

-- 5. Seed the 10 Approved Main Business Categories
INSERT INTO public.categories (name, slug, description, display_order, commission_percentage, is_active)
VALUES
  ('Grocery & Daily Essentials', 'grocery-daily-essentials', 'Pre-packed rice, flour, pulses, oil, spices, snacks and sealed household products', 1, 0.00, TRUE),
  ('Food & Restaurants', 'food-restaurants', 'Prepared food, cooked meals, local thalis, snacks and hot food from restaurants', 2, 4.00, TRUE),
  ('Pharmacy & Healthcare', 'pharmacy-healthcare', 'Healthcare essentials, wellness products and chemist supplies', 3, 4.00, TRUE),
  ('Fashion, Footwear & Accessories', 'fashion-footwear-accessories', 'Clothing, traditional handloom, footwear and fashion accessories', 4, 5.00, TRUE),
  ('Beauty & Personal Care', 'beauty-personal-care', 'Skincare, haircare, cosmetics and personal hygiene products', 5, 5.00, TRUE),
  ('Mobile, Electronics & Appliances', 'mobile-electronics-appliances', 'Mobile accessories, electronics, gadgets and home appliances', 6, 3.00, TRUE),
  ('Home, Kitchen & Furniture', 'home-kitchen-furniture', 'Cookware, kitchen tools, home furnishings and furniture', 7, 5.00, TRUE),
  ('Hardware, Electrical & Building Materials', 'hardware-electrical-building', 'Electrical fittings, hardware tools, paints and building supplies', 8, 3.00, TRUE),
  ('Books, Stationery & Office Supplies', 'books-stationery-office', 'Textbooks, notebooks, stationery and office supplies', 9, 2.00, TRUE),
  ('Gifts, Toys, Flowers & Handicrafts', 'gifts-toys-flowers-handicrafts', 'Gift hampers, toys, fresh flowers and local bamboo/tribal handicrafts', 10, 5.00, TRUE)
ON CONFLICT (slug) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    display_order = EXCLUDED.display_order,
    is_active = TRUE;
