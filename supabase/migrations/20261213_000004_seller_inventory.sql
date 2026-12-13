-- NijoMart migration 4: towns, shop details, shop members, seller login,
-- seller fees, admin permissions, stock. Money is whole paise.
BEGIN;

-- ---------- 1. Towns ----------
CREATE TABLE towns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            text NOT NULL UNIQUE,
  name            text NOT NULL,
  district        text NOT NULL,
  state           text NOT NULL DEFAULT 'Assam',
  default_pincode text CHECK (default_pincode ~ '^[1-9][0-9]{5}$'),
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE zones ADD COLUMN town_id uuid REFERENCES towns(id);

-- ---------- 2. Extra shop details ----------
ALTER TABLE shops
  ADD COLUMN shop_code         text UNIQUE,
  ADD COLUMN slug              text UNIQUE,
  ADD COLUMN description       text,
  ADD COLUMN logo_url          text,
  ADD COLUMN cover_url         text,
  ADD COLUMN landmark          text,
  ADD COLUMN opening_time      time,
  ADD COLUMN closing_time      time,
  ADD COLUMN onboarding_status text NOT NULL DEFAULT 'draft'
    CONSTRAINT shops_onboarding_status_valid
    CHECK (onboarding_status IN ('draft','agreement_signed','catalog_setup','pending_verification','approved','rejected'));

-- ---------- 3. Shop members (roles are derived from these) ----------
CREATE TABLE shop_members (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id     uuid NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role text NOT NULL CHECK (member_role IN ('owner','manager','staff')),
  is_active   boolean NOT NULL DEFAULT true,
  invited_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, user_id)
);
CREATE INDEX shop_members_user_idx ON shop_members (user_id) WHERE is_active;
INSERT INTO shop_members (shop_id, user_id, member_role)
  SELECT id, seller_user_id, 'owner' FROM shops;

-- ---------- 4. Seller username (password_hash is already on users) ----------
ALTER TABLE users
  ADD COLUMN username text
    CONSTRAINT users_username_format
    CHECK (username ~ '^[A-Za-z0-9._-]{3,40}$' AND username ~ '[A-Za-z]');
CREATE UNIQUE INDEX users_username_uq ON users (lower(username)) WHERE username IS NOT NULL;

-- ---------- 5. Seller fees ----------
CREATE TABLE shop_fees (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id       uuid NOT NULL REFERENCES shops(id),
  fee_type      text NOT NULL CHECK (fee_type IN ('registration','setup')),
  amount_paise  bigint NOT NULL CHECK (amount_paise >= 0),
  status        text NOT NULL DEFAULT 'due' CHECK (status IN ('due','paid')),
  reference     text,
  marked_by     uuid REFERENCES users(id),
  paid_at       timestamptz,
  ledger_txn_id uuid UNIQUE REFERENCES ledger_transactions(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT shop_fees_one_per_type UNIQUE (shop_id, fee_type),
  CONSTRAINT shop_fees_paid_is_complete CHECK (
    status <> 'paid' OR (amount_paise > 0 AND paid_at IS NOT NULL AND marked_by IS NOT NULL
      AND ledger_txn_id IS NOT NULL AND length(btrim(coalesce(reference,''))) > 0))
);
CREATE FUNCTION shop_fees_lock_paid() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'a paid shop fee cannot be changed or deleted'; END $$;
CREATE TRIGGER shop_fees_paid_locked BEFORE UPDATE OR DELETE ON shop_fees
  FOR EACH ROW WHEN (OLD.status = 'paid') EXECUTE FUNCTION shop_fees_lock_paid();

INSERT INTO settings (key, value, description) VALUES
  ('seller.registration_fee_paise', '0', 'Seller registration fee in paise (0 until decided)'),
  ('seller.setup_fee_paise',        '0', 'Seller setup fee in paise (0 until decided)')
ON CONFLICT (key) DO NOTHING;

INSERT INTO ledger_accounts (code, name, type) VALUES
  ('CASH',              'Cash received by hand', 'asset'),
  ('SELLER_FEE_INCOME', 'Seller fee income',     'income')
ON CONFLICT DO NOTHING;

-- ---------- 6. Admin sub-roles (only for users with is_admin) ----------
CREATE TABLE admin_permissions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_role text NOT NULL CHECK (admin_role IN ('operations','finance','support')),
  is_active  boolean NOT NULL DEFAULT true,
  granted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, admin_role)
);

-- ---------- 7. Stock ----------
ALTER TABLE products ADD COLUMN track_stock boolean NOT NULL DEFAULT true;

CREATE TABLE inventory (
  product_id          uuid PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
  quantity_available  integer NOT NULL DEFAULT 0 CHECK (quantity_available >= 0),
  quantity_reserved   integer NOT NULL DEFAULT 0 CHECK (quantity_reserved >= 0),
  low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
INSERT INTO inventory (product_id) SELECT id FROM products;

CREATE FUNCTION products_create_inventory() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN INSERT INTO inventory (product_id) VALUES (NEW.id); RETURN NEW; END $$;
CREATE TRIGGER products_inventory_row AFTER INSERT ON products
  FOR EACH ROW EXECUTE FUNCTION products_create_inventory();

CREATE TABLE inventory_movements (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id      uuid NOT NULL REFERENCES products(id),
  actor_id        uuid REFERENCES users(id),
  movement_type   text NOT NULL CHECK (movement_type IN ('adjust','reserve','release','commit')),
  available_delta integer NOT NULL,
  reserved_delta  integer NOT NULL,
  available_after integer NOT NULL CHECK (available_after >= 0),
  reserved_after  integer NOT NULL CHECK (reserved_after >= 0),
  shop_order_id   uuid REFERENCES shop_orders(id),
  note            text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventory_movements_shape CHECK (
    CASE movement_type
      WHEN 'adjust'  THEN available_delta <> 0 AND reserved_delta = 0
      WHEN 'reserve' THEN available_delta < 0 AND reserved_delta = -available_delta
      WHEN 'release' THEN reserved_delta < 0 AND available_delta = -reserved_delta
      WHEN 'commit'  THEN reserved_delta < 0 AND available_delta = 0
    END),
  CONSTRAINT inventory_movements_order_ref CHECK (movement_type = 'adjust' OR shop_order_id IS NOT NULL)
);
CREATE INDEX inventory_movements_product_idx ON inventory_movements (product_id, created_at DESC);
-- One reserve per order line, then only one of release or commit.
CREATE UNIQUE INDEX inventory_one_reserve ON inventory_movements (shop_order_id, product_id)
  WHERE movement_type = 'reserve';
CREATE UNIQUE INDEX inventory_one_close ON inventory_movements (shop_order_id, product_id)
  WHERE movement_type IN ('release','commit');
CREATE FUNCTION inventory_movements_block() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'inventory movements are never edited'; END $$;
CREATE TRIGGER inventory_movements_no_change BEFORE UPDATE OR DELETE ON inventory_movements
  FOR EACH ROW EXECUTE FUNCTION inventory_movements_block();

-- ---------- 8. updated_at triggers and RLS ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['towns','shop_members','shop_fees','admin_permissions','inventory'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION set_updated_at()',
                   'trg_' || t || '_updated_at', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['towns','shop_members','shop_fees','admin_permissions','inventory','inventory_movements'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

COMMIT;
