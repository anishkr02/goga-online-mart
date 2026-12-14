# NijoMart Backend

Node 20 + TypeScript (strict) + Fastify + Zod + `pg` + Vitest backend for NijoMart.

## Prerequisites

- Node.js `>=20` (pinned in `.nvmrc` and `package.json`)
- PostgreSQL 15+ (local Postgres or Supabase Postgres)

## Setup

```bash
cd backend
npm install
cp .env.example .env
# Fill .env values locally (never commit .env)
npm run migrate
npm run dev
```

## Environment Variables

| Variable | Required | Purpose | Example / Notes |
|---|---|---|---|
| `PORT` | No | HTTP listen port | `4000` (default `4000`) |
| `HOST` | No | HTTP bind address | `0.0.0.0` (default `0.0.0.0`) |
| `NODE_ENV` | No | Runtime mode (`development`, `test`, `production`) | `development` |
| `LOG_LEVEL` | No | Fastify/Pino log level | `info` |
| `CORS_ORIGIN` | Yes in prod | Allowed browser origin(s), comma-separated | `http://localhost:3000` |
| `APP_BASE_URL` | For email links | Public application base URL used for driver email verification and password reset links | `https://nijomart.example` |
| `TRUST_PROXY` | No | Trust `X-Forwarded-For` proxy headers (`true`/`false`, default `false`) | `true` behind reverse proxy, `false` locally |
| `DATABASE_URL` | Yes | PostgreSQL connection string for migrations & runtime | `postgres://user:pass@localhost:5432/nijomart` |
| `TEST_DATABASE_URL` | For tests | Dedicated scratch PostgreSQL connection string for Vitest | `postgres://user:pass@localhost:5432/nijomart_test` |
| `OTP_PEPPER` | Yes | Server secret pepper for HMAC-SHA256 hashing of OTP codes (min 32 chars) | Generate random 32+ byte hex |
| `AUTH_TOKEN_PEPPER` | Yes | Server secret pepper for HMAC-SHA256 hashing of session tokens & device IDs (min 32 chars) | Generate random 32+ byte hex |
| `PAYOUT_ENCRYPTION_KEY` | Stage 2+ | 32-byte key for encrypting bank/UPI payout details | Generate random 32-byte hex |
| `SMS_PROVIDER` | No | SMS provider adapter (`mock` only in Stage 1) | `mock` |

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
The screen should wait a moment after typing before calling preview (limit: 120 requests a minute per user).

### OPEN questions (safest option chosen)
- Staff stock updates: staff are blocked for now.
- Perishables: only an admin can flag them and there is no admin API yet; the database already refuses an active perishable product.
- Seller picks the category when adding a product, so a wrong or cheating choice (for example fashion as grocery at 0%) needs an admin check later.
- Product photos upload and many photos per product are not built.

## Scripts

- `npm run migrate` — Apply SQL migrations from `../supabase/migrations` idempotently.
- `npm run typecheck` — Run TypeScript strict type-checking.
- `npm test` — Run Vitest integration tests against a real PostgreSQL database (`TEST_DATABASE_URL` or `DATABASE_URL`).
- `npm run dev` — Start dev server with watch mode.
- `npm run build && npm start` — Compile to `dist/` and run.
