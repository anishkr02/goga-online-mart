# Stage 6A scheduled pair preview

Run `npm --prefix backend run batch:preview` from the repository root with a seeded local development or test database and matching NODE_ENV. The CLI reads only bike and batch settings with a read-only PostgreSQL session. It uses synthetic orders, locations and times. No offers, assignments, customer lookups, API endpoints or migrations are involved.

With the original seed values, the bike has three units and one is reserved. The nearby example uses two units and finishes in 512 seconds versus 329 seconds solo. The bulky example needs three available units. The distant and late examples fail routing. Each output line is JSON. Times are UTC. Rejected searches list the union of failed constraints across attempted routes. An original_ prefix means A alone failed.

## How to interpret the result

- A is the original scheduled order. B is the candidate. Reversing them may change the detour. Both must be active, paid or partially refunded, unassigned, ready, in the same known zone and have overlapping slots. Dispatch opens 30 minutes early. Hot food is excluded.
- Pass 1 unit per normal order regardless of shop count. Supply 2 or 3 explicitly for bulky orders. Reserve both orders' capacity up front. Live dispatch still uses shop count until catalogue rules are agreed.
- Search up to six distinct shops plus two drops. This computational limit is separate from the configured order cap. Visit each shared shop once. Deliver each order only after all its pickups. Choose earliest completion, then shortest distance.
- Use adjusted straight-line metres including approach, vehicle speed and 60 seconds per stop in the demo. Wait for each slot to open and finish before its exclusive end. Measure bag time from first pickup arrival to last completed drop. Compare both additional driving plus service time and additional elapsed time to the detour limit.
- Estimates assume immediate departure and static speeds. Validate real routes, GPS, recovery and transactional assignment before any live use.
