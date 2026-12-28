// Offline preflight. Pass an explicit environment file. Never print its contents.
import { readFileSync } from "node:fs";
import { parse } from "dotenv";
import { loadEnv } from "../src/config/env.js";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";

function validate(v) {
  let env;
  try {
    env = loadEnv(v);
  } catch {
    throw Error(
      "Backend configuration rejected. Check required keys and provider settings.",
    );
  }
  if (
    env.NODE_ENV !== "production" ||
    env.TRUST_PROXY ||
    env.ENABLE_MANUAL_DRIVER_PAYOUTS ||
    env.SMS_PROVIDER !== "off" ||
    env.EMAIL_PROVIDER !== "brevo" ||
    env.PAYMENT_PROVIDER !== "off" ||
    env.PUSH_PROVIDER !== "off"
  )
    throw Error("Expected production private pilot with Brevo only");
  const keys = [
    env.OTP_PEPPER,
    env.AUTH_TOKEN_PEPPER,
    env.ADMIN_TOTP_KEY,
    env.NIJOMART_BRIDGE_IP_SECRET,
  ];
  if (
    keys.some((k) => !k || !/^[a-f0-9]{64}$/i.test(k)) ||
    new Set(keys.map((k) => k.toLowerCase())).size !== keys.length
  )
    throw Error("Use four distinct 32-byte hex secrets");
  let origin, db;
  try {
    origin = new URL(v.NIJOMART_WEB_ORIGIN);
    db = new URL(v.DATABASE_URL);
  } catch {
    throw Error("Invalid origin or database URL");
  }
  if (
    origin.protocol !== "https:" ||
    origin.origin !== v.NIJOMART_WEB_ORIGIN ||
    env.APP_BASE_URL !== origin.origin ||
    env.CORS_ORIGIN !== origin.origin ||
    ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)
  )
    throw Error("Use one canonical hosted HTTPS origin");
  if (
    !["postgresql:", "postgres:"].includes(db.protocol) ||
    db.pathname.length <= 1 ||
    /staging|_test/i.test(db.pathname)
  )
    throw Error("Use a dedicated pilot database");
  if (
    v.NIJOMART_TRUSTED_IP_HEADER !== "x-real-ip" ||
    v.NIJOMART_API_ORIGIN !== "http://127.0.0.1:4000" ||
    v.NIJOMART_WEB_BRIDGE_ENABLED !== "true"
  )
    throw Error("Check single-host bridge settings");
  if (
    !["true", "false"].includes(v.CUSTOMER_PIN_ONLY) ||
    v.CUSTOMER_PIN_ONLY !== v.NEXT_PUBLIC_CUSTOMER_PIN_ONLY
  )
    throw Error("PIN flags must match");
}
if (process.argv[2] === "--self-test") {
  const v = parse(
    readFileSync(new URL("../../deploy/pilot.env.example", import.meta.url)),
  );
  for (const key of [
    "OTP_PEPPER",
    "AUTH_TOKEN_PEPPER",
    "ADMIN_TOTP_KEY",
    "NIJOMART_BRIDGE_IP_SECRET",
  ])
    v[key] = randomBytes(32).toString("hex");
  Object.assign(v, {
    DATABASE_URL: "postgresql://db/pilot",
    BREVO_API_KEY: "synthetic-value-only",
    BREVO_SENDER_EMAIL: "team@example.org",
  });
  validate(v);
  for (const patch of [
    { TRUST_PROXY: "true" },
    { CUSTOMER_PIN_ONLY: "true" },
    { EMAIL_PROVIDER: "mock" },
    { ADMIN_TOTP_KEY: v.OTP_PEPPER },
    { PAYMENT_PROVIDER: "mock" },
    { APP_BASE_URL: "http://localhost" },
  ])
    assert.throws(() => validate({ ...v, ...patch }));
} else {
  if (!process.argv[2])
    throw Error("Pass a private pilot env file outside the repository");
  const v = parse(readFileSync(process.argv[2]));
  if (/example\.org/i.test(v.NIJOMART_WEB_ORIGIN))
    throw Error("Replace sample domain");
  validate(v);
}
console.log(
  "Offline pilot configuration checks passed. Verify DNS, TLS, backups and provider delivery separately.",
);
