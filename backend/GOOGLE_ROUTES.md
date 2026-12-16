# Checkout road distance

The backend uses Google Routes only when GOOGLE_ROUTES_API_KEY is set and nonblank. Leave it empty for offline development. The existing quote API and pricing rules stay the same. No new package, migration or frontend key is required.

For a later live trial, enable Routes API in the intended Google Cloud project. Use a dedicated key restricted to Routes API and the backend's egress IP where available. Set usage quotas and billing alerts first. Keep the key in the backend environment only. Never paste it into chat, client code, logs, commits or screenshots. Restart the backend after changing the key. To disable live calls, clear the key and restart.

## Checkout behaviour

- POST /quotes requests driving distance in metres, from each distinct shop to the delivery pin, without live traffic or alternatives. A new quote for three shops can generate three billable requests. Request quotes at checkout and avoid refreshing on every pin movement.
- The largest distance determines the fee and zone check. Existing hot-food and delivery-mode limits still apply. Only the winning distance source is recorded in delivery_quotes. A mixed quote can include both estimates and road distances.
- POST /orders reuses the accepted quote. Changing the cart or address requires a fresh quote.
- Network failures, timeout, HTTP 408, 429, 5xx and invalid distance responses use the current batch.straight_line_factor estimate for the affected shop. The default factor is 1.3. An estimate can understate a long detour. Review repeated warnings before using this for real deliveries.
- An empty Google route result returns HTTP 422. Other request errors, including an invalid or denied key, return a generic 503. Warning logs contain only a reason code. There is no automatic paid retry.
- The optional maps.timeout_ms setting defaults to 3000 per request. The provider reads it from the existing settings service. No settings row is required.

## Verification

Run npm run typecheck and npm test in backend using a disposable TEST_DATABASE_URL ending in _test. Tests simulate Google responses and never require a live key.

Before pilot use, compare 10 actual Gogamukh shop-to-customer routes against road directions, including town edges, river crossings, hot-food boundaries and a multi-shop basket. Verify the chosen shop, distance, quote expiry, fee, fallback warnings and request counts. This live trial still requires local credentials and quota setup.

[Google Routes computeRoutes reference](https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes)
