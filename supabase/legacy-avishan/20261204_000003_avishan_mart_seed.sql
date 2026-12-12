-- ============================================================================
-- AVISHAN MART — INITIAL LAUNCH SEED (MILESTONE 3)
-- Locked Launch Rules:
--   - Brand: AVISHAN MART (Launch Town: Gogamukh, Dhemaji, Assam - 787056)
--   - 6 Launch Categories (Grocery excl. Fruits/Veg, Food, Pharmacy OTC, Fashion, Gifts, Books)
--   - Platform Fee: INR 9 per order | Minimum Order Value: INR 0
--   - Payments: Online Only (No COD)
--   - Seller Payouts: Wednesday & Saturday | Seller SLA: 3 minutes (no ringtone)
--   - Driver Share: 80% / Platform: 20% | Waiting Fee: INR 0
--   - Free Delivery: 7 delivered orders per mode | Gogo Points: Active
-- ============================================================================

-- 1. Launch Town: Gogamukh
INSERT INTO public.towns (code, name, district, state, default_pincode, is_active)
VALUES ('GMK', 'Gogamukh', 'Dhemaji', 'Assam', '787056', TRUE)
ON CONFLICT (code) DO UPDATE
SET name = EXCLUDED.name,
    district = EXCLUDED.district,
    state = EXCLUDED.state,
    default_pincode = EXCLUDED.default_pincode,
    is_active = TRUE;

-- 2. Launch 6 Categories with Confirmed Commission Rates
INSERT INTO public.categories (name, slug, description, display_order, commission_percentage, is_active)
VALUES
  ('Grocery & Daily Needs', 'grocery-daily-needs', 'Staples, grains, cooking oil, packaged groceries (excluding fresh fruits & vegetables at launch)', 1, 0.00, TRUE),
  ('Food & Restaurants', 'food-restaurants', 'Prepared meals, local Assamese thalis, snacks and beverages', 2, 4.00, TRUE),
  ('Pharmacy & Healthcare', 'pharmacy-healthcare', 'Over-the-counter (OTC) medicines and wellness essentials only', 3, 4.00, TRUE),
  ('Fashion & Accessories', 'fashion-accessories', 'Apparel, traditional handloom, footwear and accessories', 4, 5.00, TRUE),
  ('Gifts & Toys', 'gifts-toys', 'Gift hampers, stationery gifts, toys and seasonal items', 5, 5.00, TRUE),
  ('Books & Education', 'books-education', 'Textbooks, notebooks, stationery and learning supplies', 6, 2.00, TRUE)
ON CONFLICT (slug) DO UPDATE
SET name = EXCLUDED.name,
    description = EXCLUDED.description,
    display_order = EXCLUDED.display_order,
    commission_percentage = EXCLUDED.commission_percentage,
    is_active = TRUE;

-- 3. Confirmed Platform Settings
INSERT INTO public.platform_settings (key, value, description)
VALUES
  ('brand_name', '"AVISHAN MART"'::jsonb, 'Official platform brand name'),
  ('platform_fee_inr', '9'::jsonb, 'Flat customer platform fee per order in INR'),
  ('minimum_order_value_inr', '0'::jsonb, 'Minimum order value (0 = no minimum order)'),
  ('cod_enabled', 'false'::jsonb, 'Cash on Delivery disabled at launch (online payments only)'),
  ('seller_payout_schedule', '"wed_sat"'::jsonb, 'Twice-weekly seller settlement schedule (Wednesday & Saturday)'),
  ('seller_response_timeout_seconds', '180'::jsonb, '3-minute seller order acceptance target (in-app badge/notification, no forced ringtone)'),
  ('driver_share_percentage', '80'::jsonb, 'Driver share of delivery fee (80%)'),
  ('platform_delivery_share_percentage', '20'::jsonb, 'Platform share of delivery fee (20%)'),
  ('driver_waiting_fee_inr', '0'::jsonb, 'Waiting fee at shop (INR 0)'),
  ('free_delivery_threshold_orders', '7'::jsonb, 'Delivered orders required per mode to unlock 1 free delivery'),
  ('auth_mode', '"otp_and_password_with_captcha"'::jsonb, 'Login uses OTP + Password with CAPTCHA verification'),
  ('delivery_otp_channel', '"in_app"'::jsonb, 'Delivery completion OTP displayed in-app (no WhatsApp OTP)')
ON CONFLICT (key) DO UPDATE
SET value = EXCLUDED.value,
    description = EXCLUDED.description,
    updated_at = NOW();
