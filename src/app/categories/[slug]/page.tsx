"use client";

import React, { use, useState } from "react";
import Link from "next/link";
import { MOCK_CATEGORIES, MOCK_PRODUCTS, MOCK_SHOPS } from "@/lib/mock-data";
import {
  APPROVED_BUSINESS_CATEGORIES,
  CUSTOMER_CATEGORY_SLUGS,
} from "@/lib/constants/categories";
import { useMarketplace } from "@/lib/store";
import ProductCard from "@/components/marketplace/ProductCard";
import { ArrowLeft, Store } from "lucide-react";

export default function CategoryDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const resolvedParams = use(params);
  const slug = resolvedParams.slug;
  const { activeShopId, activeShopName } = useMarketplace();
  const [selectedSub, setSelectedSub] = useState<string>("all");

  const isAllowedCategory = CUSTOMER_CATEGORY_SLUGS.includes(
    slug as (typeof CUSTOMER_CATEGORY_SLUGS)[number]
  );
  const category = isAllowedCategory
    ? MOCK_CATEGORIES.find((c) => c.slug === slug)
    : undefined;
  const categoryMeta = APPROVED_BUSINESS_CATEGORIES.find((c) => c.slug === slug);
  const allCategoryProducts = MOCK_PRODUCTS.filter((p) => p.category_slug === slug);

  const products =
    selectedSub === "all"
      ? allCategoryProducts
      : allCategoryProducts.filter((p) =>
          `${p.name} ${p.description}`.toLowerCase().includes(selectedSub.split("-")[0])
        );

  // Shops carrying matching available products (without duplicating shop records)
  const matchingShopIds = new Set(allCategoryProducts.map((p) => p.shop_id));
  const matchingShops = MOCK_SHOPS.filter((s) => matchingShopIds.has(s.id));

  // Prioritize active cart shop products separately from alternative shops
  const activeShopProducts = activeShopId
    ? products.filter((p) => p.shop_id === activeShopId)
    : products;
  const alternativeShopProducts = activeShopId
    ? products.filter((p) => p.shop_id !== activeShopId)
    : [];

  if (!category) {
    return (
      <div className="max-w-4xl mx-auto px-4 py-20 text-center space-y-4">
        <h2 className="font-serif font-bold text-2xl text-forest-900">Category Not Found</h2>
        <p className="text-xs text-forest-700">The requested category does not exist in AVISHAN MART.</p>
        <Link href="/categories" className="inline-block px-4 py-2 rounded-lg bg-forest-800 text-white text-xs font-semibold">
          Return to Categories
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-10 space-y-6">
      {/* Breadcrumb & Navigation */}
      <div className="flex items-center gap-2 text-xs text-forest-700">
        <Link href="/" className="hover:text-forest-900">Home</Link>
        <span>/</span>
        <Link href="/categories" className="hover:text-forest-900">Categories</Link>
        <span>/</span>
        <span className="font-semibold text-forest-900">{category.name}</span>
      </div>

      {/* Header Banner */}
      <div className="bg-forest-900 text-ivory-100 rounded-2xl p-6 sm:p-8 relative overflow-hidden shadow-brand">
        <div className="max-w-2xl relative z-10 space-y-2">
          <Link
            href="/categories"
            className="inline-flex items-center gap-1.5 text-xs text-muga-300 hover:text-white mb-2 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>All Categories</span>
          </Link>
          <h1 className="font-serif font-bold text-2xl sm:text-4xl text-white">
            {category.name}
          </h1>
          <p className="text-xs sm:text-sm text-forest-200 leading-relaxed font-light">
            {category.description}
          </p>
        </div>
      </div>

      {/* Subcategories Filter Pills */}
      {categoryMeta && categoryMeta.subcategories.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
          <button
            onClick={() => setSelectedSub("all")}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold shrink-0 border transition-colors ${
              selectedSub === "all"
                ? "bg-[#C71F2D] text-white border-[#C71F2D]"
                : "bg-white text-forest-800 border-forest-800/15 hover:border-[#C71F2D]/40"
            }`}
          >
            All Subcategories
          </button>
          {categoryMeta.subcategories.map((sub) => (
            <button
              key={sub.slug}
              onClick={() => setSelectedSub(sub.slug)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold shrink-0 border transition-colors ${
                selectedSub === sub.slug
                  ? "bg-[#C71F2D] text-white border-[#C71F2D]"
                  : "bg-white text-forest-800 border-forest-800/15 hover:border-[#C71F2D]/40"
              }`}
            >
              {sub.name}
            </button>
          ))}
        </div>
      )}

      {/* Matching Shops Strip */}
      {matchingShops.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="font-bold text-forest-800 flex items-center gap-1">
            <Store className="w-3.5 h-3.5 text-[#C71F2D]" />
            <span>Shops with matching items:</span>
          </span>
          {matchingShops.map((s) => (
            <Link
              key={s.id}
              href={`/shops/${s.slug}`}
              className={`px-3 py-1 rounded-full border font-semibold transition-colors ${
                s.id === activeShopId
                  ? "bg-[#C71F2D]/10 border-[#C71F2D] text-[#C71F2D]"
                  : "bg-white border-forest-800/15 text-forest-800 hover:border-[#C71F2D]/40"
              }`}
            >
              {s.shop_name} {s.id === activeShopId ? "(Active Cart)" : ""}
            </Link>
          ))}
        </div>
      )}

      {/* Active-Shop Prioritized Products */}
      {activeShopId ? (
        <div className="space-y-8">
          <div className="space-y-3">
            <div className="text-xs font-bold text-forest-900">
              Available from your active shop ({activeShopName}):{" "}
              <span className="text-[#C71F2D]">{activeShopProducts.length} items</span>
            </div>
            {activeShopProducts.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {activeShopProducts.map((product) => (
                  <ProductCard key={product.id} product={product} />
                ))}
              </div>
            ) : (
              <div className="bg-white rounded-xl border border-forest-800/10 p-6 text-xs text-forest-700">
                Not available from <strong>{activeShopName}</strong> in this category. See alternative shops below (adding from another shop starts a separate cart).
              </div>
            )}
          </div>

          {alternativeShopProducts.length > 0 && (
            <div className="space-y-3 pt-4 border-t border-forest-800/10">
              <div className="text-xs font-bold text-forest-800">
                Available from other AVISHAN MART shops ({alternativeShopProducts.length} items)
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
                {alternativeShopProducts.map((product) => (
                  <ProductCard key={product.id} product={product} />
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="text-xs font-semibold text-forest-800">
            Showing {products.length} products from verified Gogamukh shops
          </div>

          {products.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {products.map((product) => (
                <ProductCard key={product.id} product={product} />
              ))}
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-forest-800/10 p-12 text-center space-y-3">
              <h3 className="font-serif font-bold text-lg text-forest-900">Catalogue Updating</h3>
              <p className="text-xs text-forest-700 max-w-md mx-auto">
                Our Gogamukh team is actively cataloguing and photographing items for {category.name}. Check back shortly!
              </p>
              <Link href="/" className="inline-block px-4 py-2 rounded-lg bg-forest-800 text-white text-xs font-semibold">
                Browse Other Categories
              </Link>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
