// Input is the rendered Compose config. Never log it or include secrets in errors.
import { isIPv4 } from "node:net";
import { pathToFileURL } from "node:url";

export function validate(config, drill = false) {
  const fail = (label) => {
    throw Error("Pilot configuration rejected: " + label);
  };
  const { db, backend, web, migrate, edge } = config.services;
  const api = backend.environment,
    site = web.environment,
    origin = api.APP_BASE_URL;
  const port = edge.ports?.[0],
    ip = port?.host_ip;
  if (
    !isIPv4(ip || "") ||
    !(drill
      ? ip === "127.0.0.1"
      : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(
          ip,
        )) ||
    edge.ports.length !== 1 ||
    port.target !== 443 ||
    (!drill && String(port.published) !== "443")
  )
    fail("private interface");
  for (const [name, s] of Object.entries(config.services))
    if (
      (name !== "edge" && s.ports?.length) ||
      s.network_mode === "host" ||
      s.privileged
    )
      fail("service exposure");
  if (
    !/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(origin) ||
    (!drill &&
      /\.(test|invalid|local)$|example\.(org|com|net)$/.test(origin)) ||
    api.CORS_ORIGIN !== origin ||
    site.NIJOMART_WEB_ORIGIN !== origin ||
    edge.environment.PILOT_ORIGIN !== origin
  )
    fail("canonical DNS name");
  const secrets = [
    api.OTP_PEPPER,
    api.AUTH_TOKEN_PEPPER,
    api.ADMIN_TOTP_KEY,
    api.NIJOMART_BRIDGE_IP_SECRET,
    db.environment.POSTGRES_PASSWORD,
    db.environment.PILOT_DB_PASSWORD,
  ];
  if (
    secrets.some((k) => !/^([a-f0-9]{64})$/.test(k) || new Set(k).size < 8) ||
    new Set(secrets).size !== 6
  )
    fail("six independent random hex secrets");
  if (
    api.DATABASE_URL !==
      "postgresql://nijomart:" + secrets[5] + "@db:5432/nijomart_pilot" ||
    migrate.environment.DATABASE_URL !== api.DATABASE_URL ||
    site.DATABASE_URL ||
    site.BREVO_API_KEY
  )
    fail("database or secret separation");
  if (
    api.HOST !== "127.0.0.1" ||
    api.TRUST_PROXY !== "false" ||
    site.NIJOMART_API_ORIGIN !== "http://127.0.0.1:4000" ||
    site.NIJOMART_WEB_BRIDGE_ENABLED !== "true" ||
    site.NIJOMART_TRUSTED_IP_HEADER !== "x-real-ip" ||
    site.NIJOMART_BRIDGE_IP_SECRET !== api.NIJOMART_BRIDGE_IP_SECRET
  )
    fail("API bridge");
  if (
    api.NODE_ENV !== "production" ||
    api.LOCAL_STAGING_AUTH !== "false" ||
    api.ALLOW_MOCK_MESSAGING !== "false" ||
    api.PAYMENT_PROVIDER !== "off" ||
    api.ENABLE_MANUAL_DRIVER_PAYOUTS !== "false" ||
    api.PUSH_PROVIDER !== "off" ||
    api.EMAIL_PROVIDER !== "brevo" ||
    api.SMS_PROVIDER !== "off" ||
    !api.BREVO_API_KEY ||
    !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(api.BREVO_SENDER_EMAIL) ||
    (!drill &&
      (api.BREVO_API_KEY === "synthetic-only" ||
        api.BREVO_SENDER_EMAIL.endsWith("@example.org")))
  )
    fail("pilot providers");
  const args = web.build.args;
  if (
    !["true", "false"].includes(api.CUSTOMER_PIN_ONLY) ||
    api.CUSTOMER_PIN_ONLY !== args.NEXT_PUBLIC_CUSTOMER_PIN_ONLY
  )
    fail("PIN mode");
  if (
    !drill &&
    !/^[1-9]\d{7,14}$/.test(args.NEXT_PUBLIC_NIJOMART_WHATSAPP || "")
  )
    fail("verified recovery contact with country code");
  if (
    args.NEXT_PUBLIC_SUPABASE_URL &&
    !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(
      args.NEXT_PUBLIC_SUPABASE_URL,
    )
  )
    fail("public image origin");
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let config;
  try {
    config = JSON.parse(raw);
  } catch {
    throw Error("Cannot read Compose configuration");
  }
  validate(config);
  console.log("PASS private pilot configuration");
}
