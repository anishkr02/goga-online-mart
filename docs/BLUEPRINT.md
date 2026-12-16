# NijoMart technical blueprint

[Home](../README.md) · [Architecture](ARCHITECTURE.md) · [API](API_REFERENCE.md) · [Roadmap](ROADMAP.md)

## The shopping problem

A family in Gogamukh may need several local shops for a single errand. NijoMart groups that errand into one payment while allowing each merchant to confirm stock independently. Local delivery partners will collect the accepted items and complete the trip.

| Participant | Available in the backend | Still to connect or build |
|---|---|---|
| Customer | OTP login, delivery quotes, order creation, payment status and cancellation | Nearby shops, category navigation, search, cart UI, tracking, rewards and support |
| Seller | Application, product pricing preview, stock, order decisions and fine explanations | Complete dashboard integration, settlement statements and product media workflow |
| Driver | Registration, email verification, password and PIN sessions | Verification workflow, availability, offers, navigation, pickup, delivery proof and earnings |
| Administrator | Shop approval or rejection, incident exemption and reopening | Role management, operational views, disputes, settings, reporting and payout review |

## One checkout, several shops

```mermaid
flowchart TD
  Cart[Product IDs and quantities] --> Quote[Check delivery pin and calculate quote]
  Quote --> Hold[Create order and reserve stock]
  Hold --> Pay{Payment verified?}
  Pay -->|No| Retry[Retry or check unpaid timeout]
  Retry -->|Confirmed unpaid| Free[Cancel and release stock]
  Pay -->|Yes| Split[Activate seller workflows]
  Split --> Decide{Each shop accepts?}
  Decide -->|No| Refund[Release its stock and refund]
  Decide -->|Yes| Ready[Prepare and mark ready]
  Ready -.-> Pickup[Driver pickup]
  Pickup -.-> Drop[Delivery verification]
  Drop -.-> Settle[Settlement and reconciliation]
```

Dashed steps are planned. The order and shop rows are created together before payment. Sellers act after payment confirmation. An unanswered gateway request leaves payment unresolved for another check.

### Multi-shop example

A customer pays ₹640 for ₹300, ₹200 and ₹100 of goods from three shops plus ₹40 in illustrative fees. If the second shop rejects, refund ₹200. If the other two later reject, refund the remaining ₹440 in total. A refund already in progress counts toward the amount reserved for return. Never issue another ₹640 refund.

## Delivery promises

| Window in Indian Standard Time | Last order time |
|---|---|
| 08:00–10:00 | 07:00 |
| 10:00–12:00 | 09:00 |
| 12:00–15:30 | 11:00 |
| 15:30–18:00 | 14:30 |
| 18:00–20:00 | 17:00 |

These are configured defaults. The cutoff is inclusive. An unanswered window can move once to the next same-day window when all remaining shops are unanswered and no active dispatch exists. Otherwise the affected part is refunded. An accepted shop has ten minutes from opening to become ready.

On-demand shops have ten minutes from payment confirmation to accept. Hot food is limited to one shop and on-demand delivery. Perishables are excluded. [Seller workflow](../backend/SELLER_ORDERS.md) covers permissions, exceptions and review.

## Pricing and routing

The customer pin selects a delivery zone. Each distinct shop contributes one distance. The farthest shop determines the distance used for pricing and the zone limit check. Town pricing requires both that shop and the customer to be in the active town core. A configured extra pickup fee is included in delivery charges. Clients must not add it again.

The displayed price is the seller’s listed price. Product price cannot exceed a supplied MRP. Commission affects seller proceeds. The preview is per unit while the order calculates per line, so rounding may differ. Amounts use integer paise and distances use metres.

## Next client contract

The next design review covers nearby shop discovery, products, search, pagination, categories and subcategories. Decide guest browsing, closed-shop visibility, stock labels and cart persistence before adding endpoints. Keep exact stock levels, personal contact information and settlement details out of public results. Use a fresh backend quote to confirm actual deliverability.

## Delivery operations after checkout

The planned dispatch service will filter eligible drivers, offer work, resolve competing acceptances and track pickup and drop-off. Window batching must respect vehicle capacity, delivery time and detour limits. Recheck feasibility after shop rejection. Delivery verification, claims and settlement reconciliation remain release dependencies.
