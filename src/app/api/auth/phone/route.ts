import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import { indianPhoneSchema } from "@/lib/validators/common";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { isSupabaseConfigured } from "@/server/auth/session";
import {
  ACTIVE_SHOP_COOKIE,
  getWebsiteSession,
  SELLER_SESSION_COOKIE,
  signSessionPayload,
  WEBSITE_SESSION_COOKIE,
  WebsiteSessionPayload,
} from "@/server/auth/shop-credentials";

const phoneLoginSchema = z.object({
  phone_number: indianPhoneSchema,
  full_name: z.string().trim().max(120).optional().or(z.literal("")),
});

export async function GET() {
  const session = await getWebsiteSession();
  return NextResponse.json({
    authenticated: Boolean(session),
    user: session
      ? {
          userId: session.userId,
          phoneNumber: session.phoneNumber,
          fullName: session.fullName,
          role: session.role,
        }
      : null,
  });
}

export async function POST(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = phoneLoginSchema.parse(json);

    let userId = `mock-${parsed.phone_number.replace(/\D/g, "")}`;
    let fullName = parsed.full_name?.trim() || "Gogamukh Customer";
    let role = "customer";

    if (isSupabaseConfigured()) {
      const admin = createAdminSupabaseClient();
      if (!admin) throw new Error("Admin Supabase client unavailable");

      const { data: existingProfile } = await admin
        .from("profiles")
        .select("id, phone_number, full_name, is_active")
        .eq("phone_number", parsed.phone_number)
        .maybeSingle();

      if (existingProfile) {
        if (!existingProfile.is_active) {
          return NextResponse.json(
            { error: "This account has been deactivated. Please contact NijoMart Admin." },
            { status: 403 }
          );
        }
        userId = existingProfile.id;
        fullName = parsed.full_name?.trim() || existingProfile.full_name || "Gogamukh User";
        if (parsed.full_name?.trim() && parsed.full_name.trim() !== existingProfile.full_name) {
          await admin
            .from("profiles")
            .update({ full_name: parsed.full_name.trim() })
            .eq("id", userId);
        }
      } else {
        userId = crypto.randomUUID();
        const { error: profileErr } = await admin.from("profiles").insert({
          id: userId,
          phone_number: parsed.phone_number,
          full_name: fullName,
          is_active: true,
          is_verified: true,
        });
        if (profileErr) {
          throw new Error(`Failed to create user profile: ${profileErr.message}`);
        }
        await admin.from("user_roles").upsert(
          { user_id: userId, role: "customer", is_active: true },
          { onConflict: "user_id,role" }
        );
      }

      // Optional env-configured super admin bootstrap
      const superAdminPhones = (process.env.SUPER_ADMIN_PHONES || "")
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
      if (superAdminPhones.includes(parsed.phone_number)) {
        await admin.from("user_roles").upsert(
          { user_id: userId, role: "super_admin", is_active: true },
          { onConflict: "user_id,role" }
        );
      }

      const { data: roles } = await admin
        .from("user_roles")
        .select("role")
        .eq("user_id", userId)
        .eq("is_active", true);
      const roleList = (roles ?? []).map((r) => r.role);
      if (roleList.includes("super_admin")) role = "super_admin";
      else if (roleList.includes("seller_owner")) role = "seller_owner";
      else if (roleList.includes("driver")) role = "driver";
    }

    const payload: WebsiteSessionPayload = {
      userId,
      phoneNumber: parsed.phone_number,
      fullName,
      role,
      issuedAt: Date.now(),
    };

    const res = NextResponse.json({
      authenticated: true,
      user: {
        userId,
        phoneNumber: parsed.phone_number,
        fullName,
        role,
      },
    });

    res.cookies.set(WEBSITE_SESSION_COOKIE, signSessionPayload(payload), {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });

    return res;
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json(
        { error: err.issues[0]?.message || "Invalid phone number" },
        { status: 400 }
      );
    }
    const message = err instanceof Error ? err.message : "Failed to sign in with phone";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE() {
  const res = NextResponse.json({ success: true });
  res.cookies.delete(WEBSITE_SESSION_COOKIE);
  res.cookies.delete(SELLER_SESSION_COOKIE);
  res.cookies.delete(ACTIVE_SHOP_COOKIE);
  return res;
}
