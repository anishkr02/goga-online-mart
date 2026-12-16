# Development roadmap

[Home](../README.md) · [Blueprint](BLUEPRINT.md) · [API reference](API_REFERENCE.md)

**16 December 2026.** Stages follow the project plan. The numbers in the first column identify individual work areas. Implemented refers to backend behaviour at the tested checkpoint. A feature still needs its relevant client and external checks before pilot use.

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
| 12 | 4 | OpenAPI | Publish machine-readable contracts alongside the current Markdown reference. |
| 13 | 4 | Web integration | Exercise customer, seller and admin flows against the same API. |
| 14 | 5 | Driver client | Build Expo availability, offers, pickup and delivery screens. |
| 15 | 5, 6 | Dispatch and batching | Test competing acceptances, timers, capacity and detours. |
| 16 | 6, 7 | Rewards and settlements | Verify limits, claims and a complete payout cycle against the ledger. |
| 17 | 8 | End-to-end verification | Rehearse success, partial rejection, lost callback and failed delivery. |
| 18 | 8 | Gogamukh pilot | Pending operational review, approved live provider and launch decision. |

## Next milestone

Publish the OpenAPI contract for the shared backend. Document the separate admin bearer and customer device sessions, role-specific response fields and error cases. Check the contract against the API tests before integrating the clients.

## Release checks

- [ ] Verify service polygons, representative routes and delivery promises in the pilot area.
- [ ] Reconcile sandbox orders and refunds with provider records and the internal ledger.
- [ ] Confirm client permissions, private data handling and operational escalation.
- [ ] Exercise a complete order across customer, seller, driver and administrator accounts.
- [ ] Review external provider readiness and obtain a separate launch decision.
