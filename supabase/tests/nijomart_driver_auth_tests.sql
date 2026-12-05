-- Run on a scratch DB AFTER migrations 1, 2, and 3. Raises an exception on failure.
DO $$
DECLARE u uuid; failed boolean; bcrypt text := '$2b$12$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234';
        r record;
BEGIN
  -- commission seed (basis points) and MRP rule flags
  FOR r IN SELECT * FROM (VALUES
    ('grocery',0,false),('hot-food',500,false),('pharmacy',500,false),('fashion',800,false),
    ('beauty',300,true),('gifts-toys',500,false),('electronics',400,false),
    ('hardware',300,false),('books',200,false),('home',500,false)) v(slug,bp,zero)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM categories WHERE slug=r.slug AND commission_bp=r.bp AND commission_zero_at_mrp=r.zero) THEN
      RAISE EXCEPTION 'commission seed wrong for %', r.slug; END IF;
  END LOOP;

  INSERT INTO users (phone, email) VALUES ('+919000000101','d@example.com') RETURNING id INTO u;

  -- plain-text password is refused
  failed := false;
  BEGIN UPDATE users SET password_hash = 'mypassword123' WHERE id = u; EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'plain password accepted'; END IF;

  -- PIN without password is refused
  failed := false;
  BEGIN UPDATE users SET pin_hash = bcrypt WHERE id = u; EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'PIN without password accepted'; END IF;

  -- plain-text PIN is refused even with a password
  UPDATE users SET password_hash = bcrypt WHERE id = u;
  failed := false;
  BEGIN UPDATE users SET pin_hash = '1234' WHERE id = u; EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'plain PIN accepted'; END IF;
  UPDATE users SET pin_hash = bcrypt WHERE id = u;   -- hashed PIN with password is fine

  -- negative failed counters refused
  failed := false;
  BEGIN UPDATE users SET failed_login_count = -1 WHERE id = u; EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'negative failed count accepted'; END IF;

  -- verified email needs an email
  INSERT INTO users (phone) VALUES ('+919000000102');
  failed := false;
  BEGIN UPDATE users SET email_verified_at = now() WHERE phone = '+919000000102'; EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'verified email without email accepted'; END IF;

  -- email token: unique hash, expiry after creation
  INSERT INTO email_tokens (user_id, email, purpose, token_hash, expires_at) VALUES (u,'d@example.com','verify_email','h1', now()+interval '1 hour');
  failed := false;
  BEGIN INSERT INTO email_tokens (user_id, email, purpose, token_hash, expires_at) VALUES (u,'d@example.com','reset_password','h1', now()+interval '1 hour');
  EXCEPTION WHEN unique_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'duplicate token hash accepted'; END IF;
  failed := false;
  BEGIN INSERT INTO email_tokens (user_id, email, purpose, token_hash, expires_at) VALUES (u,'d@example.com','reset_password','h2', now()-interval '1 hour');
  EXCEPTION WHEN check_violation THEN failed := true; END;
  IF NOT failed THEN RAISE EXCEPTION 'already-expired token accepted'; END IF;

  -- settings exist
  IF (SELECT count(*) FROM settings WHERE key LIKE 'auth.%') <> 8 THEN RAISE EXCEPTION 'auth settings missing'; END IF;
  IF (SELECT value FROM settings WHERE key = 'auth.reset_emails_per_hour') <> '3'::jsonb THEN
    RAISE EXCEPTION 'reset email cap setting missing or invalid';
  END IF;
END $$;

-- every public table still has RLS on (includes email_tokens)
DO $$ DECLARE n integer; BEGIN
  SELECT count(*) INTO n FROM pg_tables t JOIN pg_class c ON c.relname=t.tablename
   WHERE t.schemaname='public' AND NOT c.relrowsecurity;
  IF n > 0 THEN RAISE EXCEPTION '% tables have RLS off', n; END IF; END $$;

SELECT 'DRIVER AUTH + COMMISSION TESTS PASSED' AS result;
