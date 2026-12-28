# Private web pilot

This is a runbook for a dedicated Ubuntu 24.04 VM. Local drills are evidence for the build and workflows only. Do not invite testers until the hosted checks below pass.

## Rehearse first

From the root with Node 26, installed backend dependencies, Docker Compose v2 and OpenSSL available, run these separately.

    node scripts/staging/pilot-flows.mjs
    node scripts/staging/drill-pilot.mjs

Use disposable synthetic accounts only. The focused tests create their own fixtures. The HTTPS drill uses throwaway certificates, production images and a local encrypted repository. Its two release tags share the same build. Repeat with distinct approved builds before relying on a rollback. Never import local seed SQL or test credentials onto the host.

## Provision once

Use a clean root-owned checkout of an approved commit. Use a private network, restrict inbound HTTPS to the tester VPN and SSH to operators at the provider firewall. Keep the database and API unpublished. In a root shell run

    bash deploy/pilot/install.sh bootstrap

Keep /etc/nijomart root-only with files mode 0600. Complete the generated files there using a private editor. Never print rendered Compose config or share keys in chat.

* host.env needs the VPN IPv4 address, HTTPS origin matching private DNS, verified Brevo sender and key, WhatsApp number with country code (digits only), and optionally the public Supabase project URL for images. Keep PIN-only mode false. Preserve the generated keys across releases. Database passwords initialize an empty volume only.
* tls/ should contain only fullchain.pem and key.pem for the hostname and team-ca.pem for client verification. Use a server chain trusted by the VM and devices. Keep the client CA signing key offline. Issue individual short-lived client certificates and a separate probe.pem and probe.key directly under /etc/nijomart. Test device access and expiry. On loss revoke VPN access immediately and rotate trust if needed. Renew certificates and recreate the edge before expiry.
* restic.env needs a dedicated S3-compatible repository (s3:https://endpoint/bucket/prefix), scoped credentials and the generated password. Escrow the password, host secrets and admin encryption key separately. Provide independent storage recovery/versioning. The dump covers PostgreSQL only. Back up external product media separately.
* monitor.url and backup.url each contain a separate HTTPS heartbeat URL without query parameters. Configure external missing-heartbeat alerts for the operator after 15 minutes and 26 hours respectively. Verify alerts by withholding a test signal before launch.

## Release and verify

From the reviewed checkout, as root, use a fresh stage for each commit. Reuse the printed release directory for subsequent commands on that release.

    release=$(bash deploy/pilot/install.sh stage) || exit 1
    bash "$release/deploy/pilot/host.sh" init-repository  # empty repository once only
    bash "$release/deploy/pilot/host.sh" deploy
    bash "$release/deploy/pilot/install.sh" schedule
    systemctl list-timers 'nijomart*'
    journalctl -u nijomart@monitor -u nijomart@backup --since today

Stop on any failure. Scheduling performs a real probe and backup first. Monitoring runs every five minutes. Daily 02:02 UTC backups verify a restore in isolated PostgreSQL 16 before pruning to seven daily, four weekly and three monthly snapshots. Allow enough RAM for the temporary database and /run dump. Inspect rotated container logs privately. Confirm a denied connection without a client certificate, working HTTPS with one, and no access from outside the VPN.

**First administrator is a launch gate.** Follow [admin enrollment](../backend/ADMIN_ACCESS.md) for a trusted active user with a verified phone. SMS is disabled and the WhatsApp confirmation flow itself requires an administrator. A fresh database needs an approved initial verification method before enrollment. Never set verification flags manually or seed a privileged user. Enroll a second trusted operator and test authenticator renewal.

## Failure and recovery

Plan downtime. Before an upgrade, record the current release path and take a verified backup. The deploy command stops traffic before its final dump. If a backup fails, services may remain stopped. Inspect logs, disk, storage and database state before restoring service. A pending link marks an interrupted rollout. Keep ingress closed, compare applied migrations with the last good release and preserve a fresh copy of any new writes. Only clear the pending link after an operator resolves the cause and confirms schema compatibility.

For unchanged migrations with a known good retained image pair, run the following from a root shell with previous set to the recorded absolute release path.

    bash "$previous/deploy/pilot/host.sh" rollback
    bash /opt/nijomart/current/deploy/pilot/host.sh restore-test

For changed schemas, stop and restore the selected pre-upgrade Restic snapshot's /pilot.dump into a separate empty PostgreSQL 16 database with pg_restore --exit-on-error --no-owner --no-acl as the target database owner. Restore the matching secrets and application version in isolation. Compare migrations, role access, orders and balances, reconcile later writes and obtain operator sign-off before switching traffic. Never overwrite the original volume. The automated restore test does not perform cutover.

## Team sign-off

Use invited test devices and synthetic order details. Record commit, browser, device, pass/fail and redacted evidence.

1. Customer signs up, logs out and in, verifies recovery with the operator, checks product images, map credit and an out-of-area address, then orders in-area.
2. Seller accepts and prepares the order. Admin checks permissions, approves the test driver and verifies pagination including the 30-record payout limit.
3. Driver uses /connected/driver in the browser. Check GPS denied and allowed, pickup, delivery and customer tracking. Confirm the final order and totals across roles. Keep payments and payouts disabled.
4. Verify real recovery email delivery to a consenting tester. Check logs and alert delivery, then repeat restore verification. Stop on any unexpected data exposure or financial action.

The native driver app needs separate API access and device certificate planning. Do not expose port 4000. Keep [legacy routes](LEGACY_ROUTE_REVIEW.md) unchanged pending joint review.
