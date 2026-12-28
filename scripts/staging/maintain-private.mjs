// Run once every five minutes. All state is local and ignored by Git.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
  existsSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const state = join(root, ".private-ops");
const archives = join(state, "verified");
mkdirSync(archives, { recursive: true, mode: 0o700 });
const log = join(state, "events.jsonl");
const status = join(state, "status.json");
function run(file, timeout) {
  const result = spawnSync(
    process.execPath,
    [join(root, "scripts/staging", file)],
    {
      cwd: root,
      timeout,
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, PRIVATE_AUTOMATED_BACKUP: "1" },
    },
  );
  return result.status === 0 && !result.error;
}
function backups() {
  return readdirSync(archives)
    .filter((name) => /^verify_[a-f0-9]{32}\.dump$/.test(name))
    .map((name) => ({
      path: join(archives, name),
      time: statSync(join(archives, name)).mtimeMs,
    }))
    .sort((a, b) => b.time - a.time);
}
const report = {
  at: new Date().toISOString(),
  healthy: false,
  backup: "unknown",
  alert: null,
};
try {
  report.healthy = run("check-private.mjs", 110000);
  const latest = backups()[0];
  const due = !latest || Date.now() - latest.time >= 86400000;
  report.backup = due ? "overdue" : "current";
  if (report.healthy && (due || process.argv.includes("--backup"))) {
    report.backup = "failed";
    if (run("backup-private.mjs", 900000)) {
      report.backup = "restored-and-verified";
      for (const old of backups().slice(7)) unlinkSync(old.path);
    }
  }
  if (!report.healthy)
    report.alert =
      "Private site check failed. Check Docker and the HTTPS probe.";
  else if (report.backup === "failed")
    report.alert = "Backup failed. Check free space and retry when idle.";
} catch {
  report.alert = "Private maintenance error. Check local storage and Docker.";
}
if (existsSync(log) && statSync(log).size > 1048576)
  renameSync(log, log + ".previous");
appendFileSync(log, JSON.stringify(report) + "\n");
writeFileSync(status, JSON.stringify(report, null, 2) + "\n");
console.log(report);
if (report.alert) process.exitCode = 1;
