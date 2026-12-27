-- PIN-only customer accounts for the experiment phase. Password accounts are untouched.
ALTER TABLE customer_auth_accounts
  ALTER COLUMN password_hash DROP NOT NULL,
  ADD COLUMN pin_hash text CHECK (pin_hash LIKE '$argon2id$%'),
  ADD CONSTRAINT customer_auth_accounts_has_secret CHECK (password_hash IS NOT NULL OR pin_hash IS NOT NULL);
