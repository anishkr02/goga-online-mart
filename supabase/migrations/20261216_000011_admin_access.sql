BEGIN;
-- No automatic promotion of old is_admin accounts or device sessions.
CREATE TABLE admin_accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  email text NOT NULL UNIQUE CHECK (email=lower(email)),
  password_hash text NOT NULL,
  totp_ciphertext text NOT NULL,
  last_counter bigint NOT NULL,
  is_super boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT true,
  failures integer NOT NULL DEFAULT 0 CHECK (failures>=0),
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE admin_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id),
  email text NOT NULL CHECK (email=lower(email)),
  invited_by uuid REFERENCES admin_accounts(user_id),
  assigned_role text NOT NULL CHECK (assigned_role IN ('super','operations','finance','support')),
  token_hash text NOT NULL UNIQUE,
  totp_ciphertext text,
  failures integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admin_pending_user ON admin_invitations(user_id)
  WHERE revoked_at IS NULL AND accepted_at IS NULL;
CREATE TABLE admin_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES admin_accounts(user_id),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  verified_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX admin_open_sessions ON admin_sessions(user_id) WHERE revoked_at IS NULL;
ALTER TABLE admin_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE admin_sessions ENABLE ROW LEVEL SECURITY;
INSERT INTO settings(key,value) VALUES
 ('admin.idle_minutes','30'),('admin.session_hours','8'),('admin.fresh_minutes','5'),
 ('admin.invite_minutes','60'),('admin.max_failures','5'),('admin.lock_minutes','15')
ON CONFLICT(key) DO NOTHING;
COMMIT;
