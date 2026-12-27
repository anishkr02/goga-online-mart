import { NextRequest, NextResponse } from "next/server";
import { routes } from "@/lib/nijomart/routes";
import { trustedVisitor, signVisitor } from "@/lib/nijomart/bridge-ip";

const sessionPaths = new Set(["/auth/customer/pin/register","/auth/customer/pin/login","/auth/customer/activate",
  "/auth/otp/verify",
  "/auth/customer/register",
  "/auth/customer/login",
  "/auth/customer/login/pin",
  "/auth/operator/activate",
  "/auth/seller/login",
  "/auth/seller/login/pin",
  "/driver/login",
  "/driver/login/pin",
  "/admin/auth/login",
  "/admin/auth/reauthenticate",
]);
const customerSessionPaths = new Set(["/auth/customer/pin/register","/auth/customer/pin/login","/auth/customer/activate","/auth/customer/register","/auth/customer/login","/auth/customer/login/pin"]);
// Replies that carry a trusted-device secret, and the cookie that keeps it out of page scripts.
const sellerSessionPaths = new Set(["/auth/operator/activate","/auth/seller/login","/auth/seller/login/pin"]);
const logoutPaths = new Set(["/auth/logout", "/admin/auth/logout"]);
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);
const maxBodyBytes = 1024 * 1024;
const maxReplyBytes = 8 * 1024 * 1024;

function reply(body: unknown, status: number) {
  const headers = { "Cache-Control": "private, no-store" };
  if (status === 204 || status === 205) return new NextResponse(null, { status, headers });
  return NextResponse.json(body, { status, headers });
}
const denied = () => reply({ error: "Not found" }, 404);
type Context = { params: Promise<{ route: string[] }> };
type BridgeConfig = { production: boolean; origin: URL; api: URL };

function originOnly(value: string | undefined): URL | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) return;
    return url;
  } catch { return; }
}

function config(request: NextRequest): BridgeConfig | undefined {
  const host = request.headers.get("host") ?? "";
  if (process.env.NODE_ENV === "development") {
    if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)) return;
    const origin = originOnly(request.nextUrl.protocol + "//" + host);
    const api = originOnly(process.env.NIJOMART_API_ORIGIN || "http://127.0.0.1:4000");
    if (!origin || !api || !loopback.has(api.hostname)) return;
    return { production: false, origin, api };
  }
  // Production must be explicitly configured. Never derive the public origin from
  // Host, X-Forwarded-Host, X-Forwarded-Proto or another request-controlled header.
  if (process.env.NODE_ENV !== "production" ||
      process.env.NIJOMART_WEB_BRIDGE_ENABLED !== "true") return;
  const origin = originOnly(process.env.NIJOMART_WEB_ORIGIN);
  const api = originOnly(process.env.NIJOMART_API_ORIGIN);
  if (!origin || origin.protocol !== "https:" || host.toLowerCase() !== origin.host ||
      !api || api.origin === origin.origin ||
      (api.protocol !== "https:" && !loopback.has(api.hostname))) return;
  return { production: true, origin, api };
}

class BodyTooLarge extends Error {}
async function boundedText(stream: ReadableStream<Uint8Array> | null, max: number) {
  if (!stream) return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new BodyTooLarge(); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}

async function bridge(request: NextRequest, context: Context) {
  const settings = config(request);
  if (!settings) return denied();
  const origin = request.headers.get("origin");
  if ((request.method !== "GET" || origin !== null) && origin !== settings.origin.origin ||
      request.headers.get("sec-fetch-site") === "cross-site")
    return reply({ error: "Origin mismatch" }, 403);
  const parts = (await context.params).route;
  if (!parts.length || parts.some(x => !/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(x))) return denied();
  const path = "/" + parts.join("/");
  const match = routes.find(([verb, template]) => {
    const pieces = template.slice(1).split("/");
    return verb === request.method && pieces.length === parts.length &&
      pieces.every((p, i) => p.startsWith("{") || p === parts[i]);
  });
  // The generated allowlist does not expose gateway webhooks or the database.
  if (!match || !["public", "DeviceBearer", "AdminBearer"].includes(match[2])) return denied();
  const visitor = settings.production ? trustedVisitor(request.headers, process.env.NIJOMART_TRUSTED_IP_HEADER, process.env.NIJOMART_BRIDGE_IP_SECRET) : undefined;
  if (settings.production && !visitor) return reply({ error: "Service temporarily unavailable" }, 503);
  const isAdmin = match[2] === "AdminBearer" || path === "/admin/auth/login";
  const name = (settings.production ? "__Secure-" : "") + (isAdmin ? "nm_admin" : "nm_device");
  const customerTrustName = (settings.production ? "__Secure-" : "") + "nm_customer_trust";
  const sellerTrustName = (settings.production ? "__Secure-" : "") + "nm_seller_trust";
  const headers = new Headers();
  const token = request.cookies.get(name)?.value;
  if (match[2] !== "public") {
    if (!token) return reply({ error: "Unauthorized" }, 401);
    headers.set("Authorization", "Bearer " + token);
  }
  const key = request.headers.get("idempotency-key");
  if (key && path === "/orders" && request.method === "POST") headers.set("Idempotency-Key", key);
  // Do not copy incoming cookies, authorization, IP assertions or arbitrary headers.
  let body: string | undefined;
  if (request.method !== "GET") {
    try {
      const length = request.headers.get("content-length");
      if (length && Number(length) > maxBodyBytes) return reply({ error: "Request too large" }, 413);
      body = await boundedText(request.body, maxBodyBytes) || undefined;
      if (body) {
        if (!/^application\/json(?:\s*;.*)?$/i.test(request.headers.get("content-type") || ""))
          return reply({ error: "Expected JSON" }, 415);
        const parsed = JSON.parse(body);
        if (path === "/auth/customer/login/pin") {
          const trust = request.cookies.get(customerTrustName)?.value;
          if (!trust || !/^[A-Za-z0-9_-]{43}$/.test(trust)) return reply({ error: "Use password login" }, 401);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).some(k=>k!=="pin"))
            return reply({error:"Invalid PIN request"},400);
          body = JSON.stringify({pin:parsed.pin,deviceToken:trust});
        }
        if (path === "/auth/customer/login" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          // Lets the backend recognise a trusted device on password sign-in. Only the HttpOnly cookie
          // is ever used; a token typed by the caller is discarded.
          delete parsed.deviceToken;
          const trust = request.cookies.get(customerTrustName)?.value;
          if (trust && /^[A-Za-z0-9_-]{43}$/.test(trust)) parsed.deviceToken = trust;
          body = JSON.stringify(parsed);
        }
        if ((path === "/auth/seller/login" || path === "/auth/seller/login/pin") && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          delete parsed.deviceToken;
          const trust = request.cookies.get(sellerTrustName)?.value;
          const usable = !!trust && /^[A-Za-z0-9_-]{43}$/.test(trust);
          if (path === "/auth/seller/login/pin" && !usable) return reply({ error: "Use password login" }, 401);
          if (usable) parsed.deviceToken = trust;
          body = JSON.stringify(parsed);
        }
        headers.set("Content-Type", "application/json");
      }
    } catch (error) {
      return error instanceof BodyTooLarge ? reply({ error: "Request too large" }, 413) :
        reply({ error: "Invalid JSON" }, 400);
    }
  }
  try {
    const target = path + request.nextUrl.search;
    if (visitor) for (const [name,value] of Object.entries(signVisitor(visitor,request.method,target))) headers.set(name,value);
    const upstream = await fetch(settings.api.origin + target, {
      method: request.method, headers, body,
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(25000),
    });
    if (upstream.status >= 500) return reply({ error: "Service temporarily unavailable" }, 502);
    const login = sessionPaths.has(path) && upstream.ok;
    const data = upstream.status === 204 || upstream.status === 205 ? null :
      JSON.parse(await boundedText(upstream.body, maxReplyBytes));
    let bearer: string | undefined;
    let customerTrust: string | null = null;
    let sellerTrust: string | null = null;
    let expires: Date | undefined;
    if (login) {
      if (!data || typeof data !== "object" || typeof data.token !== "string" ||
          !/^[A-Za-z0-9._~-]{16,512}$/.test(data.token) ||
          typeof data.expiresAt !== "string") return reply({ error: "Invalid session response" }, 502);
      bearer = data.token;
      expires = new Date(data.expiresAt);
      if (!Number.isFinite(expires.getTime()) || expires.getTime() <= Date.now())
        return reply({ error: "Invalid session response" }, 502);
      delete data.token;
      if (customerSessionPaths.has(path)) {
        if (data.deviceToken !== null && (typeof data.deviceToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.deviceToken)))
          return reply({error:"Invalid trusted device response"},502);
        customerTrust=data.deviceToken;
        delete data.deviceToken;
      }
      if (sellerSessionPaths.has(path)) {
        if (data.deviceToken !== null && (typeof data.deviceToken !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(data.deviceToken)))
          return reply({ error: "Invalid trusted device response" }, 502);
        sellerTrust = data.deviceToken;
        delete data.deviceToken;
      }
    }
    const result = reply(data, upstream.status);
    for (const header of ["Retry-After", "X-RateLimit-Limit", "X-RateLimit-Remaining"]) {
      const value = upstream.headers.get(header);
      if (value) result.headers.set(header, value);
    }
    const cookie = {
      httpOnly: true, sameSite: "strict" as const,
      secure: settings.production || settings.origin.protocol === "https:",
      path: "/api/nijomart",
    };
    if (bearer && expires) {
      result.cookies.set(name, bearer, { ...cookie, expires });
      if (customerSessionPaths.has(path) && customerTrust)
        result.cookies.set(customerTrustName,customerTrust,{...cookie,expires});
      else if (!isAdmin) result.cookies.set(customerTrustName,"",{...cookie,maxAge:0});
    }
    if (bearer && expires && sellerTrust)
      result.cookies.set(sellerTrustName, sellerTrust, { ...cookie, expires });
    if (path === "/auth/logout" && (upstream.ok || upstream.status === 401))
      result.cookies.set(sellerTrustName, "", { ...cookie, maxAge: 0 });
    if (path === "/auth/logout" && (upstream.ok || upstream.status === 401))
      result.cookies.set(customerTrustName,"",{...cookie,maxAge:0});
    if (logoutPaths.has(path) && (upstream.ok || upstream.status === 401))
      result.cookies.set(name, "", { ...cookie, maxAge: 0 });
    return result;
  } catch {
    // Never disclose an internal address, credential, redirect or exception.
    return reply({ error: "Service temporarily unavailable" }, 502);
  }
}
export { bridge as GET, bridge as POST, bridge as PATCH, bridge as PUT, bridge as DELETE };
