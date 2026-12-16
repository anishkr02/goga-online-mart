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
