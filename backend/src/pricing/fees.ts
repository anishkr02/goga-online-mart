import type { DeliveryMode, PricingRules } from './rules.js';

function assertNonnegativeInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a nonnegative safe integer`);
  }
}

function safeNumber(value: bigint, name: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) {
    throw new RangeError(`${name} exceeds the safe integer range`);
  }
  return result;
}

function startedSteps(distanceM: number, baseM: number, stepM: number): bigint {
  const distance = BigInt(distanceM);
  const base = BigInt(baseM);
  const excess = distance > base ? distance - base : 0n;
  const step = BigInt(stepM);
  return excess === 0n ? 0n : (excess + step - 1n) / step;
}

function modeFee(rules: PricingRules, mode: DeliveryMode, distanceM: number, direction: 'in' | 'out'): bigint {
  const band = rules[mode];
  if (direction === 'in') {
    return BigInt(band.in_base_paise) +
      BigInt(band.in_step_paise) * startedSteps(distanceM, band.in_base_m, band.in_step_m);
  }
  return BigInt(band.out_base_paise) +
    BigInt(band.out_step_paise) * startedSteps(distanceM, band.out_base_m, band.out_step_m);
}

export function deliveryFeePaise(
  rules: PricingRules,
  mode: DeliveryMode,
  distanceM: number,
  townPricing: boolean,
): number {
  assertNonnegativeInteger(distanceM, 'distanceM');
  const outFee = modeFee(rules, mode, distanceM, 'out');
  const fee = townPricing
    ? (modeFee(rules, mode, distanceM, 'in') < outFee
        ? modeFee(rules, mode, distanceM, 'in')
        : outFee)
    : outFee;
  return safeNumber(fee, 'delivery fee');
}

export function platformFeePaise(rules: PricingRules, basketPaise: number): number {
  assertNonnegativeInteger(basketPaise, 'basketPaise');
  const raw = (BigInt(basketPaise) * BigInt(rules.platform_fee.percent_bp)) / 10_000n;
  const fee = raw < BigInt(rules.platform_fee.min_paise)
    ? BigInt(rules.platform_fee.min_paise)
    : raw;
  return safeNumber(
    fee > BigInt(rules.platform_fee.cap_paise)
      ? BigInt(rules.platform_fee.cap_paise)
      : fee,
    'platform fee',
  );
}

export function gstPaise(
  rules: PricingRules,
  platformFee: number,
  deliveryFee: number,
): number {
  assertNonnegativeInteger(platformFee, 'platformFee');
  assertNonnegativeInteger(deliveryFee, 'deliveryFee');
  const taxable = BigInt(platformFee) + BigInt(deliveryFee);
  return safeNumber(
    (taxable * BigInt(rules.gst_bp) + 5_000n) / 10_000n,
    'GST',
  );
}

export function driverEarningPaise(rules: PricingRules, fullDeliveryFee: number): number {
  assertNonnegativeInteger(fullDeliveryFee, 'fullDeliveryFee');
  return safeNumber(
    (BigInt(fullDeliveryFee) * BigInt(rules.driver_share_bp)) / 10_000n,
    'driver earning',
  );
}

export function deliveryMarginPaise(rules: PricingRules, fullDeliveryFee: number): number {
  return fullDeliveryFee - driverEarningPaise(rules, fullDeliveryFee);
}

export interface CommissionCategory {
  commission_bp: number;
  commission_zero_at_mrp: boolean;
}

export function commissionPaise(
  linePaise: number,
  category: CommissionCategory,
  unitPricePaise: number,
  mrpPaise: number | null,
): number {
  assertNonnegativeInteger(linePaise, 'linePaise');
  assertNonnegativeInteger(unitPricePaise, 'unitPricePaise');
  assertNonnegativeInteger(category.commission_bp, 'commission_bp');
  if (
    category.commission_bp < 0 ||
    category.commission_bp > 10_000
  ) {
    throw new RangeError('commission_bp must be an integer from 0 to 10000');
  }
  if (mrpPaise !== null) {
    assertNonnegativeInteger(mrpPaise, 'mrpPaise');
  }
  if (mrpPaise !== null && unitPricePaise > mrpPaise) {
    throw new RangeError('unit price cannot exceed MRP');
  }
  if (
    category.commission_zero_at_mrp &&
    mrpPaise !== null &&
    unitPricePaise === mrpPaise
  ) {
    return 0;
  }
  return safeNumber(
    (BigInt(linePaise) * BigInt(category.commission_bp)) / 10_000n,
    'commission',
  );
}

export interface OrderTotalsInput {
  itemsTotal: number;
  platformFee: number;
  deliveryFee: number;
  extraPickupFee?: number;
  deliveryDiscount?: number;
  gst: number;
}

export interface OrderTotals extends OrderTotalsInput {
  extraPickupFee: number;
  deliveryDiscount: number;
  total: number;
}

export function orderTotals({
  itemsTotal,
  platformFee,
  deliveryFee,
  extraPickupFee = 0,
  deliveryDiscount = 0,
  gst,
}: OrderTotalsInput): OrderTotals {
  for (const [name, value] of Object.entries({
    itemsTotal,
    platformFee,
    deliveryFee,
    extraPickupFee,
    deliveryDiscount,
    gst,
  })) {
    assertNonnegativeInteger(value, name);
  }
  if (deliveryDiscount > deliveryFee) {
    throw new RangeError('delivery discount exceeds delivery fee');
  }
  if (extraPickupFee > deliveryFee) {
    throw new RangeError('extra pickup fee exceeds delivery fee');
  }
  const total = safeNumber(
    BigInt(itemsTotal) +
      BigInt(platformFee) +
      BigInt(deliveryFee) -
      BigInt(deliveryDiscount) +
      BigInt(gst),
    'order total',
  );
  return {
    itemsTotal,
    platformFee,
    deliveryFee,
    extraPickupFee,
    deliveryDiscount,
    gst,
    total,
  };
}
