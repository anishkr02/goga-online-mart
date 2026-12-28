// Run existing synthetic four-role fixtures without provisioning persistent test logins.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const cwd = fileURLToPath(new URL("../../backend/", import.meta.url));
const password = randomBytes(24).toString("hex");
const pg =
  "postgres:16@sha256:8c56a5f8982cf54400049fdfa1887ac6c3894f9a3c2e1c96646a69a7b9751084";
const docker = (...args) =>
  execFileSync("docker", args, {
    windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, POSTGRES_PASSWORD: password },
  }).trim();
const cid = docker(
  "run",
  "--rm",
  "-d",
  "--tmpfs",
  "/var/lib/postgresql/data",
  "-p",
  "127.0.0.1::5432",
  "-e",
  "POSTGRES_PASSWORD",
  "-e",
  "POSTGRES_DB=pilot_test",
  pg,
);
try {
  const port = docker("port", cid, "5432/tcp").match(
    /^127\.0\.0\.1:(\d+)$/,
  )?.[1];
  if (!port) throw Error("Expected private database port");
  for (let attempt = 0; ; attempt++) {
    try {
      docker(
        "exec",
        cid,
        "pg_isready",
        "-h",
        "127.0.0.1",
        "-U",
        "postgres",
        "-d",
        "pilot_test",
      );
      break;
    } catch (e) {
      if (attempt >= 45) throw e;
      await sleep(1000);
    }
  }
  const db =
    "postgresql://postgres:" + password + "@127.0.0.1:" + port + "/pilot_test";
  const env = {
    NODE_ENV: "test",
    TEST_DATABASE_URL: db,
    DATABASE_URL: db,
    DOTENV_CONFIG_PATH: ".pilot-empty-env",
    SMS_PROVIDER: "mock",
    EMAIL_PROVIDER: "mock",
    PUSH_PROVIDER: "off",
    PAYMENT_PROVIDER: "off",
  };
  for (const key of [
    "PATH",
    "TMP",
    "TEMP",
    "HOME",
    "USERPROFILE",
    "SYSTEMROOT",
    "COMSPEC",
    "PATHEXT",
    "LOCALAPPDATA",
  ])
    if (process.env[key]) env[key] = process.env[key];
  execFileSync(
    process.execPath,
    [
      "node_modules/vitest/vitest.mjs",
      "run",
      ...(process.argv.includes("--all")
        ? []
        : [
            "tests/customer-auth.test.ts",
            "tests/orders.test.ts",
            "tests/messaging-providers.test.ts",
            "tests/pricing-postgres.test.ts",
            "tests/refunds.test.ts",
            "tests/manual-driver-payouts.test.ts",
            "tests/driver-statement-concurrency.test.ts",
            "tests/driver-statement-cancel.test.ts",
            "tests/seller-orders.test.ts",
            "tests/account-recovery.test.ts",
            "tests/customer-reset-mode.test.ts",
            "tests/driver-recovery.test.ts",
            "tests/admin-access.test.ts",
            "tests/onboarding.test.ts",
          ]),
      "--reporter=verbose",
    ],
    { cwd, env, stdio: "inherit", windowsHide: true },
  );
} finally {
  docker("stop", cid);
}
