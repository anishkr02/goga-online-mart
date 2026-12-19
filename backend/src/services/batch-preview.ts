import { z } from 'zod';
import { StraightLineProvider } from '../pricing/distance.js';

const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const id = z.string().trim().min(1);
const time = z.number().int().min(0).max(8e15);
const order = z.object({
  id, zone: id.nullable(), mode: z.string(), status: z.string(), payment: z.string(),
  hotFood: z.boolean(), assigned: z.boolean(), start: time, end: time,
  totalGrams: z.number().int().positive().safe(), handling: id.nullable(),
  pickups: z.array(point.extend({ shop: id, ready: z.boolean() })),
  drop: point,
});
const positive = z.number().int().positive().safe();
const config = z.object({
  // A larger legacy ceiling must never expand the pilot beyond two.
  maxOrders: positive.transform(value => Math.min(value, 2)), bagMinutes: positive, detourMinutes: z.number().int().nonnegative(),
  distanceFactor: z.number().finite().min(1), speedKmh: z.number().finite().positive(),
  maxMeters: positive.nullable(), capacity: positive, occupied: z.number().int().nonnegative(),
  maxLoadG: positive, occupiedG: z.number().int().nonnegative().safe(),
  serviceSeconds: z.number().int().min(0).max(3600),
});
const scenario = z.object({
  now: time, driver: point, orders: z.tuple([order, order]), config,
});

export type PairScenario = z.infer<typeof scenario>;
type Order = z.infer<typeof order>;
type Stop = {
  kind: 'pickup' | 'drop';
  id: string;
  point: z.infer<typeof point>;
  after: string[];
  start: number;
  end: number;
};
type Visit = Pick<Stop, 'kind' | 'id'> & { legMeters: number; eta: string; complete: string };
type Route = {
  stops: Visit[];
  meters: number;
  workSeconds: number;
  elapsedSeconds: number;
  bagSeconds: number;
};

function stopsFor(orders: Order[]): Stop[] {
  const shops = new Map<string, Stop>();
  for (const item of orders) {
    for (const p of item.pickups) {
      const earlier = shops.get(p.shop);
      if (earlier && (earlier.point.lat !== p.lat || earlier.point.lng !== p.lng))
        throw new Error('Inconsistent location for shared shop');
      shops.set(p.shop, { kind: 'pickup', id: p.shop, point: p, after: [], start: 0, end: Infinity });
    }
  }
  return [...shops.values(), ...orders.map(o => ({
    kind: 'drop' as const, id: o.id, point: o.drop, after: o.pickups.map(p => p.shop),
    start: o.start, end: o.end,
  }))];
}

// The exhaustive search is deliberately bounded to six distinct shops plus two drops.
// Shared shops are visited once. Each customer must follow all of their own pickups.
async function search(input: PairScenario, orders: Order[], standalone?: Route) {
  const { config: c, now } = input;
  const stops = stopsFor(orders);
  const provider = new StraightLineProvider(c.distanceFactor);
  const locations = [...stops.map(s => s.point), input.driver];
  const distances = await Promise.all(locations.map(from =>
    Promise.all(locations.map(async to => (await provider.distance(from, to)).meters))));
  const picked = new Set<string>();
  const path: Visit[] = [];
  const used = new Set<number>();
  const failures = new Set<string>();
  let best: Route | undefined;
  let checked = 0;
  let feasible = 0;

  function visit(from: number, clock: number, meters: number, work: number, first: number | null,
                 missed: boolean) {
    if (path.length === stops.length) {
      checked++;
      const bagSeconds = (clock - first!) / 1000;
      const elapsedSeconds = (clock - now) / 1000;
      const problems: string[] = [];
      if (missed) problems.push('missed_window');
      if (bagSeconds > c.bagMinutes * 60) problems.push('time_in_bag');
      if (c.maxMeters !== null && meters > c.maxMeters) problems.push('vehicle_range');
      // Waiting for a window must neither hide a long detour nor delay the route beyond the cap.
      if (standalone && Math.max(work - standalone.workSeconds,
          elapsedSeconds - standalone.elapsedSeconds) > c.detourMinutes * 60) problems.push('detour');
      for (const problem of problems) failures.add(problem);
      if (problems.length) return;
      feasible++;
      if (!best || elapsedSeconds < best.elapsedSeconds ||
          (elapsedSeconds === best.elapsedSeconds && meters < best.meters)) {
        best = { stops: path.slice(), meters, workSeconds: work, elapsedSeconds, bagSeconds };
      }
      return;
    }
    for (const [index, stop] of stops.entries()) {
      if (used.has(index) || !stop.after.every(shop => picked.has(shop))) continue;
      const leg = distances[from]![index]!;
      const seconds = Math.ceil(leg * 3.6 / c.speedKmh);
      const eta = Math.max(clock + seconds * 1000, stop.start);
      const complete = eta + c.serviceSeconds * 1000;
      used.add(index);
      if (stop.kind === 'pickup') picked.add(stop.id);
      path.push({ kind: stop.kind, id: stop.id, legMeters: leg,
        eta: new Date(eta).toISOString(), complete: new Date(complete).toISOString() });
      visit(index, complete, meters + leg, work + seconds + c.serviceSeconds,
        first ?? eta, missed || complete >= stop.end);
      path.pop();
      if (stop.kind === 'pickup') picked.delete(stop.id);
      used.delete(index);
    }
  }
  visit(stops.length, now, 0, 0, null, false);
  return { best: best as Route | undefined, checked, feasible, failures: [...failures].sort() };
}

export async function evaluatePair(raw: PairScenario) {
  const input = scenario.parse(raw);
  const { now, config: c, orders } = input;
  const [a, b] = orders;
  const required = orders.length;
  const capacity = { required, available: c.capacity - c.occupied, total: c.capacity,
    requiredG: a.totalGrams + b.totalGrams, availableG: c.maxLoadG - c.occupiedG };
  const reasons = new Set<string>();
  if (a.id === b.id) reasons.add('duplicate_order');
  if (c.maxOrders < 2) reasons.add('order_limit');
  if (required > capacity.available) reasons.add('capacity');
  if (capacity.requiredG > capacity.availableG) reasons.add('weight_limit');
  if (a.handling || b.handling) reasons.add('special_handling');
  if (!a.zone || a.zone !== b.zone) reasons.add('zone');
  if (Math.max(a.start, b.start) >= Math.min(a.end, b.end)) reasons.add('no_overlap');
  for (const o of orders) {
    if (o.mode !== 'window') reasons.add('not_scheduled');
    if (o.hotFood) reasons.add('hot_food');
    if (o.status !== 'placed') reasons.add('not_active');
    if (!['paid', 'partially_refunded'].includes(o.payment)) reasons.add('unpaid');
    if (o.assigned) reasons.add('already_dispatched');
    if (o.pickups.length === 0 || o.pickups.some(p => !p.ready)) reasons.add('not_ready');
    if (now >= o.end || o.start > now + 1800000) reasons.add('outside_dispatch_window');
  }
  if (new Set(orders.flatMap(o => o.pickups.map(p => p.shop))).size > 6) reasons.add('search_limit');
  const reject = (issues: string[], checked = 0) => ({
    compatible: false as const, reasons: issues, capacity, checked, feasible: 0,
  });
  if (reasons.size) return reject([...reasons].sort());

  const solo = await search(input, [a]);
  if (!solo.best) return reject(solo.failures.map(reason => 'original_' + reason));
  const pair = await search(input, orders, solo.best);
  if (!pair.best) return reject(pair.failures, pair.checked);
  return {
    compatible: true as const, reasons: [], capacity, checked: pair.checked, feasible: pair.feasible,
    original: solo.best, route: pair.best,
    detourSeconds: Math.max(0, pair.best.workSeconds - solo.best.workSeconds,
      pair.best.elapsedSeconds - solo.best.elapsedSeconds),
  };
}
