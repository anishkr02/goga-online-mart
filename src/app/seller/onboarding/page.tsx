"use client";

import React from "react";
import Link from "next/link";
import { ShieldCheck, Store, KeyRound } from "lucide-react";

export default function SellerOnboardingPage() {
  return (
    <div className="max-w-xl mx-auto px-4 py-12">
      <div className="bg-white rounded-3xl border-2 border-[#C71F2D]/20 p-6 sm:p-8 shadow-sm space-y-5 text-center">
        <div className="w-12 h-12 rounded-2xl bg-[#FAF4EA] border border-[#D4A338]/40 flex items-center justify-center text-[#C71F2D] mx-auto">
          <ShieldCheck className="w-6 h-6" />
        </div>
        <h1 className="font-serif font-black text-2xl text-forest-950">
          Admin-Issued Seller Accounts Only
        </h1>
        <p className="text-xs sm:text-sm text-forest-700 leading-relaxed">
          Public seller self-registration is disabled on NijoMart. Our Gogamukh operations team creates each verified shop account and issues your unique <strong>Shop Number / Username</strong> and <strong>Password</strong> directly.
        </p>

        <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
          <Link
            href="/seller/login"
            className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#C71F2D] hover:bg-[#A81925] text-white font-bold text-xs shadow-sm"
          >
            <KeyRound className="w-4 h-4" />
            <span>Sign In with Shop Username &amp; Password</span>
          </Link>
          <Link
            href="/"
            className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-forest-50 hover:bg-forest-100 text-forest-900 font-bold text-xs border border-forest-800/15"
          >
            <Store className="w-4 h-4" />
            <span>Back to Marketplace</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
