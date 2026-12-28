"use client";

import React, { useEffect, useState } from "react";
import { formatPrice } from "@/lib/utils";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clock,
  PackageCheck,
  Truck,
  X,
} from "lucide-react";

interface SellerOrderItem {
  id: string;
  shop_order_number: string;
  shop_code: string;
  customer_name: string;
  customer_phone: string;
  delivery_area: string;
  items: Array<{
    product_name: string;
    unit: string;
    quantity: number;
    unit_price: number;
    total_price: number;
  }>;
  subtotal_amount: number;
  commission_amount: number;
  seller_payable_amount: number;
  order_status: string;
  rejection_reason?: string;
  delivery_dispatch_triggered: boolean;
}

export default function SellerOrdersPage() {
  const [orders, setOrders] = useState<SellerOrderItem[]>([]);
  const [shopCode, setShopCode] = useState("");
  const [mode, setMode] = useState<"mock" | "supabase">("mock");
  const [loading, setLoading] = useState(true);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const [banner, setBanner] = useState<{ type: "success" | "error"; text: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function loadOrders() {
      try {
        const res = await fetch("/api/seller/orders", { signal });
        const data = await res.json();
        if (res.ok) {
          setOrders(data.orders || []);
          setShopCode(data.shop?.shop_code || "");
          setMode(data.mode || "mock");
        }
      } catch {
        if (signal.aborted) return;
        setBanner({ type: "error", text: "Failed to load shop orders." });
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void loadOrders();
    return () => controller.abort();
  }, []);

  const handleAction = async (
    orderId: string,
    action: "accept" | "preparing" | "ready_for_pickup" | "reject",
    reason?: string
  ) => {
    setBanner(null);
    const res = await fetch("/api/seller/orders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        order_id: orderId,
        action,
        rejection_reason: reason,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setBanner({ type: "error", text: data.error || "Failed to update order." });
      return;
    }

    setOrders((prev) => prev.map((o) => (o.id === orderId ? data.order : o)));
    setRejectingId(null);
    setRejectReason("");

    if (data.deliveryDispatchTriggered) {
      setBanner({
        type: "success",
        text: `Order ${data.order.shop_order_number} marked Ready for Pickup — delivery assignment triggered.`,
      });
    } else {
      setBanner({
        type: "success",
        text: `Order ${data.order.shop_order_number} updated to ${data.order.order_status.replace(/_/g, " ")}.`,
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-forest-800/10 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-serif font-bold text-2xl sm:text-3xl text-forest-900">
              Live Orders Queue
            </h1>
            {shopCode && (
              <span className="px-2 py-0.5 rounded bg-forest-950 text-[#F5D061] font-mono text-[10px] font-bold">
                {shopCode}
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
            Target 3-minute acceptance (in-app badge only, no alarm), pack in paper/cloth bag, and mark Ready for Pickup.
          </p>
        </div>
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

      {loading ? (
        <div className="p-10 text-center text-xs text-forest-600 bg-white rounded-2xl border border-forest-800/10">
          Loading shop orders...
        </div>
      ) : orders.length === 0 ? (
        <div className="p-10 text-center text-xs text-forest-600 bg-white rounded-2xl border border-forest-800/10">
          No orders in this shop queue yet.
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const isAwaiting = order.order_status === "awaiting_seller";
            const isAccepted = order.order_status === "accepted";
            const isPreparing = order.order_status === "preparing";
            const isReady = order.order_status === "ready_for_pickup";
            const isDelivered = order.order_status === "delivered";
            const isCancelled = order.order_status === "cancelled";

            return (
              <div
                key={order.id}
                className={`bg-white rounded-2xl border p-5 shadow-sm space-y-4 transition-all ${
                  isAwaiting ? "border-[#C71F2D] ring-1 ring-[#C71F2D]/30" : "border-forest-800/10"
                }`}
              >
                {/* Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-forest-800/10">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-base text-forest-900">
                        {order.shop_order_number}
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                          isAwaiting
                            ? "bg-[#C71F2D]/15 text-[#C71F2D]"
                            : isDelivered
                            ? "bg-emerald-100 text-emerald-800"
                            : isCancelled
                            ? "bg-red-100 text-red-800"
                            : "bg-muga-100 text-muga-800"
                        }`}
                      >
                        {order.order_status.replace(/_/g, " ")}
                      </span>
                    </div>
                    <div className="text-xs text-forest-700 mt-1">
                      Customer: <strong className="text-charcoal-900">{order.customer_name}</strong> •{" "}
                      {order.delivery_area}
                    </div>
                  </div>

                  {isAwaiting && (
                    <div className="inline-flex items-center gap-1.5 bg-amber-50 px-3 py-1.5 rounded-lg border border-amber-200 text-amber-900 text-xs font-bold">
                      <Clock className="w-3.5 h-3.5" />
                      <span>3-Min Acceptance Target</span>
                    </div>
                  )}
                </div>

                {/* Items */}
                <div className="bg-sage-50 rounded-xl p-3 space-y-1.5 text-xs">
                  {order.items.map((it, i) => (
                    <div key={i} className="flex justify-between">
                      <span>
                        <strong className="text-forest-900">{it.quantity}×</strong> {it.product_name}{" "}
                        <span className="text-forest-600">({it.unit})</span>
                      </span>
                      <span className="font-semibold">{formatPrice(it.total_price)}</span>
                    </div>
                  ))}
                  <div className="pt-2 border-t border-forest-800/10 flex justify-between font-bold text-forest-900">
                    <span>Net Seller Payable (after {formatPrice(order.commission_amount)} comm):</span>
                    <span>{formatPrice(order.seller_payable_amount)}</span>
                  </div>
                </div>

                {order.rejection_reason && (
                  <div className="text-xs text-red-700 bg-red-50 p-2.5 rounded-lg border border-red-200">
                    Rejection Reason: <strong>{order.rejection_reason}</strong>
                  </div>
                )}

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  {isAwaiting && (
                    <>
                      <button
                        onClick={() => handleAction(order.id, "accept")}
                        className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs flex items-center gap-1.5"
                      >
                        <Check className="w-4 h-4" />
                        <span>Accept Order</span>
                      </button>
                      <button
                        onClick={() => setRejectingId(order.id)}
                        className="px-4 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 font-bold text-xs flex items-center gap-1.5"
                      >
                        <X className="w-4 h-4" />
                        <span>Reject with Reason</span>
                      </button>
                    </>
                  )}

                  {isAccepted && (
                    <button
                      onClick={() => handleAction(order.id, "preparing")}
                      className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5"
                    >
                      <PackageCheck className="w-4 h-4" />
                      <span>Start Preparing</span>
                    </button>
                  )}

                  {(isAccepted || isPreparing) && (
                    <button
                      onClick={() => handleAction(order.id, "ready_for_pickup")}
                      className="px-4 py-2 rounded-xl bg-[#C71F2D] hover:bg-[#A81925] text-white font-bold text-xs flex items-center gap-1.5"
                    >
                      <Truck className="w-4 h-4" />
                      <span>Mark Ready for Pickup</span>
                    </button>
                  )}

                  {isReady && (
                    <span className="text-xs font-bold text-emerald-700 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" />
                      <span>Ready for Pickup — Delivery dispatch triggered</span>
                    </span>
                  )}
                </div>

                {rejectingId === order.id && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row gap-2 text-xs">
                    <input
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
                      placeholder="Enter required rejection reason (e.g. Item out of stock)"
                      className="flex-1 px-3 py-2 rounded-lg border border-red-200 bg-white"
                    />
                    <button
                      onClick={() => handleAction(order.id, "reject", rejectReason)}
                      className="px-4 py-2 rounded-lg bg-red-700 text-white font-bold"
                    >
                      Confirm Reject
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
