# NijoMart Alignment Plan (Step 1)

This document maps the Next.js front end (`src/`) and its legacy Avishan Mart routes/services against `docs/NIJOMART_PROJECT_GUIDE.md` and the canonical NijoMart PostgreSQL schema (`supabase/migrations/20261202_000001..3`).

---

## (a) Decisions Table

Verbatim decision statement:

> keep/adapt inventory, inventory_movements, shop_members, seller username + optional password login (via users + argon2), towns (nullable town_id on zones), extra shops columns (shop code, slug, description, logo, cover, landmark, opening/closing time, onboarding status); new shop_fees (registration + setup fee, whole paise, one record per fee, ledger entry when paid) and admin_permissions; roles derived (no roles table); stock tracked for every product, never below zero, reserve at order, release on cancel/expiry, per-product "no stock tracking" switch; drop profiles, user_roles, seller_ledger, delivery_ledger, delivery_zones, delivery_profiles, delivery_assignments, payment_events, platform_settings; points, rewards, offers and notifications/support/subcategories are LATER; brand name is NijoMart for now.

| Area / Item | Decision |
|---|---|
| `inventory`, `inventory_movements` | keep/adapt `inventory`, `inventory_movements` |
| `shop_members` | keep/adapt `shop_members` |
| Seller login (`shop_credentials`) | keep/adapt seller username + optional password login (via `users` + argon2) |
| `towns` | keep/adapt `towns` (nullable `town_id` on `zones`) |
| `shops` extra columns | keep/adapt extra `shops` columns (shop code, slug, description, logo, cover, landmark, opening/closing time, onboarding status) |
| `shop_fees` | new `shop_fees` (registration + setup fee, whole paise, one record per fee, ledger entry when paid) |
| `admin_permissions` | new `admin_permissions` |
| Roles | roles derived (no roles table) |
| Stock tracking | stock tracked for every product, never below zero, reserve at order, release on cancel/expiry, per-product "no stock tracking" switch |
| Dropped tables | drop `profiles`, `user_roles`, `seller_ledger`, `delivery_ledger`, `delivery_zones`, `delivery_profiles`, `delivery_assignments`, `payment_events`, `platform_settings` |
| Deferred scope | points, rewards, offers and notifications/support/subcategories are LATER |
| Brand name | brand name is NijoMart for now |

---

## (b) Database Tables Used by `src/server` and `src/app/api`

Every `.from("...")` table reference found in `src/server/` and `src/app/api/`:

| Legacy Table | Call Sites | Status | NijoMart Target / Replacement |
|---|---|---|---|
| `addresses` | `src/server/services/checkout.ts:165` | **KEEP-ADAPT** | Already in NijoMart V1 `addresses`; adapt columns (`label`, `address_text`, `landmark`, `lat`, `lng`, `zone_id`). |
| `admin_permissions` | `src/server/auth/session.ts:87` | **KEEP-ADAPT** | New `admin_permissions` table per decisions (keyed to `users(id)`). |
| `audit_logs` | `src/server/services/onboarding.ts:333,414,537,587`, `src/server/services/seller-catalog.ts:369,414`, `src/server/services/seller-orders.ts:231` | **KEEP-ADAPT** | Already in NijoMart V1 `audit_logs` (`actor_id`, `action`, `entity_type`, `entity_id`, `before_data`, `after_data`). |
| `categories` | `src/server/services/seller-catalog.ts:320` | **KEEP-ADAPT** | Already in NijoMart V1/V2 `categories` (`commission_bp`, `is_hot_food`, `commission_zero_at_mrp`). |
| `customers` | `src/server/services/checkout.ts:159` | **UNDECIDED** | Not covered in decisions list. NijoMart V1 models customers via `users` and `reward_counters`; needs decision to drop `customers` in favor of `users`. |
| `delivery_assignments` | `src/server/services/checkout.ts:448`, `src/server/services/seller-orders.ts:221` | **DROP** | Replaced by NijoMart V1 `trips`, `trip_offers`, `trip_stops`, and `deliveries`. |
| `delivery_ledger` | `src/server/services/checkout.ts:455,462` | **DROP** | Replaced by NijoMart V1 `ledger_accounts`, `ledger_transactions`, `ledger_entries`, `driver_earnings`, and `payouts`. |
| `delivery_profiles` | `src/server/services/onboarding.ts:441,520,577` | **DROP** | Replaced by NijoMart V1 `driver_profiles` and `driver_documents`. |
| `inventory` | `src/server/services/seller-catalog.ts:352,498,507` | **KEEP-ADAPT** | Adapt `inventory` to NijoMart (`products` FK, non-negative check, reserve on order, release on cancel/expiry). |
| `inventory_movements` | `src/server/services/seller-catalog.ts:359,512` | **KEEP-ADAPT** | Adapt `inventory_movements` to NijoMart (`actor_id` -> `users(id)`). |
| `order_items` | `src/server/services/checkout.ts:231,387` | **KEEP-ADAPT** | Already in NijoMart V1 `order_items` (`unit_price_paise`, `mrp_paise`, `line_total_paise`, `commission_bp`, `commission_paise`, `is_hot_food`). |
| `orders` | `src/app/api/orders/route.ts:43`, `src/server/services/checkout.ts:188` | **KEEP-ADAPT** | Already in NijoMart V1 `orders` (integer paise snapshot, `mode`, `quote_id`, `rule_version`, `gst_paise`). |
| `payment_events` | `src/server/services/checkout.ts:361` | **DROP** | Replaced by NijoMart V1 `webhook_events`. |
| `payments` | `src/server/services/checkout.ts:250,322,353` | **KEEP-ADAPT** | Already in NijoMart V1 `payments` (`amount_paise`, `purpose`, `gateway`, `status`). |
| `products` | `src/app/api/seller/dashboard/route.ts:36`, `src/server/services/checkout.ts:77,393,400`, `src/server/services/seller-catalog.ts:199,328,407,490` | **KEEP-ADAPT** | Already in NijoMart V1 `products` (`price_paise`, `mrp_paise`, `is_hot_food`, `is_perishable`); adapt catalog metadata and per-product "no stock tracking" switch. |
| `profiles` | `src/app/api/auth/phone/route.ts:50,66,72`, `src/server/auth/session.ts:70`, `src/server/services/onboarding.ts:261,268,492,499,624` | **DROP** | Replaced by NijoMart V1 `users`. |
| `seller_ledger` | `src/app/api/seller/dashboard/route.ts:40`, `src/server/services/checkout.ts:429,436` | **DROP** | Replaced by NijoMart V1 `ledger_accounts`, `ledger_transactions`, `ledger_entries`, `payouts`, and `payout_lines`. |
| `shop_credentials` | `src/server/auth/shop-credentials.ts:121,160,167,220,234` | **DROP** | Replaced by `users` (username + optional argon2 password login) and `shop_members` per decisions. |
| `shop_members` | `src/server/auth/session.ts:80`, `src/server/services/onboarding.ts:325,634` | **KEEP-ADAPT** | Adapt `shop_members` referencing `shops(id)` and `users(id)`. |
| `shop_orders` | `src/app/api/seller/dashboard/route.ts:32`, `src/server/services/checkout.ts:208,332,377,420`, `src/server/services/seller-orders.ts:86,184,211` | **KEEP-ADAPT** | Already in NijoMart V1 `shop_orders` (`items_total_paise`, `commission_paise`, `seller_payable_paise`). |
| `shops` | `src/server/auth/shop-credentials.ts:175,261`, `src/server/services/checkout.ts:134`, `src/server/services/onboarding.ts:147,253,295,399` | **KEEP-ADAPT** | Already in NijoMart V1 `shops`; add extra columns (shop code, slug, description, logo, cover, landmark, opening/closing time, onboarding status). Fees move to `shop_fees`. |
| `towns` | `src/server/services/onboarding.ts:247` | **KEEP-ADAPT** | Adapt `towns` table and add nullable `town_id` FK on NijoMart V1 `zones`. |
| `user_roles` | `src/app/api/auth/phone/route.ts:82,94,101`, `src/server/auth/session.ts:75`, `src/server/services/onboarding.ts:279,509` | **DROP** | Roles are derived in `backend/` (`users.is_admin`, `shops`/`shop_members`, `driver_profiles`); no `user_roles` table. |

*(Note: `Buffer.from(...)` in `src/server/integrations/payments.ts:58` is a Node.js `Buffer` helper, not a database query. Dropped tables `delivery_zones` and `platform_settings` exist in legacy migrations `supabase/legacy-avishan/` and are replaced by `zones` and `pricing_rules`/`settings` in NijoMart V1, though `src/server` and `src/app/api` do not query them directly.)*

---

## (c) `src/app/api` Routes and Replacement Backend Endpoints

Existing `backend/` endpoints today (`backend/src/routes/`):
- `GET /health`
- `POST /auth/otp/request`, `POST /auth/otp/verify`, `GET /auth/me`
- `POST /driver/register`, `POST /driver/email/verify`, `POST /driver/login`, `POST /driver/pin/set`, `POST /driver/login/pin`, `POST /driver/password/forgot`, `POST /driver/password/reset`
- `POST /quotes`

| Next.js API Route | Methods | Replacement in `backend/` |
|---|---|---|
| `src/app/api/auth/phone/route.ts` | `GET`, `POST`, `DELETE` | Existing: `POST /auth/otp/request`, `POST /auth/otp/verify`, `GET /auth/me`. **To build:** `POST /auth/logout` (session revocation). |
| `src/app/api/seller/auth/route.ts` | `GET`, `POST` | **To build:** `GET /seller/me`, `POST /seller/login`, `POST /seller/logout` (username + optional argon2 password via `users` + `shop_members`). |
| `src/app/api/seller/dashboard/route.ts` | `GET` | **To build:** `GET /seller/dashboard`. |
| `src/app/api/seller/products/route.ts` | `GET`, `POST`, `PATCH` | **To build:** `GET /seller/products`, `POST /seller/products`, `PATCH /seller/products/:id`. |
| `src/app/api/seller/inventory/route.ts` | `GET`, `POST` | **To build:** `GET /seller/inventory`, `POST /seller/inventory/adjust`. |
| `src/app/api/seller/orders/route.ts` | `GET`, `POST` | **To build:** `GET /seller/orders`, `POST /seller/orders/:id/transition`. |
| `src/app/api/catalog/discovery/route.ts` | `GET` | **To build:** `GET /catalog/discovery` (or `GET /catalog/products` and `GET /catalog/shops`). |
| `src/app/api/orders/route.ts` | `GET`, `POST` | Existing: `POST /quotes` (checkout fee quote). **To build:** `POST /orders`, `GET /orders`, `GET /orders/:id`. |
| `src/app/api/payments/verify/route.ts` | `POST` | **To build:** `GET /payments/:id/status` (polling fallback; payment confirmation must happen via verified gateway webhook per guide §2.3). |
| `src/app/api/webhooks/razorpay/route.ts` | `POST` | **To build:** `POST /webhooks/cashfree` (primary gateway adapter; optional Razorpay webhook adapter behind gateway interface). |
| `src/app/api/orders/timeout-check/route.ts` | `GET` | **To build:** `backend/` `jobs` table worker (handles unpaid order expiry and ready-by/SLA cutoffs). |
| `src/app/api/admin/onboarding/shops/route.ts` | `GET`, `POST`, `PATCH` | **To build:** `GET /admin/shops`, `POST /admin/shops`, `PATCH /admin/shops/:id/approve`, `POST /admin/shops/:id/reset-password`. |
| `src/app/api/admin/onboarding/drivers/route.ts` | `GET`, `POST`, `PATCH` | Existing: `POST /driver/register` (driver self-registration). **To build:** `GET /admin/drivers`, `POST /admin/drivers`, `PATCH /admin/drivers/:id/verify`. |

---

## (d) Code Contradictions with `docs/NIJOMART_PROJECT_GUIDE.md`

### 1. Flat / Hardcoded Fees and Wrong Commission Rates
- `src/server/services/checkout.ts:146-147`: hardcodes `deliveryFee = subtotalAmount >= 499 ? 20 : 35` and `platformFee = 5`, instead of computing distance/mode/zone fees from `pricing_rules` and `platformFee = min(4000, max(900, floor(basket / 100)))` (Guide §§2.1, 3, 4).
- `src/server/services/checkout.ts:150`: computes commission from `shopRow.commission_pct` (shop-level) instead of per-item category commission (`categories.commission_bp` and MRP-exempt rule) snapshotted on `order_items` (Guide §2.2).
- `src/lib/store.tsx:309, 318`: hardcodes mock `deliveryFee` (`20` or `0`) and `commissionPct = 2.0`.
- `src/lib/mock-data.ts:233-238` and `src/app/admin/delivery-pricing/page.tsx:10-95`: use a static 4-slab rupee table (`20 / 35 / 50 / 75`) instead of the town/out-of-town step formulas in Guide §3.
- `src/lib/validators/onboarding.ts:8`: hardcodes `commissionPct: 0` across all 10 `LAUNCH_CATEGORIES`.

### 2. Decimal Money (Rupees/Floats) Instead of Integer Paise
- `src/server/services/checkout.ts:47-49, 114-115, 148-156, 255`: uses `roundMoney(n)` (`Math.round(n * 100) / 100`) in decimal rupees across `orders`, `shop_orders`, `order_items`, `payments`, `seller_ledger`, and `delivery_ledger`; only converts to paise inside `createGatewayOrderAdapter` (`src/server/integrations/payments.ts:45`).
- `src/server/services/onboarding.ts:67, 90, 309, 369` and `src/lib/validators/onboarding.ts:49`: store and validate `setup_fee_amount` as decimal/rupee amounts instead of whole paise.
- `src/server/services/seller-catalog.ts:339-340` and `src/lib/store.tsx:149-157, 324-330`: store and calculate prices, commissions, and payables in decimal rupees (`8.5`, `416.5`).

### 3. One Shop per Order
- `src/server/services/checkout.ts:128-130`: `if (shopIds.size !== 1) throw new Error("Checkout supports items from one active shop at a time.");` rejects multi-shop checkout (Guide §2.1, §2.3 require multi-shop checkout with one sub-order per shop, restricting only hot food to one shop).
- `src/server/services/checkout.ts:28-30, 184, 207-225`: returns a single `shopOrderId`/`shopId` and inserts only one `-S1` row in `shop_orders`.
- `src/app/api/catalog/discovery/route.ts:49-70`: partitions discovery output around a single `activeShopId`.

### 4. No GST
- `src/server/services/checkout.ts:146-156, 188-199, 280-288`: sets `totalPayable = roundMoney(subtotalAmount + deliveryFee + platformFee)` with no 18% GST on `platformFee + deliveryFee` and no `GST_PAYABLE` accounting (Guide §§2.1, 3, 5).
- `src/app/api/orders/route.ts:45` and `src/app/checkout/page.tsx:256-269`: omit GST (and `checkout/page.tsx:256-269` also omits platform fee in the displayed summary).
- `src/lib/store.tsx:310, 354-357`: mock `cartTotal` and `createOrder` omit both `platform_fee` and `gst`.

### 5. Driver Payout Formula
- `src/server/services/checkout.ts:153`: computes `driverPayoutAmount = roundMoney(Math.max(deliveryFee - 5, 20))` (gives ₹20 out of ₹20 = 100% when `deliveryFee` is 20, and ₹30 out of ₹35 = 85.7% when `deliveryFee` is 35), contradicting `driverEarning = 0.80 * fullDeliveryFee` (Guide §§2.1, 3).
- `src/lib/store.tsx:319, 361-362`: hardcodes `driverPayout = 15` on every mock sub-order, yielding `platform_delivery_margin: -15` on secondary sub-orders where `orderDeliveryFee` is `0`.
- `src/lib/mock-data.ts:234-237`: `MOCK_DELIVERY_PRICING` sets `driver_payout` to `15 / 27 / 40 / 60` (`75%–80%`) rather than 80% uniformly.

### 6. Direct Database Access from the Web App
- `src/lib/supabase/admin.ts:8-22` (`createAdminSupabaseClient` using `SUPABASE_SERVICE_ROLE_KEY`) and `src/lib/supabase/server.ts:4-29` (`createServerSupabaseClient`) connect Next.js directly to Supabase PostgreSQL instead of calling `backend/` APIs (Guide §4 & Data Model §7: only `backend/` talks to the database).
- Direct `.from(...)` database reads/writes occur inside Next.js across `src/server/auth/session.ts:70-87`, `src/server/auth/shop-credentials.ts:121-261`, `src/server/services/checkout.ts:77-462`, `src/server/services/onboarding.ts:147-634`, `src/server/services/seller-catalog.ts:199-512`, `src/server/services/seller-orders.ts:86-231`, `src/app/api/auth/phone/route.ts:50-101`, `src/app/api/orders/route.ts:43`, and `src/app/api/seller/dashboard/route.ts:32-40`.
- `src/app/api/payments/verify/route.ts:24-30` and `src/server/services/checkout.ts:307-319` allow confirming payment directly from a client API call when Razorpay env keys are absent, and `src/app/api/orders/timeout-check/route.ts:4-18` is a stub instead of a `backend/` worker.

### 7. Brand Name `AVISHAN MART` vs `NijoMart`
- UI, metadata, API error strings, session cookies, and mock identifiers still use `AVISHAN MART` / `avishan`:
  - `public/manifest.json:2-3`
  - `src/app/layout.tsx:18, 20, 25`
  - `src/app/page.tsx:71, 279`
  - `src/app/login/page.tsx:57`
  - `src/app/checkout/page.tsx:228`
  - `src/app/admin/layout.tsx:53`
  - `src/app/admin/onboarding/page.tsx:245, 302`
  - `src/app/seller/layout.tsx:88`
  - `src/app/seller/login/page.tsx:115`
  - `src/app/seller/onboarding/page.tsx:18`
  - `src/app/seller/select-shop/page.tsx:65`
  - `src/components/navigation/Header.tsx:56`
  - `src/components/navigation/Footer.tsx:38, 139`
  - `src/components/navigation/RoleSwitcherBar.tsx:26`
  - `src/app/api/auth/phone/route.ts:58`
  - `src/app/api/seller/auth/route.ts:103`
  - `src/server/services/checkout.ts:183` (`"AVM"` order number prefix)
  - `src/server/services/onboarding.ts:66, 90` (`"AVM-GMK-..."` agreement reference)
  - `src/server/auth/tokens.ts:4-6, 29` (`avishan_website_session`, `avishan_seller_session`, `avishan-mart-local-dev-signing-secret`)
  - `src/server/services/seller-catalog.ts:162-172` and `src/server/services/seller-orders.ts:64-69` (`__avishanMock*` globals)
