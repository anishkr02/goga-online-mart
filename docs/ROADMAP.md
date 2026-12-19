# Development roadmap

[Home](../README.md) · [Blueprint](BLUEPRINT.md) · [API reference](API_REFERENCE.md)

**17 December 2026.** Stages follow the project plan. The numbers in the first column identify individual work areas. Implemented refers to backend behaviour at the tested checkpoint. A feature still needs its relevant client and external checks before pilot use.

| # | Stage | Area | Status and next evidence |
|---|---|---|---|
| 01 | 1 | Database foundation | Implemented. Fresh PostgreSQL migration tests pass. |
| 02 | 1 | Authentication | Core implemented. Validate real OTP and email delivery. |
| 03 | 2 | Pricing and commission | Implemented. Keep TypeScript and SQL examples in agreement. |
| 04 | 2.5, 3 | Schema alignment and orders | Order reservations implemented. Migrate legacy client dependencies. |
| 05 | 4 | Seller onboarding | Application and admin review implemented. |
| 06 | 4 | Products and inventory | Stock movements and price preview implemented. |
| 07 | 4 | Seller orders | Decisions, deadlines, refunds and pending penalties implemented. |
| 08 | 3 | Road distance | Adapter tested with fixtures. Compare ten local routes and verify quotas. |
| 09 | 3, 3B | Payments and refunds | Sandbox adapter tested with simulated responses. Verify sandbox checkout, callbacks and partial refunds. |
| 10 | 4 | Customer catalogue | [Catalogue APIs](../backend/CATALOGUE.md) implemented. Validate with customer web and pilot data. |
| 11 | 4 | Admin operations | [Admin access](../backend/ADMIN_ACCESS.md) and [operational APIs](../backend/ADMIN_OPERATIONS.md) implemented. Driver verification, claims execution and settlement remain separate. |
| 12 | 4 | OpenAPI | [OpenAPI 3.1, local Swagger UI and TypeScript client generation](../backend/OPENAPI.md) implemented. |
| 13 | 4 | Web integration | [Local Stage 4G flows](../CONNECTED.md) tested with synthetic data. Cashfree sandbox validation remains open. |
| 14 | 5 | Driver client | [Driver desk](../driver-app/README.md) covers availability, offers, pickup, delivery code and earnings. Native device checks remain. |
| 15 | 5, 6 | Dispatch and batching | Single-order dispatch tested. Multi-order batching and detour checks remain. |
| 16 | 6, 7 | Rewards and settlements | Verify limits, claims and a complete payout cycle against the ledger. |
| 17 | 8 | End-to-end verification | Rehearse success, partial rejection, lost callback and failed delivery. |
| 18 | 8 | Gogamukh pilot | Pending operational review, approved live provider and launch decision. |

## Stage 5 verification and Stage 6 plan

Run the four-account rehearsal with `npm --prefix backend test -- tests/seller-orders.test.ts -t rehearses`. It covers mock payment, seller acceptance, dispatch, pickup, delivery code, duplicate handover protection, inventory, driver credit and admin order history in a disposable PostgreSQL database.

Before enabling batching, rehearse the client flow with separate sessions. Verify real foreground GPS, stale fixes, offline/reconnect and shop arrival on a phone. Check the seller, driver, admin and customer recovery controls, including calls, returns and a paid retry. Keep emergency escalation and native notifications on the Stage 5 checklist.

### Stage 6A and 6B ? Scheduled pairs and capacity

Start with a read-only comparison. Use two paid, ready orders with overlapping delivery windows and nearby shops. Keep on-demand and hot-food trips separate. Do not create offers or change assignments during evaluation.

| Scenario | Expected decision |
|---|---|
| Two ordinary orders, two bag units available, same zone and feasible route | Accept the pair |
| Combined packed weight exceeds the vehicle limit or either order requires special handling | Reject for capacity |
| Either order already assigned, unpaid, awaiting a shop or out of window | Exclude it |
| Additional route time exceeds 10 minutes, a delivery misses its slot or the first pickup is more than 45 minutes before a drop-off | Reject for time |
| Vehicle distance limit exceeded or zone compatibility unknown | Keep separate |

Live batching stays off. Run `npm --prefix backend run batch:preview` with a migrated local development database. The simulator accepts exactly two orders. The lower of `dispatch.preview_max_orders` and the legacy `batch.max_orders` applies, with a hard ceiling of two. Set the preview limit to one to reject pairs. Check one unit per ordinary order, combined packed weight, handling and vehicle range. Heavy orders that exceed single-trip capacity require manual arrangements and customer approval.

### Stage 6E?6H ? Pilot preview rules

Use scheduled orders only. Exclude hot food and on-demand orders. Include approach distance, service and waiting in time estimates. Keep the 10-minute detour and 45-minute carrying limits. The preview applies no discount and creates no offers or payments. Defer 6C, 6D and 6I.

### Stage 6J ? Load and concurrency

Run concurrent preview evaluations with independent eligibility and capacity inputs. Check that invalid cases cannot change other results. Before any future live rollout, recheck assignment, stock, driver location and capacity in one transaction. Adapt single-delivery trip assumptions before enabling shared offers. Test two drivers racing for the same batch, a late seller, a rejected pickup and one unavailable customer while the remaining deliveries continue. Verify one code and one settlement record per eligible attempt. Any live rollout or increase beyond pairs needs a separate decision.

## Release checks

- [ ] Verify service polygons, representative routes and delivery promises in the pilot area.
- [ ] Reconcile sandbox orders and refunds with provider records and the internal ledger.
- [ ] Confirm client permissions, private data handling and operational escalation.
- [ ] Exercise a complete order across customer, seller, driver and administrator accounts.
- [ ] Review external provider readiness and obtain a separate launch decision.
