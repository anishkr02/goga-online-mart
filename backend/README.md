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

## Scripts

- `npm run migrate` — Apply SQL migrations from `../supabase/migrations` idempotently.
- `npm run typecheck` — Run TypeScript strict type-checking.
- `npm test` — Run Vitest integration tests against a real PostgreSQL database (`TEST_DATABASE_URL` or `DATABASE_URL`).
- `npm run dev` — Start dev server with watch mode.
- `npm run build && npm start` — Compile to `dist/` and run.
