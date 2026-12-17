# NijoMart Driver · Stage 5A

This Expo SDK 54 client signs in an existing driver, displays email and approval status, and shares GPS fixes while online in the foreground. Use synthetic accounts for local testing. Offers, trip assignment, pickup, proof of delivery and earnings are separate milestones. The legacy Next.js driver preview uses its own mock state.

## Local setup on Windows

Use Node 22 LTS or later. Install dependencies from the repository root with these commands.

```powershell
npm --prefix backend ci
npm --prefix driver-app ci
```

Follow the [connected demo](../CONNECTED.md) to prepare the isolated local nijomart_dev database, backend secrets and demo zone. Keep the server on 127.0.0.1. From backend, run the following in an interactive terminal.

```powershell
npm run migrate
npm run seed:demo
npm run seed:driver
```

Migration 12 associates current locations with device sessions. The driver seed requires development mode, a local database and the demo zone. It inserts only a new synthetic approved and email-verified bike driver. Phone 9000004706 uses a randomly generated password displayed once. Save it privately. Repeating the command cannot reset credentials or upgrade an existing user. Real driver review and document verification are still pending.

Keep the API running in a separate terminal with `npm --prefix backend run dev`. To connect an Android test device over USB, use an SDK 54 compatible Expo Go client and Android platform tools. Authorize USB debugging only on your own test computer. From the repository root, use

```powershell
adb reverse tcp:4000 tcp:4000
adb reverse tcp:8081 tcp:8081
Set-Location driver-app
npm start -- --localhost
```

Open the local Expo link in the client. The API defaults to http://127.0.0.1:4000. An Android emulator can use `EXPO_PUBLIC_API_URL=http://10.0.2.2:4000` in driver-app/.env.local. The iOS simulator can use loopback on the same Mac as the backend. Use a trusted HTTPS origin for other devices. Never put secrets or database URLs in Expo public variables.

## Check a shift

1. Sign in. Verify the app starts offline and shows the review status, vehicle and bag capacity.
2. Select Go online. Decline location permission first and check that the app stays offline. Then grant foreground access and use a device with a fresh GPS reading. The client rejects readings flagged as mocked.
3. Check the online count on the [admin dashboard](http://127.0.0.1:3000/connected/admin) with operations or super access. Refresh it after each change.
4. Go offline, sign out or background the app. Verify the count drops. If connectivity breaks, the most recent fix stops qualifying after the configured freshness window, 60 seconds by default.

## API and privacy

| Method | Route | Purpose |
|---|---|---|
| GET | /driver/availability | Get this session's status, approval, vehicle and freshness policy without coordinates |
| PUT | /driver/availability | Start sharing or refresh a fix with lat, lng, accuracyM, capturedAt and mocked=false |
| DELETE | /driver/availability | Remove this session's current fix |

A driver password or PIN login is required for online updates. Phone-only OTP login clears previous password authentication for that device. Approval, active account, verified email, device session and GPS freshness are checked on the server. A client-reported mock flag is only a signal. Physical location authenticity still needs field validation.

Only a random device identifier persists in SecureStore. The bearer lives in app memory. Going offline or revoking a session deletes its latest fix. After an unexpected disconnect the last row can remain until replaced or cleared, but it no longer counts as online once stale. No location history is written by this stage.

## Development checks

Use `npm run typecheck` and `npx expo export --platform android --platform ios` from driver-app. The app imports types from the generated web schema. Run `npm run api:sync` from the repository root after changing API operations. Backend tests require a separate disposable PostgreSQL test database.
