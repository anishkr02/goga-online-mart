# NijoMart project guide

NijoMart connects customers, local shops and delivery partners through a shared API. This guide describes the intended V1 operating rules. Check the [roadmap](ROADMAP.md) for implementation status and the [backend guide](../backend/README.md) for setup.

## 1. System overview

- The TypeScript API owns authentication, pricing, orders, dispatch, payments and access checks. PostgreSQL stores business records, ledger postings and audit events.
- The web development workspace provides market, customer account, seller, driver and admin views under `/connected`. The [driver app](../driver-app/README.md) also supports native builds.
- API contracts come from [OpenAPI](../backend/OPENAPI.md). Run `npm run openapi -- --web` from the backend after changing operations.
- Use synthetic data and mock payments for local testing. Keep provider credentials, OTPs, authenticator keys, payment references and personal contact information out of documentation and version control.

## 2. V1 operating rules

### 2.1 Pricing

| Topic | Decision |
|---|---|
| Platform fee | Higher of **₹9** and **1% of basket**, capped at **₹40**, plus **18% GST**. The 1% only matters above ₹900. |
| GST | 18% on platform fee **and** delivery fee. GST collected is government money, kept in its own ledger account, never profit. GST on a free-reward delivery, on commission and on hot food: **CA to confirm.** |
| Minimum order | **None.** |
| Delivery fee | Two modes, formula in section 3. Quote computed once at checkout on the server, valid 10 minutes, rebuilt if address, pin, mode or cart changes. Order stores raw distance, billed distance, mode, fee and rule version. |
| Max distance | A **setting per zone** (one zone up to 7 km, others probably under 5 km). The zone of the customer's delivery pin applies. Formula is the same everywhere. |
| Driver share | **80%** of the full (undiscounted) delivery fee. Platform keeps 20%. The driver sees the earning before accepting. |
| Multi-shop | One checkout, sub-orders per shop, **no shop limit, no extra charge.** Fee is billed on the farthest shop's distance to the customer. Capacity and product restrictions still apply. Setting `extra_pickup_fee` exists, default ₹0. |
| Free-delivery reward | One free delivery after every **7 delivered orders, counted separately per mode.** Only baskets of ₹150 or more count and redeem. Platform fee is still charged. Max 2 rewards per customer per 30 days. Expires 10 days after unlock (reminders day 7 and 9). No stacking. Reserved at checkout, consumed on delivery, released on cancel. Failed deliveries and fully refunded orders do not count. Abuse checks: one account per verified phone, block when customer phone equals a seller or driver phone, flag many accounts per address/device, two customer-unavailable failures suspend rewards. Value cap is a setting (default ₹40 window, ₹80 on-demand, blank = no cap). |

These are product assumptions. Confirm tax treatment, seller terms and gateway charges before launch.

### 2.2 Seller commission

| Category | Rate |
|---|---|
| Pharmacy | 5% (over-the-counter only at launch; prescription medicines need a legal check) |
| Fashion | 6% |
| Electronics | 5% |
| Hot food | 5% |
| Everything else | 0% |

Customers pay the listed price. Deduct commission and applicable refunds from the seller's share. Validate prices against MRP where available. Keep delivery and platform fees separate from seller proceeds.

### 2.3 Payments and delivery

- Calculate quotes on the server. Start online checkout against an existing order, verify provider events and handle retries idempotently. Cashfree is the initial sandbox integration.
- Split a basket by shop. Offer eligible work to approved drivers with recent locations and enough capacity. Confirm each pickup before making the delivery code available to the customer.
- Keep hot food to a single shop and on-demand delivery. For scheduled orders, use the configured service windows and cutoff.
- Require fresh location evidence at the delivery pin for unavailable-customer reports. Allow ten minutes for contact before escalation. Operations reviews the incident. A report alone does not authorize a deduction.
- Record each delivery earning once. Keep corrections traceable and ledger postings balanced. Review disputed penalties with the driver's explanation.

### 2.4 Settlement policy

Driver batches cover earnings through 21:00 India time each day. The target for payment is 23:00. Later earnings enter the next cycle. Review gross earnings, deductions, net amount and individual lines before confirmation. Carry forward non-positive balances.

The planned seller cycle is Wednesday through Monday's activity and Saturday through Thursday's activity. Carry post-settlement refunds to the next payout.

Before real transfers, verify the destination with a ₹1 test transfer and reconcile each manual transfer against its unique bank reference. Local simulations do not verify bank accounts or move money.

## 3. Fee formulas

All money in **integer paise**. All distances in **whole metres**. Computed on the server only. Rates come from the settings table, never hardcoded.

```
// road distance SHOP -> customer pin; fallback straight-line x 1.3 if maps fails
// "town" = BOTH pins inside the town core polygon
// every started step counts (ceil)

windowIn(d)   = 1500 + 500 * ceil(max(0, d - 750)  / 250)
windowOut(d)  = 2500 + 500 * ceil(max(0, d - 1250) / 750)
demandIn(d)   = 4000 + 500 * ceil(max(0, d - 750)  / 250)
demandOut(d)  = 5000 + 1000 * ceil(max(0, d - 1250) / 750)

fee(mode, d)  = town ? min(modeIn(d), modeOut(d)) : modeOut(d)
allowed       = d <= zone.max_distance_m   // zone of the customer's delivery pin

platformFee   = min(4000, max(900, floor(basket / 100)))       // basket in paise
gst           = round(0.18 * (platformFee + deliveryFee))       // rounding rule: confirm with CA
driverEarning = 0.80 * fullDeliveryFee                          // before any reward discount
```

**Test vectors** (town trips, both pins in the town core where d <= 1,250 m):

| Distance | Window | On-demand |
|---|---|---|
| up to 750 m | ₹15 | ₹40 |
| 1,000 m | ₹20 | ₹45 |
| 1,250 m | ₹25 | ₹50 |
| 1,010 m | ₹25 | ₹50 |

Out-of-town (or town trips above 1,250 m):

| Distance | Window | On-demand |
|---|---|---|
| 1,500 m | ₹30 | ₹60 |
| 2,000 m | ₹30 | ₹60 |
| 3,000 m | ₹40 | ₹80 |
| 5,000 m | ₹50 | ₹100 |
| 6,000 m | ₹60 | ₹120 |
| 7,000 m | ₹65 | ₹130 |

Note: 1,010 m in town = 15 + 5 x ceil(260/250) = ₹25 (window). The cap rule means a long in-town diagonal (about 1,770 m) pays the out-of-town fee (₹30), not the in-town formula (₹40).

Platform fee vectors: basket ₹300 = ₹9, ₹900 = ₹9, ₹1,500 = ₹15, ₹2,500 = ₹25, ₹4,000 and above = ₹40. GST on ₹9 = ₹1.62.

## 4. Release checks

Run backend migrations against the intended database, then type checks, automated tests and web and native builds. Exercise checkout, cancellation, pickup, delivery, refund and settlement flows with synthetic accounts. Verify role boundaries, duplicate requests, statement totals and audit history before enabling any live integration.
