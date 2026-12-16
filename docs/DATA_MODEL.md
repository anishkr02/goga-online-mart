# PostgreSQL data model

[Home](../README.md) · [Architecture](ARCHITECTURE.md) · [Migrations](../supabase/migrations) · [SQL checks](../supabase/tests)

**Schema checkpoint · migration 10** — 53 application tables. The backend also tracks applied migrations in `schema_migrations`. The SQL definitions are authoritative for column types, constraints and indexes. Tables for planned workflows may already exist.

## Table directory

| Domain | Tables | Purpose |
|---|---|---|
| Identity | `users`, `otp_challenges`, `device_sessions`, `email_tokens`, `admin_permissions` | Accounts, login challenges, devices and delegated privileges |
| Geography | `towns`, `zones`, `addresses` | Saved destinations, town cores and service boundaries |
| Drivers | `vehicle_config`, `driver_profiles`, `driver_documents` | Vehicles, profiles and verification records |
| Merchants | `shops`, `shop_members`, `shop_fees` | Onboarding, membership and registration charges |
| Catalogue | `categories`, `products`, `inventory`, `inventory_movements` | Product hierarchy, listings, quantities and movement history |
| Configuration | `pricing_rules`, `settings` | Versioned fee rules and operational settings |
| Checkout | `delivery_quotes`, `orders`, `shop_orders`, `order_items` | Price snapshots, one customer order and its seller-specific parts |
| Payments | `payments`, `webhook_events`, `refunds` | Attempts, deduplication and money returned |
| Accounting | `ledger_accounts`, `ledger_transactions`, `ledger_entries` | Double-entry postings and balances |
| Rewards | `reward_counters`, `rewards`, `reward_events` | Eligibility, reservations and redemption history |
| Dispatch | `trips`, `deliveries`, `trip_stops`, `trip_offers` | Driver routes and pickup or drop-off assignments |
| Delivery proof | `delivery_attempts`, `delivery_call_logs`, `delivery_otps` | Attempts, contact records and verification |
| Location | `driver_locations_current`, `driver_location_history` | Current and historical positions |
| Settlement | `payout_accounts`, `payouts`, `payout_lines`, `driver_earnings` | Payment destinations, statements and earnings |
| Review | `strikes`, `shop_fines`, `driver_penalties`, `delivery_feedback`, `issue_reports` | Failures, reviews, feedback and claims |
| Operations | `audit_logs`, `jobs` | Change history and queued work |

## Relationships

The diagrams show selected foreign keys. A circle means optional, a bar means one and a fork means many. They describe permitted row counts, including intermediate states.

### Identity, shops and inventory

```mermaid
erDiagram
    users ||--o{ device_sessions : authenticates
    users ||--o{ shop_members : joins
    shops ||--o{ shop_members : authorizes
    shops ||--o{ products : lists
    categories ||--o{ products : classifies
    products ||--o| inventory : tracks
    products ||--o{ inventory_movements : records
```

A category can reference its parent. A product belongs to one shop. SKU uniqueness is scoped to a shop. A supplied MRP bounds the listing price. A physical stock update cannot reduce on-hand quantity below reserved units.

### Checkout and refunds

```mermaid
erDiagram
    users ||--o{ orders : places
    orders ||--o{ shop_orders : contains
    shops ||--o{ shop_orders : receives
    shop_orders ||--o{ order_items : includes
    products ||--o{ order_items : identifies
    orders ||--o{ payments : has
    orders ||--o{ refunds : receives
    payments |o--o{ refunds : funds
    shop_orders |o--o{ refunds : scopes
```

A customer retry key protects order creation. Each shop occurs once per order. The item snapshot preserves quantity, name, unit price and commission at purchase. The product catalogue can change later without rewriting the order.

### Accounting and seller review

```mermaid
erDiagram
    ledger_transactions ||--o{ ledger_entries : groups
    ledger_accounts ||--o{ ledger_entries : receives
    shops ||--o{ shop_fines : faces
    strikes ||--o| shop_fines : supports
    shop_orders ||--o| shop_fines : identifies
```

| Event | Debit | Credit |
|---|---|---|
| Valid customer capture | GATEWAY_CLEARING | ORDER_HOLD |
| Refund reserved from the held balance | ORDER_HOLD | CUSTOMER_REFUND_PAYABLE |
| Refund completed | CUSTOMER_REFUND_PAYABLE | GATEWAY_CLEARING |

Use integer paise. Each transaction must balance. Correct posted money with compensating entries. Duplicate notifications must not post another capture. Refund reservations count toward the outstanding balance before the gateway finishes. A pending fine is a review case and does not authorize a payout deduction.

### Dispatch schema

```mermaid
erDiagram
    orders ||--o| deliveries : requires
    trips |o--o{ deliveries : carries
    trips ||--o{ trip_offers : offers
    trips ||--o{ trip_stops : orders
    deliveries ||--o{ delivery_attempts : records
    deliveries ||--o| delivery_otps : verifies
```

A delivery can exist before a trip is assigned. A trip can collect multiple shop orders. Vehicle configuration covers tum-tum, bike, scooty and cycle. Dispatch behaviour and location retention need pilot validation.

## Independent status fields

| Field | Values in the schema |
|---|---|
| orders.status | pending_payment, placed, completed, cancelled |
| orders.payment_status | unpaid, paid, partially_refunded, refunded, failed |
| shop_orders.status | awaiting_shop, accepted, preparing, ready_for_pickup, picked_up, delivered, rejected, cancelled |
| deliveries.status | pending_dispatch, offered, assigned, picked_up, on_the_way, delivered, failed, cancelled |
| shop_fines.status | pending, approved, waived, deducted |

For example, a placed order can be partially refunded while one seller is ready for pickup. A cancelled order may still have a refund processing. Check each field separately.

## Migration history

| Sequence | Change |
|---|---|
| 1–3 | Base schema, driver credentials, commission support and reset controls |
| 4 | Towns, merchant membership and fees, permissions and stock |
| 5–7 | Order retry keys, payment indexes and refund safeguards |
| 8–9 | Shop review and product details |
| 10 | Seller deadlines and fines, window settings, pause and exemption fields |

Apply the full sequence using the [backend runner](../backend/README.md). Add forward migrations for new changes. Keep private contact, identity, location and payout data out of public responses. Validate the active zone data and review settlement and tax assumptions before launch.

## Invariants to preserve

- Customer total = items + platform fee + delivery fee − delivery discount + GST. The delivery fee already includes any extra pickup charge.
- Seller payable = item total − commission for that shop. A partial refund must preserve other shops’ balances.
- A hot-food order must use on-demand delivery. An active listing cannot be perishable.
- Webhook event IDs are unique within a gateway. A payment can have only one automatic cancellation or excess-payment refund under the migration 7 index. Migration 10 separately limits shop-rejection refunds per suborder.
- A trip has at most one accepted driver offer, even if two drivers respond concurrently.

For historical design context see the [original project guide](NIJOMART_PROJECT_GUIDE.md). Check current migrations and service tests for later changes.
