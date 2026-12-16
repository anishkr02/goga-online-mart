import { NextRequest, NextResponse } from "next/server";
import { routes } from "@/lib/nijomart/routes";

const sessions = new Set([
  "/auth/otp/verify",
  "/driver/login",
  "/driver/login/pin",
  "/admin/auth/login",
  "/admin/auth/reauthenticate",
]);
const reply = (body: unknown, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const denied = () => reply({ error: "Not found" }, 404);
type Context = { params: Promise<{ route: string[] }> };
async function bridge(request: NextRequest, context: Context) {
  const host = request.headers.get("host") ?? "";
  if (
    process.env.NODE_ENV !== "development" ||
    !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
  )
    return denied();
  const origin = request.headers.get("origin");
  if ((request.method !== "GET" || origin) && origin !== request.nextUrl.protocol + "//" + host)
    return reply({ error: "Origin mismatch" }, 403);
  const parts = (await context.params).route;
  if (parts.some((x) => !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(x))) return denied();
  const path = "/" + parts.join("/");
  const match = routes.find(([verb, template]) => {
    const pieces = template.slice(1).split("/");
    return (
      verb === request.method &&
      pieces.length === parts.length &&
      pieces.every((p, i) => p.startsWith("{") || p === parts[i])
    );
  });
  if (!match) return denied();
  const isAdmin = match[2] === "AdminBearer" || path === "/admin/auth/login";
  const name = isAdmin ? "nm_admin" : "nm_device";
  const headers = new Headers();
  const token = request.cookies.get(name)?.value;
  if (match[2] !== "public" && token) headers.set("Authorization", "Bearer " + token);
  const key = request.headers.get("idempotency-key");
  if (key && path === "/orders") headers.set("Idempotency-Key", key);
  try {
    const api = new URL(process.env.NIJOMART_API_ORIGIN || "http://127.0.0.1:4000");
    if (
      !["127.0.0.1", "localhost", "[::1]"].includes(api.hostname) ||
      !["http:", "https:"].includes(api.protocol)
    )
      return denied();
    const body = request.method === "GET" ? undefined : (await request.text()) || undefined;
    if (body) headers.set("Content-Type", "application/json");
    const upstream = await fetch(api.origin + path + request.nextUrl.search, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(25000),
    });
    const data = await upstream.json();
    const login = sessions.has(path) && upstream.ok;
    const bearer = login ? data.token : undefined;
    if (login) delete data.token;
    const result = reply(data, upstream.status);
    const retry = upstream.headers.get("retry-after");
    if (retry) result.headers.set("Retry-After", retry);
    const cookie = {
      httpOnly: true,
      sameSite: "strict" as const,
      secure: request.nextUrl.protocol === "https:",
      path: "/api/nijomart",
    };
    if (login && bearer)
      result.cookies.set(name, bearer, { ...cookie, expires: new Date(data.expiresAt) });
    if (path.endsWith("/logout") && (upstream.ok || upstream.status === 401))
      result.cookies.set(name, "", { ...cookie, maxAge: 0 });
    return result;
  } catch {
    return reply({ error: "Cannot reach the local NijoMart API. Check port 4000." }, 502);
  }
}
export { bridge as GET, bridge as POST, bridge as PATCH, bridge as PUT, bridge as DELETE };
