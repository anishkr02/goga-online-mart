import type { NextConfig } from "next";

const storage = process.env.NEXT_PUBLIC_SUPABASE_URL;
const storageHost = storage ? new URL(storage) : undefined;

// Static Next pages use inline hydration scripts. Keep eval limited to dev tooling.
const csp = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "script-src 'self' 'unsafe-inline' https://sdk.cashfree.com" +
    (process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""),
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  // Sellers supply external product photos directly to the browser.
  "img-src 'self' https: data: blob:",
  "connect-src 'self' https: wss:" +
    (process.env.NODE_ENV === "development" ? " ws:" : ""),
  "frame-src 'self' https://*.cashfree.com",
  "worker-src 'self' blob:",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(process.env.NIJOMART_STANDALONE === "true" ? { output: "standalone" as const } : {}),
  poweredByHeader: false,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com", port: "" },
      ...(storageHost?.protocol === "https:" && !storageHost.hostname.includes("*")
        ? [{
            protocol: "https" as const,
            hostname: storageHost.hostname,
            port: storageHost.port,
            pathname: "/storage/v1/object/public/**",
          }]
        : []),
    ],
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "microphone=(), usb=()" },
      ],
    }];
  },
  // Old customer pages now live at new addresses.
  async redirects() {
    return [
      { source: "/cart", destination: "/basket", permanent: false },
      { source: "/checkout", destination: "/basket", permanent: false },
      { source: "/categories/:path*", destination: "/browse", permanent: false },
      { source: "/profile", destination: "/account", permanent: false },
      { source: "/shops", destination: "/", permanent: false },
      { source: "/products", destination: "/browse", permanent: false },
      ...["/rewards", "/champions", "/return-bag", "/tiffin"].map((source) => ({
        source,
        destination: "/",
        permanent: false,
      })),
    ];
  },
};

export default nextConfig;
