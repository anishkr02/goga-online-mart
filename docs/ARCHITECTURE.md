# System architecture

[Home](../README.md) · [Blueprint](BLUEPRINT.md) · [Schema](DATA_MODEL.md) · [Routes](API_REFERENCE.md)

NijoMart uses a modular monolith. A single Fastify process exposes the shared API. TypeScript services own business rules and use PostgreSQL transactions for changes that must succeed together. This lets a small team change order handling without coordinating a separate deployment for inventory or finance.

## Request path

```mermaid
flowchart TD
  Client[Web or mobile client] --> HTTP[Fastify routes]
  HTTP --> Guard[Session and role checks]
  Guard --> Validation[Zod input validation]
  Validation --> Shop[Shops and products]
  Validation --> Order[Orders and stock]
  Validation --> Money[Payments and refunds]
  Validation -.-> Future[Catalogue and dispatch]
  Shop --> PG[(PostgreSQL)]
  Order --> PG
  Money --> PG
  Order --> Pricing[Quote and pricing rules]
  Pricing --> Distance[Distance provider]
  Distance --> Maps[Google Routes or estimate]
  style PG fill:#0D2418,color:#fff
```

This is the protected request path. Public authentication routes and signed webhooks have separate checks. The dashed module is planned. Existing Next.js screens and legacy Supabase access are being aligned with this design. See [alignment history](ALIGNMENT.md).

| Boundary | Responsibility | Code |
|---|---|---|
| Transport | CORS, error responses, registration and rate limits | [app.ts](../backend/src/app.ts) |
| Identity | Bearer sessions, account and role checks | [middleware](../backend/src/middleware) |
| Contracts | Validate request fields and dispatch service calls | [routes](../backend/src/routes) |
| Business rules | Recalculate prices, reserve stock, handle seller actions and post ledger entries | [services](../backend/src/services) |
| Pricing | Fees, zones, distance and rule parsing | [pricing](../backend/src/pricing) |
| Runtime | Environment, adapters and periodic processing | [server.ts](../backend/src/server.ts) |

## Quote to order

```mermaid
sequenceDiagram
  participant C as Customer
  participant API as Backend
  participant D as Distance provider
  participant DB as PostgreSQL
  C->>API: POST /quotes with items and pin
  API->>DB: Read products, zones and pricing rules
  API->>D: Distance for each distinct shop
  D-->>API: Metres and source
  API->>DB: Save quote and expiry
  API-->>C: Quote ID and total in paise
  C->>API: POST /orders with retry key
  API->>DB: Check quote and reserve stock atomically
  DB-->>API: Order ID or conflict
  API-->>C: Payment pending or review cart
```

Order placement reuses the stored distance. With a configured key, Routes requests driving metres without live traffic. Temporary failures use the configured estimate. A confirmed empty route rejects checkout. The estimate can understate detours. See [Maps checks](../backend/GOOGLE_ROUTES.md).

## Payment boundary

```mermaid
flowchart TD
  Order[Order payment] --> Service[Payment service]
  Service --> Adapter[PaymentGateway interface]
  Adapter --> Mock[Local mock]
  Adapter --> CF[Cashfree sandbox]
  Adapter -.-> Other[Future provider]
  CF --> Hook[Signed notification]
  Hook --> Verify[Verify original bytes and timestamp]
  Verify --> Capture[Deduplicate and check amount]
  CF --> Poll[Server status lookup]
  Poll --> Capture
  Capture --> Ledger[Order and ledger transaction]
  Ledger --> Refund[Refund service]
  Refund --> Adapter
```

Only one provider is active per backend process. The mock supports offline development. Cashfree is sandbox-only. New gateways implement [PaymentGateway](../backend/src/services/gateway.ts) and register in [provider selection](../backend/src/services/payment-provider.ts). Checkout formats may need client support. Reconcile outstanding transactions before switching.

A signed event and its effect are written together. A repeated event or payment ID cannot create another capture posting. A late or wrong-amount capture creates a refund obligation. Refund submission checks the intended payment and amount. An ambiguous capture requires reconciliation. Browser redirects do not confirm payments. See [sandbox verification](../backend/CASHFREE_SANDBOX.md).

## Background work and recovery

Every 30 seconds the server checks overdue unpaid orders, processes automatic refunds and checks seller deadlines. A running flag prevents overlapping sweeps in one process. A stopped process runs no sweep. PostgreSQL state supports the next check after restart. The in-process timer is not a distributed lock.

| Incident | Expected behaviour | What to inspect |
|---|---|---|
| Gateway status unavailable | Leave the payment unresolved and retry later | Provider setting and open attempt |
| Seller rejects one part | Free its stock and reserve its refund | Shop order, stock movements, ledger and refunds |
| Customer retries checkout | Reuse the same logical attempt | Customer retry key and provider order ID |
| Multiple captures | Record the extra obligation and reconcile before disbursement | Payment IDs and refund status |

## Operational boundaries

Keep server credentials out of clients. Derive shop access from active membership and distinguish owner, manager and staff actions. Keep sensitive attributes out of public catalogue responses. Use an isolated test database.

Before multiple workers or a pilot, exercise concurrent claims, recovery after restart and payment reconciliation. Future dispatch must resolve acceptance races and update trip, pickup and drop-off state together. The planned Expo client will report driver availability and location through the API.
