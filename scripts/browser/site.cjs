const { chromium } = require("@playwright/test");
const { execFileSync } = require("node:child_process");
const { get } = require("node:https");
const base = "https://localhost:18443";
async function open(browser) {
  const ca = execFileSync(
    "docker",
    [
      "compose",
      "-p",
      "nijomart-private",
      "--env-file",
      ".env.private",
      "-f",
      "compose.private.yml",
      "exec",
      "-T",
      "edge",
      "cat",
      "/data/caddy/pki/authorities/local/root.crt",
    ],
    { cwd: require("node:path").resolve(__dirname, "../..") },
  );
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    serviceWorkers: "block",
  });
  // Only serve read-only web assets. Each scenario mocks its API routes separately.
  await p.route("**/*", async (route) => {
    const req = route.request(),
      url = new URL(req.url());
    if (
      url.origin !== base ||
      req.method() !== "GET" ||
      url.pathname.startsWith("/api/")
    )
      return route.abort();
    const headers = await req.allHeaders();
    delete headers["accept-encoding"];
    const response = await new Promise((resolve, reject) => {
      get(url, { ca, headers, family: 4 }, (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: Object.fromEntries(
              Object.entries(res.headers).filter(
                ([k]) =>
                  !["transfer-encoding", "connection", "set-cookie"].includes(
                    k,
                  ),
              ),
            ),
            body: Buffer.concat(chunks),
          }),
        );
      }).on("error", reject);
    });
    await route.fulfill(response);
  });
  return p;
}
function launch() {
  return chromium.launch({
    channel:
      process.env.BROWSER_CHANNEL ||
      (process.platform === "win32" ? "msedge" : undefined),
    headless: true,
  });
}
module.exports = { base, open, launch };
