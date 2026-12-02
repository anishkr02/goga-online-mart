# NijoMart: Data Model (Delivery, Margin, Payments)

By Anish · 2 Dec 2026 · Draft for review by the team

## 1. What this is

This is the database design for my three areas: **delivery, margin split and payments**. It follows every rule decided in the 1 December meeting. A ready SQL file goes with it (`20261202_000001_nijomart_v1.sql`). I ran the SQL on a real PostgreSQL 16 database: **45 tables, and all checks pass**. I also ran the checks with a wrong fee rule and they failed, so the checks do catch mistakes.

The work will live on the branch **anish** of the goga-online-mart repo. Nothing goes to the main branch without review.

## 2. Rules the database enforces by itself

These cannot be broken even if the app code has a bug.

| Rule | How it is enforced |
| --- | --- |
| Money is stored in paise (whole numbers) | Every money column is a whole number. No decimals, no rounding errors. |
| An order total always adds up | Total = items + platform fee + delivery fee − reward discount + GST. A wrong total is refused. |
| Commission is deducted from the seller | A shop order must satisfy: seller payable = items total − commission. |
| A listed price can never be above MRP | A product with an MRP cannot be saved with a higher price. |
| Perishables are not sold | A perishable product cannot be active. |
| Hot food is on-demand only | A hot-food order in window mode is refused. |
| The money ledger is balanced | Every ledger transaction must have equal debits and credits when saved. |
| The ledger is never edited | Update, delete and truncate are blocked. Fixes are new reversing entries. |
| The same payment event is processed once | A webhook event id can be stored only once. |
| Only one driver can win an order | Only one accepted offer per trip. |
| Driver penalty is at most ₹50 | And a confirmed penalty needs the driver's explanation and an admin investigation. |
| A low star rating needs a reason | 1 or 2 stars need at least one tag. |
| A payout line can be paid only once | One statement line can sit in only one payout. |
| Outsiders can read nothing | Row level security is on for every table with no public access. Only our backend connects. |

## 3. The tables, by group (45)

| Group | Tables | What they hold |
| --- | --- | --- |
| People and login | users, otp\_challenges, device\_sessions, addresses, payout\_accounts | Phone login, SMS OTP (code stored only as a hash), logged-in devices, delivery addresses, and where payouts go (bank and UPI details stored encrypted). |
| Areas | zones | Zone polygons, the town core flag (for in-town price) and each zone's maximum distance for window, on-demand and food. |
| Drivers and vehicles | vehicle\_config, driver\_profiles, driver\_documents | Vehicle types (tum\_tum, bike, scooty, cycle) with speed, bag capacity and maximum trip distance. Driver status, rating and priority. Private file paths for ID, licence and photo. |
| Shops and catalogue | shops, categories, products | A small base for the money logic: commission rate per category, price, MRP, hot food and perishable flags. Friends extend this with images and variants. |
| Rules | pricing\_rules, settings | Versioned fee rules and every timer and limit. Nothing is hardcoded. |
| Ledger | ledger\_accounts, ledger\_transactions, ledger\_entries | The balanced, never-edited money book. GST is kept in its own account, apart from profit. |
| Pricing and rewards | delivery\_quotes, reward\_counters, rewards, reward\_events | The fee quote shown at checkout (valid 10 minutes), free-delivery counters per mode, reward states and the audit trail. |
| Orders | orders, shop\_orders, order\_items | One checkout is one order. It has one sub-order per shop, and every money figure is copied onto it. |
| Payments | payments, webhook\_events, refunds | Gateway payments, every webhook received (once), and refunds with who bears the cost. |
| Delivery | trips, deliveries, trip\_stops, trip\_offers, delivery\_attempts, delivery\_call\_logs, delivery\_otps | A trip is what a driver accepts (one on-demand order or a window batch). Stops are in route order. Offers record who was asked and what they did. Attempts hold proof: GPS, calls, minutes. |
| Driver tracking | driver\_locations\_current, driver\_location\_history | Latest GPS per driver, plus history that is deleted after 30 days. |
| Money out | payouts, payout\_lines, driver\_earnings | Seller payouts (twice a week), driver payouts (nightly), per-order statement lines, and unpaid driver earnings. |
| Discipline and quality | strikes, driver\_penalties, delivery\_feedback, issue\_reports | Shop and driver strikes, money penalties, customer ratings, and missing or damaged claims. |
| Operations | audit\_logs, jobs | Who changed what, and the timer queue (offer expiry, unpaid cancel, reward expiry, payout runs). |

## 4. How one order's money flows

Example: pharmacy basket ₹300, window delivery, 1 km in town. Delivery fee ₹20, platform fee ₹9, GST 18% on (9 + 20) = ₹5.22. The customer pays **₹334.22**.

**At payment** (webhook confirmed):

| Account | Debit | Credit |
| --- | --- | --- |
| Gateway clearing | 334.22 |  |
| Order hold (customer money held) |  | 334.22 |

**At delivery:**

| Account | Debit | Credit |
| --- | --- | --- |
| Order hold | 334.22 |  |
| Seller payable (₹300 − 5% commission) |  | 285.00 |
| Commission income |  | 15.00 |
| Driver payable (80% of ₹20) |  | 16.00 |
| Delivery margin income (20% of ₹20) |  | 4.00 |
| Platform fee income |  | 9.00 |
| GST payable (government's money) |  | 5.22 |

With a free-delivery reward the customer pays no delivery fee. The driver still earns ₹16, so the reward cost is booked as **promo cost** (₹20 debit) and the books still balance. This example assumes no GST on a free delivery. That is a question for the CA.

Refunds, cancellations and fixes are new reversing entries. Old entries are never touched.

## 5. Status maps

Order, payment, shop order, delivery and trip each have their own status. One status column would get messy with refunds, re-attempts and batches.

| Thing | Flow |
| --- | --- |
| Order | pending\_payment → placed → completed. pending\_payment → cancelled (unpaid after about 10 minutes, or payment failed). placed → cancelled (customer cancels before a driver is assigned or in the 2-minute grace, or every shop rejects). |
| Payment | unpaid → paid → partially\_refunded or refunded. unpaid → failed. |
| Shop order | awaiting\_shop → accepted → preparing → ready\_for\_pickup → picked\_up → delivered. awaiting\_shop → rejected. Before pickup → cancelled. |
| Delivery | pending\_dispatch → offered → assigned → picked\_up → on\_the\_way → delivered. assigned → pending\_dispatch (driver cancels, re-dispatch). on\_the\_way → failed (customer unavailable), then attempt 2. failed → cancelled. |
| Trip | proposed → offered → assigned → in\_progress → completed. proposed or offered → cancelled (no taker, or admin). |

Offer results (accepted, rejected, expired, lost race, withdrawn) are kept per driver. Only an explicit reject counts as a rejection. A timeout or losing the race does not.

## 6. Vehicles

Delivery partners can use a tum-tum, bike, scooty or cycle. Each vehicle type has its own settings. The numbers below are my estimates, to tune in the pilot.

| Vehicle | Average speed | Bag capacity | Maximum trip | Licence |
| --- | --- | --- | --- | --- |
| Tum-tum | 17 km/h | 6 units | no limit | needed |
| Bike | 25 km/h | 3 units | no limit | needed |
| Scooty | 25 km/h | 3 units | no limit | needed |
| Cycle | 10 km/h | 1 unit | 3 km | not needed |

Speed is used for the 10-minute detour and 45-minute bag checks. Capacity limits how many orders a driver can carry in a window batch. The admin sets each driver's real capacity when approving. The fee and the 80% driver share are the same for every vehicle (open question below).

## 7. Security choices

- Only our backend talks to the database. Friends' apps call our API, not the tables.
- Bank and UPI details are encrypted. ID images are in private storage. No ID numbers are stored in plain text.
- OTP codes and delivery codes are stored only as hashes. The delivery code is checked on the server with a limit on tries.
- Every fee, rate and timer is a setting with a version, so a rule change never needs a code change.
- Driver GPS history is deleted after 30 days. Mock GPS is flagged.

## 8. Things to confirm

| Item | Who | Note |
| --- | --- | --- |
| GST on a free-reward delivery, on commission, and the rounding rule | CA | The example above assumes none on a free delivery. |
| Commission deducted from sellers (5% pharmacy & health, 8% fashion & accessories, 4% electronics and mobiles, 5% hot food and restaurants , books and education 2% ,3% hardware and electrical, 3% Beauty and personal care(0% for those that are sold on MRP), 5% gifts and toys,furniture and home appliances 5% grocery and daily items that are sold on MRP 0%) | Avinay and sellers | Pharmacy and fashion margins are thin, so refusal is a risk. Needs a worked example in the seller agreement. |
| MRP entered for pharmacy and electronics products | Catalogue team | The database blocks a price above MRP when an MRP is set. |
| Zone polygons, the town core and each zone's limit | Anish and Avinay | These are settings, so they do not block the build. |
| Window time slots | Avinay | Needed before the pilot. |
| Same driver pay for every vehicle | Anish | A cycle costs less to run than a bike. Review after the pilot. |
| Licence and registration rules per vehicle | Anish | Cycle riders have no licence. Check what the admin must collect. |
| Home and Appliances category | Anish | Seeded at 0% commission. Confirm if appliances count as electronics. |
| Login | Anish | I assumed our own phone and SMS login, not Supabase Auth, to control SMS cost. |
| Old schema | Anish | On the branch, move the old initial migration to supabase/legacy so only the new one applies. |
| Gogo coins | later | Not built. The ledger is generic, so V2 can add them without a rebuild. |

## 9. Files

- `20261202_000001_nijomart_v1.sql`: the full schema with seed data. Apply it to a fresh database.
- `nijomart_fee_reference_and_tests.sql`: SQL versions of the fee, platform fee and GST rules plus the checks above. The TypeScript backend is the source of truth for pricing. These exist to cross-check the numbers.
