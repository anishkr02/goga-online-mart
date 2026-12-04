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
| `TRUST_PROXY` | No | Trust `X-Forwarded-For` proxy headers (`true`/`false`, default `false`) | `true` behind reverse proxy, `false` locally |
| `DATABASE_URL` | Yes | PostgreSQL connection string for migrations & runtime | `postgres://user:pass@localhost:5432/nijomart` |
| `TEST_DATABASE_URL` | For tests | Dedicated scratch PostgreSQL connection string for Vitest | `postgres://user:pass@localhost:5432/nijomart_test` |
| `OTP_PEPPER` | Yes | Server secret pepper for HMAC-SHA256 hashing of OTP codes (min 32 chars) | Generate random 32+ byte hex |
| `AUTH_TOKEN_PEPPER` | Yes | Server secret pepper for HMAC-SHA256 hashing of session tokens & device IDs (min 32 chars) | Generate random 32+ byte hex |
| `PAYOUT_ENCRYPTION_KEY` | Stage 2+ | 32-byte key for encrypting bank/UPI payout details | Generate random 32-byte hex |
| `SMS_PROVIDER` | No | SMS provider adapter (`mock` only in Stage 1) | `mock` |

## Scripts

- `npm run migrate` — Apply SQL migrations from `../supabase/migrations` idempotently.
- `npm run typecheck` — Run TypeScript strict type-checking.
- `npm test` — Run Vitest integration tests against a real PostgreSQL database (`TEST_DATABASE_URL` or `DATABASE_URL`).
- `npm run dev` — Start dev server with watch mode.
- `npm run build && npm start` — Compile to `dist/` and run.
