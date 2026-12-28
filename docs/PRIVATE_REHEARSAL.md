# NijoMart private rehearsal

For private hosting, follow the [hosted pilot runbook](HOSTED_PILOT.md).

This stack is for synthetic data on one computer. It uses its own Docker project, database, test credentials and TLS certificate. Only Caddy publishes a port, on 127.0.0.1. The web app shares the API's network namespace so the signed bridge can use loopback. PostgreSQL is internal. The setup does not need a domain, provider account or payment credentials.

## Start from the repository root

Use Docker Desktop with Linux containers, Compose v2 and Node 22. Keep the existing `.env.staging` and other projects separate. The first command creates ignored random keys only if `.env.private` does not exist. Keep that file with this database. Losing or replacing it can prevent access.

```powershell
node scripts/staging/init-private.mjs
function Invoke-PrivateMart { docker compose --env-file .env.private -f compose.private.yml @args }
Invoke-PrivateMart config --quiet
Invoke-PrivateMart build backend web
Invoke-PrivateMart up -d --no-build --wait
Invoke-PrivateMart ps -a
node scripts/staging/check-private.mjs
```

The migration container must exit with code 0. On the first run the database has no local test area. To add the synthetic shop, item and small rectangular zone, run the following once. Never use that zone to set a business boundary.

```powershell
Get-Content -Raw scripts/staging/seed-private.sql | docker compose --env-file .env.private -f compose.private.yml exec -T db psql -v ON_ERROR_STOP=1 -U nijomart -d nijomart_staging
node scripts/staging/check-private.mjs --seeded
```

Use **https://localhost:18443** with the exact hostname. The automatic check trusts the project CA for its own requests only. Browsers may display a certificate warning. Do not bypass it. For interactive testing, use a dedicated browser profile with a separate trust store, such as a Firefox test profile. Export only the public CA from this project and import it as a website authority in that profile. Remove the test profile afterward. No system trust change is needed.

```powershell
Invoke-PrivateMart exec -T edge cat /data/caddy/pki/authorities/local/root.crt | Set-Content -Encoding ascii .private-ca.crt
```

Try `/join` with a synthetic phone and PIN. On `/address`, move the map near the starting point (27.43508, 94.31567) for an inside result, or outside the test rectangle (27.43–27.44, 94.31–94.32) for a refusal. The starting pin alone is not a selection. Browser GPS requires permission. The API remains authoritative. No live messages, transfers or payments are configured. A test order can remain pending payment. Do not enter real credentials or bank details. Admin access requires an authorized account. This setup does not provision one.

## Backup and stop

Run on an idle stack, before updates and after meaningful test changes. The backup command creates a PostgreSQL custom archive, restores it into a new temporary database, compares all public table counts and migration checksums, and removes only that temporary database. It retains successful archives under ignored `.private-backups/` and marks unfinished archives `.partial`. Archives are local and unencrypted. They do not contain the application keys, TLS volume or external object storage.

```powershell
node scripts/staging/backup-private.mjs
Invoke-PrivateMart down
```

Omit `--volumes` to keep data and local certificates. Restart with the commands above. For an update, back up first, stop the existing stack before migrations, rebuild both images and rerun the checks. Use a fresh database for any recovery rehearsal. Never overwrite the current database to test a dump.

## Before moving to a server

Do not expose this local Compose file to the internet. Use a separate private host and production configuration. Keep the test database, test accounts and local CA off that host.

1. Restrict access to the test team through a private network or identity-aware gateway. Arrange DNS and valid TLS for a single canonical HTTPS hostname. Keep both application ports and PostgreSQL inaccessible from the public network.
2. Use the pinned images and a separate database with new credentials. Supply server-only secrets through the hosting secret store. Use fresh independent OTP and auth peppers, an admin TOTP key and a shared 64-hex bridge secret. Run one migration job before starting one API replica. Keep a rollback image and a tested pre-migration dump.
3. Use `NODE_ENV=production`, `LOCAL_STAGING_AUTH=false`, `ALLOW_MOCK_MESSAGING=false`, `TRUST_PROXY=false`, `SMS_PROVIDER=off`, `EMAIL_PROVIDER=brevo` with a verified sender and key, `PAYMENT_PROVIDER=off`, and manual payouts and push off. Confirm email delivery with a team-owned test address. Never place provider credentials in the web build.
4. Set APP_BASE_URL, CORS_ORIGIN and NIJOMART_WEB_ORIGIN to the canonical HTTPS origin. Match CUSTOMER_PIN_ONLY to the build argument NEXT_PUBLIC_CUSTOMER_PIN_ONLY. Review PIN-only access before real use. Supply public contact and image settings at build time only after approval.
5. Follow [the bridge guide](BRIDGE_VISITOR_IP.md). Keep the bridge off until ingress controls are ready. If Caddy receives client traffic directly it must overwrite X-Real-IP. Reassess the header if any other proxy is present. Keep the API on trusted loopback or verified private HTTPS. Test sign-in, recovery, delivery areas, checkout and role permissions again before opening access.
6. Confirm delivery polygons, access roles, backups, encrypted off-host retention, monitoring and restore ownership. Coordinate GST, TCS, privacy, refund terms, payment setup and payout timing before any real orders. Test physical phones and GPS separately.
