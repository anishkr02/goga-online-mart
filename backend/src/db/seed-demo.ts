import 'dotenv/config';
import { createPool } from './pool.js';

const samples = [
  {
    name: 'Bazar Pantry',
    phone: '+919000004701',
    lat: 27.5004,
    lng: 94.5002,
    items: [
      ['Joha rice', 'grocery', '1 kg', 9800, 24],
      ['Assam tea', 'grocery', '250 g', 14500, 16],
      ['Mustard oil', 'grocery', '1 L', 18500, 0],
      ['Masoor dal', 'grocery', '500 g', 6200, 7],
    ],
  },
  {
    name: 'Riverbank Books',
    phone: '+919000004702',
    lat: 27.501,
    lng: 94.501,
    items: [
      ['Ruled notebook', 'books', '160 pages', 6500, 28],
      ['Graph paper', 'books', '10 sheets', 3000, 10],
      ['Blue pens', 'books', 'Pack of 3', 4500, 9],
      ['Drawing book', 'books', 'A4', 8500, 12],
    ],
  },
  {
    name: 'Evening Kitchen',
    phone: '+919000004703',
    lat: 27.498,
    lng: 94.499,
    items: [['Vegetable thali', 'hot-food', '1 serving', 13500, 5]],
  },
] as const;

async function seed() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (
    process.env.NODE_ENV !== 'development' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.pathname !== '/nijomart_dev' ||
    url.search ||
    !['postgres:', 'postgresql:'].includes(url.protocol)
  )
    throw Error('Use a local nijomart_dev database in development');
  const pool = createPool(url.href);
  try {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT pg_advisory_xact_lock(47002)');
      const name = 'NijoMart local demo 4G';
      const prior = await c.query('SELECT id FROM zones WHERE name=$1', [name]);
      if (prior.rowCount) {
        await c.query('ROLLBACK');
        console.log('Demo already present. No rows changed.');
        return;
      }
      if ((await c.query('SELECT 1 FROM zones UNION ALL SELECT 1 FROM shops LIMIT 1')).rowCount)
        throw Error('Use an isolated local database without shops or zones');
      const polygon = {
        type: 'Polygon',
        coordinates: [
          [
            [94.46, 27.46],
            [94.54, 27.46],
            [94.54, 27.54],
            [94.46, 27.54],
            [94.46, 27.46],
          ],
        ],
      };
      const zone = (
        await c.query(
          'INSERT INTO zones(name,polygon,is_town_core,max_distance_window_m,max_distance_on_demand_m,max_distance_food_m) VALUES($1,$2,true,7000,8000,4000) RETURNING id',
          [name, polygon],
        )
      ).rows[0].id;
      for (const [index, s] of samples.entries()) {
        const user = (
          await c.query('INSERT INTO users(phone,full_name) VALUES($1,$2) RETURNING id', [
            s.phone,
            'Demo seller ' + (index + 1),
          ])
        ).rows[0].id;
        const shop = (
          await c.query(
            `INSERT INTO shops(seller_user_id,name,phone,address_text,lat,lng,zone_id,onboarding_status,is_open)
 VALUES($1,$2,$3,'Demo market road',$4,$5,$6,'approved',$7) RETURNING id`,
            [user, s.name, s.phone, s.lat, s.lng, zone, index !== 2],
          )
        ).rows[0].id;
        await c.query(
          "INSERT INTO shop_members(shop_id,user_id,member_role) VALUES ($1,$2,'owner')",
          [shop, user],
        );
        for (const [label, slug, unit, price, quantity] of s.items) {
          const p = await c.query(
            `INSERT INTO products(shop_id,category_id,name,unit_label,price_paise,packed_weight_g)
 SELECT $1,id,$2,$3,$4,$6 FROM categories WHERE slug=$5 RETURNING id`,
            [shop, label, unit, price, slug, new Map<string,number>([
              ['1 kg',1020],['250 g',260],['1 L',1000],['500 g',510],
            ]).get(unit) ?? null],
          );
          if (!p.rowCount) throw Error('Missing category ' + slug);
          const product = p.rows[0].id;
          const changed = await c.query(
            'UPDATE inventory SET quantity_available=$1 WHERE product_id=$2',
            [quantity, product],
          );
          if (!changed.rowCount) throw Error('Missing inventory trigger');
          if (quantity)
            await c.query(
              "INSERT INTO inventory_movements(product_id,actor_id,movement_type,available_delta,reserved_delta,available_after,reserved_after,note) VALUES($1,$2,'adjust',$3,0,$3,0,'Initial local demo stock')",
              [product, user, quantity],
            );
        }
      }
      await c.query('COMMIT');
      console.log('Created three demo shops and nine products near 27.5, 94.5.');
    } catch (err) {
      await c.query('ROLLBACK');
      throw err;
    } finally {
      c.release();
    }
  } finally {
    await pool.end();
  }
}
seed().catch((e) => {
  console.error('Demo seed refused.', e instanceof TypeError ? 'Check DATABASE_URL' : e.message);
  process.exitCode = 1;
});
