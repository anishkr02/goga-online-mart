-- =====================================================================
-- NijoMart: reference fee functions + schema self-tests
-- NOT a migration. Run on a scratch database AFTER the V1 migration.
-- The backend (TypeScript) is the source of truth for pricing; these SQL
-- versions exist so tests can cross-check the same numbers in the database.
-- Every DO block raises an exception if a check fails.
-- =====================================================================

CREATE OR REPLACE FUNCTION nm_delivery_fee_paise(p_rules jsonb, p_mode text, p_distance_m integer, p_town boolean)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN p_town THEN LEAST(in_fee, out_fee) ELSE out_fee END
  FROM (
    SELECT
      (r->>'in_base_paise')::bigint  + (r->>'in_step_paise')::bigint
        * CEIL(GREATEST(0, p_distance_m - (r->>'in_base_m')::integer)::numeric  / (r->>'in_step_m')::integer)::bigint  AS in_fee,
      (r->>'out_base_paise')::bigint + (r->>'out_step_paise')::bigint
        * CEIL(GREATEST(0, p_distance_m - (r->>'out_base_m')::integer)::numeric / (r->>'out_step_m')::integer)::bigint AS out_fee
    FROM (SELECT p_rules -> p_mode AS r) x
  ) y
$$;

CREATE OR REPLACE FUNCTION nm_platform_fee_paise(p_rules jsonb, p_basket_paise bigint)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT LEAST((p_rules->'platform_fee'->>'cap_paise')::bigint,
               GREATEST((p_rules->'platform_fee'->>'min_paise')::bigint,
                        (p_basket_paise * (p_rules->'platform_fee'->>'percent_bp')::bigint) / 10000))
$$;

-- GST 18% on (platform fee + delivery fee), rounded half up. Rounding rule: confirm with the CA.
CREATE OR REPLACE FUNCTION nm_gst_paise(p_rules jsonb, p_platform_fee bigint, p_delivery_fee bigint)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$
  SELECT ((p_platform_fee + p_delivery_fee) * (p_rules->>'gst_bp')::bigint + 5000) / 10000
$$;

-- ---------- Test 1: delivery fee table ----------
DO $$
DECLARE rules jsonb; t record; got bigint;
BEGIN
  SELECT r.rules INTO rules FROM pricing_rules r WHERE is_active;
  FOR t IN SELECT * FROM (VALUES
    -- mode, distance_m, town, expected paise
    ('window',      500, true,  1500), ('window',      750, true,  1500),
    ('window',     1000, true,  2000), ('window',     1010, true,  2500),
    ('window',     1250, true,  2500), ('window',     1770, true,  3000),
    ('window',     1500, false, 3000), ('window',     2000, false, 3000),
    ('window',     2500, false, 3500), ('window',     3000, false, 4000),
    ('window',     4000, false, 4500), ('window',     5000, false, 5000),
    ('window',     6000, false, 6000), ('window',     7000, false, 6500),
    ('on_demand',   500, true,  4000), ('on_demand',   750, true,  4000),
    ('on_demand',  1000, true,  4500), ('on_demand',  1250, true,  5000),
    ('on_demand',  1770, true,  6000),
    ('on_demand',  1500, false, 6000), ('on_demand',  2000, false, 6000),
    ('on_demand',  2500, false, 7000), ('on_demand',  3000, false, 8000),
    ('on_demand',  4000, false, 9000), ('on_demand',  5000, false, 10000),
    ('on_demand',  6000, false, 12000),('on_demand',  7000, false, 13000)
  ) AS v(mode, d, town, expected)
  LOOP
    got := nm_delivery_fee_paise(rules, t.mode, t.d, t.town);
    IF got <> t.expected THEN
      RAISE EXCEPTION 'fee mismatch: % % m town=% expected % got %', t.mode, t.d, t.town, t.expected, got;
    END IF;
  END LOOP;
END $$;

-- ---------- Test 2: platform fee and GST ----------
DO $$
DECLARE rules jsonb; t record; got bigint;
BEGIN
  SELECT r.rules INTO rules FROM pricing_rules r WHERE is_active;
  FOR t IN SELECT * FROM (VALUES
    (30000, 900), (90000, 900), (95000, 950), (150000, 1500), (250000, 2500), (400000, 4000), (500000, 4000)
  ) AS v(basket, expected)
  LOOP
    got := nm_platform_fee_paise(rules, t.basket);
    IF got <> t.expected THEN
      RAISE EXCEPTION 'platform fee mismatch: basket % expected % got %', t.basket, t.expected, got;
    END IF;
  END LOOP;
  IF nm_gst_paise(rules, 900, 2000) <> 522 THEN
    RAISE EXCEPTION 'gst mismatch: expected 522 got %', nm_gst_paise(rules, 900, 2000);
  END IF;
END $$;

-- ---------- Test 3: ledger rules ----------
DO $$
DECLARE txn uuid; a1 uuid; a2 uuid; failed boolean;
BEGIN
  SELECT id INTO a1 FROM ledger_accounts WHERE code = 'GATEWAY_CLEARING';
  SELECT id INTO a2 FROM ledger_accounts WHERE code = 'ORDER_HOLD';

  -- balanced transaction commits
  INSERT INTO ledger_transactions (kind, idempotency_key) VALUES ('test_ok', 'test-ok-1') RETURNING id INTO txn;
  INSERT INTO ledger_entries (txn_id, account_id, debit_paise)  VALUES (txn, a1, 33422);
  INSERT INTO ledger_entries (txn_id, account_id, credit_paise) VALUES (txn, a2, 33422);
  SET CONSTRAINTS ledger_entries_balanced IMMEDIATE;
  SET CONSTRAINTS ledger_entries_balanced DEFERRED;

  -- unbalanced transaction is rejected
  failed := false;
  BEGIN
    INSERT INTO ledger_transactions (kind, idempotency_key) VALUES ('test_bad', 'test-bad-1') RETURNING id INTO txn;
    INSERT INTO ledger_entries (txn_id, account_id, debit_paise)  VALUES (txn, a1, 100);
    INSERT INTO ledger_entries (txn_id, account_id, credit_paise) VALUES (txn, a2, 99);
    SET CONSTRAINTS ledger_entries_balanced IMMEDIATE;
  EXCEPTION WHEN OTHERS THEN failed := true;
  END;
  IF NOT failed THEN RAISE EXCEPTION 'unbalanced ledger transaction was accepted'; END IF;

  -- entries cannot be edited or deleted
  failed := false;
  BEGIN UPDATE ledger_entries SET debit_paise = 1 WHERE debit_paise > 0; EXCEPTION WHEN OTHERS THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'ledger UPDATE was allowed'; END IF;
  failed := false;
  BEGIN DELETE FROM ledger_entries; EXCEPTION WHEN OTHERS THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'ledger DELETE was allowed'; END IF;
  failed := false;
  BEGIN TRUNCATE ledger_entries; EXCEPTION WHEN OTHERS THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'ledger TRUNCATE was allowed'; END IF;

  -- same idempotency key twice is rejected
  failed := false;
  BEGIN INSERT INTO ledger_transactions (kind, idempotency_key) VALUES ('dup', 'test-ok-1'); EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'duplicate ledger idempotency key was accepted'; END IF;
END $$;

-- ---------- Test 4: money, catalogue and delivery constraints ----------
DO $$
DECLARE u uuid; sh uuid; cat uuid; failed boolean; trip uuid; d1 uuid; d2 uuid;
BEGIN
  INSERT INTO users (phone) VALUES ('+919000000001') RETURNING id INTO u;
  INSERT INTO shops (seller_user_id, name, address_text, lat, lng) VALUES (u, 'Test shop', 'x', 26.0, 94.0) RETURNING id INTO sh;
  SELECT id INTO cat FROM categories WHERE slug = 'pharmacy';

  -- listing price above MRP is rejected
  failed := false;
  BEGIN INSERT INTO products (shop_id, category_id, name, price_paise, mrp_paise) VALUES (sh, cat, 'p', 10300, 10200);
  EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'price above MRP was accepted'; END IF;

  -- active perishable is rejected
  failed := false;
  BEGIN INSERT INTO products (shop_id, category_id, name, price_paise, is_perishable, is_active) VALUES (sh, cat, 'milk', 5000, true, true);
  EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'active perishable was accepted'; END IF;

  -- order total must add up (items 30000 + fee 900 + delivery 2000 + gst 522 = 33422)
  failed := false;
  BEGIN INSERT INTO orders (customer_id, mode, delivery_address_text, delivery_lat, delivery_lng, rule_version, distance_m, town_pricing,
                            items_total_paise, platform_fee_paise, delivery_fee_paise, gst_paise, total_payable_paise, slot_start, slot_end)
        VALUES (u, 'window', 'x', 26.0, 94.0, 1, 1000, true, 30000, 900, 2000, 522, 33000, now(), now());
  EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'order with wrong total was accepted'; END IF;

  -- hot food must be on-demand
  failed := false;
  BEGIN INSERT INTO orders (customer_id, mode, has_hot_food, delivery_address_text, delivery_lat, delivery_lng, rule_version, distance_m, town_pricing,
                            items_total_paise, platform_fee_paise, delivery_fee_paise, gst_paise, total_payable_paise, slot_start, slot_end)
        VALUES (u, 'window', true, 'x', 26.0, 94.0, 1, 1000, true, 30000, 900, 2000, 522, 33422, now(), now());
  EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'window hot-food order was accepted'; END IF;

  -- a correct order goes in
  INSERT INTO orders (customer_id, mode, delivery_address_text, delivery_lat, delivery_lng, rule_version, distance_m, town_pricing,
                      items_total_paise, platform_fee_paise, delivery_fee_paise, gst_paise, total_payable_paise, slot_start, slot_end)
  VALUES (u, 'window', 'x', 26.0, 94.0, 1, 1000, true, 30000, 900, 2000, 522, 33422, now(), now());

  -- set up a driver and a trip for the next checks
  INSERT INTO driver_profiles (user_id, vehicle_type, bag_capacity_units) VALUES (u, 'cycle', 1);
  INSERT INTO trips (kind, bag_units_total) VALUES ('on_demand', 1) RETURNING id INTO trip;

  -- only one accepted offer per trip
  INSERT INTO trip_offers (trip_id, driver_id, round, status, expires_at) VALUES (trip, u, 1, 'accepted', now() + interval '1 minute');
  failed := false;
  BEGIN INSERT INTO trip_offers (trip_id, driver_id, round, status, expires_at) VALUES (trip, u, 2, 'accepted', now() + interval '1 minute');
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'two accepted offers on one trip were allowed'; END IF;

  -- driver penalty above Rs 50 is rejected
  failed := false;
  BEGIN INSERT INTO driver_penalties (driver_id, amount_paise) VALUES (u, 6000); EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'penalty above Rs 50 was accepted'; END IF;

  -- a confirmed penalty needs the explanation and investigation
  failed := false;
  BEGIN INSERT INTO driver_penalties (driver_id, amount_paise, status) VALUES (u, 2000, 'confirmed'); EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'confirmed penalty without steps was accepted'; END IF;

  -- a webhook event id can be stored only once
  INSERT INTO webhook_events (gateway, event_id, payload, signature_ok) VALUES ('cashfree', 'evt1', '{}', true);
  failed := false;
  BEGIN INSERT INTO webhook_events (gateway, event_id, payload, signature_ok) VALUES ('cashfree', 'evt1', '{}', true);
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'duplicate webhook event was accepted'; END IF;
END $$;

-- ---------- Test 5: every public table has RLS on ----------
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM pg_tables t JOIN pg_class c ON c.relname = t.tablename
   WHERE t.schemaname = 'public' AND NOT c.relrowsecurity;
  IF n > 0 THEN RAISE EXCEPTION '% tables have RLS off', n; END IF;
END $$;

SELECT 'ALL NIJOMART SCHEMA TESTS PASSED' AS result;
