# NijoMart

**Our Gogamukh. Our Shops. Our Doorsteps.**

![In development](https://img.shields.io/badge/status-in_development-C71F2D) ![TypeScript](https://img.shields.io/badge/backend-TypeScript-3178C6) ![PostgreSQL](https://img.shields.io/badge/database-PostgreSQL-4169E1) ![Sandbox](https://img.shields.io/badge/payments-sandbox-D4A338)

[Blueprint](docs/BLUEPRINT.md) · [Architecture](docs/ARCHITECTURE.md) · [Data model](docs/DATA_MODEL.md) · [API reference](docs/API_REFERENCE.md) · [Setup](backend/README.md) · [Roadmap](docs/ROADMAP.md)

NijoMart connects households in Gogamukh, Dhemaji, Assam with neighbourhood shops and local delivery partners. A household can combine items from several shops in one checkout. Each seller sees only their part of the order.

For example, if a stationery shop declines its items while a grocer accepts, the backend releases the stationery stock and refunds those items. The grocery order stays open. If every shop declines, the customer gets the remaining balance back, including fees.

> **Development snapshot · 17 December 2026**  
> Stage 5 · 13 migrations · 172 backend tests in 21 suites. [Run the connected local demo](CONNECTED.md). External services were simulated.

## Who builds what

| Experience | Owner | Current scope |
|---|---|---|
| Customer web | Bishnu | Local catalogue, cart, delivery windows, checkout and payment status. |
| Seller web | Avinay | Shop setup, products, inventory and order handling |
| Driver mobile | Anish | [Expo and local browser driver flows](driver-app/README.md) through delivery confirmation and earnings. |
| Admin web | Anish + Avinay | Local authenticator login, dashboard, live dispatch and shop review. |
| Shared backend | Anish | Authentication, pricing, orders, payments, refunds and database |

## How it fits together

The target design gives each client the same API. Solid lines show backend connections. Dashed client links show integration work, and dashed service links require configuration.

```mermaid
flowchart TD
  C[Customer web] --> B[Next.js local bridge]
  S[Seller web] --> B
  D[Driver app] --> API
  A[Admin web] --> B
  B --> API[Fastify API]
  API --> Services[TypeScript services]
  Services --> DB[(PostgreSQL)]
  Services -.-> Maps[Google Routes]
  Services -.-> Pay[Cashfree sandbox]
  style API fill:#9C1420,color:#fff
  style DB fill:#0D2418,color:#fff
```

The web project uses Next.js 15 and React 19. The separate Node.js backend uses Fastify, Zod, pg and Vitest. The [alignment notes](docs/ALIGNMENT.md) describe older web routes and database dependencies. A visible screen does not guarantee a working end-to-end flow.

## Run locally

For the web preview, start in the repository root with Node.js 22 and npm.

```powershell
npm install
npm run dev
```

Open [localhost:3000](http://localhost:3000). Some legacy screens require their original Supabase configuration. Keep server credentials out of browser variables.

For the API, follow [backend setup](backend/README.md) in a second terminal. Tests use a dedicated scratch database. No Google key or Cashfree account is needed for the automated suite.

### Compiler and lint dependencies

The app and backend use TypeScript 7.1.2. The root lint command runs ESLint 10.17.0. Use `npm ci` at the root and `npm ci --prefix backend` for the API. Each command installs its private tooling workspace from the corresponding lockfile.

- `backend/openapi` uses TypeScript 5.9.3 because openapi-typescript needs the JavaScript compiler API.
- `tooling/lint` keeps Next's lint plugins with TypeScript 5.9.3 and their ESLint 9 peer dependency. Keep ts-api-utils with that compiler when refreshing the lockfile. Moving it to the app compiler breaks lint even if npm accepts the version range.

After changing these dependencies, run `npm run lint`, `npm run typecheck`, `npm run api:check` and `npm --prefix backend run typecheck`. Docker skips the tooling workspaces during the image builds.

| Path | Start here when you need to… |
|---|---|
| [backend/src](backend/src) | Follow server behaviour from routes to services |
| [backend/tests](backend/tests) | Check edge cases and reproduce business rules |
| [supabase/migrations](supabase/migrations) | Inspect the ordered PostgreSQL schema |
| [supabase/tests](supabase/tests) | Check SQL constraints and pricing examples |
| [docs](docs) | Understand architecture, scope and next steps |

## Design language

The visual identity draws on Assamese and Mising craft. Gamusa crimson (`#C71F2D`) marks primary actions, cotton ivory (`#FFFDF8`) provides a neutral surface, Muga gold (`#D4A338`) highlights details and forest green (`#0D2418`) anchors dark panels. Keep the Jaapi and Gamusa motifs legible at small sizes.

## Contributing

Start from an up-to-date branch, keep each change focused and review `git diff` before committing. Coordinate shared contracts with the relevant screen owner. Add regression tests for changed rules and a new migration for schema changes. Keep local credentials, customer data and internal planning notes out of commits. Report suspected security issues privately to the maintainers.
