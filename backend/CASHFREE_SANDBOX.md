# NijoMart payment providers

Only one provider is active per backend process. Keep PAYMENT_PROVIDER empty for the previous behaviour, or choose off, mock or cashfree_sandbox. A blank setting uses MockGateway only when PAYMENT_WEBHOOK_SECRET is configured outside production. No provider here can send live payments. Do not switch providers while payments or refunds are outstanding. Switch back to the original provider to reconcile them.

## Local development

Use a disposable PostgreSQL TEST_DATABASE_URL ending in _test. Run npm run typecheck and npm test in backend. The tests inject HTTP responses and do not require gateway credentials. No migration is required.

For a later Cashfree trial, set PAYMENT_PROVIDER=cashfree_sandbox and supply CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET in the private backend environment using test credentials only. Restart the local development server with a local DATABASE_URL. Never commit secrets, put them in the browser or send them in chat. This adapter targets sandbox.cashfree.com only and pins API version 2026-01-01. Production rejects sandbox mode.

## Customer checkout

1. Call POST /orders/:id/pay with the customer's bearer session. Send no price or phone. The backend uses the order total in paise and the signed-in customer's stored phone. A new Cashfree order uses the NijoMart order UUID as the merchant order ID and idempotency key. Repeating checkout on an open payment fetches the session again.
2. In sandbox mode the result includes orderId, gatewayOrderId, amountPaise, provider, environment and paymentSessionId. Pass paymentSessionId to Cashfree's sandbox web checkout. The existing mock flow returns paymentUrl. Keep session values out of analytics and logs.
3. After checkout call GET /orders/:id/payment. Display confirmation only after the backend confirms payment. A redirect alone does not authorize fulfilment. Failed and dropped attempts leave the order open until its payment deadline. For a pending gateway attempt, continue checking before cancelling.
4. Configure the Cashfree sandbox dashboard for payment success, failed and user-dropped notifications at an authorized HTTPS test endpoint ending in /webhooks/payments. A local machine alone cannot receive remote callbacks. Configure no refund callbacks on that route. Preserve the exact JSON bytes and x-webhook-timestamp and x-webhook-signature headers. The handler validates HMAC and stores a normalized event. Payment IDs and unique event keys prevent replay from posting another ledger entry.

## Refunds and reconciliation

The existing customer cancellation and seller rejection flows reserve the refund amount. The adapter checks the provider for the refund UUID before submitting it. After checking that exactly one successful capture matches the payment ID, a missing refund is submitted with the same UUID as its idempotency key. Only a matching completed result updates the ledger. The sweep polls processing refunds. Investigate failed refunds, persistent unknown statuses, ambiguous captures and provider outages manually before retrying. An order-level refund cannot choose between multiple successful payments on one external order. Verify that case separately before production.

## Before a pilot

Use authorized sandbox access to test a small INR checkout, failed attempt followed by success, webhook replay, reconciliation after a lost webhook, two partial refunds on one order and cancellation of the remaining balance. Compare IDs, balances and original-method refunds against the dashboard. No live checkout, seller splits, driver payouts, settlement reconciliation or production credentials are enabled here.

A future gateway implements PaymentGateway in its own module, adds a configuration option and factory registration, and supplies its own contract tests. New frontend checkout formats may require another Checkout variant. Keep pricing, inventory and ledger rules in shared services.
