# Admin access · Stage 4E.1

This backend supports invite-only administrators. Migration 11 creates `admin_accounts`, `admin_invitations` and `admin_sessions`. Delegated grants use `admin_permissions`. Access changes and authentication events go to `audit_logs`.

**Upgrade impact** — Existing device tokens and the legacy `users.is_admin` flag alone no longer authorize admin routes. Enroll a Super Admin before relying on shop approvals. There is no automatic account conversion.

## First operator with SMS disabled

Use only on a fresh database before the first admin is enrolled. Independently identify the intended operator and verify their email, customer UUID and phone against your approved operator list. Have them register and request phone verification in the customer interface. Read the sender number directly from the incoming WhatsApp conversation on the designated team account. Never accept a forwarded code or a number supplied in the message body.

In a private interactive backend terminal, run `node dist/admin-bootstrap.js --verify-sender <user-uuid> <admin-email>`. Enter the actual sender number in +91 format and the current six-digit challenge. Input is visible in the terminal. Disable recording and never share the output. The existing challenge expiry, sender comparison, attempt limit and audit log apply. This path closes when an admin exists. It does not directly grant a role. If phone verification succeeded but the invite failed, use the ordinary verified-user command without the flag.

Deliver the one-time invitation privately and complete password and authenticator enrollment below. Release access remains blocked until the operator tests login and a second trusted admin is available.

## Local setup

1. From `backend`, configure the usual local database and peppers in your private `.env`. Check that `DATABASE_URL` points to your development database before running `npm run migrate`. Automated tests use a separate `TEST_DATABASE_URL` ending in `_test`.
2. Generate a separate key in a private terminal with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Set `ADMIN_TOTP_KEY` to the 64 hex characters. Keep a protected backup. Replacing it without migrating encrypted seeds will break authentication. Restart the API. Missing key configuration blocks invitations, enrollment and login.
3. Choose an active user who has verified their phone. From an interactive local terminal run `npx tsx src/admin-bootstrap.ts <user-uuid> <admin-email>` with real values in place of the placeholders. This prints a private invitation token once. Repeating the command replaces the initial pending invite. It stops working once any admin account exists.
4. Verify the recipient independently and deliver the token privately to the intended email address. The email is a login identifier. The backend does not send mail or verify mailbox ownership. Never paste secrets into issues or logs. Use HTTPS outside local development.
5. Follow the enrollment and login steps below. Invite a second trusted Super Admin for continuity. Self-service recovery and authenticator reset are outside this stage.

## API sequence

Send JSON bodies and use `Authorization: Bearer <token>` for authenticated calls. Use the invited user's ordinary device session for steps 1 and 2 only.

1. `POST /admin/auth/enroll` with `{ "token": "<invitation>" }` returns a one-time `secret` and `uri`. Add the secret manually to an authenticator or render the URI as a QR locally. If lost before activation, issue a replacement invitation.
2. `POST /admin/auth/activate` with `token`, a new `password` (12–128 characters) and `code` (six-digit string). Wait for the next 30-second code after activation. A consumed code cannot be reused.
3. `POST /admin/auth/login` without a bearer, with `email`, `password` and `code`. Keep the returned `token` private. Use this separate bearer only on admin routes. The response includes `expiresAt`.
4. `GET /admin/auth/me` returns `userId`, `roles` and `fresh`. When fresh verification is needed, call `POST /admin/auth/reauthenticate` with the current admin bearer and the same fields as login using a new code. Replace the bearer immediately. The original expiry remains in effect.
5. `POST /admin/auth/logout` revokes the current admin session.

| Access | Routes |
| --- | --- |
| All enrolled admins | Own session endpoints |
| Operations or Super Admin | GET /admin/shops, POST /admin/shops/:id/approve, /reject or /reopen |
| Super Admin | GET /admin/accounts |
| Fresh Super Admin | POST /admin/invitations, DELETE /admin/invitations/:id, PATCH /admin/accounts/:id, POST /admin/shop-orders/:id/exempt |

Finance and support can sign in. Their business endpoints are deferred. The exemption route can waive a pending fine.

Invite with `{ "userId": "<uuid>", "email": "ops@example.test", "role": "operations" }`. Choose one of `operations`, `finance`, `support` or `super`. Save the returned `invitationId` for cancellation. A new invitation for the same user replaces the previous pending invitation.

Patch by user UUID with `{ "enabled": true, "roles": ["finance", "support"] }` to replace delegated roles, or send only `{ "enabled": false }` to deactivate. Each update revokes all of that admin's sessions. Deactivation also cancels their outstanding invitations and preserves their ordinary account. Super Admin status is fixed at enrollment. You cannot edit yourself.

## Defaults and checks

Invitations expire after 60 minutes. Five incorrect enrollment codes invalidate an invite. Five failed logins lock the account for 15 minutes. Sessions expire after 30 minutes idle or eight hours total. Fresh verification lasts five minutes. These defaults live in the `admin.*` settings.

Run `npm run typecheck` and `npm test` from the backend. For just the admin suite use `npm test -- tests/admin-access.test.ts`. The tests use disposable PostgreSQL databases and synthetic credentials.
