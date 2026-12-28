# NijoMart backend

[Home](../README.md) · [OpenAPI and Swagger UI](OPENAPI.md) · [API reference](../docs/API_REFERENCE.md) · [Architecture](../docs/ARCHITECTURE.md) · [Schema](../docs/DATA_MODEL.md)

Use Node.js 26 for backend development and tests to match CI and Docker. Vitest 5 requires Node 22.12+, 24 or 26+. The backend uses TypeScript, Fastify, PostgreSQL 15+, Zod and Vitest. Use a separate terminal for the Next.js client. Run these PowerShell commands from a checkout of the project.

## 1. Install

```powershell
Set-Location backend
npm ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Keep existing local settings. Use [the example](.env.example) to identify missing names. Edit only your private .env. Blank values for defaulted fields such as PORT, NODE_ENV, HOST, LOG_LEVEL and SMS_PROVIDER can fail validation. Set valid values or remove those lines to use defaults.

## 2. Test in isolation

Set only TEST_DATABASE_URL for database tests. Use a disposable local database whose name ends in `_test`, for example `nijomart_test`. The PostgreSQL role needs permission to create temporary databases or to reset the dedicated scratch schema.

> **Data loss warning** — If the helper cannot create a separate database it can drop and recreate the public schema of the named test database. Never use a shared, development or production data store for tests. See [the test helper](tests/helpers/db.ts).

```powershell
npm run typecheck
npm test
```

The tests run migrations automatically. The December 16 checkpoint passed 124 tests across 18 files with PostgreSQL and simulated integrations.

## 3. Start the local API

Create a separate empty local database for the app. Set DATABASE_URL to that database, configure independent random OTP_PEPPER and AUTH_TOKEN_PEPPER values and check the target before migrating.

```powershell
npm run migrate
npm run dev
```

The migration runner applies pending files from [supabase/migrations](../supabase/migrations) in order. No legacy seed is required for the test suite. From another PowerShell terminal run `Invoke-RestMethod http://localhost:4000/health`. Expect status and db to both be ok. A fresh app database still needs suitable delivery zones, approved shops, items and stock before checkout.

## Environment reference

| Configuration | Purpose |
|---|---|
| `DATABASE_URL` | Local app and migration connection. Example shape `postgresql://USER:PASSWORD@127.0.0.1:5432/nijomart` |
| `TEST_DATABASE_URL` | Dedicated scratch database only. Required by the database tests. |
| `HOST`, `PORT` | Defaults 0.0.0.0 and 4000. Set HOST to 127.0.0.1 for local-only listening. |
| `NODE_ENV`, `LOG_LEVEL` | Development and info by default |
| `CORS_ORIGIN`, `APP_BASE_URL` | Browser origins and base URL for email links |
| `TRUST_PROXY` | Leave false locally. Enable only behind a trusted proxy. |
| `OTP_PEPPER`, `AUTH_TOKEN_PEPPER` | Independent server secrets, minimum 16 characters each. Use strong randomly generated values. |
| `SMS_PROVIDER` | mock |
| `PAYMENT_PROVIDER` | off, mock or cashfree_sandbox. Empty retains the existing secret-based mock behaviour outside production. |
| `PAYMENT_WEBHOOK_SECRET` | Local mock only. At least 16 characters when set. |
| `CASHFREE_CLIENT_ID`, `CASHFREE_CLIENT_SECRET` | Required together for sandbox mode only |
| `GOOGLE_ROUTES_API_KEY` | Optional. A blank key retains the distance estimate. |
| `PAYOUT_ENCRYPTION_KEY` | Reserved in the template for future payout work |

See [runtime validation](src/config/env.ts), [Cashfree sandbox](CASHFREE_SANDBOX.md), [Google Routes](GOOGLE_ROUTES.md) and [seller orders](SELLER_ORDERS.md). Avoid switching providers while payments or refunds are outstanding. Never commit private environment files.

## Driver Authentication

Phone verification uses `/auth/otp/request` and `/auth/otp/verify` with purpose `driver_register`. An authenticated, phone-verified user can register at `/driver/register`; email verification and password reset messages use the mock `EmailSender` unless an application-supplied sender is configured.

- `POST /driver/email/verify` verifies a one-time email token.
- `POST /driver/login` and `POST /driver/login/pin` return a device session.
- `POST /driver/pin/set` requires a password-authenticated device session.
- `POST /driver/password/forgot` and `/driver/password/reset` handle reset tokens.

Password, PIN, token-expiry, reset-email, lockout, and session-duration limits are read from the database `settings` table.

## Seller products and stock

All routes need a signed-in user who is an **owner or manager** of a shop (staff cannot manage products). Adding, changing and stock need an **approved** shop; list, view and price preview work before approval. Money is whole paise.

| Route | What it does |
|---|---|
| `GET /seller/categories` | categories with commission rate and the "0% at MRP" flag |
| `GET /seller/products?limit&offset` | the shop's products, each with `commissionBp`, `commissionPaise`, `sellerReceivesPaise` and `stock` |
| `POST /seller/products` | add a product (optional first stock `quantity`) |
| `POST /seller/products/preview-price` | `{categoryId, pricePaise, mrpPaise?}` returns what the seller receives, saves nothing |
| `GET`, `PATCH /seller/products/:id` | view, or change name, price, MRP, description, image, SKU, unit, switches |
| `PUT /seller/products/:id/stock` | `{onHand, lowStockThreshold?, note?}` |
| `GET /seller/products/:id/stock-history` | the last stock movements |

Rules: price can never be above MRP; the category (so the commission rate) cannot be changed by a seller; a seller cannot set perishable or commission fields; every change is written to `audit_logs`; one SKU per shop (any letter case); `imageUrl` must start with `https://` (a link only, no upload yet).
`commissionPaise` and `sellerReceivesPaise` are for **one unit**; an order rounds per line, so a multi-unit line can differ by a paisa.
`onHand` is the number physically in the shop. Units held by open orders stay reserved, so `available = onHand - reserved`, and a lower number than the reserved units is refused (409).
The screen should wait a moment after typing before calling preview (respect the configured rate limit).



## Development checks

- Debounce seller price previews. Category review and multi-image uploads remain future work.
- Add schema changes as new migrations and update migration assertions and relevant SQL tests.
- Run `npm run build` to compile into dist. Use `npm start` for the compiled server.
- If migration reports a missing DATABASE_URL, check the current folder and app connection. For tests alone, the dedicated TEST_DATABASE_URL suffices.
- When a quote fails, check the customer zone, availability, owner restrictions, hot-food rules, distance and opening state. GeoJSON coordinates use longitude followed by latitude.
