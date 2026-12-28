# Local backend testing

Run from the repository root with Docker Compose v2.24.4 or newer, Node 26, Git, tar and OpenSSL. Run npm ci --prefix backend once before Vitest. Use trusted local Docker only.

| Command | Coverage |
| --- | --- |
| node scripts/staging/team-api.mjs --interactive | Create temporary PostgreSQL, shop, zone, product and driver. Test driver login and work APIs, print private local login and listen until Enter. |
| node scripts/staging/team-api.mjs | Same smoke test with immediate teardown, no credentials displayed. |
| node scripts/staging/pilot-flows.mjs | Four-role delivery, admin and recovery tests, email templates, concurrent checkout and stock, pricing, refunds and driver accounting. |
| node scripts/staging/pilot-flows.mjs --all | Entire backend suite on disposable PostgreSQL 16. |
| node scripts/staging/drill-pilot.mjs | Production web/API, mutual TLS, encrypted restore, database maintenance, rollback and return to current backend. |
| npm run api:check | Detect differences between API definitions and generated frontend contracts. |

## Driver handoff

From a second private terminal in driver-app, set EXPO_PUBLIC_API_URL to the exact origin printed by the interactive command, then restart Expo. In PowerShell use $env:EXPO_PUBLIC_API_URL = 'http://10.0.2.2:PORT' for the Android emulator with the assigned port substituted. For an iOS simulator on the Docker host use the printed loopback URL. This does not expose a LAN port. Physical phones need separately approved HTTPS access. Never point a native build at the private web bridge or embed secrets in EXPO_PUBLIC variables.

Native calls use POST /driver/login with phone, password and deviceId, then the returned bearer for GET /driver/work, /driver/dashboard and /driver/history?limit=10&offset=0. POST /auth/logout ends that session. The web app uses its own same-origin /api/nijomart bridge. Keep the clients separate. No API changes are required. Press Enter to clean up. If interrupted, inspect the unique nm-team project before removing only its disposable resources.

## Operation and scope

The API logs method, route template, duration and status. Responses taking at least one second and server failures use warning level. Review response logs locally. Do not share raw logs. Nightly maintenance runs vacuumdb with analyze and skip-locked after a verified backup. It reclaims obsolete row versions without deleting business records. Define a retention policy before adding record deletion.

The drill requires Git history containing b968a61. It checks unchanged migrations and builds the previous backend from that commit, keeping the web image fixed. It compares compiled application fingerprints on running containers. If the schema changes, review compatibility and choose a new baseline or rehearse a separate database recovery before release. Never rewrite stored checksums.

These exercises use synthetic accounts, mocked or disabled providers and local storage. They do not replace hosted tests, device GPS, inbox delivery, offsite recovery or real financial reconciliation.
