# Customer catalogue API (read-only, no login needed)

For the customer app. Nothing here changes data. Prices and fees you show from these
routes are **for display only**: `POST /quotes` and `POST /orders` always re-price on the
server, so a changed or tampered price can never be charged.

Responses are sent with `Cache-Control: no-store`. Money is in whole paise. Errors look
like `{ "error": "..." }` (400 bad input, 404 not found).

## Who and what is public
- Shops: approved, active, not paused by failures. A shop that is simply **closed** is still listed (`isOpen: false`).
- Products: active, switched on by the seller, never perishable. **Sold-out products are listed** with `stock: "sold_out"`.
- Never returned: seller phone, exact shop location, commission, strikes, fines, stock numbers.

## Delivery pin (optional on every route)
Send `lat` and `lng` together (or neither). With a pin you also get `approxDistanceM`
(straight line x the configured factor, **an estimate**, no paid map call) and `reach`.
The real road distance and fee come only from `POST /quotes`.

`deliveryArea.inside = false` means the pin is outside every delivery zone.
`reach` = `{ window, onDemand, food }`: whether the shop is within the zone's limit for that kind of delivery.

## Routes
| Route | Query or body |
|---|---|
| `GET /catalogue/categories` | none. Tree with `children`; `hotFood` marks food categories |
| `GET /catalogue/shops` | `lat, lng, categoryId, q (shop name, 2+ chars), limit (1-50, default 20), offset` |
| `GET /catalogue/shops/:id` | `lat, lng` |
| `GET /catalogue/products` | `shopId, categoryId, q, sort, inStock, lat, lng, limit, offset` |
| `GET /catalogue/products/:id` | `lat, lng` |
| `POST /catalogue/cart/preview` | `{ "items": [{ "productId", "qty" }] }` (1-50 lines, qty 1-99, nothing else) |

- `categoryId` includes sub-categories.
- `sort`: `relevance` (default: open shops first, in stock first, then name), `price_asc`, `price_desc`, `newest`, `name`.
- `inStock=true` hides sold-out items.
- Shops are ordered open first, then nearest (with a pin), then name.
- Lists return `total`, `limit`, `offset`.

## Product item
```json
{
  "productId": "uuid", "name": "Biscuit", "description": null, "imageUrl": null,
  "unitLabel": "pack", "pricePaise": 2000, "mrpPaise": 2500, "discountPercent": 20,
  "hotFood": false, "stock": "low", "canOrder": true,
  "category": { "categoryId": "uuid", "name": "Grocery & Daily Needs" },
  "shop": { "shopId": "uuid", "name": "Alpha Store", "isOpen": true, "approxDistanceM": 1200 }
}
```
`stock` is `in_stock`, `low` or `sold_out`. `canOrder` is false when the shop is closed or the item is sold out.

## Shop item
```json
{
  "shopId": "uuid", "name": "Alpha Store", "description": null, "logoUrl": null, "coverUrl": null,
  "landmark": "Near temple", "addressText": "Main road", "isOpen": true,
  "opensAt": "09:00", "closesAt": null, "approxDistanceM": 1200,
  "reach": { "window": true, "onDemand": true, "food": true },
  "categories": [{ "categoryId": "uuid", "name": "Grocery & Daily Needs" }]
}
```

## Cart preview
Keep the cart on the phone. Call this when the app opens or before checkout to refresh it.
Each line returns current `pricePaise`, `stock`, and `canOrder`. When `canOrder` is false,
`reason` is one of `unavailable`, `shop_closed`, `sold_out`, `not_enough_stock`
(you are never told how many are left). The response also has `itemsTotalPaise` (orderable
lines only), `hasHotFood`, and `issues`. `issues` contains `hot_food_needs_one_shop` when hot
food is mixed with another shop. Hot food is on-demand only.

Then call `POST /quotes` (login needed) for the delivery fee, platform fee, GST and total.
