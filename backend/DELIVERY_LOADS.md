# Delivery loads and the Stage 6B.1 boundary

Apply migration 20 before starting the new backend. Existing listings stay visible. Pre-upgrade quotes must be refreshed. Inspect pending orders and fill in missing packed weights before rollout. Orders in transit keep their assignment. A pre-upgrade offer cannot be accepted without a resolvable load. Dispatch and manual assignment can snapshot an older order once its catalogue data is complete.

## Seller and admin

Use GET /seller/categories for the current rule. Supply packedWeightG in whole grams for one selling unit, including packaging. For example a pack of six is one unit. Never infer mass from a label or assume one litre weighs one kilogram.

- standard uses the category estimate unless the seller supplies a packed weight. Initial estimates are fashion 300 g, books 500 g, pharmacy 100 g, beauty 250 g and hot food 500 g. These are pilot assumptions.
- weight_based requires a positive packed weight to publish. Grocery, hardware, general electronics, home, gifts and unconfigured categories use this rule.
- special requires both a weight and handling. Use oversized, fragile, long_load or goods_vehicle. Selecting handling on any product also makes that product special. Mark refrigerators and long rods explicitly when they share a broad category. No automatic dispatch for these items.

Inactive drafts can omit measurements. GET /admin/delivery-rules lists categories and vehicle limits. A freshly verified super admin can PATCH /admin/delivery-rules/categories/{id} or /admin/delivery-rules/vehicles/{vehicleType} with expected, value and reason. Stale changes return 409. Changes are audited. Category values contain deliveryClass and defaultWeightG (null for nonstandard). Vehicle values are grams. Validate initial cycle 8000, bike and scooty 15000, tum_tum 60000 against physical equipment before pilot use.

## Checkout and dispatch

The backend calculates load from stored data. POST /quotes returns load.lines, totalGrams, estimated trip count and vehicles eligible by weight. Confirm load.checkoutAllowed before enabling payment. Check actual availability, distance and driver eligibility separately. A changed snapshot invalidates checkout. The former 99-unit ceiling is removed. Stock, 50 cart lines and numeric storage bounds still apply.

- single_trip can be placed. One slot per order regardless of shop count. Vehicle weight is checked again at offer and acceptance.
- multiple_trips is an estimate only. Pack whole units heaviest first on the highest capacity vehicle, filling the current trip before opening another. This may use more trips than an optimal packing. Each additional trip adds one base delivery fee before GST. Charge extra shop pickup fees once. No funds or stock are taken.
- manual_review indicates special handling or an indivisible unit too large for the fleet. additionalTripFeePaise is null. The quoted total excludes unknown transport costs and cannot be paid.

Split fulfilment, individual trip pay, independent proofs, cancellations and reconciliation are still required before charging multi-trip orders. Live batching remains off. Use npm run batch:preview in backend for the synthetic weight and route examples.
