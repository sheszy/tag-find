import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  requireSupabaseUser,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

function isDemoEnabled() {
  return process.env.NODE_ENV !== "production" && Boolean(process.env.MEMBERSHIP_DEMO_CODE);
}

function matchesDemoCode(supplied: string, expected: string) {
  const suppliedBuffer = Buffer.from(supplied);
  const expectedBuffer = Buffer.from(expected);
  return suppliedBuffer.length === expectedBuffer.length && timingSafeEqual(suppliedBuffer, expectedBuffer);
}

export async function GET() {
  return NextResponse.json({ enabled: isDemoEnabled() }, {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: Request) {
  if (!isDemoEnabled()) {
    return NextResponse.json({ error: "Demo membership activation is unavailable." }, { status: 404 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Enter the configured demo activation code." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Enter the configured demo activation code." }, { status: 400 });
  }
  const code = (body as Record<string, unknown>).code;
  const expectedCode = process.env.MEMBERSHIP_DEMO_CODE;

  try {
    const user = await requireSupabaseUser(request);
    if (typeof code !== "string" || code.length < 1 || code.length > 128 || !expectedCode || !matchesDemoCode(code, expectedCode)) {
      return NextResponse.json({ error: "The demo activation code is invalid." }, { status: 403 });
    }

    await supabaseRest("tag_profiles?on_conflict=user_id", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates" },
      body: JSON.stringify({ user_id: user.id }),
    });

    const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const query = new URLSearchParams({ user_id: `eq.${user.id}`, select: "user_id" });
    const rows = await supabaseRest<Array<{ user_id: string }>>(`tag_profiles?${query}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({
        is_member: true,
        membership_tier: "demo",
        membership_expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      }),
    });
    if (!rows[0]) throw new Error("Your Locatelly profile could not be updated.");
    return NextResponse.json({ activated: true, expiresAt });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not activate demo membership.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
