// Disposable local API for driver development. Never connects to a shared database.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import assert from "node:assert/strict";
const root = fileURLToPath(new URL("../../", import.meta.url));
const interactive = process.argv.includes("--interactive");
if (interactive && !(process.stdin.isTTY && process.stdout.isTTY))
  throw Error("Use a private terminal");
const secret = () => randomBytes(32).toString("hex");
const name = "nm-team-" + secret().slice(0, 12);
const env = {
  ...process.env,
  STAGING_CORS_ORIGIN: "http://localhost:3000",
  STAGING_APP_BASE_URL: "http://localhost:3000",
};
for (const k of [
  "DB_PASSWORD",
  "OTP_PEPPER",
  "AUTH_TOKEN_PEPPER",
  "ADMIN_TOTP_KEY",
])
  env["STAGING_" + k] = secret();
const dc = (args, input) =>
  execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      "deploy/pilot/host.env.example",
      "-p",
      name,
      "-f",
      "compose.staging.yml",
      "-f",
      "scripts/staging/team.override.yml",
      ...args,
    ],
    { cwd: root, env, input, encoding: "utf8", maxBuffer: 8000000 },
  ).trim();
const phone = "+919000004706";
const password = "Nm7!" + secret().slice(0, 20);
let origin;
async function api(path, body, token) {
  const response = await fetch(origin + path, {
    method: body ? "POST" : "GET",
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.ok(response.ok, path + " returned " + response.status);
  return response.status === 204 ? null : response.json();
}
try {
  dc(["up", "--build", "-d", "--wait", "--wait-timeout", "150", "backend"]);
  const address = dc(["port", "backend", "4000"]);
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  origin = "http://" + address;
  const psql = [
    "exec",
    "-T",
    "db",
    "psql",
    "-X",
    "-U",
    "nijomart",
    "-d",
    "nijomart_staging",
    "-v",
    "ON_ERROR_STOP=1",
  ];
  dc(psql, readFileSync(new URL("./seed-private.sql", import.meta.url)));
  const hash = dc(
    [
      "exec",
      "-T",
      "backend",
      "node",
      "--input-type=module",
      "-e",
      "import {hashCredential} from './dist/services/credentials.js';import fs from 'node:fs';console.log(await hashCredential(fs.readFileSync(0,'utf8')))",
    ],
    password,
  );
  assert.match(hash, /^\$argon2id\$[a-zA-Z0-9=,+/$]+$/);
  dc(
    psql,
    `WITH demo AS (
INSERT INTO users(phone,full_name,email,phone_verified_at,email_verified_at,password_hash,password_set_at)
VALUES ('${phone}','Local Driver','driver@example.test',now(),now(),'${hash}',now()) RETURNING id)
INSERT INTO driver_profiles(user_id,vehicle_type,bag_capacity_units,status,approved_at)
SELECT id,'bike',3,'approved',now() FROM demo;`,
  );
  assert.equal((await api("/health")).db, "ok");
  const session = await api("/driver/login", {
    phone,
    password,
    deviceId: "team-local-device",
  });
  assert.ok(session.token);
  for (const path of [
    "/driver/work",
    "/driver/dashboard",
    "/driver/history?limit=10&offset=0",
  ])
    await api(path, null, session.token);
  await api("/auth/logout", {}, session.token);
  const logs = dc(["logs", "--no-color", "backend"]);
  assert.ok(
    logs.includes("durationMs") &&
      !logs.includes(session.token) &&
      !logs.includes(password),
  );
  console.log(
    "PASS local driver authentication, work, dashboard, history, logout and response logs",
  );
  if (interactive) {
    console.log(
      "EXPO_PUBLIC_API_URL=" +
        origin +
        " (Android emulator uses " +
        origin.replace("127.0.0.1", "10.0.2.2") +
        ")",
    );
    console.log("Temporary local driver", phone, password);
    const terminal = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      await terminal.question("Press Enter to remove this disposable stack. ");
    } finally {
      terminal.close();
    }
  }
} finally {
  dc(["down", "--volumes", "--rmi", "local", "--timeout", "5"]);
}
