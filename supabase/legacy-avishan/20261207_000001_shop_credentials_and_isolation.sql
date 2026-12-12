-- AVISHAN MART: Isolated Shop Credentials for Admin-Issued Seller Panel Login
-- Each shop gets a unique shop_username (e.g. GMK-SHP-001) and scrypt-hashed password.
-- RLS is enabled with no public/anon policies so password_hash is strictly server-only.

CREATE TABLE IF NOT EXISTS public.shop_credentials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id UUID NOT NULL UNIQUE REFERENCES public.shops(id) ON DELETE CASCADE,
  shop_username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  must_change_password BOOLEAN NOT NULL DEFAULT false,
  last_login_at TIMESTAMPTZ,
  created_by UUID REFERENCES public.profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shop_credentials_username_lower
  ON public.shop_credentials (lower(shop_username));

CREATE INDEX IF NOT EXISTS idx_shop_credentials_shop_id
  ON public.shop_credentials (shop_id);

ALTER TABLE public.shop_credentials ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_shop_credentials_updated_at ON public.shop_credentials;
CREATE TRIGGER trg_shop_credentials_updated_at
  BEFORE UPDATE ON public.shop_credentials
  FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();
