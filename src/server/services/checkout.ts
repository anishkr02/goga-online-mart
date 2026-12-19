import "server-only";
import crypto from "crypto";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/server/auth/session";
import {
  createGatewayOrderAdapter,
  isPaymentGatewayConfigured,
} from "@/server/integrations/payments";

export interface CheckoutItemInput {
  product_id: string;
  quantity: number;
}

export interface CheckoutAddressInput {
  recipient_name: string;
  phone_number: string;
  address_line1: string;
  area_colony: string;
  landmark?: string;
  pincode?: string;
}

export interface CreateUpiOrderResult {
  mode: "supabase" | "mock";
  orderId: string;
  orderNumber: string;
  shopOrderId: string;
  shopOrderNumber: string;
  shopId: string;
  shopName: string;
  paymentId: string;
  gateway: "mock" | "razorpay";
  gatewayOrderId: string;
  isLiveGateway: boolean;
  breakdown: {
    subtotalAmount: number;
    deliveryFee: number;
    platformFee: number;
    totalPayable: number;
    sellerPayableAmount: number;
    driverPayoutAmount: number;
    adminMarginAmount: number;
  };
}

function roundMoney(n: number): number {
  return Math.round(n * 100) / 100;
}

function generateOrderNumber(prefix: string): string {
  const rand = crypto.randomInt(100000, 999999);
  return `${prefix}-${rand}`;
}

export async function createUpiCheckoutOrder(params: {
  customerUserId: string;
  customerPhone: string;
  customerName: string;
  items: CheckoutItemInput[];
  address: CheckoutAddressInput;
  notes?: string;
}): Promise<CreateUpiOrderResult> {
  if (!params.items.length) {
    throw new Error("Your cart is empty.");
  }

  if (!isSupabaseConfigured()) {
    throw new Error("Live Supabase is required for server-locked UPI checkout.");
  }

  const admin = createAdminSupabaseClient();
  if (!admin) throw new Error("Admin Supabase client unavailable");

  const productIds = Array.from(new Set(params.items.map((i) => i.product_id)));
  const { data: productRows, error: prodErr } = await admin
    .from("products")
    .select("id, shop_id, name, unit, selling_price, discount_price, stock_quantity, is_active")
    .in("id", productIds);

  if (prodErr) {
    throw new Error(`Failed to verify product prices: ${prodErr.message}`);
  }

  const productMap = new Map((productRows ?? []).map((p) => [p.id, p]));
  const shopIds = new Set<string>();
  let subtotalAmount = 0;

  const verifiedItems: Array<{
    product_id: string;
    product_name: string;
    unit: string;
    unit_price: number;
    quantity: number;
    total_price: number;
    stock_quantity: number;
  }> = [];

  for (const item of params.items) {
    const qty = Math.max(1, Math.floor(item.quantity));
    const dbProd = productMap.get(item.product_id);
    if (!dbProd || !dbProd.is_active) {
      throw new Error("One or more items in your cart are no longer available.");
    }
    if (Number(dbProd.stock_quantity) < qty) {
      throw new Error(`Insufficient stock for ${dbProd.name}.`);
    }

    shopIds.add(dbProd.shop_id);
    const effectivePrice =
      dbProd.discount_price !== null && Number(dbProd.discount_price) > 0
        ? Number(dbProd.discount_price)
        : Number(dbProd.selling_price);
    const lineTotal = roundMoney(effectivePrice * qty);
    subtotalAmount = roundMoney(subtotalAmount + lineTotal);

    verifiedItems.push({
      product_id: dbProd.id,
      product_name: dbProd.name,
      unit: dbProd.unit,
      unit_price: effectivePrice,
      quantity: qty,
      total_price: lineTotal,
      stock_quantity: Number(dbProd.stock_quantity),
    });
  }

  if (shopIds.size !== 1) {
    throw new Error("Checkout supports items from one active shop at a time.");
  }

  const shopId = Array.from(shopIds)[0];
  const { data: shopRow, error: shopErr } = await admin
    .from("shops")
    .select("id, shop_name, commission_pct, status")
    .eq("id", shopId)
    .single();

  if (shopErr || !shopRow) {
    throw new Error("Selected shop was not found.");
  }
  if (shopRow.status === "closed" || shopRow.status === "suspended") {
    throw new Error(`${shopRow.shop_name} is currently not accepting orders.`);
  }

  const deliveryFee = subtotalAmount >= 499 ? 20 : 35;
  const platformFee = 5;
  const totalPayable = roundMoney(subtotalAmount + deliveryFee + platformFee);

  const commissionPct = Number(shopRow.commission_pct ?? 0);
  const platformCommissionAmount = roundMoney((subtotalAmount * commissionPct) / 100);
  const sellerPayableAmount = roundMoney(subtotalAmount - platformCommissionAmount);
  const driverPayoutAmount = roundMoney(Math.max(deliveryFee - 5, 20));
  const adminMarginAmount = roundMoney(
    totalPayable - sellerPayableAmount - driverPayoutAmount
  );

  // Ensure customer profile + customer row + delivery address exist
  await admin.from("customers").upsert(
    { user_id: params.customerUserId },
    { onConflict: "user_id" }
  );

  const { data: addrRow, error: addrErr } = await admin
    .from("addresses")
    .insert({
      user_id: params.customerUserId,
      address_type: "Home",
      recipient_name: params.address.recipient_name || params.customerName,
      phone_number: params.address.phone_number || params.customerPhone,
      address_line1: params.address.address_line1,
      area_colony: params.address.area_colony,
      landmark: params.address.landmark || null,
      pincode: params.address.pincode || "787056",
    })
    .select("id")
    .single();

  if (addrErr || !addrRow) {
    throw new Error(`Failed to save delivery address: ${addrErr?.message}`);
  }

  const orderNumber = generateOrderNumber("AVM");
  const shopOrderNumber = `${orderNumber}-S1`;
  const deliveryOtp = String(crypto.randomInt(1000, 9999));

  const { data: orderRow, error: orderErr } = await admin
    .from("orders")
    .insert({
      order_number: orderNumber,
      customer_id: params.customerUserId,
      delivery_address_id: addrRow.id,
      subtotal_amount: subtotalAmount,
      discount_amount: 0,
      delivery_fee: deliveryFee,
      platform_fee: platformFee,
      total_payable: totalPayable,
      notes: params.notes || null,
    })
    .select("id, order_number")
    .single();

  if (orderErr || !orderRow) {
    throw new Error(`Failed to create order: ${orderErr?.message}`);
  }

  const { data: shopOrderRow, error: soErr } = await admin
    .from("shop_orders")
    .insert({
      parent_order_id: orderRow.id,
      shop_order_number: shopOrderNumber,
      shop_id: shopId,
      customer_id: params.customerUserId,
      subtotal_amount: subtotalAmount,
      discount_amount: 0,
      delivery_fee: deliveryFee,
      commission_percentage: commissionPct,
      platform_commission_amount: platformCommissionAmount,
      seller_payable_amount: sellerPayableAmount,
      driver_payout_amount: driverPayoutAmount,
      order_status: "awaiting_payment",
      delivery_otp: deliveryOtp,
    })
    .select("id, shop_order_number")
    .single();

  if (soErr || !shopOrderRow) {
    throw new Error(`Failed to create shop order: ${soErr?.message}`);
  }

  const { error: itemsErr } = await admin.from("order_items").insert(
    verifiedItems.map((it) => ({
      shop_order_id: shopOrderRow.id,
      product_id: it.product_id,
      product_name: it.product_name,
      unit: it.unit,
      unit_price: it.unit_price,
      quantity: it.quantity,
      total_price: it.total_price,
    }))
  );

  if (itemsErr) {
    throw new Error(`Failed to save order items: ${itemsErr.message}`);
  }

  const gatewayOrder = await createGatewayOrderAdapter(orderRow.id, totalPayable);

  const { data: paymentRow, error: payErr } = await admin
    .from("payments")
    .insert({
      order_id: orderRow.id,
      gateway: gatewayOrder.gateway,
      gateway_order_id: gatewayOrder.gatewayOrderId,
      amount: totalPayable,
      currency: "INR",
      payment_method: "upi",
      payment_status: "pending",
      idempotency_key: `pay_${orderRow.id}`,
    })
    .select("id")
    .single();

  if (payErr || !paymentRow) {
    throw new Error(`Failed to initialize payment record: ${payErr?.message}`);
  }

  return {
    mode: "supabase",
    orderId: orderRow.id,
    orderNumber: orderRow.order_number,
    shopOrderId: shopOrderRow.id,
    shopOrderNumber: shopOrderRow.shop_order_number,
    shopId,
    shopName: shopRow.shop_name,
    paymentId: paymentRow.id,
    gateway: gatewayOrder.gateway,
    gatewayOrderId: gatewayOrder.gatewayOrderId,
    isLiveGateway: gatewayOrder.isLiveConfigured,
    breakdown: {
      subtotalAmount,
      deliveryFee,
      platformFee,
      totalPayable,
      sellerPayableAmount,
      driverPayoutAmount,
      adminMarginAmount,
    },
  };
}

export async function confirmUpiPayment(params: {
  orderId: string;
  gatewayPaymentId?: string;
  gatewayOrderId?: string;
  gatewaySignature?: string;
  upiApp?: string;
}): Promise<{
  success: boolean;
  orderId: string;
  shopOrderId: string;
  status: string;
}> {
  const admin = createAdminSupabaseClient();
  if (!admin) throw new Error("Admin Supabase client unavailable");

  if (!isPaymentGatewayConfigured()) {
    // Without a gateway nothing proves the customer paid. Only a private demo may skip that proof.
    if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_PAYMENT_CONFIRMATION !== "true") {
      throw new Error("Payment confirmation is unavailable until a payment gateway is configured.");
    }
  }
  if (isPaymentGatewayConfigured()) {
    const secret = process.env.RAZORPAY_KEY_SECRET || "";
    if (!params.gatewayOrderId || !params.gatewayPaymentId || !params.gatewaySignature) {
      throw new Error("Missing Razorpay UPI payment signature.");
    }
    const expected = crypto
      .createHmac("sha256", secret)
      .update(`${params.gatewayOrderId}|${params.gatewayPaymentId}`)
      .digest("hex");
    if (expected !== params.gatewaySignature) {
      throw new Error("Invalid UPI payment signature.");
    }
  }

  const { data: paymentRow } = await admin
    .from("payments")
    .select("id, payment_status")
    .eq("order_id", params.orderId)
    .maybeSingle();

  if (!paymentRow) {
    throw new Error("Payment record not found for order.");
  }

  const { data: shopOrder } = await admin
    .from("shop_orders")
    .select("id, order_status")
    .eq("parent_order_id", params.orderId)
    .single();

  if (!shopOrder) {
    throw new Error("Shop order not found.");
  }

  if (paymentRow.payment_status === "successful" && shopOrder.order_status !== "awaiting_payment") {
    return {
      success: true,
      orderId: params.orderId,
      shopOrderId: shopOrder.id,
      status: shopOrder.order_status,
    };
  }

  const paymentRef = params.gatewayPaymentId || `upi_test_${Date.now()}`;

  await admin
    .from("payments")
    .update({
      payment_status: "successful",
      gateway_payment_id: paymentRef,
      payment_method: params.upiApp || "upi",
    })
    .eq("id", paymentRow.id);

  await admin.from("payment_events").upsert(
    {
      payment_id: paymentRow.id,
      gateway_event_id: `evt_${paymentRef}`,
      event_type: "payment.captured",
      payload: {
        order_id: params.orderId,
        upi_app: params.upiApp || "upi",
        gateway_payment_id: paymentRef,
      },
    },
    { onConflict: "gateway_event_id" }
  );

  const deadline = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  await admin
    .from("shop_orders")
    .update({
      order_status: "awaiting_seller",
      seller_response_deadline: deadline,
    })
    .eq("id", shopOrder.id)
    .eq("order_status", "awaiting_payment");

  // Deduct stock quantities
  const { data: items } = await admin
    .from("order_items")
    .select("product_id, quantity")
    .eq("shop_order_id", shopOrder.id);

  for (const it of items ?? []) {
    const { data: prod } = await admin
      .from("products")
      .select("stock_quantity")
      .eq("id", it.product_id)
      .maybeSingle();
    if (prod) {
      const nextStock = Math.max(0, Number(prod.stock_quantity) - Number(it.quantity));
      await admin
        .from("products")
        .update({ stock_quantity: nextStock })
        .eq("id", it.product_id);
    }
  }

  return {
    success: true,
    orderId: params.orderId,
    shopOrderId: shopOrder.id,
    status: "awaiting_seller",
  };
}

export async function creditOrderLedgersOnDelivery(shopOrderId: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const admin = createAdminSupabaseClient();
  if (!admin) return;

  const { data: so } = await admin
    .from("shop_orders")
    .select("id, shop_id, shop_order_number, seller_payable_amount, driver_payout_amount, order_status")
    .eq("id", shopOrderId)
    .maybeSingle();

  if (!so || so.order_status !== "delivered") return;

  // Idempotent seller_ledger credit
  const { data: existingSellerLedger } = await admin
    .from("seller_ledger")
    .select("id")
    .eq("shop_order_id", shopOrderId)
    .eq("category", "order_sale")
    .maybeSingle();

  if (!existingSellerLedger && Number(so.seller_payable_amount) > 0) {
    await admin.from("seller_ledger").insert({
      shop_id: so.shop_id,
      shop_order_id: shopOrderId,
      entry_type: "credit",
      amount: Number(so.seller_payable_amount),
      category: "order_sale",
      description: `UPI sale earnings for ${so.shop_order_number}`,
    });
  }

  // Idempotent delivery_ledger credit if a driver assignment exists
  const { data: assignment } = await admin
    .from("delivery_assignments")
    .select("id, driver_id")
    .eq("shop_order_id", shopOrderId)
    .maybeSingle();

  if (assignment?.driver_id && Number(so.driver_payout_amount) > 0) {
    const { data: existingDriverLedger } = await admin
      .from("delivery_ledger")
      .select("id")
      .eq("shop_order_id", shopOrderId)
      .eq("category", "delivery_earning")
      .maybeSingle();

    if (!existingDriverLedger) {
      await admin.from("delivery_ledger").insert({
        driver_id: assignment.driver_id,
        delivery_assignment_id: assignment.id,
        shop_order_id: shopOrderId,
        entry_type: "credit",
        amount: Number(so.driver_payout_amount),
        category: "delivery_earning",
        description: `Delivery payout for ${so.shop_order_number}`,
      });
    }
  }
}
