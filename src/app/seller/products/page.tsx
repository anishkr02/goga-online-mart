"use client";

import React, { useEffect, useState } from "react";
import Image from "next/image";
import { useForm, useFieldArray, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  APPROVED_BUSINESS_CATEGORIES,
  ApprovedCategorySlug,
} from "@/lib/constants/categories";
import {
  sellerProductFormSchema,
  SellerProductFormInput,
} from "@/lib/validators/product";
import { formatPrice } from "@/lib/utils";
import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Package,
  Plus,
  Trash2,
  X,
} from "lucide-react";

interface ProductRow {
  id: string;
  name: string;
  category_slug: ApprovedCategorySlug;
  category_name: string;
  subcategory_name: string;
  brand: string;
  unit: string;
  package_size: string;
  mrp: number;
  selling_price: number;
  stock_quantity: number;
  image_url: string;
  is_active: boolean;
  variants: Array<{ variant_name: string; stock_quantity: number }>;
}

interface ActiveShop {
  id: string;
  shop_code: string;
  shop_name: string;
}

export default function SellerProductsPage() {
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [shop, setShop] = useState<ActiveShop | null>(null);
  const [mode, setMode] = useState<"mock" | "supabase">("mock");
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const form = useForm<SellerProductFormInput>({
    resolver: zodResolver(sellerProductFormSchema),
    defaultValues: {
      name: "",
      category_slug: "grocery-daily-essentials",
      subcategory_slug: APPROVED_BUSINESS_CATEGORIES[0].subcategories[0].slug,
      description: "",
      brand: "",
      unit: "1 Pack",
      package_size: "",
      is_prepacked: true,
      mrp: 100,
      selling_price: 95,
      stock_quantity: 20,
      low_stock_threshold: 5,
      image_url: "",
      is_active: true,
      attributes: {
        package_size: "",
        is_prepacked: true,
        portion_size: "",
        preparation_notes: "",
        size: "",
        colour: "",
        material: "",
        model: "",
        specifications: "",
        warranty_info: "",
        author: "",
        publisher: "",
        edition: "",
        language: "",
      },
      variants: [],
    },
  });

  const { fields: variantFields, append: appendVariant, remove: removeVariant } = useFieldArray({
    control: form.control,
    name: "variants",
  });

  const selectedCategorySlug = useWatch({ control: form.control, name: "category_slug" });
  const selectedCategory =
    APPROVED_BUSINESS_CATEGORIES.find((c) => c.slug === selectedCategorySlug) ??
    APPROVED_BUSINESS_CATEGORIES[0];

  useEffect(() => {
    const firstSub = selectedCategory.subcategories[0]?.slug || "";
    form.setValue("subcategory_slug", firstSub);
  }, [selectedCategorySlug, selectedCategory, form]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function loadProducts() {
      try {
        const res = await fetch("/api/seller/products", { signal });
        const data = await res.json();
        if (res.ok) {
          setProducts(data.products || []);
          setShop(data.shop || null);
          setMode(data.mode || "mock");
        }
      } catch {
        if (signal.aborted) return;
        setBanner({ type: "error", text: "Failed to load shop products." });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void loadProducts();
    return () => controller.abort();
  }, []);

  const onCreateProduct = async (values: SellerProductFormInput) => {
    setBanner(null);
    const res = await fetch("/api/seller/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ type: "error", text: data.error || "Unable to add product." });
      return;
    }
    setProducts((prev) => [data.product, ...prev]);
    form.reset();
    setShowForm(false);
    setBanner({
      type: "success",
      text: `Added "${data.product.name}" to ${data.product.category_name}.`,
    });
  };

  const toggleProductActive = async (product: ProductRow) => {
    const res = await fetch("/api/seller/products", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        product_id: product.id,
        is_active: !product.is_active,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ type: "error", text: data.error || "Failed to update status." });
      return;
    }
    setProducts((prev) => prev.map((p) => (p.id === product.id ? data.product : p)));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-forest-800/10 pb-4">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="font-serif font-bold text-2xl sm:text-3xl text-forest-900">
              Product Catalogue
            </h1>
            {shop && (
              <span className="px-2 py-0.5 rounded bg-forest-950 text-[#F5D061] font-mono text-[10px] font-bold">
                {shop.shop_code}
              </span>
            )}
            <span
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                mode === "supabase"
                  ? "bg-emerald-100 text-emerald-800"
                  : "bg-amber-100 text-amber-800"
              }`}
            >
              {mode === "supabase" ? "Live DB" : "Dev Mock"}
            </span>
          </div>
          <p className="text-xs text-forest-700 mt-0.5">
            One shop can list across multiple product categories. Prices and stock are owned live by your store.
          </p>
        </div>

        <button
          onClick={() => setShowForm((v) => !v)}
          className="px-4 py-2.5 rounded-xl bg-forest-800 hover:bg-forest-900 text-white font-bold text-xs flex items-center gap-1.5 shadow-sm transition-all self-start"
        >
          {showForm ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          <span>{showForm ? "Close Form" : "Add New Product"}</span>
        </button>
      </div>

      {banner && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center gap-2 ${
            banner.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {banner.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{banner.text}</span>
        </div>
      )}

      {/* Category-Specific Add Product Form */}
      {showForm && (
        <form
          onSubmit={form.handleSubmit(onCreateProduct)}
          className="bg-white rounded-2xl border-2 border-[#C71F2D]/20 p-5 sm:p-6 shadow-sm space-y-5 text-xs"
        >
          <div className="flex items-center justify-between pb-3 border-b border-forest-800/10">
            <h2 className="font-serif font-bold text-base text-forest-950">
              Add Category-Specific Product
            </h2>
            <span className="text-[11px] text-forest-600 font-semibold">
              Form adapts to {selectedCategory.name}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="font-bold text-forest-900 block mb-1">Product Category</label>
              <select
                {...form.register("category_slug")}
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
              >
                {APPROVED_BUSINESS_CATEGORIES.map((c) => (
                  <option key={c.slug} value={c.slug}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">Subcategory</label>
              <select
                {...form.register("subcategory_slug")}
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
              >
                {selectedCategory.subcategories.map((sub) => (
                  <option key={sub.slug} value={sub.slug}>
                    {sub.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">
                {selectedCategorySlug === "food-restaurants"
                  ? "Dish Name"
                  : selectedCategorySlug === "books-stationery-office"
                  ? "Book / Item Title"
                  : "Product Name"}
              </label>
              <input
                {...form.register("name")}
                placeholder="Enter exact product name"
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
              {form.formState.errors.name && (
                <p className="text-red-600 text-[11px] mt-1">{form.formState.errors.name.message}</p>
              )}
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">Brand / Maker</label>
              <input
                {...form.register("brand")}
                placeholder="e.g. Assam Gold, Classmate"
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">Fixed Unit</label>
              <input
                {...form.register("unit")}
                placeholder="e.g. 1 Sealed Pack, 1 Plate, 1 Piece"
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">Package Size</label>
              <input
                {...form.register("package_size")}
                placeholder="e.g. 500 g, 1 L, 1 Box"
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
              {form.formState.errors.package_size && (
                <p className="text-red-600 text-[11px] mt-1">
                  {form.formState.errors.package_size.message}
                </p>
              )}
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">MRP (₹)</label>
              <input
                type="number"
                {...form.register("mrp", { valueAsNumber: true })}
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">Selling Price (₹)</label>
              <input
                type="number"
                {...form.register("selling_price", { valueAsNumber: true })}
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
              {form.formState.errors.selling_price && (
                <p className="text-red-600 text-[11px] mt-1">
                  {form.formState.errors.selling_price.message}
                </p>
              )}
            </div>

            <div>
              <label className="font-bold text-forest-900 block mb-1">Opening Stock Qty</label>
              <input
                type="number"
                {...form.register("stock_quantity", { valueAsNumber: true })}
                className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
              />
            </div>
          </div>

          {/* Grocery Pre-Packed Enforcement */}
          {selectedCategorySlug === "grocery-daily-essentials" && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2">
              <div className="font-bold text-amber-900">
                Pre-Packed Grocery Rule: Only sealed/packaged goods with fixed weight and price are allowed.
              </div>
              <label className="flex items-center gap-2 font-semibold text-amber-900 cursor-pointer">
                <input type="checkbox" {...form.register("is_prepacked")} className="rounded" />
                <span>I confirm this is a pre-packed item (not loose/weighing-machine or raw meat/fish)</span>
              </label>
              {form.formState.errors.is_prepacked && (
                <p className="text-red-600 text-[11px]">{form.formState.errors.is_prepacked.message}</p>
              )}
            </div>
          )}

          {/* Food & Restaurants Fields */}
          {selectedCategorySlug === "food-restaurants" && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 p-3.5 rounded-xl bg-sage-50 border border-forest-800/10">
              <div>
                <label className="font-bold text-forest-900 block mb-1">Portion Size</label>
                <input
                  {...form.register("attributes.portion_size")}
                  placeholder="e.g. Full Plate, 2 Pieces, 500 ml"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
              <div>
                <label className="font-bold text-forest-900 block mb-1">Preparation Notes</label>
                <input
                  {...form.register("attributes.preparation_notes")}
                  placeholder="e.g. Freshly cooked, 15 mins prep"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
            </div>
          )}

          {/* Fashion Variants Builder */}
          {selectedCategorySlug === "fashion-footwear-accessories" && (
            <div className="p-4 rounded-xl bg-sage-50 border border-forest-800/10 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <span className="font-bold text-forest-950 block">Fashion Attributes &amp; Variant Stock</span>
                  <span className="text-[11px] text-forest-600">Specify size, colour, material and per-variant stock</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    appendVariant({
                      variant_name: "Size M",
                      size: "M",
                      colour: "Red",
                      mrp: form.getValues("mrp") || 500,
                      selling_price: form.getValues("selling_price") || 450,
                      stock_quantity: 5,
                    })
                  }
                  className="px-3 py-1.5 rounded-lg bg-forest-900 text-white font-bold text-[11px]"
                >
                  + Add Variant
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  {...form.register("attributes.size")}
                  placeholder="Primary Size (e.g. Free Size / M)"
                  className="px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
                <input
                  {...form.register("attributes.colour")}
                  placeholder="Colour (e.g. Scarlet / Ivory)"
                  className="px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
                <input
                  {...form.register("attributes.material")}
                  placeholder="Material (e.g. Muga Silk / Cotton)"
                  className="px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
              {variantFields.map((field, index) => (
                <div key={field.id} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-center bg-white p-2.5 rounded-lg border border-forest-800/10">
                  <input
                    {...form.register(`variants.${index}.variant_name`)}
                    placeholder="Variant (e.g. L - Red)"
                    className="px-2 py-1.5 rounded border border-forest-800/20"
                  />
                  <input
                    type="number"
                    {...form.register(`variants.${index}.selling_price`, { valueAsNumber: true })}
                    placeholder="Price"
                    className="px-2 py-1.5 rounded border border-forest-800/20"
                  />
                  <input
                    type="number"
                    {...form.register(`variants.${index}.stock_quantity`, { valueAsNumber: true })}
                    placeholder="Stock"
                    className="px-2 py-1.5 rounded border border-forest-800/20"
                  />
                  <input
                    {...form.register(`variants.${index}.colour`)}
                    placeholder="Colour"
                    className="px-2 py-1.5 rounded border border-forest-800/20"
                  />
                  <button
                    type="button"
                    onClick={() => removeVariant(index)}
                    className="text-red-600 hover:text-red-800 flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Electronics Fields */}
          {selectedCategorySlug === "mobile-electronics-appliances" && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-3.5 rounded-xl bg-sage-50 border border-forest-800/10">
              <div>
                <label className="font-bold text-forest-900 block mb-1">Model Number</label>
                <input
                  {...form.register("attributes.model")}
                  placeholder="e.g. USB-C 20W PD"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
              <div>
                <label className="font-bold text-forest-900 block mb-1">Key Specifications</label>
                <input
                  {...form.register("attributes.specifications")}
                  placeholder="e.g. Fast charge, dual port"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
              <div>
                <label className="font-bold text-forest-900 block mb-1">Warranty Info</label>
                <input
                  {...form.register("attributes.warranty_info")}
                  placeholder="e.g. 6 Months Brand Warranty"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
            </div>
          )}

          {/* Books & Stationery Fields */}
          {selectedCategorySlug === "books-stationery-office" && (
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-sage-50 border border-forest-800/10">
              <div>
                <label className="font-bold text-forest-900 block mb-1">Author</label>
                <input
                  {...form.register("attributes.author")}
                  placeholder="Author name"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
                {form.formState.errors.attributes?.author && (
                  <p className="text-red-600 text-[11px] mt-1">
                    {form.formState.errors.attributes.author.message}
                  </p>
                )}
              </div>
              <div>
                <label className="font-bold text-forest-900 block mb-1">Publisher</label>
                <input
                  {...form.register("attributes.publisher")}
                  placeholder="Publisher"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
              <div>
                <label className="font-bold text-forest-900 block mb-1">Edition</label>
                <input
                  {...form.register("attributes.edition")}
                  placeholder="e.g. 2026 Revised"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
              <div>
                <label className="font-bold text-forest-900 block mb-1">Language</label>
                <input
                  {...form.register("attributes.language")}
                  placeholder="English / Assamese"
                  className="w-full px-3 py-2 rounded-lg border border-forest-800/20 bg-white"
                />
              </div>
            </div>
          )}

          <div>
            <label className="font-bold text-forest-900 block mb-1">Description</label>
            <textarea
              rows={2}
              {...form.register("description")}
              placeholder="Clear customer-facing product details"
              className="w-full px-3 py-2 rounded-lg border border-forest-800/20"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={form.formState.isSubmitting}
              className="px-6 py-2.5 rounded-xl bg-[#C71F2D] hover:bg-[#A81925] text-white font-black text-xs flex items-center gap-2 disabled:opacity-50"
            >
              {form.formState.isSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Save Product to Shop Catalogue</span>
            </button>
          </div>
        </form>
      )}

      {/* Product List */}
      <div className="bg-white rounded-2xl border border-forest-800/10 overflow-hidden shadow-sm">
        {loading ? (
          <div className="p-10 text-center text-xs text-forest-600">Loading shop catalogue...</div>
        ) : products.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Package className="w-8 h-8 text-forest-400 mx-auto" />
            <p className="text-xs text-forest-700">No products added to this shop yet.</p>
          </div>
        ) : (
          <div className="divide-y divide-forest-800/10">
            {products.map((product) => (
              <div key={product.id} className="p-4 sm:p-5 flex items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="relative w-14 h-14 rounded-lg overflow-hidden bg-sage-50 shrink-0 border border-forest-800/10">
                    <Image
                      src={product.image_url || "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80"}
                      alt={product.name}
                      fill
                      sizes="56px"
                      className="object-cover"
                    />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-semibold text-xs sm:text-sm text-charcoal-900">{product.name}</h3>
                      <span className="px-2 py-0.5 rounded bg-sage-100 text-forest-800 text-[10px] font-bold">
                        {product.category_name}
                      </span>
                    </div>
                    <div className="text-[11px] text-forest-600 mt-0.5">
                      {product.unit} {product.package_size ? `(${product.package_size})` : ""} • Stock:{" "}
                      <strong className="text-forest-900">{product.stock_quantity} available</strong>
                    </div>
                    <div className="font-bold text-xs sm:text-sm text-forest-900 mt-1">
                      {formatPrice(product.selling_price)}
                      <span className="text-[11px] text-charcoal-600 line-through ml-2">
                        MRP {formatPrice(product.mrp)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  <button
                    onClick={() => toggleProductActive(product)}
                    className={`px-3 py-1 rounded-full text-xs font-bold transition-colors ${
                      product.is_active
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-gray-200 text-gray-700"
                    }`}
                  >
                    {product.is_active ? "Active" : "Hidden"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
