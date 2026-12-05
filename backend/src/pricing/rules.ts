import { z } from 'zod';

const safeNonnegativeInteger = z
  .number()
  .int()
  .nonnegative()
  .refine((value) => Number.isSafeInteger(value), 'must be a safe integer');
const safePositiveInteger = z
  .number()
  .int()
  .positive()
  .refine((value) => Number.isSafeInteger(value), 'must be a safe integer');
const safeBasisPoints = z
  .number()
  .int()
  .min(0)
  .max(10_000)
  .refine((value) => Number.isSafeInteger(value), 'must be a safe integer');

const deliveryRuleBandSchema = z
  .object({
    in_base_paise: safeNonnegativeInteger,
    in_base_m: safePositiveInteger,
    in_step_m: safePositiveInteger,
    in_step_paise: safeNonnegativeInteger,
    out_base_paise: safeNonnegativeInteger,
    out_base_m: safePositiveInteger,
    out_step_m: safePositiveInteger,
    out_step_paise: safeNonnegativeInteger,
  })
  .strict();

export const pricingRulesSchema = z
  .object({
    window: deliveryRuleBandSchema,
    on_demand: deliveryRuleBandSchema,
    platform_fee: z
      .object({
        min_paise: safeNonnegativeInteger,
        percent_bp: safeNonnegativeInteger,
        cap_paise: safeNonnegativeInteger,
      })
      .strict(),
    gst_bp: safeNonnegativeInteger,
    driver_share_bp: safeBasisPoints,
    extra_pickup_fee_paise: safeNonnegativeInteger,
    reward: z
      .object({
        orders_needed: safePositiveInteger,
        min_basket_paise: safeNonnegativeInteger,
        max_per_30_days: safeNonnegativeInteger,
        expiry_days: safePositiveInteger,
        value_cap_paise: z
          .object({
            window: safeNonnegativeInteger,
            on_demand: safeNonnegativeInteger,
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

export type PricingRules = z.infer<typeof pricingRulesSchema>;
export type DeliveryMode = 'window' | 'on_demand';

export function parsePricingRules(value: unknown): PricingRules {
  return pricingRulesSchema.parse(value);
}
