# Admin operations

Use the separate bearer from [Admin access](ADMIN_ACCESS.md). Requests return 401 for missing or expired sessions and 403 for insufficient permissions or stale verification. Reauthenticate for sensitive actions. All paths below start with /admin.

## 4E.2 · Dashboard

GET /dashboard returns asOf, timezone, orders.placedToday and orders.active for every admin. Today starts at midnight in Asia/Kolkata. Counts use a single PostgreSQL snapshot. Active means the order is currently placed. Counts for queues include earlier dates.

| Additional fields | Who sees them |
| --- | --- |
| customers.uniqueBuyersToday, openIssues | Operations and Support |
| operations with shopsPending, shopsPaused, pendingFines, driversPending, driversOnlineRecent | Operations |
| finance with grossCapturedTodayPaise, pendingRefunds, failedRefunds, pendingRefundPaise, readyPayouts | Finance |

Super Admins see all fields. Multiple roles receive the union. Money uses exact decimal strings in paise. Gross captures include subsequently refunded payments and are separate from platform earnings. Recent drivers must be approved, active and online with a non-mock location within 60 seconds. Assignment also depends on dispatch checks such as bag capacity.

**Shop decisions** — Super Admins may review, reopen and exempt their own shops. Operations admins may view their own shops but cannot approve, reject or reopen a shop they own or actively belong to. Exemptions still require a freshly verified Super Admin. The exception is centralized in src/services/shop-review-policy.ts for future removal.

## 4E.3 · Operations and disputes

List endpoints below take optional limit (1–100, default 25), offset (default 0) and status. Each returns an array named after the resource. Use the record UUID for detail and decision paths.

| Route | Access | Default view |
| --- | --- | --- |
| GET /orders | Support or Operations | All order statuses, newest first |
| GET /orders/:id | Support or Operations | Order and shop statuses without delivery address |
| GET /drivers | Operations | Pending profiles and verified document types |
| GET /issues | Support or Operations | Open issues with a photo indicator |
| GET /fines | Operations | Pending fines with seller explanations |

Super Admins also see these queues. Only a freshly verified Super Admin may submit decisions. Both decision routes require a reason of 5–500 characters. An accepted decision writes an audit event in the same transaction. A repeated decision returns 409.

- POST /issues/:id/decision accepts `{"status":"approved","bearer":"platform","reason":"Reviewed evidence"}`. Bearer can be seller, driver or platform. For rejection use status rejected and omit bearer. Approval records responsibility for the claims workflow. It does not create a refund or close the claim as resolved.
- POST /fines/:id/decision accepts `{"status":"approved","reason":"Reviewed seller explanation"}` or status waived. Approval must wait until explain_until. Waiving a fine leaves the strike in place. Use the existing shop-order exemption for a verified incident to remove the strike and waive any pending fine. Exemption is blocked after approval or deduction. Settlement deductions run separately.

Driver verification remains a review queue. Vehicle-specific approval criteria and secure evidence access belong to driver onboarding. Neither driver document paths nor customer photo paths are returned.

## 4E.4 · Finance, reporting and settings

Finance and Super Admins have read-only access to these routes.

- GET /reports/daily?date=2026-12-16 uses midnight to midnight in Asia/Kolkata. ordersPlaced uses placement time. captureCount and grossCapturedPaise use capture time. refundedToDatePaise counts completed refunds tied to those captures, including later refunds. netCollectedPaise subtracts these from gross captures. Historical results can therefore change. This report measures collections, not profit or commission.
- GET /refunds accepts an optional status filter. GET /payouts accepts optional kind (seller or driver) and status. GET /payouts/:id includes lines_total_paise across all lines and a page of statement lines. These routes accept limit and offset as above. Bank details, UTR and gateway credentials are excluded. Review has no payment side effects.

Super Admin routes

- GET /audit returns paginated event metadata, newest first. Sensitive payloads are excluded.
- GET /settings lists selected operating settings and the editable keys. PATCH /settings/orders.slot_max_days_ahead accepts e.g. `{"expected":2,"value":3,"reason":"Pilot scheduling"}` with fresh verification. The booking horizon accepts 1–7 days and windows.cutoff_minutes accepts 15–180 minutes. These are initial API limits. A stale prior value returns 409. Reload before retrying. Existing caches may take about a minute to refresh. Security, pricing, fines and slot definitions cannot be changed here.

Run `npm run typecheck` and `npm test` with a disposable test database. The dashboard and shop policy tests live in tests/shops.test.ts. The end-to-end review and reporting cases reuse real order and payment fixtures in tests/seller-orders.test.ts.
