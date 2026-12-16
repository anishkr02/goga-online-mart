import type { Pool } from 'pg';
import { generateOpaqueToken, hmacSha256Hex } from '../../src/services/crypto.js';

// Pre-authenticated fixture only. Login and TOTP are exercised separately.
export async function adminSession(pool: Pool, pepper: string, userId: string, ms = Date.now()) {
  const token = 'adm.' + generateOpaqueToken();
  await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [userId]);
  await pool.query(
    `INSERT INTO admin_accounts(user_id,email,password_hash,totp_ciphertext,last_counter,is_super)
 VALUES ($1,$2,'fixture','fixture',0,true)`,
    [userId, userId + '@example.test'],
  );
  await pool.query(
    `INSERT INTO admin_sessions(user_id,token_hash,created_at,last_seen_at,verified_at,expires_at)
 VALUES($1,$2,$3,$3,$3,$4)`,
    [userId, hmacSha256Hex(pepper, token), new Date(ms), new Date(ms + 3600000)],
  );
  return token;
}
