# NijoMart private pilot readiness

For private hosting, follow the [hosted pilot runbook](HOSTED_PILOT.md).

Local rehearsal only. No hosted deployment or live money movements. Keep legacy Supabase pages in place pending team review.

## Repeat the checks

Start the [private stack](PRIVATE_REHEARSAL.md) with synthetic data. Use Node 22. From the repository root run:

```powershell
npm ci --prefix scripts/browser
npm --prefix scripts/browser test
node scripts/staging/maintain-private.mjs --backup
cd backend
node --import tsx scripts/check-zone.mjs ../deploy/zone.sample.json
node --import tsx scripts/check-pilot.mjs --self-test
```

Browser tests use Edge on Windows. Elsewhere install Chromium with npx playwright install chromium from scripts/browser. The local frontend uses simulated API responses for PIN, recovery, approval and payout checks. The separate PostgreSQL 16 suite covers duplicate payments and refund retries. Baseline here was 436 backend tests passing, 12 browser checks passing, four sample delivery checks passing and a verified local restore. These checks do not confirm provider delivery or real phone behavior.

Verify sign-in, backgrounding, back navigation, PIN recovery, cart preservation, checkout and GPS permission denied/allowed on physical Android and iOS devices. Confirm the map credit stays visible. Copy the sample zone file outside Git and substitute approved coordinates including points just inside and outside the boundary. Re-run with that path. This never changes the live zone.

## Local operations

Run scripts/staging/schedule-private.ps1 from PowerShell to opt into checks every five minutes while signed in with Docker running. Use -Remove to unregister before changing to an untrusted branch. The task runs the current checkout with your account permissions. Run maintain-private.mjs via Node without flags for a one-off check.

Inspect .private-ops/status.json after each run. Investigate a nonempty alert or a timestamp older than 30 minutes. Check Task Scheduler, Docker health, disk space and the HTTPS probe. Review .private-ops/events.jsonl and its previous rotation. Alerts stay on this machine. Retry after resolving the cause and confirm a fresh healthy status.

After a healthy probe, backups due after 24 hours are restored to a temporary database for verification. Only the newest seven successful automatic dumps in .private-ops/verified are kept. Manual .private-backups are separate. Keep both folders private. Before hosting, add encrypted off-host copies, independent uptime alerts and a documented restore drill on a separate host.

## Hosted pilot gates

Copy deploy/pilot.env.example outside Git. Replace the sample domain, configure a dedicated database and verified Brevo sender, and generate four independent 32-byte hex secrets. From backend run `node --import tsx scripts/check-pilot.mjs PATH_TO_PRIVATE_FILE`. This checks configuration offline. Keep secrets server-side and give each service only its required values. Rebuild the web client when changing public flags. Confirm the selected login method works with available providers before inviting testers.

Use loopback-only services on a single host behind HTTPS. Follow [visitor IP setup](BRIDGE_VISITOR_IP.md). Verify DNS, certificate, headers, email delivery, product images, checkout and backup restore before release. Keep payments and payouts disabled.

Record the current image digests, configuration versions and database migration level before rollout. Pause writes and take a verified backup. If smoke tests fail, stop traffic and revert both images and configuration when schema compatible. Otherwise restore to an isolated database, reconcile any intervening writes with the owner and switch only after verification. Repeat checks before reopening.

For a small pilot compare [Lightsail Linux with IPv4](https://aws.amazon.com/lightsail/pricing/) and [DigitalOcean Basic](https://www.digitalocean.com/pricing/droplets). Both list 2 vCPUs, 4 GB class RAM and 80 GB storage at $24/month, about ₹2,160 at an assumed ₹90/USD. Budget separately for tax, domain, email, backups, monitoring and transfer overages. Verify region and price before purchase. Prefer an available nearby region and prebuilt images. Measure memory and disk use under pilot load before scaling.

## Team walkthrough

- Customer — register, sign out, recover access, check address eligibility, place a test order and verify one order appears.
- Seller — confirm store, stock and order totals, accept and prepare a test order, then verify handoff status.
- Driver — request approval, verify assigned order and delivery details, complete the test delivery and reconcile earnings.
- Admin — verify identity before approval, check payout destinations beyond row 30, match statement totals and leave real transfers disabled.
- Support — record order reference, time and redacted symptoms. Never collect PINs or reset codes. Escalate disputed payments for reconciliation before any retry.

Before real customers, obtain tax advice on GST/TCS, approve privacy, terms and refund policies, agree payout timing, review PIN-only access and verify payment and refund flows with the chosen provider.
