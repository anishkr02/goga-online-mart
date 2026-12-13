-- Tests for migration 4. Leaves no data behind (rolled back).
BEGIN;
CREATE FUNCTION pg_temp.must_fail(q text, what text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE q;
  EXCEPTION WHEN check_violation OR unique_violation OR raise_exception THEN RETURN;
  END;
  RAISE EXCEPTION 'accepted but must fail: %', what;
END $$;

DO $$
DECLARE u uuid; s uuid; c uuid; p uuid; txn uuid; o uuid; so uuid;
BEGIN
  INSERT INTO users (phone, username) VALUES ('+919000000201', 'Ram.Store') RETURNING id INTO u;
  PERFORM pg_temp.must_fail($q$INSERT INTO users (phone, username) VALUES ('+919000000202','ram.store')$q$, 'duplicate username');
  PERFORM pg_temp.must_fail($q$INSERT INTO users (phone, username) VALUES ('+919000000203','9000000201')$q$, 'phone as username');

  INSERT INTO shops (seller_user_id, name, address_text, lat, lng) VALUES (u,'S','A',27.4,94.3) RETURNING id INTO s;
  PERFORM pg_temp.must_fail(format('UPDATE shops SET onboarding_status = %L WHERE id = %L','xyz',s), 'bad onboarding status');
  INSERT INTO shop_members (shop_id, user_id, member_role) VALUES (s,u,'owner');
  PERFORM pg_temp.must_fail(format('INSERT INTO shop_members (shop_id,user_id,member_role) VALUES (%L,%L,%L)',s,u,'staff'), 'member twice');
  PERFORM pg_temp.must_fail(format('INSERT INTO admin_permissions (user_id,admin_role) VALUES (%L,%L)',u,'boss'), 'bad admin role');

  -- fees
  INSERT INTO shop_fees (shop_id, fee_type, amount_paise) VALUES (s,'setup',50000);
  PERFORM pg_temp.must_fail(format('INSERT INTO shop_fees (shop_id,fee_type,amount_paise) VALUES (%L,%L,1)',s,'setup'), 'second setup fee');
  PERFORM pg_temp.must_fail(format('UPDATE shop_fees SET status = %L WHERE shop_id = %L','paid',s), 'paid without reference and ledger');
  INSERT INTO ledger_transactions (kind, idempotency_key) VALUES ('seller_fee','step2-test') RETURNING id INTO txn;
  UPDATE shop_fees SET status='paid', reference='R1', marked_by=u, paid_at=now(), ledger_txn_id=txn WHERE shop_id=s;
  PERFORM pg_temp.must_fail(format('UPDATE shop_fees SET amount_paise = 1 WHERE shop_id = %L',s), 'edit paid fee');
  PERFORM pg_temp.must_fail(format('DELETE FROM shop_fees WHERE shop_id = %L',s), 'delete paid fee');

  -- stock
  SELECT id INTO c FROM categories WHERE slug='grocery';
  INSERT INTO products (shop_id, category_id, name, price_paise) VALUES (s,c,'Rice',5000) RETURNING id INTO p;
  IF NOT EXISTS (SELECT 1 FROM inventory WHERE product_id=p AND quantity_available=0) THEN
    RAISE EXCEPTION 'inventory row not created'; END IF;
  PERFORM pg_temp.must_fail(format('UPDATE inventory SET quantity_available = -1 WHERE product_id = %L',p), 'negative stock');
  PERFORM pg_temp.must_fail(format('UPDATE inventory SET quantity_reserved = -1 WHERE product_id = %L',p), 'negative reserved');

  INSERT INTO orders (customer_id, mode, delivery_address_text, delivery_lat, delivery_lng, rule_version,
      distance_m, town_pricing, items_total_paise, platform_fee_paise, delivery_fee_paise, gst_paise, total_payable_paise)
    VALUES (u,'on_demand','A',27.4,94.3,1,100,false,5000,900,5000,1062,11962) RETURNING id INTO o;
  INSERT INTO shop_orders (order_id, shop_id, items_total_paise, commission_paise, seller_payable_paise)
    VALUES (o,s,5000,0,5000) RETURNING id INTO so;

  PERFORM pg_temp.must_fail(format('INSERT INTO inventory_movements (product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after) VALUES (%L,%L,-1,1,0,1)',p,'reserve'), 'reserve without order');
  PERFORM pg_temp.must_fail(format('INSERT INTO inventory_movements (product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,shop_order_id) VALUES (%L,%L,1,1,1,1,%L)',p,'reserve',so), 'wrong reserve shape');
  INSERT INTO inventory_movements (product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,shop_order_id)
    VALUES (p,'reserve',-1,1,0,1,so);
  INSERT INTO inventory_movements (product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,shop_order_id)
    VALUES (p,'release',1,-1,1,0,so);
  PERFORM pg_temp.must_fail(format('INSERT INTO inventory_movements (product_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,shop_order_id) VALUES (%L,%L,0,-1,0,0,%L)',p,'commit',so), 'commit after release');
  PERFORM pg_temp.must_fail('UPDATE inventory_movements SET note = ''x''', 'edit movement');

  IF (SELECT count(*) FROM settings WHERE key LIKE 'seller.%_fee_paise' AND value = '0'::jsonb) <> 2 THEN
    RAISE EXCEPTION 'fee settings missing'; END IF;
  IF (SELECT count(*) FROM ledger_accounts WHERE code IN ('CASH','SELLER_FEE_INCOME')) <> 2 THEN
    RAISE EXCEPTION 'ledger accounts missing'; END IF;
  IF EXISTS (SELECT 1 FROM pg_tables t JOIN pg_class k ON k.oid = format('public.%I',t.tablename)::regclass
             WHERE t.schemaname='public' AND NOT k.relrowsecurity) THEN
    RAISE EXCEPTION 'a table has RLS off'; END IF;
END $$;

SELECT 'STEP 2 TESTS PASSED' AS result;
ROLLBACK;
