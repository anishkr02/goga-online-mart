"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  ShoppingBag,
  Package,
  Layers,
  IndianRupee,
  Store,
  ArrowLeft,
  ArrowLeftRight,
  KeyRound,
} from "lucide-react";
import { useMarketplace } from "@/lib/store";

interface ActiveShopSummary {
  id: string;
  shop_code: string;
  shop_name: string;
}

export default function SellerLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { orders } = useMarketplace();
  const [activeShop, setActiveShop] = useState<ActiveShopSummary | null>(null);
  const [shopCount, setShopCount] = useState(0);

  useEffect(() => {
    fetch("/api/seller/auth")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        if (!data.authenticated && pathname !== "/seller/login" && pathname !== "/seller/onboarding") {
          router.replace(data.websiteAuthenticated ? "/seller/login" : "/login?next=/seller/login");
          return;
        }
        if (data?.shops) {
          setShopCount(data.shops.length);
          const matched =
            data.shops.find((s: ActiveShopSummary) => s.id === data.activeShopId) ||
            data.shops[0] ||
            null;
          setActiveShop(matched);
        }
      })
      .catch(() => {});
  }, [pathname, router]);

  const handleSellerLogout = async () => {
    await fetch("/api/seller/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "logout" }),
    });
    setActiveShop(null);
    router.push("/seller/login");
    router.refresh();
  };

  // Pending seller orders
  const pendingOrders = orders.filter((o) => ["placed", "waiting_shop_approval"].includes(o.status));

  const navLinks = [
    { href: "/seller/dashboard", label: "Overview", icon: <LayoutDashboard className="w-4 h-4" /> },
    {
      href: "/seller/orders",
      label: "Live Orders",
      icon: <ShoppingBag className="w-4 h-4" />,
      badge: pendingOrders.length > 0 ? pendingOrders.length : null,
    },
    { href: "/seller/products", label: "Products", icon: <Package className="w-4 h-4" /> },
    { href: "/seller/inventory", label: "Inventory & Stock", icon: <Layers className="w-4 h-4" /> },
    { href: "/seller/finance", label: "Finance & Settlements", icon: <IndianRupee className="w-4 h-4" /> },
    { href: "/seller/shop", label: "Shop Profile", icon: <Store className="w-4 h-4" /> },
  ];

  return (
    <div className="min-h-screen bg-sage-50/50 flex flex-col md:flex-row">
      {/* Sidebar */}
      <aside className="w-full md:w-64 bg-forest-950 text-ivory-100 p-5 flex flex-col justify-between shrink-0 border-r border-forest-800">
        <div className="space-y-6">
          <div className="space-y-2">
            <span className="text-[10px] text-muga-400 uppercase font-bold tracking-wider block">
              NijoMart Seller
            </span>
            <h2 className="font-serif font-bold text-lg text-white leading-tight">
              {activeShop?.shop_name || "Select Authorised Shop"}
            </h2>
            {activeShop?.shop_code && (
              <span className="inline-block px-2 py-0.5 rounded bg-forest-800 text-[#F5D061] font-mono text-[10px] font-bold border border-muga-400/30">
                {activeShop.shop_code}
              </span>
            )}
            <div className="flex flex-wrap gap-2 pt-1">
              {shopCount > 1 && (
                <Link
                  href="/seller/select-shop"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-muga-300 hover:text-white"
                >
                  <ArrowLeftRight className="w-3 h-3" />
                  <span>Switch Shop ({shopCount})</span>
                </Link>
              )}
              {activeShop ? (
                <button
                  type="button"
                  onClick={handleSellerLogout}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-forest-300 hover:text-white"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Sign Out Shop</span>
                </button>
              ) : (
                <Link
                  href="/seller/login"
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-forest-300 hover:text-white"
                >
                  <KeyRound className="w-3 h-3" />
                  <span>Seller Sign In</span>
                </Link>
              )}
            </div>
          </div>

          <nav className="space-y-1 text-xs">
            {navLinks.map((link) => {
              const isActive = pathname === link.href;
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={`flex items-center justify-between px-3 py-2.5 rounded-xl font-medium transition-colors ${
                    isActive
                      ? "bg-muga-400 text-forest-950 font-bold shadow-sm"
                      : "text-forest-200 hover:text-white hover:bg-forest-900"
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    {link.icon}
                    <span>{link.label}</span>
                  </div>
                  {link.badge && (
                    <span className="px-1.5 py-0.5 rounded-full bg-gamusa-red text-white text-[10px] font-bold animate-pulse">
                      {link.badge}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="pt-6 border-t border-forest-800/60 text-xs space-y-3">
          <div className="p-3 rounded-xl bg-forest-900/60 border border-forest-800 text-[11px] text-forest-300">
            <span className="font-bold text-white block">SLA Requirement:</span>
            Accept orders within 5 minutes to prevent auto-cancellation and customer refund.
          </div>
          <Link
            href="/"
            className="flex items-center gap-1.5 text-forest-300 hover:text-white text-xs font-semibold"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Customer Mart</span>
          </Link>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 p-4 sm:p-8 max-w-6xl overflow-y-auto">
        {children}
      </main>
    </div>
  );
}
