"use client";
import { GuidedInput, mobileHint } from "@/components/forms/GuidedInput";

import React, { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import {
  driverOnboardingSchema,
  DriverOnboardingInput,
  LAUNCH_CATEGORIES,
  shopOnboardingSchema,
  ShopOnboardingInput,
} from "@/lib/validators/onboarding";
import { APPROVED_SHOP_TYPES } from "@/lib/constants/categories";
import {
  CheckCircle2,
  Clock,
  Copy,
  FileCheck2,
  KeyRound,
  Loader2,
  ShieldAlert,
  Store,
  Truck,
} from "lucide-react";

interface ShopItem {
  id: string;
  shop_code: string;
  shop_name: string;
  category_name: string;
  shop_type_name?: string;
  owner_full_name: string;
  owner_phone: string;
  area: string;
  agreement_reference: string;
  setup_fee_amount: number;
  setup_fee_paid: boolean;
  commission_pct: number;
  onboarding_status: string;
  status: string;
}

interface DriverItem {
  user_id: string;
  full_name: string;
  phone_number: string;
  vehicle_type: string;
  vehicle_registration_number: string;
  upi_id: string;
  is_verified: boolean;
  is_online: boolean;
}

export default function AdminOnboardingPage() {
  const [activeTab, setActiveTab] = useState<"shops" | "drivers">("shops");
  const [mode, setMode] = useState<"mock" | "supabase">("mock");
  const [shops, setShops] = useState<ShopItem[]>([]);
  const [drivers, setDrivers] = useState<DriverItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [bannerMsg, setBannerMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [issuedCredentials, setIssuedCredentials] = useState<{
    shopName: string;
    shop_username: string;
    shop_password: string;
  } | null>(null);

  const shopForm = useForm<ShopOnboardingInput>({
    resolver: zodResolver(shopOnboardingSchema),
    defaultValues: {
      owner_full_name: "",
      owner_phone: "",
      owner_email: "",
      shop_name: "",
      category_slug: "grocery-daily-essentials",
      shop_type_code: "general_store",
      secondary_business_tags: [],
      area: "Gogamukh Bazar",
      address_line: "",
      landmark: "",
      contact_phone: "",
      opening_time: "08:00",
      closing_time: "20:30",
      agreement_reference: "",
      setup_fee_amount: 1499,
      setup_fee_paid: true,
      commission_override_pct: undefined,
      description: "",
      shop_username: "",
      shop_password: "",
    },
  });

  const driverForm = useForm<DriverOnboardingInput>({
    resolver: zodResolver(driverOnboardingSchema),
    defaultValues: {
      full_name: "",
      phone_number: "",
      vehicle_type: "Tum-Tum / E-Rickshaw",
      vehicle_registration_number: "",
      driving_license_number: "",
      upi_id: "",
    },
  });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function loadData() {
      try {
        const [shopsRes, driversRes] = await Promise.all([
          fetch("/api/admin/onboarding/shops", { signal }),
          fetch("/api/admin/onboarding/drivers", { signal }),
        ]);
        if (shopsRes.ok) {
          const sData = await shopsRes.json();
          setMode(sData.mode);
          setShops(sData.shops || []);
        }
        if (driversRes.ok) {
          const dData = await driversRes.json();
          setDrivers(dData.drivers || []);
        }
      } catch {
        if (signal.aborted) return;
        setBannerMsg({ type: "error", text: "Failed to load onboarding records." });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void loadData();
    return () => controller.abort();
  }, []);

  const onCreateShop = async (values: ShopOnboardingInput) => {
    setBannerMsg(null);
    const res = await fetch("/api/admin/onboarding/shops", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, owner_phone: "+91" + values.owner_phone, contact_phone: "+91" + values.contact_phone }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBannerMsg({ type: "error", text: data.error || "Failed to onboard shop." });
      return;
    }
    setShops((prev) => [data.shop, ...prev]);
    shopForm.reset();
    if (data.credentials) {
      setIssuedCredentials({
        shopName: data.shop.shop_name,
        shop_username: data.credentials.shop_username,
        shop_password: data.credentials.shop_password,
      });
    }
    setBannerMsg({
      type: "success",
      text: `Created ${data.shop.shop_name} with Shop ID ${data.shop.shop_code}.`,
    });
  };

  const onResetShopPassword = async (shopId: string, shopName: string) => {
    setBannerMsg(null);
    const res = await fetch("/api/admin/onboarding/shops", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reset_password", shop_id: shopId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBannerMsg({ type: "error", text: data.error || "Failed to reset shop password." });
      return;
    }
    setIssuedCredentials({
      shopName,
      shop_username: data.credentials.shop_username,
      shop_password: data.credentials.shop_password,
    });
    setBannerMsg({
      type: "success",
      text: `Issued new Seller Panel password for ${shopName}.`,
    });
  };

  const onApproveShop = async (shopId: string) => {
    setBannerMsg(null);
    const res = await fetch("/api/admin/onboarding/shops", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shop_id: shopId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBannerMsg({ type: "error", text: data.error || "Failed to approve shop." });
      return;
    }
    setShops((prev) => prev.map((s) => (s.id === shopId ? data.shop : s)));
    setBannerMsg({
      type: "success",
      text: `Approved & activated ${data.shop.shop_name} (${data.shop.shop_code}).`,
    });
  };

  const onCreateDriver = async (values: DriverOnboardingInput) => {
    setBannerMsg(null);
    const res = await fetch("/api/admin/onboarding/drivers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...values, phone_number: "+91" + values.phone_number }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBannerMsg({ type: "error", text: data.error || "Failed to onboard driver." });
      return;
    }
    setDrivers((prev) => [data.driver, ...prev]);
    driverForm.reset();
    setBannerMsg({
      type: "success",
      text: `Onboarded delivery partner ${data.driver.full_name} (pending verification).`,
    });
  };

  const onVerifyDriver = async (userId: string) => {
    setBannerMsg(null);
    const res = await fetch("/api/admin/onboarding/drivers", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user_id: userId }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBannerMsg({ type: "error", text: data.error || "Failed to verify driver." });
      return;
    }
    setDrivers((prev) => prev.map((d) => (d.user_id === userId ? data.driver : d)));
    setBannerMsg({
      type: "success",
      text: `Verified delivery partner ${data.driver.full_name}.`,
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div>
          <h1 className="font-serif font-bold text-2xl text-slate-900">
            NijoMart — Partner Onboarding
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Register local shops, assign unique Shop IDs (GMK-SHP-XXX), record agreements, and verify delivery partners.
          </p>
        </div>
        <span
          className={`px-3 py-1 rounded-full text-xs font-semibold self-start ${
            mode === "supabase"
              ? "bg-emerald-100 text-emerald-800"
              : "bg-amber-100 text-amber-800"
          }`}
        >
          {mode === "supabase" ? "Live Supabase Connected" : "Development Mock Mode (No Live DB)"}
        </span>
      </div>

      {bannerMsg && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center gap-2 ${
            bannerMsg.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
              : "bg-red-50 border-red-200 text-red-800"
          }`}
        >
          {bannerMsg.type === "success" ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <ShieldAlert className="w-4 h-4 shrink-0" />
          )}
          <span>{bannerMsg.text}</span>
        </div>
      )}

      {issuedCredentials && (
        <div className="p-4 rounded-2xl bg-slate-900 text-white border border-slate-700 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1 text-xs">
            <div className="flex items-center gap-1.5 text-amber-300 font-bold">
              <KeyRound className="w-4 h-4" />
              <span>Seller Panel Credentials for {issuedCredentials.shopName}</span>
            </div>
            <div className="font-mono text-[12px] space-x-4">
              <span>
                Shop Username: <strong className="text-emerald-300">{issuedCredentials.shop_username}</strong>
              </span>
              <span>
                Password: <strong className="text-emerald-300">{issuedCredentials.shop_password}</strong>
              </span>
            </div>
            <p className="text-[11px] text-slate-300">
              Share these credentials privately with the shop owner to sign in at /seller/login.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(
                `NijoMart Seller Login\nShop: ${issuedCredentials.shopName}\nShop Username: ${issuedCredentials.shop_username}\nPassword: ${issuedCredentials.shop_password}`
              );
            }}
            className="px-3 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-bold flex items-center gap-1.5 self-start sm:self-center shrink-0"
          >
            <Copy className="w-3.5 h-3.5" />
            <span>Copy Credentials</span>
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-2 border-b border-slate-200">
        <button
          onClick={() => setActiveTab("shops")}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 flex items-center gap-2 transition-colors ${
            activeTab === "shops"
              ? "border-slate-900 text-slate-900"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          <Store className="w-4 h-4" />
          <span>Shop & Seller Onboarding ({shops.length})</span>
        </button>
        <button
          onClick={() => setActiveTab("drivers")}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 flex items-center gap-2 transition-colors ${
            activeTab === "drivers"
              ? "border-slate-900 text-slate-900"
              : "border-transparent text-slate-500 hover:text-slate-800"
          }`}
        >
          <Truck className="w-4 h-4" />
          <span>Delivery Partner Onboarding ({drivers.length})</span>
        </button>
      </div>

      {activeTab === "shops" ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Shop Onboarding Form */}
          <form
            onSubmit={shopForm.handleSubmit(onCreateShop)}
            className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-sm"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <FileCheck2 className="w-4 h-4 text-slate-700" />
              <h2 className="font-bold text-sm text-slate-900">New Shop Agreement & Setup</h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Owner Full Name (2–120 characters)</label>
                <input
                  minLength={2} maxLength={120} required
                  {...shopForm.register("owner_full_name")}
                  placeholder="e.g. Rajesh Das"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {shopForm.formState.errors.owner_full_name && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {shopForm.formState.errors.owner_full_name.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Owner Mobile (OTP Login)</label>
                <GuidedInput mobile required hint={mobileHint} aria-label="Owner mobile"
                  {...shopForm.register("owner_phone")}
                  placeholder="9876543210"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {shopForm.formState.errors.owner_phone && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {shopForm.formState.errors.owner_phone.message}
                  </p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className="font-semibold text-slate-700 block mb-1">Shop Name (2–160 characters)</label>
                <input
                  minLength={2} maxLength={160} required
                  {...shopForm.register("shop_name")}
                  placeholder="e.g. Gogamukh Central Pharmacy"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {shopForm.formState.errors.shop_name && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {shopForm.formState.errors.shop_name.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Primary Business Category</label>
                <select
                  {...shopForm.register("category_slug")}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-slate-900"
                >
                  {LAUNCH_CATEGORIES.map((c) => (
                    <option key={c.slug} value={c.slug}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Shop Type</label>
                <select
                  {...shopForm.register("shop_type_code")}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-slate-900"
                >
                  {APPROVED_SHOP_TYPES.map((t) => (
                    <option key={t.code} value={t.code}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Shop Contact Phone</label>
                <GuidedInput mobile required hint={mobileHint} aria-label="Shop contact phone"
                  {...shopForm.register("contact_phone")}
                  placeholder="9876543210"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {shopForm.formState.errors.contact_phone && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {shopForm.formState.errors.contact_phone.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Area / Locality (2–120 characters)</label>
                <input
                  minLength={2} maxLength={120} required
                  {...shopForm.register("area")}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Agreement Reference (3–120 characters)</label>
                <input
                  minLength={3} maxLength={120} required
                  {...shopForm.register("agreement_reference")}
                  placeholder="AVM-GMK-2026-002"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {shopForm.formState.errors.agreement_reference && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {shopForm.formState.errors.agreement_reference.message}
                  </p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className="font-semibold text-slate-700 block mb-1">Full Shop Address (5–300 characters)</label>
                <input
                  minLength={5} maxLength={300} required
                  {...shopForm.register("address_line")}
                  placeholder="Near SBI Branch, Station Road, Gogamukh"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {shopForm.formState.errors.address_line && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {shopForm.formState.errors.address_line.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Setup Fee (₹0–50,000)</label>
                <input
                  type="number" min={0} max={50000}
                  {...shopForm.register("setup_fee_amount", { valueAsNumber: true })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
              </div>

              <div className="flex items-end pb-2">
                <label className="flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" {...shopForm.register("setup_fee_paid")} className="rounded" />
                  <span>Setup Fee Collected</span>
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-slate-50 border border-slate-200">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  Shop Login Username <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <GuidedInput maxLength={60} pattern="[a-zA-Z0-9_\x2D]*"
                  hint="Up to 60 letters, digits, hyphens or underscores. Leave blank to generate." aria-label="Shop login username"
                  {...shopForm.register("shop_username")}
                  placeholder="Auto (e.g. GMK-SHP-001)"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-slate-900"
                />
              </div>
              <div>
                <label className="font-semibold text-slate-700 block mb-1">
                  Shop Login Password <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <GuidedInput type="password" autoComplete="new-password" maxLength={60}
                  hint="Use 1–60 characters or leave blank to generate a password." aria-label="Shop login password"
                  {...shopForm.register("shop_password")}
                  placeholder="Auto-generated if blank"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:outline-none focus:border-slate-900"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={shopForm.formState.isSubmitting}
              className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {shopForm.formState.isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Generate Shop ID & Create Draft</span>
            </button>
          </form>

          {/* Onboarded Shops List */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-bold text-sm text-slate-900">Onboarded Shops Registry</h2>
              <span className="text-[11px] text-slate-500">Unique IDs: GMK-SHP-XXX</span>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading shops...</div>
            ) : shops.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No shops onboarded yet.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {shops.map((shop) => (
                  <div key={shop.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-[11px] font-bold">
                          {shop.shop_code}
                        </span>
                        <h3 className="font-bold text-sm text-slate-900">{shop.shop_name}</h3>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            shop.onboarding_status === "approved"
                              ? "bg-emerald-100 text-emerald-800"
                              : "bg-amber-100 text-amber-800"
                          }`}
                        >
                          {shop.onboarding_status.replace("_", " ")}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600">
                        {shop.category_name} {shop.shop_type_name ? `• ${shop.shop_type_name}` : ""} • {shop.area}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Owner: {shop.owner_full_name} ({shop.owner_phone}) • Agreement: {shop.agreement_reference} • Setup Fee: ₹{shop.setup_fee_amount} ({shop.setup_fee_paid ? "Paid" : "Pending"})
                      </div>
                    </div>

                    <div className="shrink-0 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onResetShopPassword(shop.id, shop.shop_name)}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold flex items-center gap-1"
                        title="Issue new Seller Panel password"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>Reset Password</span>
                      </button>
                      {shop.onboarding_status === "approved" ? (
                        <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-200">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Live</span>
                        </span>
                      ) : (
                        <button
                          onClick={() => onApproveShop(shop.id)}
                          className="px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-colors"
                        >
                          Approve & Activate
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Driver Onboarding Form */}
          <form
            onSubmit={driverForm.handleSubmit(onCreateDriver)}
            className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-sm"
          >
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <Truck className="w-4 h-4 text-slate-700" />
              <h2 className="font-bold text-sm text-slate-900">Register Delivery Partner</h2>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="font-semibold text-slate-700 block mb-1">Full Name (2–120 characters)</label>
                <input
                  minLength={2} maxLength={120} required
                  {...driverForm.register("full_name")}
                  placeholder="Driver full name"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {driverForm.formState.errors.full_name && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {driverForm.formState.errors.full_name.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Mobile Number</label>
                <GuidedInput mobile required hint={mobileHint} aria-label="Driver mobile"
                  {...driverForm.register("phone_number")}
                  placeholder="9876543210"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {driverForm.formState.errors.phone_number && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {driverForm.formState.errors.phone_number.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Vehicle Registration (4–30 characters)</label>
                <input
                  minLength={4} maxLength={30} required
                  {...driverForm.register("vehicle_registration_number")}
                  placeholder="AS-22-E-1001"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {driverForm.formState.errors.vehicle_registration_number && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {driverForm.formState.errors.vehicle_registration_number.message}
                  </p>
                )}
              </div>

              <div>
                <label className="font-semibold text-slate-700 block mb-1">Verified Payout UPI ID (name@bank)</label>
                <input
                  {...driverForm.register("upi_id")}
                  required placeholder="driver@upi"
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:border-slate-900"
                />
                {driverForm.formState.errors.upi_id && (
                  <p className="text-red-600 text-[11px] mt-0.5">
                    {driverForm.formState.errors.upi_id.message}
                  </p>
                )}
              </div>
            </div>

            <button
              type="submit"
              disabled={driverForm.formState.isSubmitting}
              className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {driverForm.formState.isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Add Delivery Partner</span>
            </button>
          </form>

          {/* Driver Registry */}
          <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-sm">
            <div className="p-4 border-b border-slate-100 flex items-center justify-between">
              <h2 className="font-bold text-sm text-slate-900">Delivery Fleet Registry</h2>
              <span className="text-[11px] text-slate-500">Manual Admin Verification</span>
            </div>

            {loading ? (
              <div className="p-8 text-center text-xs text-slate-500">Loading drivers...</div>
            ) : drivers.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No drivers registered yet.</div>
            ) : (
              <div className="divide-y divide-slate-100">
                {drivers.map((drv) => (
                  <div key={drv.user_id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <h3 className="font-bold text-sm text-slate-900">{drv.full_name}</h3>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px] font-mono font-semibold">
                          {drv.vehicle_registration_number}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600">
                        Phone: {drv.phone_number} • UPI: {drv.upi_id}
                      </div>
                    </div>

                    <div className="shrink-0">
                      {drv.is_verified ? (
                        <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-bold border border-emerald-200">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Verified</span>
                        </span>
                      ) : (
                        <button
                          onClick={() => onVerifyDriver(drv.user_id)}
                          className="px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          <Clock className="w-3.5 h-3.5" />
                          <span>Verify Driver</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
