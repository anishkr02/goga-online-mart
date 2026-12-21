"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import {
  CUSTOMER_CATEGORY_SLUGS,
  CUSTOMER_STOREFRONT_CATEGORIES,
} from "@/lib/constants/categories";
import { MOCK_PRODUCTS, MOCK_SHOPS } from "@/lib/mock-data";
import ProductCard from "@/components/marketplace/ProductCard";
import { useMarketplace } from "@/lib/store";
import {
  ArrowRight,
  CheckCircle2,
  MapPin,
  Search,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Star,
  Store,
  Truck,
  X,
} from "lucide-react";
import {
  BihuDholPepaIcon,
  MasterJaapiGamusaCrest,
  MisingTribalBorder,
} from "@/components/brand/AssameseMotifs";
import { Product } from "@/types";

interface DiscoveryShop {
  id: string;
  shop_code?: string;
  shop_name: string;
  slug: string;
  category_slug?: string;
  category_name?: string;
  area: string;
  status: string;
  rating?: number;
  logo_url?: string;
  cover_url?: string;
}

const SHORT_CATEGORY_LABELS: Record<string, string> = {
  "fashion-footwear-accessories": "Fashion & Footwear",
  "beauty-personal-care": "Beauty & Care",
  "mobile-electronics-appliances": "Mobile & Electronics",
  "books-stationery-office": "Books & Stationery",
  "gifts-toys-flowers-handicrafts": "Gifts & Handicrafts",
};

export default function HomePage() {
  const {
    completedDeliveriesCount,
    freeDeliveriesAvailable,
    gogoPoints,
    cart,
    activeShopName,
  } = useMarketplace();

  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [liveShops, setLiveShops] = useState<DiscoveryShop[]>([]);
  const [liveProducts, setLiveProducts] = useState<Product[]>([]);
  const [isLoadingCatalog, setIsLoadingCatalog] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    fetch("/api/catalog/discovery")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const allowedSet = new Set<string>(CUSTOMER_CATEGORY_SLUGS);
        if (Array.isArray(data.shops)) {
          setLiveShops(
            data.shops.filter(
              (s: DiscoveryShop) => !s.category_slug || allowedSet.has(s.category_slug)
            )
          );
        }
        if (Array.isArray(data.products)) {
          setLiveProducts(
            data.products.filter(
              (p: Product) => !p.category_slug || allowedSet.has(p.category_slug)
            )
          );
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setIsLoadingCatalog(false);
      });

    return () => {
      active = false;
    };
  }, []);

  // Use live Supabase catalog when available, otherwise cleanly fall back to 5-category showcase items
  const allShops: DiscoveryShop[] = useMemo(() => {
    if (liveShops.length > 0) return liveShops;
    const allowedSet = new Set<string>(CUSTOMER_CATEGORY_SLUGS);
    return MOCK_SHOPS.filter((s) => {
      const catMatch = CUSTOMER_STOREFRONT_CATEGORIES.some((c) =>
        s.category_names?.some((cn) =>
          cn.toLowerCase().includes(c.name.split(" ")[0].toLowerCase())
        )
      );
      return catMatch || allowedSet.has(s.slug);
    });
  }, [liveShops]);

  const allProducts: Product[] = useMemo(() => {
    if (liveProducts.length > 0) return liveProducts;
    const allowedSet = new Set<string>(CUSTOMER_CATEGORY_SLUGS);
    return MOCK_PRODUCTS.filter(
      (p) => p.category_slug && allowedSet.has(p.category_slug)
    );
  }, [liveProducts]);

  const filteredShops = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allShops.filter((s) => {
      const matchesCat =
        selectedCategory === "all" || s.category_slug === selectedCategory;
      const matchesQuery =
        !q ||
        s.shop_name.toLowerCase().includes(q) ||
        (s.area || "").toLowerCase().includes(q) ||
        (s.category_name || "").toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }, [allShops, selectedCategory, searchQuery]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allProducts.filter((p) => {
      const matchesCat =
        selectedCategory === "all" || p.category_slug === selectedCategory;
      const matchesQuery =
        !q ||
        p.name.toLowerCase().includes(q) ||
        (p.description || "").toLowerCase().includes(q) ||
        (p.shop_name || "").toLowerCase().includes(q);
      return matchesCat && matchesQuery;
    });
  }, [allProducts, selectedCategory, searchQuery]);

  const cartItemCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const progressPct = Math.min(100, Math.round((completedDeliveriesCount / 7) * 100));

  return (
    <div className="space-y-10 sm:space-y-14 pb-16 bg-[#FFFDF8] max-w-full overflow-hidden">
      {/* =====================================================================
          1. HERO & INSTANT CUSTOMER SEARCH
      ===================================================================== */}
      <section className="relative bg-gradient-to-br from-[#FFFDF8] via-[#FAF4EA] to-[#F7ECDA] text-charcoal-900 pt-6 sm:pt-12 pb-10 sm:pb-14 border-b-4 border-[#C71F2D]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            {/* Left: Brand Statement + Search */}
            <div className="lg:col-span-7 space-y-5 text-center lg:text-left">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-[#C71F2D]/25 shadow-sm">
                <BihuDholPepaIcon className="w-4 h-4 shrink-0" />
                <span className="text-[11px] font-serif font-black text-[#C71F2D] uppercase tracking-wider">
                  AVISHAN MART • Gogamukh
                </span>
                <span className="text-[10px] font-bold text-forest-900 bg-[#FAF4EA] px-2 py-0.5 rounded-full border border-[#D4A338]/40">
                  5 Curated Categories
                </span>
              </div>

              <h1 className="font-serif font-black text-3xl sm:text-5xl lg:text-6xl text-forest-950 tracking-tight leading-[1.08]">
                Our Gogamukh.{" "}
                <span className="block sm:inline">Our Shops.</span>{" "}
                <span className="block text-[#C71F2D] underline decoration-[#D4A338] decoration-wavy decoration-2">
                  Our Doorsteps.
                </span>
              </h1>

              <p className="text-xs sm:text-base text-forest-800 max-w-xl mx-auto lg:mx-0 leading-relaxed font-medium">
                Shop trusted local stores in Gogamukh across Fashion &amp; Handloom, Beauty &amp; Personal Care, Mobile &amp; Electronics, Books &amp; Stationery, and Gifts &amp; Handicrafts — delivered fast via Tum-Tum.
              </p>

              {/* Live Customer Search Bar */}
              <div className="max-w-xl mx-auto lg:mx-0">
                <div className="relative flex items-center bg-white rounded-2xl border-2 border-[#C71F2D]/25 focus-within:border-[#C71F2D] shadow-md overflow-hidden">
                  <Search className="w-4 h-4 text-[#C71F2D] ml-4 shrink-0" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search fashion, skincare, gadgets, books, gifts or shops..."
                    className="w-full px-3 py-3.5 text-xs sm:text-sm text-charcoal-900 placeholder:text-forest-700/60 focus:outline-none bg-transparent"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="p-2 mr-1 text-forest-600 hover:text-[#C71F2D]"
                      aria-label="Clear search"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                  <a
                    href="#customer-discovery"
                    className="px-4 py-2.5 mr-1.5 rounded-xl bg-[#C71F2D] hover:bg-[#A81925] text-white text-xs font-black shrink-0 transition-colors"
                  >
                    Find
                  </a>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-1">
                <Link
                  href="/categories"
                  className="px-5 py-3 rounded-2xl bg-[#0D2418] hover:bg-forest-900 text-white font-black text-xs sm:text-sm shadow-lg transition-all flex items-center gap-2 active:scale-95"
                >
                  <span>Explore All 5 Categories</span>
                  <ArrowRight className="w-4 h-4 text-[#F5D061]" />
                </Link>
                <Link
                  href="/shops"
                  className="px-5 py-3 rounded-2xl bg-white hover:bg-[#FAF4EA] text-forest-950 border-2 border-[#C71F2D]/25 font-bold text-xs sm:text-sm shadow-sm transition-all flex items-center gap-2 hover:border-[#C71F2D] active:scale-95"
                >
                  <Store className="w-4 h-4 text-[#C71F2D]" />
                  <span>Browse Local Shops</span>
                </Link>
              </div>
            </div>

            {/* Right: Customer Quick Dashboard Card */}
            <div className="lg:col-span-5">
              <div className="bg-[#0D2418] text-white rounded-3xl p-5 sm:p-6 border-2 border-[#D4A338]/40 shadow-xl space-y-5 relative overflow-hidden">
                <MisingTribalBorder className="h-2 w-full opacity-80 -mt-1 rounded-full" />

                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-11 h-11 rounded-2xl bg-white/10 p-1.5 border border-[#D4A338]/40 shrink-0">
                      <MasterJaapiGamusaCrest className="w-full h-full" />
                    </div>
                    <div>
                      <span className="text-[10px] uppercase tracking-wider font-bold text-[#F5D061]">
                        Your Shopping Pulse
                      </span>
                      <h2 className="font-serif font-bold text-lg leading-tight">
                        Gogamukh Express Hub
                      </h2>
                    </div>
                  </div>
                  <Link
                    href="/rewards"
                    className="px-3 py-1.5 rounded-xl bg-[#F5D061] text-[#0D2418] font-black text-xs flex items-center gap-1 shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{gogoPoints} pts</span>
                  </Link>
                </div>

                {/* 7-Delivery Free Loop */}
                <div className="p-3.5 rounded-2xl bg-white/5 border border-white/10 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#FAF5EB]">
                      7-Delivery Free Reward
                    </span>
                    <span className="font-black text-[#F5D061]">
                      {completedDeliveriesCount}/7 Orders
                    </span>
                  </div>
                  <div className="w-full h-2.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-[#C71F2D] to-[#F5D061] rounded-full transition-all"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <p className="text-[11px] text-[#FAF5EB]/75">
                    {freeDeliveriesAvailable > 0
                      ? `You have ${freeDeliveriesAvailable} free delivery reward ready!`
                      : `${Math.max(0, 7 - completedDeliveriesCount)} more deliveries to unlock a free Tum-Tum delivery.`}
                  </p>
                </div>

                {/* Quick Cart & Trust Row */}
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <Link
                    href="/cart"
                    className="p-3 rounded-2xl bg-white/5 hover:bg-white/10 border border-white/10 transition-colors flex flex-col justify-between"
                  >
                    <span className="text-[#FAF5EB]/70 flex items-center gap-1.5 font-semibold">
                      <ShoppingBag className="w-3.5 h-3.5 text-[#F5D061]" />
                      <span>Active Cart</span>
                    </span>
                    <span className="font-black text-sm mt-1 truncate">
                      {cartItemCount > 0
                        ? `${cartItemCount} item(s) • ${activeShopName || "Shop"}`
                        : "Empty — Start Shopping"}
                    </span>
                  </Link>

                  <div className="p-3 rounded-2xl bg-white/5 border border-white/10 flex flex-col justify-between">
                    <span className="text-[#FAF5EB]/70 flex items-center gap-1.5 font-semibold">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                      <span>100% UPI Safe</span>
                    </span>
                    <span className="font-black text-sm mt-1 text-emerald-300">
                      Under 30 Min Delivery
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* =====================================================================
          2. THE 5 BUSINESS CATEGORIES (CLEAN VISUAL CARDS)
      ===================================================================== */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
          <div>
            <span className="text-[11px] font-black uppercase tracking-wider text-[#C71F2D]">
              Shop By Department
            </span>
            <h2 className="font-serif font-black text-2xl sm:text-3xl text-forest-950">
              Explore Our 5 Categories
            </h2>
          </div>
          <Link
            href="/categories"
            className="text-xs font-bold text-[#C71F2D] hover:underline flex items-center gap-1"
          >
            <span>View Full Directory</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
          {CUSTOMER_STOREFRONT_CATEGORIES.map((cat) => {
            const isSelected = selectedCategory === cat.slug;
            return (
              <div
                key={cat.id}
                className={`group rounded-2xl overflow-hidden border-2 transition-all bg-white shadow-sm hover:shadow-md flex flex-col ${
                  isSelected
                    ? "border-[#C71F2D] ring-2 ring-[#C71F2D]/20"
                    : "border-forest-800/10 hover:border-[#C71F2D]/40"
                }`}
              >
                <Link
                  href={`/categories/${cat.slug}`}
                  className="relative h-32 sm:h-36 w-full bg-[#FAF4EA] overflow-hidden block"
                >
                  <Image
                    src={cat.imageUrl}
                    alt={cat.name}
                    fill
                    sizes="(max-width: 768px) 50vw, 20vw"
                    className="object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-[#0D2418]/85 via-[#0D2418]/20 to-transparent flex items-end p-3">
                    <span className="text-white font-serif font-bold text-xs sm:text-sm leading-snug">
                      {SHORT_CATEGORY_LABELS[cat.slug] || cat.name}
                    </span>
                  </div>
                </Link>
                <div className="p-2.5 flex items-center justify-between gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedCategory(isSelected ? "all" : cat.slug)
                    }
                    className={`font-bold transition-colors ${
                      isSelected
                        ? "text-[#C71F2D]"
                        : "text-forest-800 hover:text-[#C71F2D]"
                    }`}
                  >
                    {isSelected ? "✓ Filtering" : "Filter Below"}
                  </button>
                  <Link
                    href={`/categories/${cat.slug}`}
                    className="text-forest-600 hover:text-forest-950 font-semibold"
                  >
                    Open →
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* =====================================================================
          3. INTERACTIVE CUSTOMER DISCOVERY DASHBOARD (FILTER + SHOPS + PRODUCTS)
      ===================================================================== */}
      <section
        id="customer-discovery"
        className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6"
      >
        {/* Filter Bar */}
        <div className="bg-white rounded-2xl border border-forest-800/10 p-3 sm:p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedCategory("all")}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                selectedCategory === "all"
                  ? "bg-[#0D2418] text-white shadow-sm"
                  : "bg-[#FAF4EA] text-forest-900 hover:bg-forest-100"
              }`}
            >
              All 5 Categories
            </button>
            {CUSTOMER_STOREFRONT_CATEGORIES.map((cat) => (
              <button
                key={cat.slug}
                type="button"
                onClick={() => setSelectedCategory(cat.slug)}
                className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                  selectedCategory === cat.slug
                    ? "bg-[#C71F2D] text-white shadow-sm"
                    : "bg-[#FAF4EA] text-forest-900 hover:bg-forest-100"
                }`}
              >
                {SHORT_CATEGORY_LABELS[cat.slug] || cat.name}
              </button>
            ))}
          </div>

          <span className="text-[11px] font-bold text-forest-700">
            {filteredProducts.length} product(s) • {filteredShops.length} shop(s)
          </span>
        </div>

        {/* Local Shops Row */}
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-serif font-black text-xl sm:text-2xl text-forest-950 flex items-center gap-2">
              <Store className="w-5 h-5 text-[#C71F2D]" />
              <span>Trusted Gogamukh Shops</span>
            </h3>
            <Link
              href="/shops"
              className="text-xs font-bold text-[#C71F2D] hover:underline"
            >
              All Shops →
            </Link>
          </div>

          {filteredShops.length === 0 ? (
            <div className="p-6 rounded-2xl bg-white border border-forest-800/10 text-center text-xs text-forest-700">
              No shops matched this filter yet. Try selecting &ldquo;All 5 Categories&rdquo;.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredShops.slice(0, 6).map((shop) => (
                <Link
                  key={shop.id}
                  href={`/shops/${shop.slug}`}
                  className="group bg-white rounded-2xl border border-forest-800/10 hover:border-[#C71F2D]/40 p-4 shadow-sm hover:shadow-md transition-all flex items-center gap-4"
                >
                  <div className="relative w-16 h-16 rounded-2xl bg-[#FAF4EA] overflow-hidden shrink-0 border border-forest-800/10">
                    <Image
                      src={
                        shop.logo_url ||
                        shop.cover_url ||
                        "https://images.unsplash.com/photo-1607082348824-0a96f2a4b9da?auto=format&fit=crop&w=300&q=80"
                      }
                      alt={shop.shop_name}
                      fill
                      sizes="64px"
                      className="object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="font-serif font-bold text-sm text-forest-950 truncate group-hover:text-[#C71F2D] transition-colors">
                        {shop.shop_name}
                      </h4>
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-black text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded shrink-0">
                        <Star className="w-2.5 h-2.5 fill-emerald-600" />
                        {shop.rating || "4.8"}
                      </span>
                    </div>
                    <p className="text-[11px] text-forest-700 flex items-center gap-1 truncate">
                      <MapPin className="w-3 h-3 text-[#C71F2D] shrink-0" />
                      <span>{shop.area}</span>
                    </p>
                    <div className="flex items-center justify-between pt-1 text-[10px] font-bold">
                      <span className="text-emerald-700 flex items-center gap-1">
                        <CheckCircle2 className="w-3 h-3" />
                        {shop.status === "open" ? "Open Now" : shop.status}
                      </span>
                      <span className="text-[#C71F2D]">Visit Shop →</span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>

        {/* Products Grid */}
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="font-serif font-black text-xl sm:text-2xl text-forest-950">
              Ready to Order in Gogamukh
            </h3>
            {isLoadingCatalog && (
              <span className="text-[11px] font-semibold text-forest-600">
                Syncing live catalog...
              </span>
            )}
          </div>

          {filteredProducts.length === 0 ? (
            <div className="p-8 rounded-2xl bg-white border border-forest-800/10 text-center space-y-2">
              <p className="text-sm font-bold text-forest-900">
                No products matched your search.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory("all");
                  setSearchQuery("");
                }}
                className="px-4 py-2 rounded-xl bg-[#C71F2D] text-white text-xs font-bold"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3 sm:gap-5">
              {filteredProducts.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* =====================================================================
          4. LOCAL PROMISE BANNER
      ===================================================================== */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="bg-[#0D2418] text-white rounded-3xl p-6 sm:p-8 border border-[#D4A338]/30 grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-white/10 text-[#F5D061] shrink-0">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <h4 className="font-serif font-bold text-sm">Verified Local Shops</h4>
              <p className="text-xs text-[#FAF5EB]/75 mt-1">
                Every merchant is physically verified in Gogamukh with transparent prices.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-white/10 text-[#F5D061] shrink-0">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h4 className="font-serif font-bold text-sm">Fast Tum-Tum Delivery</h4>
              <p className="text-xs text-[#FAF5EB]/75 mt-1">
                Direct from shop counter to your doorstep across Gogamukh &amp; nearby areas.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-white/10 text-[#F5D061] shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h4 className="font-serif font-bold text-sm">100% UPI Protected</h4>
              <p className="text-xs text-[#FAF5EB]/75 mt-1">
                Pay securely via GPay, PhonePe, Paytm, or BHIM with instant order tracking.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
