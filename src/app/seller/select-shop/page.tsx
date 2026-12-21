"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowRight, CheckCircle2, MapPin, Store } from "lucide-react";

interface AuthorizedShop {
  id: string;
  shop_code: string;
  shop_name: string;
  category_name: string;
  shop_type_name: string;
  area: string;
  status: string;
}

export default function SellerSelectShopPage() {
  const router = useRouter();
  const [shops, setShops] = useState<AuthorizedShop[]>([]);
  const [activeShopId, setActiveShopId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch("/api/seller/auth");
        const data = await res.json();
        setShops(data.shops || []);
        setActiveShopId(data.activeShopId || null);
      } catch {
        setErrorMsg("Failed to load authorised shops.");
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const handleSelectShop = async (shopId: string) => {
    setErrorMsg(null);
    const res = await fetch("/api/seller/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "select_shop", shop_id: shopId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setErrorMsg(data.error || "Unable to open selected shop.");
      return;
    }
    router.push("/seller/dashboard");
    router.refresh();
  };

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="border-b border-forest-800/10 pb-4 flex items-center justify-between gap-4">
        <div>
          <h1 className="font-serif font-black text-2xl sm:text-3xl text-forest-950">
            Select Authorised Shop
          </h1>
          <p className="text-xs text-forest-700 mt-1">
            You manage multiple shops on NijoMart. Choose a shop workspace to manage its catalogue, stock, and orders.
          </p>
        </div>
        <Link
          href="/seller/login"
          className="text-xs font-bold text-[#C71F2D] hover:underline shrink-0"
        >
          Switch Account
        </Link>
      </div>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {errorMsg}
        </div>
      )}

      {loading ? (
        <div className="p-10 text-center text-xs text-forest-700 bg-white rounded-2xl border border-forest-800/10">
          Loading your authorised shops...
        </div>
      ) : shops.length === 0 ? (
        <div className="p-10 text-center space-y-3 bg-white rounded-2xl border border-forest-800/10">
          <Store className="w-8 h-8 text-forest-400 mx-auto" />
          <p className="text-xs text-forest-700">No authorised shops found for this seller session.</p>
          <Link
            href="/seller/login"
            className="inline-block px-4 py-2 rounded-xl bg-[#C71F2D] text-white text-xs font-bold"
          >
            Sign In with Registered Seller Phone
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {shops.map((shop) => {
            const isSelected = shop.id === activeShopId;
            return (
              <button
                key={shop.id}
                onClick={() => handleSelectShop(shop.id)}
                className={`text-left bg-white rounded-2xl border-2 p-5 transition-all hover:shadow-md flex flex-col justify-between gap-4 ${
                  isSelected
                    ? "border-[#C71F2D] ring-2 ring-[#C71F2D]/20"
                    : "border-forest-800/15 hover:border-[#C71F2D]/50"
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="px-2 py-0.5 rounded bg-forest-950 text-[#F5D061] font-mono text-[10px] font-bold">
                      {shop.shop_code}
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold uppercase">
                      {shop.status}
                    </span>
                  </div>
                  <h3 className="font-serif font-black text-lg text-forest-950">
                    {shop.shop_name}
                  </h3>
                  <div className="text-xs text-forest-700">
                    {shop.shop_type_name} • {shop.category_name}
                  </div>
                  <div className="flex items-center gap-1 text-[11px] text-forest-600">
                    <MapPin className="w-3.5 h-3.5 text-[#C71F2D]" />
                    <span>{shop.area}</span>
                  </div>
                </div>

                <div className="pt-3 border-t border-forest-800/10 flex items-center justify-between text-xs font-black text-[#C71F2D]">
                  <span className="flex items-center gap-1">
                    {isSelected && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                    <span>{isSelected ? "Active Workspace" : "Open Shop Dashboard"}</span>
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
