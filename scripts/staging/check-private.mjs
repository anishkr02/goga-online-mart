// Run against the private rehearsal only. Trust this project's local CA for these requests only.
import { execFileSync } from "node:child_process";
import { get } from "node:https";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ca = execFileSync("docker", ["compose", "-p", "nijomart-private", "--env-file", ".env.private",
  "-f", "compose.private.yml", "exec", "-T", "edge", "cat", "/data/caddy/pki/authorities/local/root.crt"],
  { cwd: root });

function request(path, status) {
  return new Promise((resolve, reject) => {
    const req = get({ hostname: "localhost", port: 18443, family: 4, path, ca }, res => {
      let data = "";
      res.setEncoding("utf8").on("data", chunk => { data += chunk; });
      res.on("error", reject).on("end", () => {
        if (res.statusCode !== status || res.headers["x-content-type-options"] !== "nosniff") {
          reject(Error(path + " unexpected status or headers: " + res.statusCode));
        } else {
          console.log(status, path);
          resolve(data);
        }
      });
    });
    req.setTimeout(15000, () => req.destroy(Error("Request timeout")));
    req.on("error", reject);
  });
}
await request("/", 200);
await request("/address", 200);
await request("/connected/admin", 200);
await request("/api/nijomart/auth/me", 401);
await request("/api/seller/dashboard", 404);
const area = async (lat,lng) => JSON.parse(await request(
  "/api/nijomart/catalogue/shops?limit=1&lat=" + lat + "&lng=" + lng, 200)).deliveryArea?.inside;
const inside = await area(27.43508,94.31567);
assert.equal(typeof inside, "boolean");
if (process.argv.includes("--seeded")) {
  assert.equal(inside, true, "Run seed-private.sql first");
  assert.equal(await area(27.5,94.5), false);
}
console.log("Private HTTPS, API bridge and area checks passed.");
