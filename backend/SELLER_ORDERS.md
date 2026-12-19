# Seller orders and delivery recovery

Run npm run typecheck and npm test in backend with TEST_DATABASE_URL pointing to a disposable local database ending in _test. Before starting the server, verify DATABASE_URL points to the intended local development database and run npm run migrate. Never point tests at a shared database.

## API for seller screens

Use the usual bearer session. IDs in seller routes are shop_orders.id. GET /seller/orders returns an array of paid active suborders across active memberships. Each includes shop_id, order_no, mode, placed_at, slot_start, slot_end, window_moved, status, items_total_paise, seller_payable_paise and items with name, qty and unitPricePaise. PostgreSQL bigint totals are decimal strings. No customer contact fields are returned.

- POST /seller/orders/:id/accept moves awaiting_shop to accepted. POST /seller/orders/:id/ready moves accepted to ready_for_pickup. All active members can do both.
- POST /seller/orders/:id/reject applies before acceptance. POST /seller/orders/:id/cancel applies after acceptance and before pickup. Both require an owner or manager and JSON such as `{"reason":"Sold out"}`. Success returns id and status. Refresh the list after a conflict.
- GET /seller/fines lists cases for owners and managers. POST /seller/orders/:id/explain takes the same reason body while the case is pending and within 24 hours.
- POST /admin/shop-orders/:id/exempt takes a reason for a verified incident. It exempts the suborder or waives its existing active strike and pending fine. Review other affected cases manually. POST /admin/shops/:id/reopen is a separate admin action with a shop ID. No deductions or payout changes here.

## Seller dashboard integration

- GET /seller/shop returns memberRole. Owners and managers retain the full profile. A staff-only user receives shopId, name, addressText, status, isOpen and memberRole for an active approved shop. Staff cannot change shop settings or manage stock.
- GET /seller/orders returns member_role for each shop. Use this per-order role for people with multiple memberships. Staff can accept and mark ready. Hide management controls, reject, cancel and fine actions for staff. Staff responses omit seller_payable_paise.
- On acceptance send an integer prepMinutes from 0 to 20. For an accepted on-demand order, use ready_deadline from the API for the countdown. accepted_at is the original acceptance time. Reload the list after a decision. Never compute the deadline from placed_at or reset it on refresh.
- For partial returns and disposal see the recovery section below. Confirm only after reconciling every pending line for the shops covered by the account.

## Scheduling and money

Send ISO slotStart and slotEnd with a timezone. IST windows run 08–10, 10–12, 12–15:30, 15:30–18 and 18–20. The 60-minute cutoff is inclusive. Migration 10 upgrades the old 120-minute limit to 210 only if unchanged. Restart after changing scheduling settings or allow the settings cache to refresh.

The server checks deadlines every 30 seconds. An unanswered window moves to the next same-day slot once only if all active shops are unanswered and no dispatch exists. Otherwise refund the affected part. Scheduled shops have 10 minutes from window opening to mark ready. On-demand shops have 10 minutes from payment confirmation to accept, then 20 minutes from acceptance to mark ready. Refund the shop items only, keeping fees unchanged until the last shop fails. Then refund the outstanding balance. Preserve rejected suborders for reconciliation. Use only remaining active shops for future dispatch and payout calculations.

Rolling active strikes use seven days. From three failures open a pending case for ₹20 window or ₹40 on demand, capped at ₹50. Five pause the shop. Outages and emergencies require admin confirmation. Include these terms in the seller agreement before rollout. Gateway tests use MockGateway. Live settlement, approval and deduction are separate stages.


## Delivery recovery (migration 19)

Apply migrations before starting workers. NODE_ENV must be development, test or production.
Use the existing seller acceptance endpoint with optional prepMinutes (0?20). Omitting it means no extra delay. On-demand dispatch starts after every remaining shop accepts. For a preparation estimate above dispatch.on_demand_prep_guard_minutes, the shop becomes eligible eight minutes before estimated readiness or immediately on marking ready, whichever comes first. The latest eligible shop determines the search start. The existing two successive two-minute rounds still apply.

POST /driver/stops/{id}/arrive verifies the pickup location and starts the five-minute shop wait. Repeat calls do not restart it. A waiting driver without collected goods is released without a penalty and dispatch resumes once the delayed shop is ready or removed. A driver who has collected other goods retains custody. At 20 minutes after acceptance a still-unready shop is rejected by the seller sweep. Existing stock release, refund and seller failure rules apply. A final shop failure refunds the remaining balance.

### Customer unavailable

1. Use the existing driver arrival and unavailable endpoints at the delivery pin. Operations can find unresolved reports in GET /admin/attempts.
2. A freshly verified Operations admin checks two distinct calls and the customer notice against contact records, then posts their UTC timestamps and a reason to /admin/attempts/{id}/close. The backend validates the evidence window and records the decision. It does not place the calls. This closes the attempt, invalidates the delivery code, frees the driver and credits the full attempt earning once.
3. GET /seller/returns lists outstanding lines. POST /seller/attempts/{id}/return confirms all pending goods for the authenticated member's shops. For approved disposal of pending perishables only, Operations posts a reason to /admin/attempts/{id}/dispose. Pending returns stay visible until confirmed.
4. For non-perishables only, the customer can POST /orders/{id}/reattempt within 30 minutes of the first verified closure. Charge one delivery fee. Use the normal signed capture or payment status poll. The worker waits for both payment and goods reconciliation. Scheduled retries use the next available window. Do not pick up perishable lines again.
5. If the window expires unpaid or the second attempt fails, confirmed non-perishable returns are restocked and refunded at item value. No platform or delivery fees are included. Hot food and perishability are snapshotted when the original order is placed.

### Refund recovery

Fresh Finance or Super Admin verification and a reason are required for POST /admin/refunds/{id}/retry. Only a matching provider-confirmed failure with sufficient captured balance can be queued. The next refund sweep submits a new provider key on the original liability. Check GET /admin/refunds for the outcome. Unknown provider results require reconciliation.
