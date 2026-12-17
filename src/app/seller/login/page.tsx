"use client";
import { GuidedInput } from "@/components/forms/GuidedInput";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Eye, EyeOff, KeyRound, Loader2, Lock, Phone, ShieldCheck, Store } from "lucide-react";

const sellerLoginSchema = z.object({
  shop_username: z.string().trim().min(2, "Shop Username / Number is required").max(60),
  password: z.string().min(1, "Password is required").max(100),
});

type SellerLoginInput = z.infer<typeof sellerLoginSchema>;

export default function SellerLoginPage() {
  const router = useRouter();
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [checkingPhone, setCheckingPhone] = useState(true);
  const [websitePhone, setWebsitePhone] = useState<string | null>(null);
  const [mode, setMode] = useState<"supabase" | "mock">("supabase");

  useEffect(() => {
    fetch("/api/seller/auth")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.mode) setMode(data.mode);
        if (data && !data.websiteAuthenticated) {
          router.replace("/login?next=/seller/login");
          return;
        }
        if (data?.phoneNumber) {
          setWebsitePhone(data.phoneNumber);
        }
      })
      .catch(() => {})
      .finally(() => setCheckingPhone(false));
  }, [router]);

  const form = useForm<SellerLoginInput>({
    resolver: zodResolver(sellerLoginSchema),
    defaultValues: {
      shop_username: "",
      password: "",
    },
  });

  const onSubmit = async (values: SellerLoginInput) => {
    setErrorMsg(null);
    const res = await fetch("/api/seller/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "login",
        shop_username: values.shop_username,
        password: values.password,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      if (data.requireWebsiteLogin) {
        router.push("/login?next=/seller/login");
        return;
      }
      setErrorMsg(data.error || "Unable to sign in.");
      return;
    }
    router.push(data.redirectTo || "/seller/dashboard");
    router.refresh();
  };

  if (checkingPhone) {
    return (
      <div className="max-w-md mx-auto py-16 text-center text-xs text-forest-700">
        Verifying your website phone session...
      </div>
    );
  }

  return (
    <div className="max-w-md mx-auto py-8 sm:py-12">
      <div className="bg-white rounded-3xl border-2 border-[#C71F2D]/20 p-6 sm:p-8 shadow-sm space-y-6">
        <div className="flex items-center gap-3 pb-4 border-b border-forest-800/10">
          <div className="w-11 h-11 rounded-2xl bg-[#C71F2D]/10 border border-[#C71F2D]/20 flex items-center justify-center text-[#C71F2D]">
            <Store className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-serif font-black text-xl text-forest-950">
              Seller Panel Login
            </h1>
            <p className="text-xs text-forest-700">
              Sign in with your Admin-issued Shop Number &amp; Password
            </p>
          </div>
        </div>

        {websitePhone && (
          <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-semibold">
              <Phone className="w-3.5 h-3.5" />
              <span>Website Phone: {websitePhone}</span>
            </span>
            <Link href="/login?next=/seller/login" className="underline font-bold">
              Switch
            </Link>
          </div>
        )}

        <div className="p-3 rounded-xl bg-[#FAF4EA] border border-[#D4A338]/40 text-[11px] text-forest-800 flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-[#C71F2D] shrink-0 mt-0.5" />
          <span>
            Public seller registration is disabled. Enter the <strong>Shop Username / Number</strong> and <strong>Password</strong> provided by AVISHAN MART Admin. Each shop&apos;s products, stock, and orders are strictly isolated.
            {mode === "mock" && (
              <span className="block mt-1 font-semibold">
                Dev mock credentials: <code className="font-mono">GMK-SHP-001</code> / <code className="font-mono">Demo@1234</code>
              </span>
            )}
          </span>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {errorMsg}
          </div>
        )}

        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4 text-xs">
          <div>
            <label className="font-bold text-forest-950 block mb-1">
              Shop Number / Username
            </label>
            <div className="relative">
              <GuidedInput required minLength={2} maxLength={60} aria-label="Shop number or username"
                hint="Use the 2–60 character shop number or username issued by your admin."
                {...form.register("shop_username")}
                placeholder="e.g. GMK-SHP-001"
                autoComplete="username"
                className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-forest-800/20 focus:outline-none focus:border-[#C71F2D] font-mono"
              />
              <Store className="w-4 h-4 text-forest-500 absolute left-3 top-3" />
            </div>
            {form.formState.errors.shop_username && (
              <p className="text-red-600 text-[11px] mt-1">
                {form.formState.errors.shop_username.message}
              </p>
            )}
          </div>

          <div>
            <label className="font-bold text-forest-950 block mb-1">
              Shop Password
            </label>
            <div className="relative">
              <GuidedInput required minLength={1} maxLength={100} aria-label="Shop password"
                hint="Enter your issued shop password (1–100 characters)."
                type={showPassword ? "text" : "password"}
                {...form.register("password")}
                placeholder="Enter your shop password"
                autoComplete="current-password"
                className="w-full pl-9 pr-10 py-2.5 rounded-xl border border-forest-800/20 focus:outline-none focus:border-[#C71F2D]"
              />
              <Lock className="w-4 h-4 text-forest-500 absolute left-3 top-3" />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-3 top-3 text-forest-500 hover:text-forest-800"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {form.formState.errors.password && (
              <p className="text-red-600 text-[11px] mt-1">
                {form.formState.errors.password.message}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={form.formState.isSubmitting}
            className="w-full py-3 rounded-xl bg-[#C71F2D] hover:bg-[#A81925] text-white font-black text-xs flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
          >
            {form.formState.isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <KeyRound className="w-4 h-4" />
            )}
            <span>Open My Shop Panel</span>
          </button>
        </form>
      </div>
    </div>
  );
}
