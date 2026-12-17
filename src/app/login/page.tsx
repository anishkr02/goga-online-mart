"use client";
import { GuidedInput, mobileHint } from "@/components/forms/GuidedInput";

import React, { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Phone, ShieldCheck, User } from "lucide-react";
import { MasterJaapiGamusaCrest } from "@/components/brand/AssameseMotifs";

function PhoneLoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/";

  const [phoneNumber, setPhoneNumber] = useState("");
  const [fullName, setFullName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSubmitting(true);

    try {
      const res = await fetch("/api/auth/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          phone_number: "+91" + phoneNumber,
          full_name: fullName,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || "Unable to sign in.");
        return;
      }

      const safeNext = nextPath.startsWith("/") ? nextPath : "/";
      router.push(safeNext);
      router.refresh();
    } catch {
      setErrorMsg("Network error while signing in. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-md mx-auto px-4 py-10 sm:py-16">
      <div className="bg-white rounded-3xl border-2 border-[#C71F2D]/20 p-6 sm:p-8 shadow-sm space-y-6">
        <div className="flex items-center gap-3 pb-4 border-b border-forest-800/10">
          <div className="w-12 h-12 rounded-2xl bg-[#FAF4EA] border border-[#D4A338]/40 p-1.5 flex items-center justify-center shrink-0">
            <MasterJaapiGamusaCrest className="w-full h-full" />
          </div>
          <div>
            <h1 className="font-serif font-black text-xl text-forest-950">
              Sign in to AVISHAN MART
            </h1>
            <p className="text-xs text-forest-700">
              Enter your phone number to continue
            </p>
          </div>
        </div>

        <div className="p-3 rounded-xl bg-[#FAF4EA] border border-[#D4A338]/40 text-[11px] text-forest-800 flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-[#C71F2D] shrink-0 mt-0.5" />
          <span>
            Every customer, seller, delivery partner, and admin signs in with their phone number first before accessing marketplace orders or ecosystem panels.
          </span>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
            {errorMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <div>
            <label className="font-bold text-forest-950 block mb-1">
              Mobile Number <span className="text-[#C71F2D]">*</span>
            </label>
            <div className="relative">
              <GuidedInput
                mobile hint={mobileHint} aria-label="Mobile number"
                required
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="9876543210"
                className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-forest-800/20 focus:outline-none focus:border-[#C71F2D]"
              />
              <Phone className="w-4 h-4 text-forest-500 absolute left-3 top-3" />
            </div>
          </div>

          <div>
            <label className="font-bold text-forest-950 block mb-1">
              Your Name <span className="text-forest-500 font-normal">(optional, up to 120 characters)</span>
            </label>
            <div className="relative">
              <input
                type="text" maxLength={120}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Ramen Kalita"
                className="w-full pl-9 pr-3.5 py-2.5 rounded-xl border border-forest-800/20 focus:outline-none focus:border-[#C71F2D]"
              />
              <User className="w-4 h-4 text-forest-500 absolute left-3 top-1/2 -translate-y-1/2" />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-3 rounded-xl bg-[#C71F2D] hover:bg-[#A81925] text-white font-black text-xs flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Continue with Phone Number</span>
          </button>
        </form>
      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="max-w-md mx-auto px-4 py-16 text-center text-xs text-forest-700">
          Loading sign-in...
        </div>
      }
    >
      <PhoneLoginForm />
    </Suspense>
  );
}
