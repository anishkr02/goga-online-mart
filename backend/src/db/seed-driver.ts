import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import { createPool } from './pool.js';
import { hashCredential } from '../services/credentials.js';

async function seed() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    !process.stdout.isTTY ||
    process.env.NODE_ENV !== 'development' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/nijomart_dev' ||
    url.search ||
    !['postgres:', 'postgresql:'].includes(url.protocol)
  )
    throw Error();
  const pool = createPool(url.href);
  try {
    const password = 'Nm7!' + randomBytes(12).toString('base64url');
    // Both inserts share one SQL statement. A collision must never approve an existing user.
    const result = await pool.query(
      `WITH demo AS (
         INSERT INTO users(phone,full_name,email,phone_verified_at,email_verified_at,password_hash,password_set_at)
         SELECT '+919000004706','Demo Driver','driver-4706@example.test',now(),now(),$1,now()
         WHERE EXISTS (SELECT 1 FROM zones WHERE name='NijoMart local demo 4G')
         ON CONFLICT DO NOTHING RETURNING id
       )
       INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units,status,approved_at)
       SELECT id,'bike',3,'approved',now() FROM demo`,
      [await hashCredential(password)],
    );
    if (!result.rowCount) {
      console.log('No changes. Check that the demo zone exists and the demo account is unused.');
      return;
    }
    console.log('Local demo driver 9000004706. Save this password privately. It is shown once.');
    console.log(password);
  } finally {
    await pool.end();
  }
}

seed().catch(() => {
  console.error(
    'Use an interactive terminal and a migrated local nijomart_dev demo in development.',
  );
  process.exitCode = 1;
});
