# Seller orders • migration 10

Apply this overlay from the repository root on a clean checkout of a779314 or the identical e4483f7 tree. Check git status first. Preserve local edits separately. No dependency changes. Run npm run typecheck and npm test in backend with TEST_DATABASE_URL pointing to a disposable local database ending in _test. Expect 16 files and 91 passing tests. Before starting the server, verify DATABASE_URL points to the intended local development database and run npm run migrate. Never point tests at a shared database.

## API for seller screens

Use the usual bearer session. IDs in seller routes are shop_orders.id. GET /seller/orders returns an array of paid active suborders across active memberships. Each includes shop_id, order_no, mode, placed_at, slot_start, slot_end, window_moved, status, items_total_paise, seller_payable_paise and items with name, qty and unitPricePaise. PostgreSQL bigint totals are decimal strings. No customer contact fields are returned.

- POST /seller/orders/:id/accept moves awaiting_shop to accepted. POST /seller/orders/:id/ready moves accepted to ready_for_pickup. All active members can do both.
- POST /seller/orders/:id/reject applies before acceptance. POST /seller/orders/:id/cancel applies after acceptance and before pickup. Both require an owner or manager and JSON such as `{"reason":"Sold out"}`. Success returns id and status. Refresh the list after a conflict.
- GET /seller/fines lists cases for owners and managers. POST /seller/orders/:id/explain takes the same reason body while the case is pending and within 24 hours.
- POST /admin/shop-orders/:id/exempt takes a reason for a verified incident. It exempts the suborder or waives its existing active strike and pending fine. Review other affected cases manually. POST /admin/shops/:id/reopen is a separate admin action with a shop ID. No deductions or payout changes here.

## Scheduling and money

Send ISO slotStart and slotEnd with a timezone. IST windows run 08–10, 10–12, 12–15:30, 15:30–18 and 18–20. The 60-minute cutoff is inclusive. Migration 10 upgrades the old 120-minute limit to 210 only if unchanged. Restart after changing scheduling settings or allow the settings cache to refresh.

The server checks deadlines every 30 seconds. An unanswered window moves to the next same-day slot once only if all active shops are unanswered and no dispatch exists. Otherwise refund the affected part. After acceptance allow 10 minutes from opening. On demand allow 10 minutes from payment confirmation. Refund the shop items only, keeping fees unchanged until the last shop fails. Then refund the outstanding balance. Preserve rejected suborders for reconciliation. Use only remaining active shops for future dispatch and payout calculations.

Rolling active strikes use seven days. From three failures open a pending case for ₹20 window or ₹40 on demand, capped at ₹50. Five pause the shop. Outages and emergencies require admin confirmation. Include these terms in the seller agreement before rollout. Gateway tests use MockGateway. Live settlement, approval and deduction are separate stages.
