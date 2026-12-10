import { createHash, randomInt } from "node:crypto";
import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  getBearerToken,
  getSupabaseUser,
  hashOwnerToken,
  hashRateLimitKey,
  hasValidOwnerToken,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

function isValidItemId(value: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isValidItemId(id)) return NextResponse.json({ error: "Item not found." }, { status: 404 });

  let body: { action?: unknown; pin?: unknown; claimSessionId?: unknown; claimToken?: unknown };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  try {
    if (body.action === "generate") {
      const ownerToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
      if (!hasValidOwnerToken(ownerToken)) {
        return NextResponse.json({ error: "Owner authorization required." }, { status: 401 });
      }
      const pin = String(randomInt(1000, 10000));
      const pinHash = createHash("sha256").update(pin).digest("hex");
      const result = await supabaseRest<Array<{ expires_at: string }>>(
        "rpc/issue_tag_handoff_challenge",
        {
          method: "POST",
          body: JSON.stringify({
            p_item_id: id,
            p_owner_token_hash: hashOwnerToken(ownerToken),
            p_pin_hash: pinHash,
          }),
        },
      );
      const expiresAt = result[0]?.expires_at;
      if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) {
        throw new Error("The cloud service did not return a valid PIN expiration time.");
      }
      return NextResponse.json({ pin, expiresAt, expiresInSeconds: 60 }, { status: 201 });
    }

    if (body.action === "verify") {
      const normalizedPin = typeof body.pin === "string"
        ? body.pin.normalize("NFKC").replace(/\s+/g, "")
        : "";
      if (!/^\d{4}$/.test(normalizedPin)) {
        return NextResponse.json({ error: "Enter the 4-digit handoff code." }, { status: 400 });
      }
      if (body.claimSessionId !== undefined
        && (typeof body.claimSessionId !== "string" || !isValidItemId(body.claimSessionId))) {
        return NextResponse.json({ error: "A valid finder chat session is required." }, { status: 400 });
      }
      if (body.claimToken !== undefined
        && (typeof body.claimToken !== "string" || !/^[a-f0-9]{64}$/i.test(body.claimToken))) {
        return NextResponse.json({ error: "The anonymous finder chat credential is invalid." }, { status: 400 });
      }
      const token = getBearerToken(request);
      const isJwt = !!token && token.split(".").length === 3;
      const finder = isJwt && token ? await getSupabaseUser(token) : null;
      const finderCapabilityToken = typeof body.claimToken === "string"
        ? body.claimToken
        : token && !isJwt ? token : null;
      if (!finder && (!body.claimSessionId || !finderCapabilityToken)) {
        return NextResponse.json({ error: "Sign in or open the anonymous finder chat before verifying this return." }, { status: 401 });
      }
      const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
      const clientAddress = request.headers.get("x-real-ip") || forwardedFor || "unknown";
      await supabaseRest<boolean>("rpc/check_tag_handoff_verify_rate_limit", {
        method: "POST",
        body: JSON.stringify({ p_ip_hash: hashRateLimitKey(`handoff-verify:${clientAddress}`) }),
      });
      const pinHash = createHash("sha256").update(normalizedPin).digest("hex");
      const result = await supabaseRest<Array<{
        verified: boolean;
        coins_awarded: number;
        coins_balance: number | null;
        coin_bounty_awarded: number;
        return_verified_at: string | null;
      }>>("rpc/complete_tag_handoff", {
        method: "POST",
        body: JSON.stringify({
          p_item_id: id,
          p_pin_hash: pinHash,
          p_finder_user_id: finder?.id ?? null,
          p_claim_session_id: typeof body.claimSessionId === "string" ? body.claimSessionId : null,
          p_finder_token_hash: finderCapabilityToken ? hashOwnerToken(finderCapabilityToken) : null,
        }),
      });
      if (!result[0]?.verified) {
        return NextResponse.json(
          { error: "The code is incorrect, expired, or already used. Ask the owner for a new code." },
          { status: 400 },
        );
      }
      return NextResponse.json({
        verified: true,
        coinsAwarded: result[0].coins_awarded,
        coinsBalance: result[0].coins_balance,
        coinBountyAwarded: result[0].coin_bounty_awarded,
        returnVerifiedAt: result[0].return_verified_at,
      });
    }

    return NextResponse.json({ error: "A valid handoff action is required." }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not complete the secure handoff.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
