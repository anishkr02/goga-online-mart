-- ============================================================================
-- AVISHAN MART — PERFORMANCE INDEXES & ROW LEVEL SECURITY (MILESTONE 2)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. PERFORMANCE INDEXES
-- ----------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_user_roles_user_active ON public.user_roles(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_addresses_user_default ON public.addresses(user_id, is_default);
CREATE INDEX IF NOT EXISTS idx_shops_town_status ON public.shops(town_id, status);
CREATE INDEX IF NOT EXISTS idx_shop_members_user ON public.shop_members(user_id, is_active);
CREATE INDEX IF NOT EXISTS idx_products_shop_active ON public.products(shop_id, is_active);
CREATE INDEX IF NOT EXISTS idx_products_category_active ON public.products(category_id, is_active);
CREATE INDEX IF NOT EXISTS idx_orders_customer_created ON public.orders(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_orders_shop_status ON public.shop_orders(shop_id, order_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_orders_customer_created ON public.shop_orders(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_order ON public.payments(order_id);
CREATE INDEX IF NOT EXISTS idx_delivery_assignments_driver_status ON public.delivery_assignments(driver_id, delivery_status);
CREATE INDEX IF NOT EXISTS idx_delivery_assignments_order ON public.delivery_assignments(shop_order_id);
CREATE INDEX IF NOT EXISTS idx_seller_ledger_shop_created ON public.seller_ledger(shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_delivery_ledger_driver_created ON public.delivery_ledger(driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, is_read, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON public.audit_logs(entity_type, entity_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. SECURITY HELPER FUNCTIONS (SECURITY DEFINER)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid()
      AND is_active = TRUE
      AND role IN ('super_admin', 'operations_admin', 'finance_admin', 'support_admin')
  );
$$;

CREATE OR REPLACE FUNCTION public.has_app_role(required_role app_role)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid()
      AND is_active = TRUE
      AND role = required_role
  );
$$;

CREATE OR REPLACE FUNCTION public.is_shop_member(target_shop_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shop_members
    WHERE shop_id = target_shop_id
      AND user_id = auth.uid()
      AND is_active = TRUE
  );
$$;

-- ----------------------------------------------------------------------------
-- 3. ENABLE ROW LEVEL SECURITY ON ALL EXPOSED TABLES
-- ----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.towns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_zones ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subcategories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.seller_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.points_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reward_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 4. RLS POLICIES
-- ----------------------------------------------------------------------------

-- Profiles: own profile or admin
CREATE POLICY profiles_select_own_or_admin ON public.profiles
  FOR SELECT USING (id = auth.uid() OR public.is_admin());
CREATE POLICY profiles_update_own ON public.profiles
  FOR UPDATE USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- User roles & Admin permissions: read own or admin
CREATE POLICY user_roles_select_own_or_admin ON public.user_roles
  FOR SELECT USING (user_id = auth.uid() OR public.is_admin());
CREATE POLICY admin_permissions_select_own_or_super ON public.admin_permissions
  FOR SELECT USING (user_id = auth.uid() OR public.has_app_role('super_admin'));

-- Customers: own record or admin
CREATE POLICY customers_select_own_or_admin ON public.customers
  FOR SELECT USING (user_id = auth.uid() OR public.is_admin());

-- Addresses: strictly own addresses or admin
CREATE POLICY addresses_all_own ON public.addresses
  FOR ALL USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- Public catalog & geography reads
CREATE POLICY towns_public_read ON public.towns
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY delivery_zones_public_read ON public.delivery_zones
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY categories_public_read ON public.categories
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY subcategories_public_read ON public.subcategories
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY offers_public_read ON public.offers
  FOR SELECT USING (is_active = TRUE OR public.is_admin());
CREATE POLICY rewards_public_read ON public.rewards
  FOR SELECT USING (is_active = TRUE OR public.is_admin());

-- Shops: public can read active/non-pending shops; members & admins can read/update
CREATE POLICY shops_select_policy ON public.shops
  FOR SELECT USING (
    status IN ('open', 'busy', 'closed')
    OR public.is_shop_member(id)
    OR public.is_admin()
  );
CREATE POLICY shops_update_member_or_admin ON public.shops
  FOR UPDATE USING (public.is_shop_member(id) OR public.is_admin())
  WITH CHECK (public.is_shop_member(id) OR public.is_admin());

-- Shop members: members of same shop or admin
CREATE POLICY shop_members_select_policy ON public.shop_members
  FOR SELECT USING (user_id = auth.uid() OR public.is_shop_member(shop_id) OR public.is_admin());

-- Products & Inventory: public read active; shop members & admins manage
CREATE POLICY products_select_policy ON public.products
  FOR SELECT USING (is_active = TRUE OR public.is_shop_member(shop_id) OR public.is_admin());
CREATE POLICY products_write_member_or_admin ON public.products
  FOR ALL USING (public.is_shop_member(shop_id) OR public.is_admin())
  WITH CHECK (public.is_shop_member(shop_id) OR public.is_admin());

CREATE POLICY inventory_select_policy ON public.inventory
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.id = inventory.product_id
        AND (p.is_active = TRUE OR public.is_shop_member(p.shop_id) OR public.is_admin())
    )
  );
CREATE POLICY inventory_write_member_or_admin ON public.inventory
  FOR UPDATE USING (
    EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.id = inventory.product_id
        AND (public.is_shop_member(p.shop_id) OR public.is_admin())
    )
  );

CREATE POLICY inventory_movements_select_policy ON public.inventory_movements
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.products p
      WHERE p.id = inventory_movements.product_id
        AND (public.is_shop_member(p.shop_id) OR public.is_admin())
    )
  );

-- Delivery profiles: own profile or admin
CREATE POLICY delivery_profiles_select_own_or_admin ON public.delivery_profiles
  FOR SELECT USING (user_id = auth.uid() OR public.is_admin());
CREATE POLICY delivery_profiles_update_own_or_admin ON public.delivery_profiles
  FOR UPDATE USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- Orders & Shop Orders: customer owns, shop member views own shop, driver views assigned, admin views all
CREATE POLICY orders_select_own_or_admin ON public.orders
  FOR SELECT USING (customer_id = auth.uid() OR public.is_admin());

CREATE POLICY shop_orders_select_policy ON public.shop_orders
  FOR SELECT USING (
    customer_id = auth.uid()
    OR public.is_shop_member(shop_id)
    OR public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.delivery_assignments da
      WHERE da.shop_order_id = shop_orders.id
        AND da.driver_id = auth.uid()
    )
  );

CREATE POLICY order_items_select_policy ON public.order_items
  FOR SELECT USING (
    EXISTS (
      SELECT 1 FROM public.shop_orders so
      WHERE so.id = order_items.shop_order_id
        AND (
          so.customer_id = auth.uid()
          OR public.is_shop_member(so.shop_id)
          OR public.is_admin()
          OR EXISTS (
            SELECT 1 FROM public.delivery_assignments da
            WHERE da.shop_order_id = so.id AND da.driver_id = auth.uid()
          )
        )
    )
  );

-- Payments & Payment Events: customer or admin (events admin-only)
CREATE POLICY payments_select_own_or_admin ON public.payments
  FOR SELECT USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.orders o WHERE o.id = payments.order_id AND o.customer_id = auth.uid()
    )
  );
CREATE POLICY payment_events_admin_only ON public.payment_events
  FOR SELECT USING (public.is_admin());

-- Delivery Assignments: assigned driver, online driver for searching_for_driver, shop member, customer, admin
CREATE POLICY delivery_assignments_select_policy ON public.delivery_assignments
  FOR SELECT USING (
    driver_id = auth.uid()
    OR public.is_admin()
    OR (
      delivery_status = 'searching_for_driver'
      AND public.has_app_role('driver')
    )
    OR EXISTS (
      SELECT 1 FROM public.shop_orders so
      WHERE so.id = delivery_assignments.shop_order_id
        AND (so.customer_id = auth.uid() OR public.is_shop_member(so.shop_id))
    )
  );

-- Financial Ledgers & Payouts: strict read-only for owners/drivers, full admin access
CREATE POLICY seller_ledger_select_policy ON public.seller_ledger
  FOR SELECT USING (public.is_shop_member(shop_id) OR public.is_admin());
CREATE POLICY delivery_ledger_select_policy ON public.delivery_ledger
  FOR SELECT USING (driver_id = auth.uid() OR public.is_admin());
CREATE POLICY payouts_select_policy ON public.payouts
  FOR SELECT USING (recipient_id = auth.uid() OR public.is_admin());

-- Points, Claims, Notifications, Support Tickets
CREATE POLICY points_ledger_select_own ON public.points_ledger
  FOR SELECT USING (customer_id = auth.uid() OR public.is_admin());
CREATE POLICY reward_claims_select_own ON public.reward_claims
  FOR SELECT USING (customer_id = auth.uid() OR public.is_admin());
CREATE POLICY notifications_all_own ON public.notifications
  FOR ALL USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());
CREATE POLICY support_tickets_all_own ON public.support_tickets
  FOR ALL USING (user_id = auth.uid() OR public.is_admin())
  WITH CHECK (user_id = auth.uid() OR public.is_admin());

-- Audit logs & Platform settings: Admin only
CREATE POLICY audit_logs_admin_only ON public.audit_logs
  FOR SELECT USING (public.is_admin());
CREATE POLICY platform_settings_admin_only ON public.platform_settings
  FOR SELECT USING (public.is_admin());
