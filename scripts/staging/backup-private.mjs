import { spawnSync } from "node:child_process";
import { openSync, closeSync, mkdirSync, renameSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../../", import.meta.url));
const folder = process.env.PRIVATE_AUTOMATED_BACKUP === "1"
  ? join(root, ".private-ops", "verified") : join(root, ".private-backups");
mkdirSync(folder, { recursive: true, mode: 0o700 });
const name = "verify_" + randomUUID().replaceAll("-", "");
const dump = join(folder, name + ".partial");
function db(args, stdio = ["ignore", "pipe", "inherit"]) {
  const result = spawnSync("docker", ["compose", "-p", "nijomart-private", "--env-file", ".env.private",
    "-f", "compose.private.yml", "exec", "-T", "db", ...args], { cwd: root, stdio });
  if (result.error || result.status !== 0) throw Error(args[0] + " failed");
  return result.stdout?.toString().trim();
}
const user = ["-U", "nijomart"];
const source = "nijomart_staging";
function sql(database, statement) {
  return db(["psql", ...user, "-XAtq", "-v", "ON_ERROR_STOP=1", "-d", database, "-c", statement]);
}
function snapshot(database) {
  const counts = sql(database, `SELECT string_agg(format('SELECT %L, count(*) FROM public.%I',tablename,tablename),
    ' UNION ALL ' ORDER BY tablename) FROM pg_tables WHERE schemaname='public'`);
  if (!counts) throw Error("No tables");
  const migrations = sql(database, "SELECT filename,checksum FROM schema_migrations ORDER BY filename");
  if (!migrations) throw Error("Missing migrations");
  return sql(database, counts + " ORDER BY 1") + "\n" + migrations;
}
const output = openSync(dump, "wx", 0o600);
try {
  db(["pg_dump", ...user, "-Fc", "-d", source], ["ignore", output, "inherit"]);
} finally { closeSync(output); }
db(["createdb", ...user, name]);
try {
  const input = openSync(dump, "r");
  try {
    db(["pg_restore", ...user, "--exit-on-error", "--no-owner", "--no-acl", "-d", name],
      [input, "ignore", "inherit"]);
  } finally { closeSync(input); }
  if (snapshot(source) !== snapshot(name)) throw Error("Table counts or migration records differ. Retry with no writes.");
  const path = join(folder, name + ".dump");
  renameSync(dump, path);
  console.log("Verified table counts and migration checksums. Saved", path);
} finally {
  db(["dropdb", ...user, name]);
}
