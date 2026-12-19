# NijoMart API for frontend developers

Use [the backend setup guide](README.md) for PostgreSQL, environment variables and migrations. Use the same Git revision for the backend and generated client.

Run `npm run api:sync` at the repository root after changing operations. Commit the regenerated web types and route list. The [local web bridge](../CONNECTED.md) omits payment webhooks and removes login tokens from browser responses.

## Check generated web files

Run `npm run api:check` from the repository root after installing backend dependencies. It compares the generated routes and types in memory, ignores CRLF versus LF line endings and exits with a failure on missing or changed files. It does not write files or require a database. Run `npm run api:sync` to fix a mismatch, review the diff and commit the generated files.

The API contract and backend workflow runs on pull requests and pushes to main and anish. Its database tests use a temporary PostgreSQL service. Requiring a green check for merge depends on the repository branch rules.

## Generate without a database

From the repository root in PowerShell, use a current Node.js 22 LTS installation and run

```powershell
Set-Location backend
npm ci
npm run openapi
```

| Generated file in openapi/generated | Purpose |
| --- | --- |
| openapi.json | OpenAPI 3.1 contract for import into Postman or another API tool |
| schema.ts | TypeScript paths, request types and response types |
| client.ts | Typed fetch client factory |

Generated files are ignored by Git. Regenerate after changing branches or API contracts. No database, provider credentials, server or paid service is needed to generate them.

## Try the local API

From the backend folder with the development environment configured and migrations applied, run `npm run dev`. Set NODE_ENV to development. Open [Swagger UI](http://localhost:4000/docs) or [the JSON specification](http://localhost:4000/docs/openapi.json). Match the port to PORT. Use localhost or 127.0.0.1 on the same machine. The compiled server has no documentation routes.

1. Expand health, choose GET /health, then **Try it out** and **Execute**. A healthy database returns 200.
2. Try GET /catalogue/categories and GET /catalogue/shops without signing in. Clear optional filters or substitute real development IDs. Send both coordinates or neither.
3. For protected operations, click **Authorize** and paste only the token into the matching field. Clear it when finished. Example IDs, codes and tokens are fictional. Executing a write changes the connected database. Use disposable accounts and mock payments.
4. For a validation failure, inspect error and issues. For 401 sign in again. For 403 check the role and freshness. After 409 reload current state. For 422 check the cart, slot and idempotency key. For 429 wait before retrying. After uncertain payment results check GET /orders/{id}/payment before starting another attempt.

| Team | Where to start | Credentials |
| --- | --- | --- |
| Bishnu | [Catalogue](CATALOGUE.md), cart preview, quotes, orders | Public browsing, DeviceBearer for checkout |
| Avinay | Shop application, inventory, [seller orders](SELLER_ORDERS.md) | DeviceBearer and required shop membership |
| Anish | Driver login, payments, [admin setup](ADMIN_ACCESS.md), [operations](ADMIN_OPERATIONS.md) | DeviceBearer for driver and admin enrollment, AdminBearer for admin operations |

Use the same Idempotency-Key and payload when retrying POST /orders after a timeout. A new order returns 201 and a replay returns 200. Gateway callbacks use signatures on exact request bytes and are only for provider integration. Never put gateway secrets in a frontend. Preserve string amounts and identifiers to avoid rounding large integers.

## Connect a TypeScript app

Copy client.ts and schema.ts together into the consuming app, then install `openapi-fetch@0.15.2` in that app. Example from a module next to those files

```ts
import { createNijoMartClient } from './client.js';

const api = createNijoMartClient('http://localhost:4000');
const { data, error } = await api.GET('/catalogue/shops', {
  params: { query: { limit: 10, offset: 0 } },
});
if (error) throw new Error(error.error);
console.log(data.shops.map(shop => shop.name));
```

Pass a token as the second argument for authenticated calls. Create separate device and admin clients. Replace the admin client when reauthentication rotates its token. Do not reuse a client across users.

## Maintain the contract

Update openapi/operations.ts when adding a handler, response field, status or permission. Import existing Zod request validators where possible. Document refinements that cannot be represented by a single schema. openapi/document.ts assembles examples, parameters, credentials and common errors. The server uses the same in-memory document as the generator.

Run `npm run openapi`, `npm run typecheck`, `npm run build` and `npm test`. The full suite requires TEST_DATABASE_URL ending in _test. Tests compare methods and paths with Fastify, validate examples, check local access, and check documented statuses and successful response shapes exercised by the PostgreSQL fixtures. Untested business cases and external providers still need integration tests.
