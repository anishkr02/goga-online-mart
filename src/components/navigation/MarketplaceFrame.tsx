"use client";
import { usePathname } from "next/navigation";
import { MarketplaceProvider } from "@/lib/store";
import RoleSwitcherBar from "@/components/navigation/RoleSwitcherBar";
import Header from "@/components/navigation/Header";
import Footer from "@/components/navigation/Footer";
import BottomNav from "@/components/navigation/BottomNav";
import FloatingCartBar from "@/components/navigation/FloatingCartBar";

export default function MarketplaceFrame({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path === "/connected" || path.startsWith("/connected/")) return children;
  return (
    <MarketplaceProvider>
      <RoleSwitcherBar />
      <Header />
      <main className="flex-1 pb-24 md:pb-0">{children}</main>
      <Footer />
      <FloatingCartBar />
      <BottomNav />
    </MarketplaceProvider>
  );
}
