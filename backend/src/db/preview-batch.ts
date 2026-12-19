import 'dotenv/config';
import { createPool } from './pool.js';
import { evaluatePair, type PairScenario } from '../services/batch-preview.js';

async function bikeSettings(): Promise<PairScenario['config']> {
  const url = process.env.DATABASE_URL;
  if (!url || !['development', 'test'].includes(process.env.NODE_ENV ?? '') ||
      !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname) ||
      new URL(url).searchParams.has('host')) {
    throw new Error('Use a local development or test database for the preview');
  }
  const pool = createPool(url, { options: '-c default_transaction_read_only=on' });
  try {
    const { rows: [bike] } = await pool.query(`
      SELECT max_load_g, avg_speed_kmph::float8 AS speed, default_bag_units AS capacity, max_trip_m AS range_m,
        (SELECT jsonb_object_agg(key, value) FROM settings WHERE key LIKE 'batch.%' OR key='dispatch.preview_max_orders') AS limits
      FROM vehicle_config WHERE vehicle_type = 'bike'`);
    if (!bike?.limits) throw new Error('Missing bike or batch settings');
    return {
      speedKmh: bike.speed, capacity: bike.capacity, maxMeters: bike.range_m,
      maxOrders: Math.min(bike.limits['dispatch.preview_max_orders'], bike.limits['batch.max_orders']),
      bagMinutes: bike.limits['batch.max_minutes_in_bag'],
      detourMinutes: bike.limits['batch.max_detour_minutes'],
      distanceFactor: bike.limits['batch.straight_line_factor'], occupied: 0, occupiedG: 0, maxLoadG: bike.max_load_g, serviceSeconds: 60,
    };
  } finally {
    await pool.end();
  }
}

const config = await bikeSettings();
const now = Date.parse('2026-12-18T04:30:00Z');
const point = (lat: number) => ({ lat, lng: 94.5 });
const example: PairScenario['orders'][0] = {
  id: 'A', mode: 'window', hotFood: false, zone: 'demo', assigned: false,
  status: 'placed', payment: 'paid', totalGrams: 6000, handling: null, start: now, end: now + 3600000,
  pickups: [{ shop: 'S1', ready: true, ...point(27.502) }], drop: point(27.51),
};
const second = { ...example, id: 'B', pickups: [{ shop: 'S2', ready: true, ...point(27.504) }],
  drop: point(27.513) };
for (const [label, change] of Object.entries<Partial<typeof example>>({
  nearby: {}, bulky: { totalGrams: 10000 }, fragile: { handling: 'fragile' }, distant: { drop: point(27.56) }, late: { end: now + 60000 },
})) {
  const result = await evaluatePair({ now, config, driver: point(27.5), orders: [example, { ...second, ...change }] });
  console.log(JSON.stringify({ label, ...result }));
}
