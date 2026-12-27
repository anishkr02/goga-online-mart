import type { NextConfig } from "next";

const storage = process.env.NEXT_PUBLIC_SUPABASE_URL;
const storageHost = storage ? new URL(storage) : undefined;

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "images.unsplash.com", port: "" },
      ...(storageHost?.protocol === "https:" && !storageHost.hostname.includes("*")
        ? [{
            protocol: "https" as const,
            hostname: storageHost.hostname,
            port: storageHost.port,
            pathname: "/storage/v1/object/**",
          }]
        : []),
    ],
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: "base-uri 'self'; object-src 'none'; frame-ancestors 'none'" },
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
