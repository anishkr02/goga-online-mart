import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { isSupabaseConfigured } from "@/server/auth/session";
import {
  ACTIVE_SHOP_COOKIE,
  getSellerSession,
  getWebsiteSession,
  SELLER_SESSION_COOKIE,
  SellerSessionPayload,
  signSessionPayload,
  verifyShopCredentials,
} from "@/server/auth/shop-credentials";

const loginPayloadSchema = z.object({
  action: z.literal("login"),
  shop_username: z.string().trim().min(2, "Shop Username / Number is required").max(60),
  password: z.string().min(1, "Password is required").max(100),
});

const logoutPayloadSchema = z.object({
  action: z.literal("logout"),
});

const postSchema = z.discriminatedUnion("action", [
  loginPayloadSchema,
  logoutPayloadSchema,
]);

export async function GET() {
  try {
    const [websiteSession, sellerSession] = await Promise.all([
      getWebsiteSession(),
      getSellerSession(),
    ]);

    const mode = isSupabaseConfigured() ? "supabase" : "mock";

    if (!sellerSession) {
      return NextResponse.json({
        mode,
        websiteAuthenticated: Boolean(websiteSession),
        phoneNumber: websiteSession?.phoneNumber ?? null,
        authenticated: false,
        activeShopId: null,
        shops: [],
      });
    }

    return NextResponse.json({
      mode,
      websiteAuthenticated: Boolean(websiteSession),
      phoneNumber: websiteSession?.phoneNumber ?? sellerSession.phoneNumber,
      authenticated: true,
      activeShopId: sellerSession.shopId,
      shops: [
        {
          id: sellerSession.shopId,
          shop_code: sellerSession.shopCode,
          shop_name: sellerSession.shopName,
          shop_username: sellerSession.shopUsername,
        },
      ],
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to resolve seller session";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = postSchema.parse(json);

    if (parsed.action === "logout") {
      const res = NextResponse.json({ success: true, redirectTo: "/seller/login" });
      res.cookies.delete(SELLER_SESSION_COOKIE);
      res.cookies.delete(ACTIVE_SHOP_COOKIE);
      return res;
    }

    const websiteSession = await getWebsiteSession();
    if (!websiteSession) {
      return NextResponse.json(
        {
          error: "Please sign in to the website with your phone number first.",
          requireWebsiteLogin: true,
          redirectTo: "/login?next=/seller/login",
        },
        { status: 401 }
      );
    }

    const matched = await verifyShopCredentials({
      shopUsername: parsed.shop_username,
      rawPassword: parsed.password,
    });

    if (!matched) {
      return NextResponse.json(
        {
          error:
            "Invalid Shop Number / Username or Password. Public seller registration is disabled; please use the credentials issued by NijoMart Admin.",
        },
        { status: 401 }
      );
    }

    const sellerPayload: SellerSessionPayload = {
      shopId: matched.shopId,
      shopCode: matched.shopCode,
      shopUsername: matched.shopUsername,
      shopName: matched.shopName,
      phoneNumber: websiteSession.phoneNumber,
      issuedAt: Date.now(),
    };

    const res = NextResponse.json({
      mode: isSupabaseConfigured() ? "supabase" : "mock",
      authenticated: true,
      activeShopId: matched.shopId,
      shops: [
        {
          id: matched.shopId,
          shop_code: matched.shopCode,
          shop_name: matched.shopName,
          shop_username: matched.shopUsername,
        },
      ],
      redirectTo: "/seller/dashboard",
    });

    res.cookies.set(SELLER_SESSION_COOKIE, signSessionPayload(sellerPayload), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    res.cookies.set(ACTIVE_SHOP_COOKIE, matched.shopId, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    return res;
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json(
        { error: err.issues[0]?.message || "Invalid login payload" },
        { status: 400 }
      );
    }
    const message = err instanceof Error ? err.message : "Seller sign-in failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
