import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
const names = ["DB_PASSWORD", "OTP_PEPPER", "AUTH_PEPPER", "TOTP_KEY", "BRIDGE_SECRET"];
const lines = names.map(name => "PRIVATE_" + name + "=" + randomBytes(32).toString("hex"));
const file = new URL("../../.env.private", import.meta.url);
try {
  writeFileSync(file, lines.join("\n") + "\n", { flag: "wx", mode: 0o600 });
  console.log("Created .env.private for local synthetic data only.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log("Keeping existing .env.private.");
}
