import { expect, it } from 'vitest';
import { evaluatePair, type PairScenario } from '../src/services/batch-preview.js';

function pair(): PairScenario {
  const point = { lat: 0, lng: 0 };
  const order = {
    id: 'first', mode: 'window', zone: 'pilot', payment: 'paid', status: 'placed',
    assigned: false, hotFood: false, start: 0, end: 3600000,
    totalGrams: 5000, handling: null, drop: { ...point, lng: 0.002 },
    pickups: [{ ...point, shop: 'shop', ready: true }],
  };
  return {
    now: 0, driver: point, orders: [order, { ...order, id: 'second' }],
    config: { maxOrders: 6, capacity: 2, occupied: 0, maxLoadG: 10000, occupiedG: 0,
      speedKmh: 25, maxMeters: 3000, distanceFactor: 1.3,
      bagMinutes: 45, detourMinutes: 10, serviceSeconds: 60 },
  };
}

it('rejects larger batches despite legacy settings and respects a lower pilot cap', async () => {
  const s = pair();
  await expect(evaluatePair(s)).resolves.toMatchObject({compatible:true});
  s.orders.push({...s.orders[0], id:'third'});
  await expect(evaluatePair(s)).rejects.toThrow();
  s.orders.pop();
  s.config.maxOrders = 1;
  await expect(evaluatePair(s)).resolves.toMatchObject({compatible:false,reasons:['order_limit']});
});

it('isolates concurrent previews at the weight boundary and leaves shared inputs unchanged', async () => {
  const s = pair();
  const original = structuredClone(s);
  const variants = [{}, {assigned:true}, {hotFood:true}, {mode:'on_demand'}, {totalGrams:5001}];
  const expected = [undefined, 'already_dispatched', 'hot_food', 'not_scheduled', 'weight_limit'];
  const checks = await Promise.all(Array.from({length:500}, (_,i) => evaluatePair({
    ...s, orders:[s.orders[0], {...s.orders[1], ...variants[i%variants.length]}],
  })));
  checks.forEach((result,i)=>{
    const reason = expected[i%expected.length];
    expect(result.compatible).toBe(!reason);
    if(reason) expect(result.reasons).toContain(reason);
    else expect(result).toEqual(checks[0]);
  });
  expect(s).toEqual(original);
});
