-- =====================================================================
-- NijoMart migration 2: driver login (password + PIN) and commission update
-- Apply AFTER 20261202_000001_nijomart_v1.sql. Hashes only: the backend hashes
-- with argon2id (or bcrypt); plain passwords and PINs are never stored.
-- =====================================================================
BEGIN;

-- ---------- 1. Driver credentials and lockout on users ----------
ALTER TABLE users
  ADD COLUMN email_verified_at  timestamptz,
  ADD COLUMN password_hash      text,
  ADD COLUMN password_set_at    timestamptz,
  ADD COLUMN pin_hash           text,
  ADD COLUMN failed_login_count integer NOT NULL DEFAULT 0,
  ADD COLUMN locked_until       timestamptz,
  ADD CONSTRAINT users_failed_login_nonneg CHECK (failed_login_count >= 0),
  ADD CONSTRAINT users_password_is_hash CHECK (password_hash IS NULL OR password_hash ~ '^\$(argon2(id|i|d)|2[aby])\$'),
  ADD CONSTRAINT users_pin_is_hash      CHECK (pin_hash IS NULL OR pin_hash ~ '^\$(argon2(id|i|d)|2[aby])\$'),
  ADD CONSTRAINT users_pin_needs_password CHECK (pin_hash IS NULL OR password_hash IS NOT NULL),
  ADD CONSTRAINT users_verified_email_exists CHECK (email_verified_at IS NULL OR email IS NOT NULL);

-- ---------- 2. PIN works only on a device that already did a password login ----------
ALTER TABLE device_sessions
  ADD COLUMN password_login_at  timestamptz,
  ADD COLUMN pin_failed_count  integer NOT NULL DEFAULT 0,
  ADD COLUMN pin_locked_until  timestamptz,
  ADD CONSTRAINT device_sessions_pin_failed_nonneg CHECK (pin_failed_count >= 0);

-- ---------- 3. Email verification and password reset tokens (hash only) ----------
CREATE TABLE email_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email        text NOT NULL,
  purpose      text NOT NULL CHECK (purpose IN ('verify_email','reset_password')),
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  consumed_at  timestamptz,
  CONSTRAINT email_tokens_expiry_after_create CHECK (expires_at > created_at)
);
CREATE INDEX email_tokens_user_idx ON email_tokens (user_id, purpose, created_at DESC);
ALTER TABLE email_tokens ENABLE ROW LEVEL SECURITY;

-- ---------- 4. Commission: conditional 0% when sold at MRP ----------
-- Backend rule: if commission_zero_at_mrp and the item's price equals its MRP,
-- commission is 0; otherwise commission_bp applies. Snapshot the rate on the order item.
ALTER TABLE categories ADD COLUMN commission_zero_at_mrp boolean NOT NULL DEFAULT false;

UPDATE categories SET commission_bp = 0,   commission_zero_at_mrp = false WHERE slug = 'grocery';
UPDATE categories SET commission_bp = 500                                 WHERE slug = 'hot-food';
UPDATE categories SET commission_bp = 500                                 WHERE slug = 'pharmacy';
UPDATE categories SET commission_bp = 800                                 WHERE slug = 'fashion';
UPDATE categories SET commission_bp = 300, commission_zero_at_mrp = true  WHERE slug = 'beauty';
UPDATE categories SET commission_bp = 500                                 WHERE slug = 'gifts-toys';
UPDATE categories SET commission_bp = 400                                 WHERE slug = 'electronics';
UPDATE categories SET commission_bp = 300                                 WHERE slug = 'hardware';
UPDATE categories SET commission_bp = 200                                 WHERE slug = 'books';
UPDATE categories SET commission_bp = 500                                 WHERE slug = 'home';

-- ---------- 5. Login settings (nothing hardcoded) ----------
INSERT INTO settings (key, value, description) VALUES
  ('auth.max_failed_logins',          '5',   'Wrong password or PIN tries before a temporary lock'),
  ('auth.lock_minutes',               '15',  'How long the account or device PIN stays locked'),
  ('auth.pin_min_length',             '4',   'Shortest allowed driver PIN'),
  ('auth.pin_max_length',             '6',   'Longest allowed driver PIN'),
  ('auth.password_min_length',        '8',   'Shortest allowed password'),
  ('auth.email_token_minutes',        '60',  'Email verification link validity'),
  ('auth.reset_token_minutes',        '30',  'Password reset link validity');

COMMIT;
