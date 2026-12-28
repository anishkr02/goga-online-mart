// Disposable local rehearsal. No host credentials or real provider calls.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  cpSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "../../deploy/pilot/guard.mjs";
import { get, request } from "node:https";
import { createServer } from "node:net";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";
import assert from "node:assert/strict";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "nijomart-drill-"));
const tls = join(scratch, "edge");
mkdirSync(tls);
const secret = () => randomBytes(32).toString("hex");
const id = "nm-drill-" + secret().slice(0, 10);
const restic =
  "restic/restic@sha256:4cf4a61ef9786f4de53e9de8c8f5c040f33830eb0a10bf3d614410ee2fcb6120";
const listen = createServer();
listen.listen(0, "127.0.0.1");
await once(listen, "listening");
const port = listen.address().port;
listen.close();
const env = {
  ...process.env,
  PILOT_RELEASE: id,
  PILOT_BIND: "127.0.0.1",
  PILOT_PORT: String(port),
  PILOT_TLS_DIR: tls.replaceAll("\\", "/"),
  NIJOMART_WEB_ORIGIN: "https://pilot.test",
  CUSTOMER_PIN_ONLY: "false",
  NEXT_PUBLIC_NIJOMART_WHATSAPP: "",
  NEXT_PUBLIC_SUPABASE_URL: "",
  BREVO_API_KEY: "synthetic-only",
  BREVO_SENDER_EMAIL: "test@example.org",
  RESTIC_PASSWORD: secret(),
};
for (const k of [
  "PILOT_POSTGRES_PASSWORD",
  "PILOT_DB_PASSWORD",
  "OTP_PEPPER",
  "AUTH_TOKEN_PEPPER",
  "ADMIN_TOTP_KEY",
  "NIJOMART_BRIDGE_IP_SECRET",
])
  env[k] = secret();
const empty = join(scratch, "empty");
writeFileSync(empty, "");
const opts = { cwd: root, env, windowsHide: true };
const dc = [
  "compose",
  "--env-file",
  empty,
  "-p",
  id,
  "-f",
  "compose.pilot.yml",
];
const run = (...args) =>
  execFileSync("docker", args, {
    ...opts,
    encoding: "utf8",
    maxBuffer: 8000000,
  }).trim();
const compose = (...args) => run(...dc, ...args);
const repo = [
  "run",
  "--rm",
  "-i",
  "--network",
  "none",
  "-e",
  "RESTIC_PASSWORD",
  "-v",
  id + ":/repo",
  restic,
  "-r",
  "/repo",
];
const db = [...dc, "exec", "-T", "db"];
const sql = (name, query) =>
  run(
    ...db,
    "psql",
    "-U",
    "postgres",
    "-d",
    name,
    "-XAtq",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    query,
  );
async function stream(a, b) {
  const source = spawn("docker", a, {
    ...opts,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const dest = spawn("docker", b, {
    ...opts,
    stdio: ["pipe", "inherit", "inherit"],
  });
  const codes = await Promise.all([
    once(source, "close"),
    once(dest, "close"),
    pipeline(source.stdout, dest.stdin),
  ]);
  assert.equal(codes[0][0], 0);
  assert.equal(codes[1][0], 0);
}
const read = (name) => readFileSync(join(scratch, name));
function certificate() {
  const ssl =
    process.platform === "win32"
      ? join(process.env.ProgramFiles, "Git", "usr", "bin", "openssl.exe")
      : "openssl";
  const call = (...args) =>
    execFileSync(ssl, args, { cwd: scratch, stdio: "pipe" });
  call(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=Drill",
    "-keyout",
    "ca.key",
    "-out",
    "edge/team-ca.pem",
  );
  for (const [name, subject, usage] of [
    ["edge", "pilot.test", "serverAuth"],
    ["client", "Tester", "clientAuth"],
  ]) {
    writeFileSync(
      join(scratch, "ext"),
      "extendedKeyUsage=" + usage + "\nsubjectAltName=DNS:" + subject + "\n",
    );
    call(
      "req",
      "-new",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-subj",
      "/CN=" + subject,
      "-keyout",
      name + ".key",
      "-out",
      name + ".csr",
    );
    call(
      "x509",
      "-req",
      "-in",
      name + ".csr",
      "-CA",
      "edge/team-ca.pem",
      "-CAkey",
      "ca.key",
      "-CAcreateserial",
      "-days",
      "1",
      "-extfile",
      "ext",
      "-out",
      name + ".pem",
    );
  }
  writeFileSync(join(tls, "fullchain.pem"), read("edge.pem"));
  writeFileSync(join(tls, "key.pem"), read("edge.key"));
}
function probe(path, authorized = true) {
  return new Promise((resolve, reject) => {
    const req = get(
      {
        host: "127.0.0.1",
        port,
        path,
        servername: "pilot.test",
        headers: { host: "pilot.test" },
        ca: read("edge/team-ca.pem"),
        agent: false,
        ...(authorized
          ? { cert: read("client.pem"), key: read("client.key") }
          : {}),
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.setTimeout(10000, () => req.destroy(Error("timeout")));
  });
}
try {
  certificate();
  const conf = JSON.parse(compose("config", "--format", "json")).services;
  validate({ services: conf }, true);
  assert.throws(() => validate({ services: conf }), /private interface/);
  for (const patch of [
    { PAYMENT_PROVIDER: "mock" },
    { CUSTOMER_PIN_ONLY: "true" },
    { TRUST_PROXY: "true" },
    { OTP_PEPPER: env.AUTH_TOKEN_PEPPER },
  ]) {
    const bad = structuredClone(conf);
    Object.assign(bad.backend.environment, patch);
    assert.throws(() => validate({ services: bad }, true));
  }
  const hosted = structuredClone(conf);
  hosted.edge.ports[0].host_ip = "10.1.2.3";
  hosted.edge.ports[0].published = "443";
  const origin = "https://pilot.team.example";
  hosted.backend.environment.APP_BASE_URL =
    hosted.backend.environment.CORS_ORIGIN =
    hosted.web.environment.NIJOMART_WEB_ORIGIN =
    hosted.edge.environment.PILOT_ORIGIN =
      origin;
  hosted.backend.environment.BREVO_API_KEY = secret();
  hosted.backend.environment.BREVO_SENDER_EMAIL = "tester@team.example";
  hosted.web.build.args.NEXT_PUBLIC_NIJOMART_WHATSAPP = "919000000100";
  validate({ services: hosted });
  hosted.edge.ports[0].host_ip = "0.0.0.0";
  assert.throws(() => validate({ services: hosted }), /private interface/);
  for (const [service, s] of Object.entries(conf))
    if (service !== "edge") assert.ok(!s.ports?.length);
  assert.equal(conf.edge.ports[0].host_ip, "127.0.0.1");
  assert.equal(conf.web.environment.BREVO_API_KEY, undefined);
  assert.equal(conf.backend.environment.PAYMENT_PROVIDER, "off");
  console.log("PASS isolated ports and provider separation");
  compose(
    "run",
    "--rm",
    "--no-deps",
    "edge",
    "caddy",
    "validate",
    "--config",
    "/etc/caddy/Caddyfile",
  );
  // Use release SQL bytes in both images even on older CRLF checkouts.
  const baseline = "b968a61067951b101fb23e476c98637e387dd7b8";
  execFileSync(
    "git",
    ["diff", "--exit-code", baseline, "--", "supabase/migrations"],
    opts,
  );
  const context = join(scratch, "candidate");
  mkdirSync(context);
  const sqlArchive = join(scratch, "schema.tar");
  execFileSync(
    "git",
    ["archive", "--output", sqlArchive, baseline, "supabase/migrations"],
    opts,
  );
  execFileSync("tar", ["-xf", sqlArchive, "-C", context], opts);
  for (const file of [
    "Dockerfile.backend",
    ".dockerignore",
    "backend/package.json",
    "backend/package-lock.json",
    "backend/openapi/package.json",
    "backend/tsconfig.json",
    "backend/src",
  ]) {
    cpSync(join(root, file), join(context, file), { recursive: true });
  }
  run(
    "build",
    "--quiet",
    "-f",
    join(context, "Dockerfile.backend"),
    "-t",
    "nijomart-pilot-api:" + id,
    context,
  );
  compose("build", "--quiet", "web");
  compose("up", "-d", "--no-build", "--wait", "--wait-timeout", "180");
  const source = "nijomart_pilot";
  assert.equal(
    sql(source, "SELECT rolsuper FROM pg_roles WHERE rolname='nijomart'"),
    "f",
  );
  const migrations =
    "SELECT filename,checksum FROM schema_migrations ORDER BY filename";
  const before = sql(source, migrations);
  assert.ok(before);
  compose("run", "--rm", "--no-deps", "migrate");
  assert.equal(sql(source, migrations), before);
  console.log("PASS migrations on fresh PostgreSQL 16 and idempotent rerun");
  let home;
  for (let i = 0; i < 15; i++) {
    try {
      home = await probe("/");
      if (home.statusCode === 200) break;
    } catch (err) {
      if (i === 14) throw err;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  assert.equal(home.statusCode, 200);
  assert.equal(home.headers["x-content-type-options"], "nosniff");
  assert.ok(home.headers["strict-transport-security"]);
  await assert.rejects(probe("/", false), /certificate|alert|reset|hang up/i);
  for (const [path, status] of [
    ["/join", 200],
    ["/connected/admin", 200],
    ["/connected/driver", 200],
    ["/api/nijomart/auth/me", 401],
    ["/api/seller/dashboard", 404],
  ]) {
    assert.equal((await probe(path)).statusCode, status, path);
  }
  console.log(
    "PASS mTLS admission and denial, headers, routes, bridge and legacy API guard",
  );
  const cookies = new Map();
  async function auth(path, body, expected) {
    const data = Buffer.from(JSON.stringify(body));
    const response = await new Promise((resolve, reject) => {
      const req = request(
        {
          method: "POST",
          host: "127.0.0.1",
          port,
          servername: "pilot.test",
          path: "/api/nijomart/auth/" + path,
          ca: read("edge/team-ca.pem"),
          cert: read("client.pem"),
          key: read("client.key"),
          agent: false,
          headers: {
            host: "pilot.test",
            origin: "https://pilot.test",
            "content-type": "application/json",
            "content-length": data.length,
            cookie: [...cookies.values()].join("; "),
          },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8").on("data", (c) => (text += c));
          res.on("error", reject);
          res.on("end", () =>
            resolve({ status: res.statusCode, headers: res.headers, text }),
          );
        },
      );
      req.on("error", reject);
      req.setTimeout(15000, () => req.destroy(Error("timeout")));
      req.end(data);
    });
    assert.equal(
      response.status,
      expected,
      path + " returned " + response.status,
    );
    for (const c of response.headers["set-cookie"] || []) {
      const first = c.split(";")[0];
      cookies.set(first.split("=")[0], first);
    }
    const result = JSON.parse(response.text || "{}");
    assert.ok(!result.token && !result.deviceToken);
    return result;
  }
  const phone = "9000000108",
    password = "Pilot!a9" + secret().slice(0, 14),
    pin = "4286";
  await auth(
    "customer/register",
    {
      phone,
      confirmPhone: phone,
      fullName: "Test Customer",
      password,
      pin,
      deviceId: "synthetic-device",
    },
    201,
  );
  assert.ok(cookies.size);
  await auth("logout", {}, 200);
  await auth(
    "customer/login",
    { phone, password, pin, deviceId: "synthetic-device" },
    200,
  );
  await auth("logout", {}, 200);
  assert.ok(
    (await auth("recovery/request", { phone, scope: "customer" }, 200)).code,
  );
  console.log(
    "PASS synthetic customer registration, sign-out, login and recovery request over HTTPS",
  );
  sql(
    source,
    "CREATE TABLE drill_marker(id int primary key); INSERT INTO drill_marker VALUES (17)",
  );
  run(...repo, "init");
  await stream(
    [...db, "pg_dump", "-U", "postgres", "-Fc", source],
    [
      ...repo,
      "backup",
      "--stdin",
      "--stdin-filename",
      "pilot.dump",
      "--tag",
      "pilot",
    ],
  );
  run(...repo, "check", "--read-data");
  sql(source, "UPDATE drill_marker SET id=18");
  run(...db, "createdb", "-U", "postgres", "-O", "nijomart", "restore_drill");
  await stream(
    [...repo, "dump", "latest", "/pilot.dump"],
    [
      ...db,
      "pg_restore",
      "-U",
      "postgres",
      "--exit-on-error",
      "-d",
      "restore_drill",
    ],
  );
  assert.equal(sql("restore_drill", "SELECT id FROM drill_marker"), "17");
  assert.equal(sql(source, "SELECT id FROM drill_marker"), "18");
  assert.equal(sql("restore_drill", migrations), before);
  const users = "SELECT id,phone_verified_at FROM users ORDER BY id";
  assert.ok(sql(source, users));
  assert.equal(sql("restore_drill", users), sql(source, users));
  run(
    ...db,
    "vacuumdb",
    "-U",
    "postgres",
    "--analyze",
    "--skip-locked",
    "-d",
    "restore_drill",
  );
  console.log(
    "PASS encrypted restore to separate database, migration checksums and pre-change data",
  );
  // Rebuild the last reviewed API from source. Keep the web bundle constant.
  const archive = execFileSync(
    "git",
    [
      "archive",
      baseline,
      "Dockerfile.backend",
      "backend/package.json",
      "backend/package-lock.json",
      "backend/openapi/package.json",
      "backend/tsconfig.json",
      "backend/src",
      "supabase/migrations",
    ],
    { ...opts, maxBuffer: 32000000 },
  );
  const api = "nijomart-pilot-api:" + id;
  const web = "nijomart-pilot-web:" + id;
  execFileSync(
    "docker",
    [
      "build",
      "--quiet",
      "-f",
      "Dockerfile.backend",
      "-t",
      api + "-previous",
      "-",
    ],
    { ...opts, input: archive },
  );
  run("image", "tag", web, web + "-previous");
  const fingerprint = (tag) =>
    run("run", "--rm", "--network", "none", tag, "sha256sum", "dist/app.js");
  const current = fingerprint(api);
  const previous = fingerprint(api + "-previous");
  assert.notEqual(previous, current);
  for (const release of [id + "-previous", id]) {
    env.PILOT_RELEASE = release;
    compose("stop", "edge", "web", "backend");
    compose("up", "--no-build", "-d", "--wait", "--wait-timeout", "180");
    const active = run(
      "inspect",
      "-f",
      "{{.Config.Image}}",
      compose("ps", "-q", "web"),
    );
    assert.equal(
      run("exec", compose("ps", "-q", "backend"), "sha256sum", "dist/app.js"),
      release === id ? current : previous,
    );
    assert.equal(active, "nijomart-pilot-web:" + release);
    assert.equal(sql(source, migrations), before);
    assert.equal(sql(source, "SELECT id FROM drill_marker"), "18");
    for (let i = 0; ; i++) {
      try {
        assert.equal((await probe("/")).statusCode, 200);
        assert.equal((await probe("/api/nijomart/auth/me")).statusCode, 401);
        break;
      } catch (e) {
        if (i === 12) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
  console.log(
    "PASS rollback to prior API and return to current API with unchanged schema",
  );
} finally {
  for (const args of [
    [...dc, "down", "--volumes", "--timeout", "5"],
    ["volume", "rm", id],
    [
      "image",
      "rm",
      "nijomart-pilot-api:" + id,
      "nijomart-pilot-web:" + id,
      "nijomart-pilot-api:" + id + "-previous",
      "nijomart-pilot-web:" + id + "-previous",
    ],
  ]) {
    try {
      execFileSync("docker", args, { ...opts, stdio: "ignore" });
    } catch {
      console.warn("Check disposable resources for", id);
    }
  }
  rmSync(scratch, { recursive: true, force: true });
}
