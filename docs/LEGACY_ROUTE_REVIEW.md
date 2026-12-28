# Legacy route review for Avinay and Anish

No redirects, deletions or data migrations are included here. These are proposed destinations for review, not a routing change.

| Existing page | Dependency or behavior to review | Candidate destination |
| --- | --- | --- |
| `/login` | Calls the old `/api/auth/phone` route. Check links carrying a return path. | `/join?mode=login` with a validated local return path |
| `/admin/onboarding` | Uses the former shop and driver onboarding APIs. Review pending applications and one-time codes. | Onboarding and Drivers in `/connected/admin` |
| `/seller/login`, `/seller/select-shop`, `/seller/dashboard` | Legacy seller session and shop selection. Confirm multi-shop support and role selection. | `/connected/seller` |
| `/seller/products`, `/seller/inventory`, `/seller/orders`, `/seller/finance`, `/seller/onboarding`, `/seller/shop` | Check inventory, image storage, order history, balances and onboarding individually. | Map each supported function to the connected seller interface before changing links. |
| Remaining `/admin/*` and `/driver/*` pages | Some screens use the older client store rather than Supabase directly. Check old bookmarks, dashboard links, native app links and role parity. | `/connected/admin`, `/connected/driver` or the native driver app, subject to review |

Several legacy API handlers call `blockLegacyApi` outside development. A rendered page alone does not establish that its actions work. The private smoke test verifies the legacy seller dashboard API remains closed. Keep legacy payment webhooks separate from page redirects. Inventory any active integrations before changing those URLs.

Before retirement, agree on the destination for each page, review remaining users and data, test roles and deep links, and retain a rollback plan. Preserve the Supabase migrations directory used by the current PostgreSQL backend. Keep storage configuration until image usage has been checked.

Run scripts/staging/check-legacy-api-guard.mjs with the backend TypeScript loader before each release. The local review covered 25 handlers in 13 files. Guard checks do not establish feature parity. Anish and Avinay should verify bookmarks, role permissions and historical records for each destination before approving any redirects or removal.
