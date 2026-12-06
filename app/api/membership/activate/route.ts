import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseRest } from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

function isAuthorized(request: Request, secret: string) {
  const supplied = request.headers.get("x-membership-admin-key") || "";
  const expectedBuffer = Buffer.from(secret);
  const suppliedBuffer = Buffer.from(supplied);
  return expectedBuffer.length === suppliedBuffer.length && timingSafeEqual(expectedBuffer, suppliedBuffer);
}

export async function POST(request: Request) {
  const adminKey = process.env.MEMBERSHIP_ADMIN_KEY;
  if (!adminKey) {
    return NextResponse.json({ error: "Manual membership activation is not configured." }, { status: 503 });
  }
  if (!isAuthorized(request, adminKey)) {
    return NextResponse.json({ error: "Not authorized to activate memberships." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  const { userId, tier = "member", durationDays = 30 } = body as Record<string, unknown>;
  if (typeof userId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userId)
    || typeof tier !== "string" || !/^[a-z0-9_-]{1,32}$/.test(tier)
    || typeof durationDays !== "number" || !Number.isInteger(durationDays) || durationDays < 1 || durationDays > 3660) {
    return NextResponse.json({ error: "Provide a valid user ID, membership tier, and duration." }, { status: 400 });
  }

  try {
    const expiresAt = new Date(Date.now() + durationDays * 86400000).toISOString();
    const query = new URLSearchParams({ user_id: `eq.${userId}`, select: "user_id" });
    const updated = await supabaseRest<Array<{ user_id: string }>>(`tag_profiles?${query}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        is_member: true,
        membership_tier: tier,
        membership_expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      }),
    });
    if (!updated[0]) {
      return NextResponse.json({ error: "The requested Locatelly profile was not found." }, { status: 404 });
    }
    return NextResponse.json({ activated: true, userId, tier, expiresAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not activate membership.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
