-- =====================================================================
-- NijoMart V1 core schema (delivery, margin, payments)
-- Branch: anish.  Target: PostgreSQL 15+ (Supabase or local).
-- Money = integer paise (bigint). Distances = whole metres (integer).
-- Access: ONLY our backend connects (service role / direct connection).
-- Every table has Row Level Security ON and NO policies, so the public
-- API keys can read nothing. Fees, rates and timers live in
-- pricing_rules and settings, never in code.
-- Apply to a FRESH database. On the branch, move the old
-- supabase/migrations/20261121_000001_initial_schema.sql to supabase/legacy/.
-- =====================================================================
BEGIN;

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;

-- ---------------------------------------------------------------------
-- 1. Enums
-- ---------------------------------------------------------------------
CREATE TYPE vehicle_type      AS ENUM ('tum_tum','bike','scooty','cycle');
CREATE TYPE delivery_mode     AS ENUM ('window','on_demand');
CREATE TYPE order_status      AS ENUM ('pending_payment','placed','completed','cancelled');
CREATE TYPE payment_status    AS ENUM ('unpaid','paid','partially_refunded','refunded','failed');
CREATE TYPE shop_order_status AS ENUM ('awaiting_shop','accepted','preparing','ready_for_pickup','picked_up','delivered','rejected','cancelled');
CREATE TYPE delivery_status   AS ENUM ('pending_dispatch','offered','assigned','picked_up','on_the_way','delivered','failed','cancelled');
CREATE TYPE trip_status       AS ENUM ('proposed','offered','assigned','in_progress','completed','cancelled');
CREATE TYPE offer_status      AS ENUM ('offered','seen','accepted','rejected','expired','lost_race','withdrawn');
CREATE TYPE attempt_status    AS ENUM ('in_progress','delivered','failed_customer_unavailable','failed_other','cancelled');
CREATE TYPE driver_status     AS ENUM ('pending','approved','suspended','removed');
CREATE TYPE reward_status     AS ENUM ('locked','available','reserved','used','expired');
CREATE TYPE refund_status     AS ENUM ('requested','approved','processing','completed','rejected','failed');
CREATE TYPE refund_reason     AS ENUM ('customer_cancel','shop_rejected','item_unavailable','missing_item','damaged','failed_delivery','other');
CREATE TYPE cost_bearer       AS ENUM ('seller','driver','platform');
CREATE TYPE payout_kind       AS ENUM ('seller','driver');
CREATE TYPE payout_status     AS ENUM ('draft','ready','paid','failed','cancelled');
CREATE TYPE account_type      AS ENUM ('asset','liability','income','expense');
CREATE TYPE penalty_status    AS ENUM ('proposed','explained','confirmed','waived');
CREATE TYPE job_status        AS ENUM ('queued','running','done','failed');

-- ---------------------------------------------------------------------
-- 2. People, login, addresses, zones
-- ---------------------------------------------------------------------
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone             text NOT NULL UNIQUE CHECK (phone ~ '^\+?[0-9]{10,15}$'),
  email             text,
  full_name         text,
  is_admin          boolean NOT NULL DEFAULT false,
  is_active         boolean NOT NULL DEFAULT true,
  phone_verified_at timestamptz,
  consented_at      timestamptz,
  consent_version   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  deleted_at        timestamptz
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email)) WHERE email IS NOT NULL;

-- One row per SMS OTP sent. Only a hash of the code is stored.
CREATE TABLE otp_challenges (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone       text NOT NULL,
  purpose     text NOT NULL CHECK (purpose IN ('signup','new_device','driver_register')),
  code_hash   text NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  sent_at     timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX otp_challenges_phone_sent_idx ON otp_challenges (phone, sent_at DESC);

-- A logged-in device (30-90 day session, no OTP on that device).
CREATE TABLE device_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id_hash  text NOT NULL,
  refresh_hash    text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  UNIQUE (user_id, device_id_hash)
);

-- Delivery areas. polygon = GeoJSON Polygon (backend does point-in-polygon).
-- Exactly one zone may be flagged as the town core (in-town price).
CREATE TABLE zones (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                      text NOT NULL UNIQUE,
  polygon                   jsonb NOT NULL,
  is_town_core              boolean NOT NULL DEFAULT false,
  max_distance_window_m     integer NOT NULL CHECK (max_distance_window_m > 0),
  max_distance_on_demand_m  integer NOT NULL CHECK (max_distance_on_demand_m > 0),
  max_distance_food_m       integer CHECK (max_distance_food_m > 0),
  is_active                 boolean NOT NULL DEFAULT true,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX zones_one_town_core ON zones (is_town_core) WHERE is_town_core;

CREATE TABLE addresses (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label       text,
  address_text text NOT NULL,
  landmark    text,
  lat         double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng         double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  zone_id     uuid REFERENCES zones(id),
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX addresses_user_idx ON addresses (user_id);

-- Where payouts go. Secrets are encrypted by the backend (ciphertext only here).
CREATE TABLE payout_accounts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('upi','bank')),
  holder_name        text NOT NULL,
  upi_id_cipher      text,
  bank_account_cipher text,
  ifsc               text,
  last4              text,
  verified_at        timestamptz,
  test_transfer_ref  text,
  is_active          boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'upi' AND upi_id_cipher IS NOT NULL) OR (kind = 'bank' AND bank_account_cipher IS NOT NULL AND ifsc IS NOT NULL))
);

-- ---------------------------------------------------------------------
-- 3. Drivers and vehicles
-- ---------------------------------------------------------------------
-- Admin-editable per-vehicle defaults (speed is used for time estimates).
CREATE TABLE vehicle_config (
  vehicle_type       vehicle_type PRIMARY KEY,
  avg_speed_kmph     numeric(4,1) NOT NULL CHECK (avg_speed_kmph > 0),
  default_bag_units  integer NOT NULL CHECK (default_bag_units > 0),
  max_trip_m         integer CHECK (max_trip_m > 0),
  requires_licence   boolean NOT NULL DEFAULT true,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE driver_profiles (
  user_id              uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  vehicle_type         vehicle_type NOT NULL,
  vehicle_number       text,
  bag_capacity_units   integer NOT NULL CHECK (bag_capacity_units > 0),
  status               driver_status NOT NULL DEFAULT 'pending',
  probation_until      timestamptz,
  lower_priority_until timestamptz,
  rating_avg           numeric(3,2),
  rating_count         integer NOT NULL DEFAULT 0,
  approved_by          uuid REFERENCES users(id),
  approved_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

-- Only the private file path is stored. No ID numbers in plain text.
CREATE TABLE driver_documents (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id     uuid NOT NULL REFERENCES driver_profiles(user_id) ON DELETE CASCADE,
  doc_type      text NOT NULL CHECK (doc_type IN ('photo','id_proof','licence','vehicle_registration','other')),
  storage_path  text NOT NULL,
  verified_by   uuid REFERENCES users(id),
  verified_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX driver_documents_driver_idx ON driver_documents (driver_id);

-- ---------------------------------------------------------------------
-- 4. Shops and a minimal catalogue (friends extend with images, variants)
-- ---------------------------------------------------------------------
CREATE TABLE shops (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_user_id  uuid NOT NULL REFERENCES users(id),
  name            text NOT NULL,
  phone           text,
  address_text    text NOT NULL,
  lat             double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng             double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  zone_id         uuid REFERENCES zones(id),
  is_open         boolean NOT NULL DEFAULT false,
  is_active       boolean NOT NULL DEFAULT true,
  strikes_count   integer NOT NULL DEFAULT 0,
  fssai_number    text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shops_seller_idx ON shops (seller_user_id);

-- Commission is a property of the category, in basis points (500 = 5%).
CREATE TABLE categories (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id      uuid REFERENCES categories(id),
  name           text NOT NULL,
  slug           text NOT NULL UNIQUE,
  commission_bp  integer NOT NULL DEFAULT 0 CHECK (commission_bp BETWEEN 0 AND 10000),
  is_hot_food    boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id       uuid NOT NULL REFERENCES shops(id),
  category_id   uuid NOT NULL REFERENCES categories(id),
  name          text NOT NULL,
  price_paise   bigint NOT NULL CHECK (price_paise > 0),
  mrp_paise     bigint CHECK (mrp_paise > 0),
  is_hot_food   boolean NOT NULL DEFAULT false,
  is_perishable boolean NOT NULL DEFAULT false,
  is_active     boolean NOT NULL DEFAULT true,
  is_available  boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- Customers pay the listed price, so it must never exceed MRP.
  CONSTRAINT products_price_not_above_mrp CHECK (mrp_paise IS NULL OR price_paise <= mrp_paise),
  -- Perishables are not sold in V1.
  CONSTRAINT products_no_active_perishables CHECK (NOT (is_perishable AND is_active))
);
CREATE INDEX products_shop_idx ON products (shop_id) WHERE is_active;

-- ---------------------------------------------------------------------
-- 5. Rules and settings (versioned, nothing hardcoded)
-- ---------------------------------------------------------------------
CREATE TABLE pricing_rules (
  version        integer PRIMARY KEY,
  is_active      boolean NOT NULL DEFAULT false,
  effective_from timestamptz NOT NULL DEFAULT now(),
  rules          jsonb NOT NULL,
  note           text,
  created_by     uuid REFERENCES users(id),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pricing_rules_one_active ON pricing_rules (is_active) WHERE is_active;

CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  description text,
  updated_by  uuid REFERENCES users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------------
-- 6. Ledger (double-entry, balanced, never edited)
-- ---------------------------------------------------------------------
CREATE TABLE ledger_accounts (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code      text NOT NULL,
  name      text NOT NULL,
  type      account_type NOT NULL,
  owner_id  uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ledger_accounts_code_owner_uq
  ON ledger_accounts (code, COALESCE(owner_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE ledger_transactions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL,
  ref_type         text,
  ref_id           uuid,
  idempotency_key  text NOT NULL UNIQUE,
  memo             text,
  created_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_transactions_ref_idx ON ledger_transactions (ref_type, ref_id);

CREATE TABLE ledger_entries (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  txn_id        uuid NOT NULL REFERENCES ledger_transactions(id),
  account_id    uuid NOT NULL REFERENCES ledger_accounts(id),
  debit_paise   bigint NOT NULL DEFAULT 0 CHECK (debit_paise >= 0),
  credit_paise  bigint NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
  CHECK ((debit_paise > 0) <> (credit_paise > 0))
);
CREATE INDEX ledger_entries_txn_idx ON ledger_entries (txn_id);
CREATE INDEX ledger_entries_account_idx ON ledger_entries (account_id);

CREATE OR REPLACE FUNCTION ledger_block_changes() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger rows are immutable: post a reversing entry instead';
END $$;

CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_block_changes();
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_changes();
CREATE TRIGGER ledger_txn_no_update BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION ledger_block_changes();
CREATE TRIGGER ledger_txn_no_truncate BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_changes();

-- Checked at COMMIT: every transaction must balance.
CREATE OR REPLACE FUNCTION ledger_check_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE d bigint; c bigint;
BEGIN
  SELECT COALESCE(SUM(debit_paise),0), COALESCE(SUM(credit_paise),0)
    INTO d, c FROM ledger_entries WHERE txn_id = NEW.txn_id;
  IF d <> c THEN
    RAISE EXCEPTION 'ledger transaction % is not balanced (debit %, credit %)', NEW.txn_id, d, c;
  END IF;
  RETURN NULL;
END $$;

CREATE CONSTRAINT TRIGGER ledger_entries_balanced
  AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_check_balanced();

-- ---------------------------------------------------------------------
-- 7. Quotes, rewards, orders
-- ---------------------------------------------------------------------
CREATE TABLE delivery_quotes (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id            uuid NOT NULL REFERENCES users(id),
  mode                   delivery_mode NOT NULL,
  shop_ids               uuid[] NOT NULL,
  farthest_shop_id       uuid REFERENCES shops(id),
  delivery_lat           double precision NOT NULL,
  delivery_lng           double precision NOT NULL,
  zone_id                uuid REFERENCES zones(id),
  distance_m             integer NOT NULL CHECK (distance_m >= 0),
  distance_source        text NOT NULL CHECK (distance_source IN ('maps','fallback_straight_line_x1_3')),
  town_pricing           boolean NOT NULL,
  delivery_fee_paise     bigint NOT NULL CHECK (delivery_fee_paise >= 0),
  extra_pickup_fee_paise bigint NOT NULL DEFAULT 0 CHECK (extra_pickup_fee_paise >= 0),
  platform_fee_paise     bigint NOT NULL CHECK (platform_fee_paise >= 0),
  gst_paise              bigint NOT NULL CHECK (gst_paise >= 0),
  basket_paise           bigint NOT NULL CHECK (basket_paise >= 0),
  rule_version           integer NOT NULL REFERENCES pricing_rules(version),
  cart_hash              text NOT NULL,
  expires_at             timestamptz NOT NULL,
  used_by_order_id       uuid,
  created_at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_quotes_customer_idx ON delivery_quotes (customer_id, created_at DESC);

-- Free-delivery rewards (coins are V2).
CREATE TABLE reward_counters (
  customer_id     uuid NOT NULL REFERENCES users(id),
  mode            delivery_mode NOT NULL,
  delivered_count integer NOT NULL DEFAULT 0 CHECK (delivered_count >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, mode)
);

CREATE TABLE rewards (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid NOT NULL REFERENCES users(id),
  mode              delivery_mode NOT NULL,
  status            reward_status NOT NULL DEFAULT 'available',
  unlocked_at       timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  reserved_order_id uuid,
  used_order_id     uuid,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX rewards_customer_idx ON rewards (customer_id, status);

-- Audit trail of every count/unlock/reserve/use/expire.
CREATE TABLE reward_events (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id  uuid NOT NULL REFERENCES users(id),
  mode         delivery_mode NOT NULL,
  order_id     uuid,
  reward_id    uuid REFERENCES rewards(id),
  event        text NOT NULL CHECK (event IN ('counted','removed','unlocked','reserved','released','used','expired','blocked')),
  note         text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reward_events_customer_idx ON reward_events (customer_id, created_at DESC);

-- One checkout = one order. Every money figure is copied (snapshot) here.
CREATE TABLE orders (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no               bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  customer_id            uuid NOT NULL REFERENCES users(id),
  mode                   delivery_mode NOT NULL,
  status                 order_status NOT NULL DEFAULT 'pending_payment',
  payment_status         payment_status NOT NULL DEFAULT 'unpaid',
  has_hot_food           boolean NOT NULL DEFAULT false,
  delivery_address_text  text NOT NULL,
  delivery_lat           double precision NOT NULL,
  delivery_lng           double precision NOT NULL,
  zone_id                uuid REFERENCES zones(id),
  quote_id               uuid REFERENCES delivery_quotes(id),
  rule_version           integer NOT NULL REFERENCES pricing_rules(version),
  distance_m             integer NOT NULL CHECK (distance_m >= 0),
  town_pricing           boolean NOT NULL,
  items_total_paise      bigint NOT NULL CHECK (items_total_paise >= 0),
  platform_fee_paise     bigint NOT NULL CHECK (platform_fee_paise >= 0),
  delivery_fee_paise     bigint NOT NULL CHECK (delivery_fee_paise >= 0),
  extra_pickup_fee_paise bigint NOT NULL DEFAULT 0 CHECK (extra_pickup_fee_paise >= 0),
  delivery_discount_paise bigint NOT NULL DEFAULT 0 CHECK (delivery_discount_paise >= 0),
  gst_paise              bigint NOT NULL CHECK (gst_paise >= 0),
  total_payable_paise    bigint NOT NULL CHECK (total_payable_paise >= 0),
  reward_id              uuid REFERENCES rewards(id),
  slot_start             timestamptz,
  slot_end               timestamptz,
  grace_until            timestamptz,
  placed_at              timestamptz,
  completed_at           timestamptz,
  cancelled_at           timestamptz,
  cancel_reason          text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_discount_within_fee CHECK (delivery_discount_paise <= delivery_fee_paise),
  CONSTRAINT orders_extra_within_fee CHECK (extra_pickup_fee_paise <= delivery_fee_paise),
  CONSTRAINT orders_total_adds_up CHECK (
    total_payable_paise = items_total_paise + platform_fee_paise + delivery_fee_paise
                          - delivery_discount_paise + gst_paise),
  CONSTRAINT orders_hot_food_on_demand CHECK (NOT has_hot_food OR mode = 'on_demand'),
  CONSTRAINT orders_window_has_slot CHECK (mode = 'on_demand' OR (slot_start IS NOT NULL AND slot_end IS NOT NULL))
);
CREATE INDEX orders_customer_idx ON orders (customer_id, created_at DESC);
CREATE INDEX orders_status_idx ON orders (status, created_at);

ALTER TABLE rewards ADD CONSTRAINT rewards_reserved_order_fk FOREIGN KEY (reserved_order_id) REFERENCES orders(id);
ALTER TABLE rewards ADD CONSTRAINT rewards_used_order_fk FOREIGN KEY (used_order_id) REFERENCES orders(id);
ALTER TABLE delivery_quotes ADD CONSTRAINT quotes_used_order_fk FOREIGN KEY (used_by_order_id) REFERENCES orders(id);

-- One sub-order per shop. Commission is DEDUCTED from the seller here,
-- not added to what the customer pays.
CREATE TABLE shop_orders (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id              uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  shop_id               uuid NOT NULL REFERENCES shops(id),
  status                shop_order_status NOT NULL DEFAULT 'awaiting_shop',
  items_total_paise     bigint NOT NULL CHECK (items_total_paise >= 0),
  commission_paise      bigint NOT NULL CHECK (commission_paise >= 0),
  seller_payable_paise  bigint NOT NULL,
  accepted_at           timestamptz,
  ready_at              timestamptz,
  ready_by              timestamptz,
  picked_up_at          timestamptz,
  rejected_reason       text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, shop_id),
  CONSTRAINT shop_orders_payable_adds_up CHECK (seller_payable_paise = items_total_paise - commission_paise)
);
CREATE INDEX shop_orders_shop_idx ON shop_orders (shop_id, status);

CREATE TABLE order_items (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_order_id        uuid NOT NULL REFERENCES shop_orders(id) ON DELETE CASCADE,
  product_id           uuid NOT NULL REFERENCES products(id),
  name_snapshot        text NOT NULL,
  qty                  integer NOT NULL CHECK (qty > 0),
  unit_price_paise     bigint NOT NULL CHECK (unit_price_paise > 0),
  mrp_paise            bigint,
  line_total_paise     bigint NOT NULL,
  commission_bp        integer NOT NULL CHECK (commission_bp BETWEEN 0 AND 10000),
  commission_paise     bigint NOT NULL CHECK (commission_paise >= 0),
  is_hot_food          boolean NOT NULL DEFAULT false,
  status               text NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','unavailable','refunded')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_items_line_adds_up CHECK (line_total_paise = qty * unit_price_paise)
);
CREATE INDEX order_items_shop_order_idx ON order_items (shop_order_id);

-- ---------------------------------------------------------------------
-- 8. Payments, webhooks, refunds
-- ---------------------------------------------------------------------
CREATE TABLE payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id            uuid NOT NULL REFERENCES orders(id),
  purpose             text NOT NULL DEFAULT 'order' CHECK (purpose IN ('order','reattempt')),
  gateway             text NOT NULL,
  gateway_order_id    text,
  gateway_payment_id  text,
  amount_paise        bigint NOT NULL CHECK (amount_paise > 0),
  status              text NOT NULL DEFAULT 'created' CHECK (status IN ('created','pending','captured','failed','refunded')),
  method              text,
  captured_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (gateway, gateway_payment_id)
);
CREATE INDEX payments_order_idx ON payments (order_id);

-- Every webhook is stored once. Same event id twice = ignored (idempotent).
CREATE TABLE webhook_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway       text NOT NULL,
  event_id      text NOT NULL,
  payload       jsonb NOT NULL,
  signature_ok  boolean NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  error         text,
  UNIQUE (gateway, event_id)
);

CREATE TABLE refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           uuid NOT NULL REFERENCES orders(id),
  shop_order_id      uuid REFERENCES shop_orders(id),
  order_item_id      uuid REFERENCES order_items(id),
  payment_id         uuid REFERENCES payments(id),
  amount_paise       bigint NOT NULL CHECK (amount_paise > 0),
  reason             refund_reason NOT NULL,
  bearer             cost_bearer NOT NULL DEFAULT 'platform',
  status             refund_status NOT NULL DEFAULT 'requested',
  gateway_refund_id  text,
  requested_by       uuid REFERENCES users(id),
  decided_by         uuid REFERENCES users(id),
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refunds_order_idx ON refunds (order_id);

-- ---------------------------------------------------------------------
-- 9. Delivery: trips (one driver run), deliveries, stops, offers, attempts
-- ---------------------------------------------------------------------
-- A trip is what a driver accepts: one on-demand order, or a window batch.
CREATE TABLE trips (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                     delivery_mode NOT NULL,
  status                   trip_status NOT NULL DEFAULT 'proposed',
  driver_id                uuid REFERENCES driver_profiles(user_id),
  zone_id                  uuid REFERENCES zones(id),
  bag_units_total          integer NOT NULL CHECK (bag_units_total > 0),
  est_minutes              integer,
  est_driver_earning_paise bigint,
  assigned_at              timestamptz,
  started_at               timestamptz,
  completed_at             timestamptz,
  cancelled_at             timestamptz,
  cancel_reason            text,
  cancel_counts_against_driver boolean NOT NULL DEFAULT false,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trips_assigned_has_driver CHECK (status IN ('proposed','offered','cancelled') OR driver_id IS NOT NULL)
);
CREATE INDEX trips_driver_idx ON trips (driver_id, status);
CREATE INDEX trips_open_idx ON trips (status) WHERE status IN ('proposed','offered');

CREATE TABLE deliveries (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id             uuid NOT NULL UNIQUE REFERENCES orders(id),
  trip_id              uuid REFERENCES trips(id),
  mode                 delivery_mode NOT NULL,
  status               delivery_status NOT NULL DEFAULT 'pending_dispatch',
  full_fee_paise       bigint NOT NULL CHECK (full_fee_paise >= 0),
  driver_earning_paise bigint NOT NULL CHECK (driver_earning_paise >= 0),
  bag_units            integer NOT NULL DEFAULT 1 CHECK (bag_units > 0),
  is_hot_food          boolean NOT NULL DEFAULT false,
  dispatch_after       timestamptz,
  delivered_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deliveries_status_idx ON deliveries (status);
CREATE INDEX deliveries_trip_idx ON deliveries (trip_id);

-- Pickup stops (one per shop sub-order) and drop-off stops, in route order.
CREATE TABLE trip_stops (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id        uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  seq            integer NOT NULL CHECK (seq > 0),
  kind           text NOT NULL CHECK (kind IN ('pickup','dropoff')),
  shop_order_id  uuid REFERENCES shop_orders(id),
  delivery_id    uuid REFERENCES deliveries(id),
  lat            double precision NOT NULL,
  lng            double precision NOT NULL,
  planned_at     timestamptz,
  arrived_at     timestamptz,
  completed_at   timestamptz,
  UNIQUE (trip_id, seq),
  CHECK ((kind = 'pickup' AND shop_order_id IS NOT NULL AND delivery_id IS NULL)
      OR (kind = 'dropoff' AND delivery_id IS NOT NULL AND shop_order_id IS NULL))
);

-- Who was offered what. Timeouts and lost races are NOT rejections.
CREATE TABLE trip_offers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id       uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  driver_id     uuid NOT NULL REFERENCES driver_profiles(user_id),
  round         integer NOT NULL CHECK (round >= 1),
  status        offer_status NOT NULL DEFAULT 'offered',
  offered_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  seen_at       timestamptz,
  responded_at  timestamptz,
  UNIQUE (trip_id, driver_id, round)
);
CREATE UNIQUE INDEX trip_offers_one_accepted ON trip_offers (trip_id) WHERE status = 'accepted';
CREATE INDEX trip_offers_driver_idx ON trip_offers (driver_id, status);

CREATE TABLE delivery_attempts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id        uuid NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  attempt_no         integer NOT NULL CHECK (attempt_no >= 1),
  trip_id            uuid REFERENCES trips(id),
  driver_id          uuid REFERENCES driver_profiles(user_id),
  status             attempt_status NOT NULL DEFAULT 'in_progress',
  extra_fee_paise    bigint NOT NULL DEFAULT 0 CHECK (extra_fee_paise >= 0),
  arrived_at         timestamptz,
  arrival_lat        double precision,
  arrival_lng        double precision,
  distance_to_pin_m  integer,
  minutes_at_stop    integer,
  call_attempts      integer NOT NULL DEFAULT 0,
  proof_ok           boolean NOT NULL DEFAULT false,
  ended_at           timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (delivery_id, attempt_no)
);

CREATE TABLE delivery_call_logs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  attempt_id  uuid NOT NULL REFERENCES delivery_attempts(id) ON DELETE CASCADE,
  called_at   timestamptz NOT NULL DEFAULT now(),
  duration_s  integer,
  answered    boolean
);

-- Delivery-confirmation OTP (shown in the customer's app, checked on the server).
CREATE TABLE delivery_otps (
  delivery_id      uuid PRIMARY KEY REFERENCES deliveries(id) ON DELETE CASCADE,
  code_hash        text NOT NULL,
  attempts         integer NOT NULL DEFAULT 0,
  max_attempts     integer NOT NULL DEFAULT 5,
  verified_at      timestamptz,
  override_by      uuid REFERENCES users(id),
  override_reason  text,
  CHECK (override_by IS NULL OR override_reason IS NOT NULL)
);

CREATE TABLE driver_locations_current (
  driver_id   uuid PRIMARY KEY REFERENCES driver_profiles(user_id) ON DELETE CASCADE,
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  accuracy_m  real,
  speed_mps   real,
  is_online   boolean NOT NULL DEFAULT false,
  is_mock     boolean NOT NULL DEFAULT false,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE driver_location_history (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  driver_id    uuid NOT NULL REFERENCES driver_profiles(user_id) ON DELETE CASCADE,
  trip_id      uuid REFERENCES trips(id),
  lat          double precision NOT NULL,
  lng          double precision NOT NULL,
  accuracy_m   real,
  is_mock      boolean NOT NULL DEFAULT false,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX driver_location_history_idx ON driver_location_history (driver_id, recorded_at DESC);

-- ---------------------------------------------------------------------
-- 10. Payouts, earnings, penalties, feedback, claims
-- ---------------------------------------------------------------------
CREATE TABLE payouts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             payout_kind NOT NULL,
  owner_user_id    uuid NOT NULL REFERENCES users(id),
  payout_account_id uuid REFERENCES payout_accounts(id),
  cutoff_at        timestamptz NOT NULL,
  gross_paise      bigint NOT NULL,
  deductions_paise bigint NOT NULL DEFAULT 0 CHECK (deductions_paise >= 0),
  net_paise        bigint NOT NULL,
  status           payout_status NOT NULL DEFAULT 'draft',
  utr_ref          text,
  paid_by          uuid REFERENCES users(id),
  paid_at          timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payouts_net_adds_up CHECK (net_paise = gross_paise - deductions_paise),
  CONSTRAINT payouts_paid_has_utr CHECK (status <> 'paid' OR (utr_ref IS NOT NULL AND paid_at IS NOT NULL))
);
CREATE INDEX payouts_owner_idx ON payouts (owner_user_id, kind, status);

-- Per-order statement lines. A line can sit in only ONE payout (no double pay).
CREATE TABLE payout_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payout_id     uuid NOT NULL REFERENCES payouts(id) ON DELETE CASCADE,
  ref_type      text NOT NULL CHECK (ref_type IN ('shop_order','refund_adjustment','carry_forward','manual_adjustment')),
  ref_id        uuid NOT NULL,
  amount_paise  bigint NOT NULL,
  note          text,
  UNIQUE (ref_type, ref_id)
);

CREATE TABLE driver_earnings (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id           uuid NOT NULL REFERENCES driver_profiles(user_id),
  delivery_attempt_id uuid REFERENCES delivery_attempts(id),
  trip_id             uuid REFERENCES trips(id),
  kind                text NOT NULL CHECK (kind IN ('delivery','reattempt','penalty','adjustment')),
  amount_paise        bigint NOT NULL,
  note                text,
  payout_id           uuid REFERENCES payouts(id),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX driver_earnings_unpaid_idx ON driver_earnings (driver_id) WHERE payout_id IS NULL;

CREATE TABLE strikes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_type  text NOT NULL CHECK (subject_type IN ('shop','driver','customer')),
  subject_id    uuid NOT NULL,
  reason        text NOT NULL,
  ref_type      text,
  ref_id        uuid,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','waived','expired')),
  expires_at    timestamptz,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX strikes_subject_idx ON strikes (subject_type, subject_id, created_at DESC);

-- Money penalties for drivers: only after investigation and the driver's explanation. Max Rs 50.
CREATE TABLE driver_penalties (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id           uuid NOT NULL REFERENCES driver_profiles(user_id),
  trip_id             uuid REFERENCES trips(id),
  amount_paise        bigint NOT NULL CHECK (amount_paise BETWEEN 1 AND 5000),
  status              penalty_status NOT NULL DEFAULT 'proposed',
  driver_explanation  text,
  investigated_by     uuid REFERENCES users(id),
  decided_by          uuid REFERENCES users(id),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT penalties_confirmed_needs_steps CHECK (
    status <> 'confirmed' OR (driver_explanation IS NOT NULL AND investigated_by IS NOT NULL AND decided_by IS NOT NULL))
);

CREATE TABLE delivery_feedback (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id  uuid NOT NULL UNIQUE REFERENCES deliveries(id) ON DELETE CASCADE,
  customer_id  uuid NOT NULL REFERENCES users(id),
  stars        integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  tags         text[] NOT NULL DEFAULT '{}',
  comment      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT feedback_low_stars_need_tag CHECK (stars > 2 OR cardinality(tags) > 0)
);

-- Missing/damaged claims: evidence first, decision within 24 hours, refund after.
CREATE TABLE issue_reports (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id        uuid NOT NULL REFERENCES orders(id),
  shop_order_id   uuid REFERENCES shop_orders(id),
  order_item_id   uuid REFERENCES order_items(id),
  reporter_id     uuid NOT NULL REFERENCES users(id),
  reason          text NOT NULL,
  photo_path      text,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open','approved','rejected','resolved')),
  bearer          cost_bearer,
  refund_paise    bigint CHECK (refund_paise > 0),
  decided_by      uuid REFERENCES users(id),
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT issue_reports_approved_has_decision CHECK (
    status NOT IN ('approved','resolved') OR (bearer IS NOT NULL AND decided_by IS NOT NULL))
);

-- ---------------------------------------------------------------------
-- 11. Audit and background jobs
-- ---------------------------------------------------------------------
CREATE TABLE audit_logs (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id     uuid REFERENCES users(id),
  action       text NOT NULL,
  entity_type  text NOT NULL,
  entity_id    text,
  before_data  jsonb,
  after_data   jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, created_at DESC);

-- Worker picks due jobs with: SELECT ... WHERE status='queued' AND run_at <= now()
--   ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT n
CREATE TABLE jobs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  run_at      timestamptz NOT NULL DEFAULT now(),
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      job_status NOT NULL DEFAULT 'queued',
  attempts    integer NOT NULL DEFAULT 0,
  locked_at   timestamptz,
  locked_by   text,
  last_error  text,
  dedupe_key  text UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_due_idx ON jobs (run_at) WHERE status = 'queued';

-- ---------------------------------------------------------------------
-- 12. updated_at triggers on every table that has the column
-- ---------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.table_name FROM information_schema.columns c
           WHERE c.table_schema = 'public' AND c.column_name = 'updated_at'
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
                   'trg_' || r.table_name || '_updated_at', r.table_name);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------
-- 13. Seed data (all values are settings: change them in the admin panel)
-- ---------------------------------------------------------------------
INSERT INTO vehicle_config (vehicle_type, avg_speed_kmph, default_bag_units, max_trip_m, requires_licence) VALUES
  ('tum_tum', 17.0, 6, NULL, true),   -- speed and capacity are estimates; tune in the pilot
  ('bike',    25.0, 3, NULL, true),
  ('scooty',  25.0, 3, NULL, true),
  ('cycle',   10.0, 1, 3000, false);

INSERT INTO categories (name, slug, commission_bp, is_hot_food) VALUES
  ('Grocery & Daily Needs',   'grocery',      0,   false),
  ('Food & Restaurants',      'hot-food',     500, true),
  ('Pharmacy & Healthcare',   'pharmacy',     500, false),
  ('Fashion & Accessories',   'fashion',      600, false),
  ('Beauty & Personal Care',  'beauty',       0,   false),
  ('Gifts & Toys',            'gifts-toys',   0,   false),
  ('Electronics & Mobile',    'electronics',  500, false),
  ('Hardware & Electrical',   'hardware',     0,   false),
  ('Books & Education',       'books',        0,   false),
  ('Home & Appliances',       'home',         0,   false);

INSERT INTO pricing_rules (version, is_active, note, rules) VALUES (1, true, 'V1 launch rules, 1 Dec 2026', $json$
{
  "window": {
    "in_base_paise": 1500, "in_base_m": 750, "in_step_m": 250, "in_step_paise": 500,
    "out_base_paise": 2500, "out_base_m": 1250, "out_step_m": 750, "out_step_paise": 500
  },
  "on_demand": {
    "in_base_paise": 4000, "in_base_m": 750, "in_step_m": 250, "in_step_paise": 500,
    "out_base_paise": 5000, "out_base_m": 1250, "out_step_m": 750, "out_step_paise": 1000
  },
  "platform_fee": { "min_paise": 900, "percent_bp": 100, "cap_paise": 4000 },
  "gst_bp": 1800,
  "driver_share_bp": 8000,
  "extra_pickup_fee_paise": 0,
  "reward": {
    "orders_needed": 7, "min_basket_paise": 15000, "max_per_30_days": 2, "expiry_days": 10,
    "value_cap_paise": { "window": 4000, "on_demand": 8000 }
  }
}
$json$::jsonb);

INSERT INTO settings (key, value, description) VALUES
  ('quote.valid_minutes',               '10',   'How long a delivery quote stays valid'),
  ('orders.unpaid_cancel_minutes',      '10',   'Auto-cancel unpaid orders after this'),
  ('orders.cancel_grace_seconds',       '120',  'Customer can always cancel for this long after placing'),
  ('dispatch.nearest_count',            '3',    'Nearest eligible drivers who see the offer first'),
  ('dispatch.default.nearest_seconds',  '30',   'Window: first round'),
  ('dispatch.default.all_seconds',      '60',   'Window: second round (all eligible drivers)'),
  ('dispatch.on_demand.nearest_seconds','20',   'On-demand: first round'),
  ('dispatch.on_demand.all_seconds',    '40',   'On-demand: second round'),
  ('dispatch.location_max_age_seconds', '60',   'Driver GPS older than this is not eligible'),
  ('dispatch.on_demand_prep_guard_minutes','10','If prep is longer, delay the offer until about 8 min before ready'),
  ('trips.on_demand.max_orders',        '1',    'On-demand: one order per driver'),
  ('batch.max_orders',                  '6',    'Window batch hard ceiling'),
  ('batch.max_minutes_in_bag',          '45',   'Max time from first pickup to each delivery'),
  ('batch.max_detour_minutes',          '10',   'Max extra route time when adding an order'),
  ('batch.straight_line_factor',        '1.3',  'Straight-line distance x this for cheap decisions'),
  ('waiting.on_demand_wait_minutes',    '5',    'Driver waits this long after GPS arrival at the shop'),
  ('waiting.window_not_ready_minutes',  '10',   'Shop not ready this long after window opens: order drops out'),
  ('unavailable.wait_minutes',          '10',   'On-demand: wait for an unavailable customer'),
  ('unavailable.max_wait_minutes',      '15',   'Longest the driver may extend the wait'),
  ('proof.gps_radius_m',                '150',  'GPS must be this close to the pin to mark a failed delivery'),
  ('proof.min_call_attempts',           '2',    'Logged calls needed before marking failed'),
  ('proof.min_minutes_at_stop',         '3',    'Minutes at the stop needed before marking failed'),
  ('driver.free_cancel_seconds',        '120',  'Cancel for free within this time of accepting'),
  ('driver.cancel_warning_count',       '3',    'Cancels in 7 days that trigger a warning and lower priority'),
  ('driver.lower_priority_hours',       '48',   'Lower dispatch priority after the warning'),
  ('driver.ghost_minutes',              '5',    'No movement or response after accepting: auto-reassign'),
  ('payout.driver_cutoff_local',        '"21:00"', 'Driver payout cutoff (local time)'),
  ('payout.driver_paid_by_local',       '"23:00"', 'Drivers are paid by this time'),
  ('payout.seller_run_days',            '["wed","sat"]', 'Seller payout days (Wed pays up to Mon, Sat pays up to Thu)'),
  ('otp.max_requests_per_hour',         '3',    'SMS OTP requests per number per hour'),
  ('otp.expiry_seconds',                '300',  'OTP expiry'),
  ('otp.resend_seconds',                '30',   'Minimum gap before resend'),
  ('claims.report_window_hours',        '2',    'Customer can report missing/damaged items within this time'),
  ('claims.decision_hours',             '24',   'Admin decides within this time'),
  ('failed.reattempt_pay_minutes',      '30',   'Customer pays for a re-attempt within this time'),
  ('retention.location_history_days',   '30',   'Delete driver GPS history older than this');

-- Chart of accounts (system accounts). Per-seller and per-driver payable
-- accounts are created by the backend with owner_id set.
INSERT INTO ledger_accounts (code, name, type) VALUES
  ('GATEWAY_CLEARING',       'Money held by the payment gateway',        'asset'),
  ('BANK',                   'Our bank account',                         'asset'),
  ('ORDER_HOLD',             'Customer money held until delivery',       'liability'),
  ('GST_PAYABLE',            'GST collected, owed to the government',    'liability'),
  ('CUSTOMER_REFUND_PAYABLE','Refunds owed to customers',                'liability'),
  ('PLATFORM_FEE_INCOME',    'Platform fee income',                      'income'),
  ('COMMISSION_INCOME',      'Commission income',                        'income'),
  ('DELIVERY_MARGIN_INCOME', 'Delivery margin income (our 20%)',         'income'),
  ('PENALTY_INCOME',         'Penalties collected',                      'income'),
  ('PROMO_COST',             'Free-delivery reward cost',                'expense'),
  ('GATEWAY_FEE_EXPENSE',    'Payment gateway fees',                     'expense');

-- ---------------------------------------------------------------------
-- 14. Lock the doors: RLS on, no policies (backend only)
-- ---------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
  END LOOP;
END $$;

COMMIT;
