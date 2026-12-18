import { expect, it } from 'vitest';
import { evaluatePair, type PairScenario } from '../src/services/batch-preview.js';

const p = { lat: 27.5, lng: 94.5 };
const pickup = { ...p, shop: 'one', ready: true };
function fixture(): PairScenario {
  const order = {
    id: 'A', mode: 'window', zone: 'z', payment: 'paid', status: 'placed',
    assigned: false, hotFood: false, start: 0, end: 7200000, totalGrams: 7500, handling: null,
    pickups: [{ ...pickup }], drop: p,
  };
  return {
    now: 0, driver: p, orders: [order, { ...order, id: 'B', pickups: [{ ...pickup, shop: 'two' }] }],
    config: { maxOrders: 6, capacity: 3, occupied: 1, maxLoadG: 15000, occupiedG: 0, speedKmh: 25, maxMeters: null,
      distanceFactor: 1.3, bagMinutes: 45, detourMinutes: 10, serviceSeconds: 60 },
  };
}

it('merges shared shops and reserves one unit per ordinary order', async () => {
  const s = fixture();
  s.orders[0].pickups.push({ ...pickup, shop: 'two' });
  const before = structuredClone(s);
  const result = await evaluatePair(s);
  expect(s).toEqual(before);
  expect(result.compatible).toBe(true);
  if (!result.compatible) throw new Error(result.reasons.join());
  expect(result.capacity.required).toBe(2);
  expect(result.checked).toBe(5);
  const ids = result.route.stops.map(v => v.id);
  expect(ids).toHaveLength(4);
  expect(ids.indexOf('A')).toBeGreaterThan(ids.indexOf('one'));
  expect(ids.indexOf('A')).toBeGreaterThan(ids.indexOf('two'));
  expect(ids.indexOf('B')).toBeGreaterThan(ids.indexOf('two'));
});

it('reports all eligibility failures together', async () => {
  const s = fixture();
  Object.assign(s.orders[1], { mode: 'on_demand', zone: null, payment: 'pending', hotFood: true,
    assigned: true, status: 'cancelled', pickups: [], start: 7200000, end: 8000000 });
  s.config.maxOrders = 1;
  s.config.capacity = 1;
  expect((await evaluatePair(s)).reasons).toEqual([
    'already_dispatched', 'capacity', 'hot_food', 'no_overlap', 'not_active', 'not_ready',
    'not_scheduled', 'order_limit', 'outside_dispatch_window', 'unpaid', 'zone',
  ]);
});

it('allows B to finish first and waits until A opens', async () => {
  const s = fixture();
  s.orders[0].start = 1800000;
  s.orders[1].end = 1801000;
  const result = await evaluatePair(s);
  if (!result.compatible) throw new Error(result.reasons.join());
  expect(result.route.stops.at(-1)).toMatchObject({ id: 'A', eta: new Date(1800000).toISOString() });
});

it('includes approach in range and respects the exclusive slot end', async () => {
  const s = fixture();
  s.driver = { ...p, lat: 27.51 };
  s.config.maxMeters = 1000;
  expect((await evaluatePair(s)).reasons).toContain('original_vehicle_range');
  s.config.maxMeters = null;
  s.orders[1].end = 120000;
  expect((await evaluatePair(s)).reasons).toContain('missed_window');
});

it('accepts exactly ten extra minutes and rejects two seconds over', async () => {
  const s = fixture();
  s.config.serviceSeconds = 300;
  expect(await evaluatePair(s)).toMatchObject({ compatible: true, detourSeconds: 600 });
  s.config.serviceSeconds++;
  expect((await evaluatePair(s)).reasons).toContain('detour');
});

it('counts slot waiting in the 45-minute bag limit', async () => {
  const s = fixture();
  s.orders[0].start = s.orders[1].start = 1800000;
  s.orders[1].pickups = [{ ...pickup }];
  s.config.serviceSeconds = 450;
  expect(await evaluatePair(s)).toMatchObject({ compatible: true, route: { bagSeconds: 2700 } });
  s.config.serviceSeconds++;
  expect((await evaluatePair(s)).reasons).toContain('time_in_bag');
});

it('rejects overweight and special loads even if the route fits', async () => {
  const s = fixture();
  expect((await evaluatePair(s)).compatible).toBe(true);
  s.config.occupiedG = 1;
  s.orders[1].handling = 'oversized';
  expect((await evaluatePair(s)).reasons).toEqual(['special_handling','weight_limit']);
});

it('excludes oversized searches and invalid input', async () => {
  const s = fixture();
  s.orders[0].pickups = Array.from({ length: 6 }, (_, i) => ({ ...pickup, shop: String(i) }));
  expect((await evaluatePair(s)).reasons).toContain('search_limit');
  s.config.speedKmh = 0;
  await expect(evaluatePair(s)).rejects.toThrow();
});
