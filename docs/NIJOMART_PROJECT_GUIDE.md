# NIJOMART (earlier: Gogamukh Online Mart): PROJECT GUIDE (delivery, margin, payments)

> **How to use:** paste this file as the FIRST message of a new chat, or keep it in the repo as `docs/PROJECT_GUIDE.md`. Add: *"Continue from this guide. Start at section 13."*
> **State as of 2 Dec 2026.** Everything marked DECIDED was agreed by Anish. OPEN needs him or his friends. If Anish says something new in chat, his latest statement wins.
> Money figures marked (est.) are estimates. Verify before relying on them.

---

## 0. Instructions to the assistant (Claude)

You are continuing a long collaboration with **Anish** (B.Sc. Computer Science and Data Analytics, IIT Patna; student developer; Windows + PowerShell + VS Code; writes simple English with typos, so understand intent and do not correct him).

**How we work:**
1. **Ask all questions at once** in one batch, each with options and YOUR opinion and reasons, so he can answer in one reply. (This replaced the older one-question-at-a-time style to save credits.)
2. Lead with the answer. Keep replies short and phone-friendly. Use tables for numbers and comparisons, short bullets for rules.
3. Always give the **why**, so he can explain decisions to his friends. Give pros, cons and risks, including negative money impact.
4. Be honest. Flag risks, conflicts and your own mistakes. Do not just agree. Mark estimates (est.) and say what to verify.
5. Opinions you gave that he did not contradict count as **adopted**. His edits and statements override yours.
6. **Before building anything big, say what you understood and what you will add, then wait for "go".**
7. **Stay in Anish's scope:** delivery, margin/profit split, payments (plus OTP and security needed for them). Friends own customer screens, seller panel, catalogue, rewards screens. Mention other parts only when they affect his.
8. **You do not write product code straight into his repo.** You give prompts to paste into **GitHub Copilot (Agent mode)** in VS Code. Occasionally, when asked, you build in your sandbox and hand over a patch.
9. **Never trust the agent's summary.** After he says "pushed", verify (section 11): clone, diff item by item, run tests, run your own checks. Report what is right and wrong, then give small fix-up prompts.
10. Never ask for secrets. Never echo secrets. Never push to or change his GitHub without asking.
11. Research current facts (gateway fees, tax rules) when they may have changed. Say what comes from provider pages versus unverified. Cite sources. Confirm provider claims in writing.
12. Do not change any DECIDED item unless he asks.

**The decisions document (Claude Doc):** "Gogamukh Online Mart: Delivery, Margin and Payments (Decisions)" (the doc title still has the old name), https://claude.ai/artifact/D3yHLTuYSF3Spg72VdTPoQ (doc id D3yHLTuYSF3Spg72VdTPoQ, last seen rev 87). Never recreate it. Always re-read before editing (`{"kind":"view","sinceRev":<last rev>}`). Make changes as **suggestions** (`suggest:true`) unless he asks for a direct edit. His edits always win. Its sections 2-4 still show the OLD fee table and rates. A suggestion card (sg_s9gsy1rnx5, rev 88) adds a new section 10 "Update of 1 December 2026" that replaces them; Anish accepts it on the card. The data model lives in a second Claude Doc: "NijoMart: Data Model (Delivery, Margin, Payments)", https://claude.ai/artifact/CntAEAL1ZdJXCroDzwmfvU.

---

## 1. Project and scope

- **NijoMart** (earlier called Gogamukh Online Mart): a hyperlocal marketplace app for Gogamukh (Assam, India). One platform connects customers, local shops and local delivery partners. **Delivery partners ride a tum-tum (e-rickshaw/auto), bike, scooty or cycle.**
- The idea belongs to Anish's friend **Avinay**, who wrote the "App Feature and Functionality Blueprint" (PDF). The team is tiny (Anish, Avinay, a few friends). **There is no ops team. Never count ops salaries.**
- Four parts: Customer App, Seller Panel, Delivery Partner Panel, Master Admin.
- **Anish's scope:** the delivery system (whole delivery logic and driver app), the margin/profit split, and the payment section.
- **Main goal:** a profitable, workable marketplace in a small town, built cleanly.

---

## 2. Locked decisions (V1)

### 2.1 Money and pricing

| Topic | Decision |
|---|---|
| Platform fee | Higher of **₹9** and **1% of basket**, capped at **₹40**, plus **18% GST**. The 1% only matters above ₹900. |
| GST | 18% on platform fee **and** delivery fee. GST collected is government money, kept in its own ledger account, never profit. GST on a free-reward delivery, on commission and on hot food: **CA to confirm.** |
| Minimum order | **None.** Even a tiny order is profitable for us. |
| Delivery fee | Two modes, formula in section 3. Quote computed once at checkout on the server, valid 10 minutes, rebuilt if address, pin, mode or cart changes. Order stores raw distance, billed distance, mode, fee and rule version. |
| Max distance | A **setting per zone** (one zone up to 7 km, others probably under 5 km). The zone of the customer's delivery pin applies. Formula is the same everywhere. |
| Driver share | **80%** of the full (undiscounted) delivery fee. Platform keeps 20%. The driver sees the earning before accepting. |
| Multi-shop | One checkout, sub-orders per shop, **no shop limit, no extra charge.** Fee is billed on the farthest shop's distance to the customer. Guardrails stay (section 2.3). Setting `extra_pickup_fee` exists, default ₹0. |
| Free-delivery reward | One free delivery after every **7 delivered orders, counted separately per mode.** Only baskets of ₹150 or more count and redeem. Platform fee is still charged. Max 2 rewards per customer per 30 days. Expires 10 days after unlock (reminders day 7 and 9). No stacking. Reserved at checkout, consumed on delivery, released on cancel. Failed deliveries and fully refunded orders do not count. Abuse checks: one account per verified phone, block when customer phone equals a seller or driver phone, flag many accounts per address/device, two customer-unavailable failures suspend rewards. Value cap is a setting (default ₹40 window, ₹80 on-demand; blank = no cap). |
| Gogo coins | **Not in V1** (maybe V2). No coin tables now. Ledger stays generic so V2 needs no rebuild. V2 draft: earn 0.5%, redeem up to 10% of basket, max ₹30, items only, expires in 60 days, baskets ₹150+. |
| GST on items | Maybe V2 if not profitable. Not in V1. |
| Tips | Cancelled. Replaced by customer feedback (section 2.3). |

### 2.2 Commission (deducted from the seller, NOT added to the price)

| Category | Rate |
|---|---|
| Pharmacy | 5% (over-the-counter only at launch; prescription medicines need a legal check) |
| Fashion | 6% |
| Electronics | 5% |
| Hot food | 5% |
| Everything else | 0% |

- **The customer pays the seller's listed price. Commission is deducted from the seller's payout:** payout per shop sub-order = items total minus commission, minus refunds. (Decided 2 Dec 2026: adding it on top could push the price above MRP.) This goes into the **seller agreement** with a worked example. Avinay must confirm; it differs from the blueprint's "full price".
- **MRP:** a product has an optional MRP field. When set, the database refuses a listed price above MRP. The catalogue team enters MRP for pharmacy and electronics wherever it is printed on the pack. Sellers may raise their own price to cover commission, but never above MRP.
- Commission is computed server-side only, per item by its category on price x quantity after seller-funded discounts, never on fees or GST. The rate is snapshotted on the order item. Refunds reverse it.
- Risk: pharmacy and fashion shops carry the cost and may refuse (thin margins). Est. commission income about ₹3,000-4,500 a month at about 150 commissioned orders (est.). GST on commission (our service to sellers): **CA to confirm.**

### 2.3 Payments, delivery operations, accounts

**Payments**
- **Online only, no COD.** All UPI apps, cards, netbanking.
- Flow: order created as `pending_payment`, confirmed only by a **verified, idempotent gateway webhook** (always verify the signature; reject if the header is missing). Poll the gateway if status is unknown. Auto-cancel unpaid orders after about 10 minutes. Refunds go to the original method (say UPI refunds can take days).
- **Gateway:** priority is lowest fees. **Cashfree first** (research: 1.95%, GST extra to confirm; 0% offer until 31 Mar 2027 for sales up to ₹20 lakh a month; next-day settlement under the offer). Anish emails other gateways (Razorpay, Paytm, PhonePe) for written quotes. Razorpay standard is 2.36% on UPI. Keep the gateway behind **one internal adapter interface**. Offer clocks: Razorpay starts at signup, Cashfree ends 31 Mar 2027, so sign up when ready to launch.
- UPI MDR above ₹2,000: announced then deferred; date unconfirmed (reports pointed to 1 Jan 2027). Matters mainly for electronics. Re-check.
- **Ledger:** double-entry, balanced, immutable. Entry types per order: customer_payment, seller_payable, commission, driver_earning, delivery_margin, platform_fee, gst_payable, promo_cost. Refunds and fixes are new reversing entries. Never UPDATE or DELETE ledger rows.
- Cancellation: full refund until a driver is assigned, plus a 2-minute grace after placing. After assignment, no refund unless shop or driver is at fault.
- Missing or damaged items: customer reports in the app (item, reason, photo) within about 2 hours of delivery. Admin reviews the evidence first, decides within 24 hours, refund after the decision. Seller at fault: deducted from next payout. Damage in transit: driver deducted only after investigation and explanation. Unclear: platform absorbs. Flag customers with several claims in 30 days. Opened or used medicines are not refundable.
- Payouts, **both manual:** sellers **twice a week** (Wednesday pays up to Monday, Saturday pays up to Thursday), drivers **nightly** (deliveries until 9 pm paid by 11 pm). Seller payout = product price minus commission minus refunds (delivery and platform fee excluded). Post-payout refunds are deducted from the next payout with negative carry-forward. Verify bank/UPI with a ₹1 test transfer before the first payout. Per-order statement. Needs an admin payout screen with a batch list, mark-paid with a UTR reference, and an unpaid alert. Revisit automation at about 30-40 drivers.

**Zones and ordering**
- Town split into 4-5 zones (map polygons), plus a **town core polygon** (the 1.25 km square) for the in-town price. Ordering is allowed only if the **delivery address pin** the customer selects is inside a zone. Phone GPS only pre-fills; manual pin if permission is denied.

**Dispatch**
- **Hybrid:** nearest 3 eligible drivers see the offer for 30 s, then all eligible drivers for 60 s (total 90 s). On-demand uses 20 + 40. If nobody accepts: widen the radius once, then alert admin for manual assignment and notify the customer.
- Eligible = online, approved, GPS updated within 60 s, enough free bag capacity for the trip, and within the vehicle's `max_trip_m` (on-demand: no other active order). "Nearest" = road distance to the shop.
- **Vehicles:** tum-tum, bike, scooty, cycle. Each has its own speed, bag capacity and max trip distance in `vehicle_config` (seed values are estimates: 17 / 25 / 25 / 10 km/h; capacity 6 / 3 / 3 / 1; cycle max 3 km). Time estimates (10-minute detour, 45-minute bag) use the vehicle's speed. Fee and the 80% share are the same for every vehicle (OPEN: review after the pilot).
- **Atomic accept:** one update "assign only if still unassigned"; unique constraint on assignments per request. Timeouts and losing a race are not rejections. Log every offer (sent, seen, accepted, rejected, expired). Rotate first offers fairly.
- **On-demand** dispatch starts when the shop accepts. If preparation is over about 10 minutes, delay the offer until about 8 minutes before ready. One order per driver. A driver carrying a window batch gets no on-demand offers.
- **Window** dispatch starts when shops mark Ready. Shops must mark Ready by a cutoff about 15 minutes before the window opens. The batch is offered about 30 minutes before the window. Window time slots: **Avinay to define (OPEN).**
- **Batching guardrails:** hard ceiling 6 orders; capacity in "bag units" (normal order 1, bulky 2-3; admin sets each vehicle's capacity); max 45 minutes from first pickup to each delivery; same or neighbouring zones; fair sharing; if one customer is unavailable the driver continues. Adding an order is allowed only if the best route with it adds no more than about 10 minutes and every order still fits 45 minutes. Use straight-line x 1.3 for these decisions, paid maps only for the final route. Brute-force the best stop order (up to 6 stops). The driver sees stops, time and earnings before accepting. Rejecting a poor batch is not a rejection. If a cart does not fit, the customer sees "split into two deliveries" with two fees.
- **Hot food:** always on-demand, **one shop per order**, never mixed with other shops. Perishables are **not sold** (admin flag per product; Anish supplies the list, OPEN). If the customer is unavailable: no refund and the seller keeps the payment, no re-attempt.
- **Waiting at shop:** nobody pays for waiting (**no wasted-trip payment**). On-demand: the driver waits up to 5 minutes after GPS-confirmed arrival (50-100 m), then may leave; order is re-dispatched when the shop marks Ready; shop flagged. Window: the driver collects from other shops first and returns; orders not ready about 10 minutes after the window opens drop to the next window and the customer is told. Late shops get strikes.
- **Customer unavailable:** on-demand = two masked call attempts plus an in-app notice, wait 10 minutes (driver may extend to 15 if the customer is close). Window = flexible; the driver may move the stop to the end of the route if the 45-minute limit holds. Proof before marking failed: GPS within about 100-150 m of the pin, 2 logged calls, at least 3 minutes at the stop. Driver paid in full when proof is met.
- **Failed delivery:** first re-attempt at the customer's cost (new delivery fee for the same mode, no second platform fee, pay within about 30 minutes, goods returned to the shop and confirmed in the app). If the second attempt fails: non-perishables refunded product price minus both delivery fees and the platform fee; perishables and hot food not refunded. Failed deliveries do not count toward rewards.
- **Driver cancels after accepting:** free within 2 minutes. Later cancels before pickup are counted over a rolling 7 days; auto-reassign immediately. 3 in 7 days = warning plus 48 hours lower priority. If it continues after the warning: money penalty about ₹20 (window) or ₹40 (on-demand), max ₹50, only after admin investigation and driver explanation. Repeated offences: 24-48 hour suspension. Permanent removal is an admin decision. Not counted: breakdown, accident, safety, wrong address, shop not ready after a long wait. Ghosting (no response about 5 minutes) = auto-reassign and counts as a cancel. After pickup: no cancelling except emergencies.
- **Feedback:** after delivery, 1-5 stars with optional tags (on time, polite, careful handling, problem) and an optional comment; 1-2 stars need a tag. A separate "Report an issue" feeds claim review. Ratings never change pay; flag drivers below about 3.5 over the last 20 deliveries. No platform-funded driver incentives at launch.
- **Driver verification:** name, phone, photo, vehicle type and details, ID, bank/UPI, checked manually by admin. Motorised vehicles also need a licence and registration; cycle riders do not (admin rules per vehicle: OPEN). ID images in private storage with admin-only access, no plain-text ID numbers (prefer driving licence or voter ID over Aadhaar), phone OTP at registration, ₹1 test transfer, optional probation.

**OTP and accounts (DECIDED)**
- In-app wherever possible, SMS only where nothing else works, **no WhatsApp OTP.** First sign-up on a device: one SMS OTP. Later logins on that device: no OTP (session 30-90 days, optional app PIN/fingerprint). New device: SMS, or email OTP if the customer has a verified email.
- Delivery-confirmation OTP is shown inside the customer's app and **verified on the server** with attempt limits; admin override with a logged reason. Order updates via free push.
- Limits: 3 OTP requests per number per hour, 5-minute expiry, 30-second resend. Indian **DLT registration** is needed (start early). SMS about ₹0.30 each (est.).

---

## 3. Fee formulas (pure functions, test these first)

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

---

## 4. Architecture and stack

**Decided (adopted from the batch answers):**
- **Supabase Postgres** (managed, with backups) + **one separate Node.js + TypeScript backend** that owns webhooks, dispatch, batching, ledger, payouts and scheduled jobs. Next.js API routes alone are weak for always-running timers. Est. ₹3,000-8,000 a month all-in.
- **Money as integer paise** everywhere.
- **Jobs table** in the database, polled by a worker every few seconds (offer expiry, 10-minute unpaid cancel, reward expiry, payout runs, ready-by cutoffs). No Redis at launch.
- **Driver location:** current-location column plus a history table. GPS every 10 s during an active delivery, every 30-60 s when only online. Delete history after 30 days.
- **Driver app:** native Android with **Expo** (reliable background GPS). The old Next.js driver screens are reference only.
- **Ledger:** real double-entry (accounts plus balanced entries), balance enforced by the database.
- **Three separate statuses:** order, payment, delivery. No single status column.
- **Bank/UPI details** encrypted at column level (key in server env). ID images in a private storage bucket. No plain-text ID numbers.
- **Gateway adapter:** a fake/mock gateway first, then the **Cashfree sandbox** adapter (adjusted from my earlier "Razorpay test" pick because Cashfree is the lead). Razorpay adapter later only if its quote wins.
- **Maps:** road distance at checkout via a maps API, cached, one call per checkout. Straight-line x 1.3 for cheap batching decisions and as a fallback. Pin picker with **no autocomplete** (cost). Provider OPEN (Google vs an Indian provider such as Ola Maps or MapmyIndia; get prices and test 10 real Gogamukh addresses).
- **Notifications:** free push. Navigation in the driver app opens the phone's Google Maps (no in-app maps cost).
- **Rule:** every fee, rate, timer and limit is read from a **settings table with rule versions**. Nothing hardcoded.

**Repositories and branch (DECIDED 2 Dec 2026):** the clean rebuild is done on a separate branch named **`anish`** of https://github.com/anishkr02/goga-online-mart.git, and the same branch for https://github.com/avinay22/goga-online-mart.git. Checked on 2 Dec 2026: both repos are public, identical at commit `e0de8e4`, and have only `main` (the `anish` branch does not exist yet). Work only on `anish`; never push to `main`; merge by pull request after review.
- The old code is a front-end prototype on mock data (Next.js 15 + TypeScript + Tailwind, about 7,600 lines, role switcher instead of login, Supabase client unused). Use its screens and design as **reference**. Friends keep working in `src/`.
- Add new folders on the branch: `backend/` (Node + TypeScript), `driver-app/` (Expo), `docs/` (this guide, data model), `supabase/migrations/` (new migration `20261202_000001_nijomart_v1.sql`). `git mv supabase/migrations/20261121_000001_initial_schema.sql supabase/legacy/` so only the new schema applies (confirm with Avinay first).
- Remove real-looking names and numbers from the sample data (both repos are public).

**Integration with friends:** friends own the customer app, seller panel and catalogue. Our backend exposes a stable API (OpenAPI file in the repo): quote, create order (sub-orders per shop), payment status, order tracking, seller order accept/ready, driver endpoints, admin endpoints. Agree these contracts with them before they build screens against them.

---

## 5. Data model scope (to design next)

- Built and tested: see `20261202_000001_nijomart_v1.sql` (45 tables) and the Claude Doc "NijoMart: Data Model". The scope below is kept for reference.
- users, addresses, driver profiles with vehicle type, driver documents (private), shops, categories (with commission rate), products with **price, optional mrp (price cannot exceed it), is_perishable, is_hot_food**
- carts; **orders** (one per checkout) with **shop sub-orders** (each with commission and seller payable), and a **money snapshot** (basket, platform fee, delivery fee, GST, commission, discounts, quote id, raw and billed distance, mode, rule version)
- delivery quotes, **payments, refunds** (new; the old schema had neither)
- **ledger accounts and balanced immutable entries** (including gst_payable)
- delivery requests, per-driver offers, assignments, **batches with several pickup stops and bag units**, delivery attempts with proof (GPS, call logs, minutes)
- reward counters per mode with states (locked, available, reserved, used, expired)
- driver earnings, seller and driver payouts, penalties and strikes, customer feedback and issue reports
- zones (polygons, per-zone limits), town core polygon, settings with rule versions, audit logs, jobs table
- status state machines, row-level security policies, indexes, unique constraints

---

## 6. Lessons from Debt-Settle (apply from day one)

| Lesson | Apply here |
|---|---|
| Money stored as floats was a late fix | Integer paise from the start. |
| No migrations early; `create_all` does not alter tables | **Migrations from the first commit** (not at the end). |
| Rate limits counted per IP; a hostel shares one address | Per-user rate limits (hash of token), not per IP. |
| Details leaked in error messages | Generic 401 and 500 messages; details only in server logs. |
| A QR popup sent payee data to a third-party site | No personal or payment data to third-party services unless needed. |
| `ALTER TABLE` hacks crashed on Postgres (`user` is reserved) | Use real migrations; quote reserved words. |
| Agent claimed fixes that were never pushed | Verify every push yourself (section 11). |
| A test only counts if it fails on the old code | Check by stashing the fix. |
| Add error middleware BEFORE CORS so errors still carry CORS headers | Same. |
| Real secrets once appeared in chat | Never paste secrets; rotate if exposed. |
| Privacy came late | Consent, plain-language notice, delete-on-request, data minimisation in V1 (DPDP Rules phase in over roughly 12-18 months from Nov 2025; orientation only, not legal advice). |

Also: add `GET /health`, optional Sentry (no PII), a read-only `scripts/stats.py`, a README table of every environment variable, `.env.example` files with empty values, and pin the runtime version.

---

## 7. Known risks

**Business**
- **Gateway fee is the biggest risk.** Per order (₹300 basket, 1 km window, est.): platform income about ₹13 (₹9 fee + ₹4 delivery margin), reward cost about ₹2, gateway about ₹6-8. Net about **+₹3-4 after the offer ends, about +₹10 during it.** Break-even about 14-41 orders a day during the offer, about 43-124 a day after (fixed costs ₹4,500-13,000 a month, est.; commission income and marketing not counted).
- Assumptions used: about 750 orders a month (about 25 a day), average basket ₹300, 20 drivers and 20 shops, 10% urgent orders, 80% of orders with no commission.
- Pharmacy and fashion shops carry the commission (deducted from their payout) and may refuse.
- Multi-shop: a driver does several pickups for one fee. Watch drivers rejecting such orders in the pilot.
- Hot food is all on-demand with one order per driver: watch capacity at lunch and dinner peaks. Cycle riders are slow and carry little: keep them on short trips.
- A free-delivery reward on a long trip costs us up to 80% of the fee (about ₹52 window, ₹104 on-demand at 7 km) unless the cap setting is used.
- Legal: listed price vs MRP (catalogue team must enter MRP), GST on fees and commission, FSSAI for food sellers, TCS/TDS for marketplaces, whether collecting money for sellers and drivers needs a split-settlement product or an aggregator arrangement, prescription medicines, ID handling.

**Corrections to earlier numbers (do not repeat the old ones):** an early "break-even about 25 orders a day" assumed 6% commission and no rewards (wrong); gateways do charge a platform fee on UPI (about 2.36% on Razorpay standard); the UPI 0.4% above ₹2,000 was deferred, not live; the old repo schema has about 30 tables, not 28.

**Old repo bugs (do not copy forward):** webhook verifies the signature only if a header is present and falls back to a dummy secret; auto-cancel route is a stub; hardcoded delivery fee ₹20, driver payout ₹15, commission 2%, free count 5, seller timeout 5 minutes; the free-delivery counter never decrements (after the first reward every order is free); `delivery_pricing_rules` is never read; dispatch is simulated; delivery OTP is checked in the browser; no payments or refunds tables; no row-level security policies, indexes or triggers despite the README; bank account number stored as plain text; admin pricing page does not save.

---

## 8. Open items

| Item | Owner | My suggestion |
|---|---|---|
| Window time slots | Avinay | Define before pilot |
| Zones: the 4-5 polygons, town core polygon, per-zone distance limits | Anish and Avinay | A setting; does not block the build |
| Perishables list | Anish | Admin flag per product |
| Food distance limit | Anish | About 4 km (setting) |
| MRP entry in the catalogue | Catalogue team | Optional field; enter for pharmacy and electronics. The database blocks a price above MRP. |
| Driver bonus per extra bag unit | Anish | Setting, default ₹0 (off) until decided |
| Avinay's confirmation of commission and the seller agreement wording | Avinay | Before onboarding sellers |
| Gateway: written quotes (Razorpay, Paytm, PhonePe, Cashfree after-offer rate) | Anish | Ask about all-in UPI fee with GST, settlement, refund fee, payout fee, offer dates, KYC time |
| Maps provider and price test | Anish | Compare Google and one Indian provider |
| CA/lawyer checks | Anish | GST (platform fee, delivery fee, free-reward delivery, commission, hot food), MRP, TCS/TDS, FSSAI, split-settlement rules |
| Brand name **NijoMart** (decided) | Anish | Check existing apps, trademarks and domain names; verify spelling and meaning. Code, repo and docs still say goga/Gogamukh in places. |
| Vehicle rules | Anish | Licence and registration per vehicle, real speeds and capacities, same driver pay for every vehicle |
| Branch `anish` | Anish | Create it from `main` in both repos; Avinay's repo is probably the team's main one (confirm). |

---

## 9. Roadmap (stages; a Copilot prompt is written when a stage starts)

**Stage 0 (planning, this guide):** update the decisions doc as suggestions, then the data model (Claude Doc in simple words plus a SQL file), then architecture notes. Anish reviews.

| Stage | Build | Definition of done |
|---|---|---|
| 1. Foundations | New repo, backend skeleton, Supabase, migrations, settings table with rule versions, login/OTP, roles, row-level security, `/health`, per-user rate limits, env files | Tests pass on real Postgres; no secrets committed; `alembic`-style migration applies on a fresh DB |
| 2. Pricing and payments | Quote service (section 3), order and sub-order creation, money snapshot, gateway adapter (mock then Cashfree sandbox), webhook, ledger, refunds, auto-cancel | Fee test vectors pass; forged and duplicate webhooks handled; ledger always balances; refund reversals correct |
| 3. Dispatch and driver app | Offers, atomic accept, driver location, on-demand flow, delivery OTP, proof rules, Expo driver app | Dispatch race test passes; timers survive a restart |
| 4. Window batching | Batches, bag units, detour and 45-minute checks, ready-by cutoffs | Batch detour limit test passes |
| 5. Payouts and admin | Manual payout screens (seller twice a week, driver nightly), pricing/zone/settings admin, penalties, claims review | A full week of payouts reconciles to the ledger |
| 6. Pilot | A few shops and drivers, gateway in live mode | Real ₹1 transactions end to end |

**Tests that matter most:** fee formula and rounding in metres; platform fee and GST vectors; ledger balance; webhook duplicates and forged messages; dispatch race; reward limits and expiry; refund reversals; batch detour limit; MRP cap and commission; payout totals.

**Later:** coins and GST-on-items (V2), tips and incentives when margin allows, COD only with cash controls, payout automation at 30-40 drivers, branding checks.

---

## 10. Things Anish must do himself (not code)

1. Run each prompt in Copilot Agent mode (new chat per prompt), then tell the assistant it is pushed.
2. Email gateways for quotes; do the CA/lawyer checks; start SMS **DLT registration** early.
3. Accounts: Play Store developer account (about ₹2,100 one time); Supabase; a maps account; Cashfree signup **only when ready to launch** (offer clocks); Apple only if iOS ($99 a year).
4. Define zones and the town polygon with Avinay; collect the window time slots and the perishables list.
5. Real-device tests: GPS arrival, background location on the actual drivers' phones (tum-tum, bike, scooty, cycle), a real ₹1 payment, an SMS OTP.
6. Create a feedback form and a contact email for the privacy notice.

---

## 11. How the assistant verifies work

Sandbox can run `git clone` only for **public** repos (github.com is allowed; web_fetch of GitHub is blocked). Both repos are public today. Clone the work branch: `git clone -b anish <repo-url> chk`. If a repo ever turns private, ask Anish for a zip (without `node_modules`, `.env`, keys) or a `git diff`.

```bash
git clone -b anish <repo-url> chk && cd chk
git log --oneline -5
git ls-files | grep -iE "\.patch$|\.zip$|(^|/)\.env($|\.local)|\.db$|service.?account.*\.json|node_modules|dist/"   # must print nothing
git log --all --oneline -S"BEGIN PRIVATE KEY"                                                                     # must print nothing
# install deps, run unit tests, run tests against a real Postgres
```

- Compare what the agent claims against `git diff <old> HEAD`, item by item.
- Run **independent checks**: fee vectors, ledger balance, a forged webhook, a duplicate webhook, a dispatch race.
- A new test only counts if it **fails on the old code** (stash the fix to check).
- Report verified versus claimed. Keep fix-up prompts small and ordered.

---

## 12. Git hygiene block (start every Copilot prompt with this)

Before committing, run `git status` and make sure none of these are included: `.env` files, `*.db`, key or service-account files, `*.patch`, `*.zip`, `node_modules`, `dist`. Only commit when all tests pass. Do not touch the pure money functions (fee, ledger, reward) except in a prompt that says so. Never hardcode a fee, rate or timer. Then push and paste `git log --oneline -3`.

---

## 13. First steps in a new chat

**Done on 2 Dec 2026:** the decisions-doc update card (sg_s9gsy1rnx5), the data model Claude Doc, the SQL migration and the SQL test file (run on PostgreSQL 16.2: 45 tables, all checks pass, and the fee checks fail when a rule is changed).

1. Ask Anish whether he accepted the decisions-doc card and reviewed the data model doc; collect his answers on the open items (section 8).
2. Tell him what you understood and what you will add, and wait for "go". Then write the **Stage 1 Copilot prompt** (section 9): create branch `anish`, add the `backend/` skeleton, apply the migration to a real Postgres, settings, login/OTP, roles, `/health`, per-user rate limits, env files.
3. Keep him informed of what is verified versus claimed. Keep prompts small and ordered.
