import { describe, expect, it } from 'vitest';
import {
  commissionPaise,
  deliveryFeePaise,
  deliveryMarginPaise,
  driverEarningPaise,
  gstPaise,
  orderTotals,
  platformFeePaise,
} from '../src/pricing/fees.js';
import {
  distanceKey,
  FakeProvider,
  StraightLineProvider,
} from '../src/pricing/distance.js';
import { parsePricingRules } from '../src/pricing/rules.js';
import { pointInPolygon } from '../src/pricing/zones.js';

const rules = parsePricingRules({
  window: {
    in_base_paise: 1500,
    in_base_m: 750,
    in_step_m: 250,
    in_step_paise: 500,
    out_base_paise: 2500,
    out_base_m: 1250,
    out_step_m: 750,
    out_step_paise: 500,
  },
  on_demand: {
    in_base_paise: 4000,
    in_base_m: 750,
    in_step_m: 250,
    in_step_paise: 500,
    out_base_paise: 5000,
    out_base_m: 1250,
    out_step_m: 750,
    out_step_paise: 1000,
  },
  platform_fee: { min_paise: 900, percent_bp: 100, cap_paise: 4000 },
  gst_bp: 1800,
  driver_share_bp: 8000,
  extra_pickup_fee_paise: 0,
  reward: {
    orders_needed: 7,
    min_basket_paise: 15000,
    max_per_30_days: 2,
    expiry_days: 10,
    value_cap_paise: { window: 4000, on_demand: 8000 },
  },
});

describe('pure pricing functions', () => {
  it('validates pricing rules and rejects missing or unknown keys', () => {
    const raw = {
      window: rules.window,
      on_demand: rules.on_demand,
      platform_fee: rules.platform_fee,
      gst_bp: rules.gst_bp,
      driver_share_bp: rules.driver_share_bp,
      extra_pickup_fee_paise: rules.extra_pickup_fee_paise,
      reward: rules.reward,
    };
    expect(() => parsePricingRules(raw)).not.toThrow();
    expect(() => parsePricingRules({ ...raw, surprise: 1 })).toThrow();
    const { reward: _reward, ...missing } = raw;
    expect(() => parsePricingRules(missing)).toThrow();
  });

  it('matches every SQL reference and guide delivery-fee vector', () => {
    const vectors: Array<[ 'window' | 'on_demand', number, boolean, number ]> = [
      ['window', 500, true, 1500],
      ['window', 750, true, 1500],
      ['window', 1000, true, 2000],
      ['window', 1010, true, 2500],
      ['window', 1250, true, 2500],
      ['window', 1770, true, 3000],
      ['window', 1500, false, 3000],
      ['window', 2000, false, 3000],
      ['window', 2500, false, 3500],
      ['window', 3000, false, 4000],
      ['window', 4000, false, 4500],
      ['window', 5000, false, 5000],
      ['window', 6000, false, 6000],
      ['window', 7000, false, 6500],
      ['on_demand', 500, true, 4000],
      ['on_demand', 750, true, 4000],
      ['on_demand', 1000, true, 4500],
      ['on_demand', 1250, true, 5000],
      ['on_demand', 1770, true, 6000],
      ['on_demand', 1500, false, 6000],
      ['on_demand', 2000, false, 6000],
      ['on_demand', 2500, false, 7000],
      ['on_demand', 3000, false, 8000],
      ['on_demand', 4000, false, 9000],
      ['on_demand', 5000, false, 10000],
      ['on_demand', 6000, false, 12000],
      ['on_demand', 7000, false, 13000],
    ];

    for (const [mode, distance, town, expected] of vectors) {
      expect(deliveryFeePaise(rules, mode, distance, town)).toBe(expected);
    }
    expect(deliveryFeePaise(rules, 'window', 1001, true)).toBe(2500);
  });

  it('matches platform/GST references and rounds GST halves up', () => {
    const vectors: Array<[number, number]> = [
      [30000, 900],
      [90000, 900],
      [95000, 950],
      [150000, 1500],
      [250000, 2500],
      [400000, 4000],
      [500000, 4000],
    ];
    for (const [basket, expected] of vectors) {
      expect(platformFeePaise(rules, basket)).toBe(expected);
    }
    expect(gstPaise(rules, 900, 2000)).toBe(522);
    expect(gstPaise(rules, 25, 0)).toBe(5);
    // Exact integer arithmetic: floor((9,007,199,253,740,997 * 1,800 + 5,000) / 10,000).
    expect(gstPaise(rules, 9_007_199_253_740_997, 0)).toBe(1_621_295_865_673_379);
  });

  it('computes driver earning and full-fee margin in integer paise', () => {
    expect(driverEarningPaise(rules, 2000)).toBe(1600);
    expect(deliveryMarginPaise(rules, 2000)).toBe(400);
  });

  it('rounds straight-line distances up and supports deterministic fake distances', async () => {
    const from = { lat: 0, lng: 0 };
    const to = { lat: 0, lng: 0.01 };
    const straightLine = await new StraightLineProvider(1.3).distance(from, to);
    expect(straightLine.source).toBe('fallback_straight_line_x1_3');
    expect(Number.isInteger(straightLine.meters)).toBe(true);

    const fake = new FakeProvider(
      new Map([[distanceKey(from, to), { meters: 749, source: 'maps' }]]),
    );
    await expect(fake.distance(from, to)).resolves.toEqual({
      meters: 749,
      source: 'maps',
    });
  });

  it('checks GeoJSON polygons using [longitude, latitude] coordinates', () => {
    const polygon = {
      type: 'Polygon' as const,
      coordinates: [[[94, 27], [95, 27], [95, 28], [94, 28], [94, 27]]],
    };
    expect(pointInPolygon({ lat: 27.5, lng: 94.5 }, polygon)).toBe(true);
    expect(pointInPolygon({ lat: 28.5, lng: 94.5 }, polygon)).toBe(false);
  });

  it('calculates commission per line and exempts flagged items priced at MRP', () => {
    const zeroAtMrp = { commission_bp: 500, commission_zero_at_mrp: true };
    const regular = { commission_bp: 500, commission_zero_at_mrp: false };
    expect(commissionPaise(30000, zeroAtMrp, 30000, 30000)).toBe(0);
    expect(commissionPaise(30000, regular, 30000, 30000)).toBe(1500);
    expect(commissionPaise(1, regular, 1, 100)).toBe(0);
    expect(
      commissionPaise(1, regular, 1, 100) +
        commissionPaise(1, regular, 1, 100),
    ).toBe(0);
    expect(() => commissionPaise(101, regular, 101, 100)).toThrow(/MRP/);
  });

  it('returns totals accepted by the order constraints and rejects invalid discounts', () => {
    expect(
      orderTotals({
        itemsTotal: 30000,
        platformFee: 900,
        deliveryFee: 2000,
        gst: 522,
      }),
    ).toMatchObject({ total: 33422 });
    expect(
      orderTotals({
        itemsTotal: 30000,
        platformFee: 900,
        deliveryFee: 2000,
        extraPickupFee: 500,
        gst: 522,
      }).total,
    ).toBe(33422);
    expect(() =>
      orderTotals({
        itemsTotal: 30000,
        platformFee: 900,
        deliveryFee: 2000,
        deliveryDiscount: 2001,
        gst: 522,
      }),
    ).toThrow(/discount/);
    expect(() =>
      orderTotals({
        itemsTotal: 30000,
        platformFee: 900,
        deliveryFee: 1000,
        extraPickupFee: 1001,
        gst: 360,
      }),
    ).toThrow(/extra pickup fee/);
  });
});
