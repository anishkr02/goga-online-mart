# Backend API reference

[Home](../README.md) · [Local setup](../backend/README.md) · [Route schemas](../backend/src/routes)

The local Fastify base URL defaults to `http://localhost:4000`. Use JSON and `Authorization: Bearer <session-token>` on protected routes. Replace `:id` with the relevant UUID. A seller order ID identifies one shop’s portion of a customer order.

## Session and driver access

| Method and path | Contract |
|---|---|
| `GET /health` | Service health probe |
| `POST /auth/otp/request` | Phone and purpose, one of signup, new_device or driver_register |
| `POST /auth/otp/verify` | Phone, matching purpose, code, deviceId and optional fullName |
| `GET /auth/me` | Current session identity |
| `POST /driver/register` | Authenticated registration with fullName, email, password and vehicleType |
| `POST /driver/email/verify` | One-time token |
| `POST /driver/login` | Phone, password and deviceId |
| `POST /driver/pin/set` | Driver session, password and PIN |
| `POST /driver/login/pin` | Phone, PIN and deviceId |
| `POST /driver/password/forgot` | Request reset using email |
| `POST /driver/password/reset` | Token and newPassword |

## Customer checkout

| Method and path | Contract |
|---|---|
| `POST /quotes` | Customer session, mode, coordinates and items. Returns quoteId, expiresAt, distanceM, fees and totalPayablePaise. |
| `POST /orders` | Add an Idempotency-Key header of 8–64 characters. Include the quote ID, same pin and items, delivery address and any required slot. |
| `POST /orders/:id/pay` | Start or resume checkout. Mock returns paymentUrl. Cashfree sandbox returns paymentSessionId. |
| `GET /orders/:id/payment` | Read order and payment status. Can reconcile an open attempt. |
| `POST /orders/:id/cancel` | Cancel an eligible order and inspect refund status. |
| `POST /webhooks/payments` | Gateway callback only. Preserve the signed body. Cashfree requires x-webhook-signature and x-webhook-timestamp. |

### Example checkout

Use real local product IDs and coordinates inside a configured delivery zone. The following sample is illustrative. Submit 1–50 lines with 1–99 units each. Fees and prices come from the server.

```json
{
  "mode": "on_demand",
  "deliveryLat": 27.5,
  "deliveryLng": 94.5,
  "items": [{"productId": "17745cad-8bce-465f-b932-85cc466172b7", "qty": 2}]
}
```

Use the returned quoteId in the next request. For one intended order, keep the same retry key even if the connection drops. Use a fresh key for a different order.

```json
{
  "quoteId": "dabe2381-2fa9-4959-8b6c-e6cc782969d1",
  "deliveryAddressText": "Example market road",
  "deliveryLat": 27.5,
  "deliveryLng": 94.5,
  "items": [{"productId": "17745cad-8bce-465f-b932-85cc466172b7", "qty": 2}]
}
```

For `window` quotes include `slotStart` and `slotEnd` on order creation, with a date and explicit offset such as `+05:30`. Use [configured window boundaries](BLUEPRINT.md). Obtain a fresh quote for a changed cart or expired quote. Never add extraPickupFeePaise to the returned total a second time.

## Seller operations

Shop access comes from active membership. Owners and managers maintain the catalogue. Staff can accept and mark ready. Use [seller workflow details](../backend/SELLER_ORDERS.md) for deadlines.

| Method and path | Contract |
|---|---|
| `POST /seller/apply` | Signed-in user supplies name, addressText, lat and lng. Optional phone, landmark and description. |
| `GET /seller/shop` | Read the managed shop |
| `PATCH /seller/shop` | Edit supported shop details and opening state |
| `GET /seller/categories` | Seller-facing category and commission data |
| `GET /seller/products` | Shop listings with limit and offset |
| `POST /seller/products` | Add a product to an approved shop |
| `POST /seller/products/preview-price` | categoryId, pricePaise and optional mrpPaise. Returns the per-unit estimate without saving. |
| `GET /seller/products/:id` | Product detail |
| `PATCH /seller/products/:id` | Edit permitted listing fields |
| `PUT /seller/products/:id/stock` | Set onHand and optional lowStockThreshold and note |
| `GET /seller/products/:id/stock-history` | Recent inventory movements |
| `GET /seller/orders` | Active, paid or partially refunded shop orders |
| `POST /seller/orders/:id/accept` | Accept an awaiting order |
| `POST /seller/orders/:id/ready` | Mark an accepted order ready for pickup |
| `POST /seller/orders/:id/reject` | Owner or manager supplies reason before acceptance |
| `POST /seller/orders/:id/cancel` | Owner or manager supplies reason after acceptance and before pickup |
| `GET /seller/fines` | Owner or manager reviews cases |
| `POST /seller/orders/:id/explain` | Submit reason during the explanation period |

## Administrator

| Method and path | Contract |
|---|---|
| `GET /admin/shops` | Filter by status. Defaults to pending_verification. |
| `POST /admin/shops/:id/approve` | Approve a pending shop |
| `POST /admin/shops/:id/reject` | Reject with reason of 5–500 characters |
| `POST /admin/shops/:id/reopen` | Reopen an eligible failure-paused shop |
| `POST /admin/shop-orders/:id/exempt` | Supply reason for a verified incident affecting one suborder |

## Handling errors

Read the `error` field. A validation response may include individual issues. Correct invalid fields on 400, renew authentication on 401, check permissions on 403 and refresh missing records on 404. For 409 refresh the affected state. On 422 review the cart, service area or slot. Back off on 429. For an uncertain payment after 503 or a lost response, check status before trying again.

Customer catalogue, driver dispatch and full settlement APIs are planned. This index covers the current Fastify routes. See the [roadmap](ROADMAP.md) for the OpenAPI milestone.
