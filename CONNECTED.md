# Stage 4G · Local NijoMart web demo

Use Node 22, [local PostgreSQL and the backend setup guide](backend/README.md). The connected pages work with Next development mode on localhost. The original web preview remains at the root. Use synthetic identities and addresses throughout.

## Start on Windows

Keep your existing backend/.env private. Confirm DATABASE_URL points to a dedicated local database named `nijomart_dev` with no URL query parameters. Keep TEST_DATABASE_URL separate, ending in `_test`. Keep your existing OTP_PEPPER and AUTH_TOKEN_PEPPER. Set these backend values for the demo.

```dotenv
NODE_ENV=development
HOST=127.0.0.1
PORT=4000
SMS_PROVIDER=mock
PAYMENT_PROVIDER=mock
```

Set PAYMENT_WEBHOOK_SECRET and ADMIN_TOTP_KEY to separate random values. Run this twice for missing values, keeping each output private. Keep an existing admin key unchanged so enrolled authenticators continue to work.

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

From the repository root in the first terminal, run

```powershell
npm ci
Set-Location backend
npm ci
npm run migrate
npm run seed:demo
npm run dev
```

The initial seed requires empty shops and zones. It creates three shops and nine products. Repeating it leaves existing demo rows untouched. If you already have shops, skip seeding and use their own accounts and coordinates. Never clear an existing database for this walkthrough.

From the root in another terminal, run

```powershell
npm run dev -- --hostname 127.0.0.1
```

Open [Market](http://127.0.0.1:3000/connected), [Seller](http://127.0.0.1:3000/connected/seller) and [Admin](http://127.0.0.1:3000/connected/admin) in separate browser profiles for different users. Read mock OTPs in the backend terminal. No SMS is sent. For a different backend port, change PORT and set NIJOMART_API_ORIGIN in the root .env.local to the matching loopback origin.

## Repeat the checks

1. **Bishnu · Customer.** At the demo pin (27.5, 94.5), verify Evening Kitchen is closed and Mustard oil is sold out. Add Assam tea and Blue pens. Expect ₹190 in items. Sign in with 9000004799. Enter a synthetic address, choose on demand or an available IST window and get a quote. The server adds fees and checks availability. Place the order once. If confirmation is interrupted, use Retry order in the same tab to reuse its key.
2. **Anish · Payment.** Start payment. In a third terminal in backend, run the displayed `npm run mock:pay -- <order-uuid>` command. Check payment status. Expect placed and paid. The command submits a signed local event for a pending mock checkout. The browser never receives the signing secret.
3. **Avinay · Seller.** Sign in as 9000004701 (Bazar Pantry), accept the tea and mark it ready. In another profile sign in as 9000004702 (Riverbank Books) and reject the pens with a reason. Refresh customer payment status and expect a partial refund. Check the first shop still shows only the tea. Change Mustard oil stock and refresh the market to verify availability.
4. **Anish · Admin.** Apply for a shop with a fresh demo phone. In a separate profile sign in with another verified demo phone and expand invitation activation under Admin to see the user UUID. For the first super admin, run `npx tsx src/admin-bootstrap.ts <user-uuid> <admin-email>` interactively in backend. Follow [admin setup](backend/ADMIN_ACCESS.md). Enter the private invitation, add the displayed secret to an authenticator, activate, then wait for a fresh code to log in. Review the dashboard and approve the new shop. Refresh the seller profile and open the shop. Signing out of Admin should leave the device signed in.

## Boundaries and regression checks

The Next bridge forwards listed operations to Fastify. It stores separate HttpOnly cookies for device and admin sessions. Cart and retry details live in tab session storage. Pending retry details can include the synthetic address. Resolve a pending checkout before closing the tab or signing out. The demo tracks the current order only.

Cashfree sandbox uses PAYMENT_PROVIDER=cashfree_sandbox and the sandbox credentials from [backend setup](backend/README.md). The modal only launches checkout. Refresh payment status to read the backend result. Provider checkout, inbound callbacks and reconciliation still need a credentialed sandbox run. Keep real credentials out of the web app. No driver dispatch or deployment is included.

Run `npm run api:sync`, `npm run typecheck` and `npm run build` from the root with both dependency sets installed. Run `npm run typecheck`, `npm run build` and `npm test` from backend with a disposable test database.
