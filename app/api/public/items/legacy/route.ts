import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  hashOwnerToken,
  hashRateLimitKey,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

type LegacyItemBody = {
  legacyId?: unknown;
  ownerToken?: unknown;
  name?: unknown;
  category?: unknown;
  owner?: unknown;
  contact?: unknown;
  reward?: unknown;
  message?: unknown;
  offlineInstructions?: unknown;
  isLost?: unknown;
};

type LegacyItemRow = {
  id: string;
  owner_token_hash: string;
};

const legacyIdPattern = /^[a-zA-Z0-9._-]{1,120}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidBody(body: LegacyItemBody): body is LegacyItemBody & {
  legacyId: string;
  ownerToken: string;
  name: string;
  category: string;
  owner: string;
  contact: string;
  reward: string;
  message: string;
  offlineInstructions: string;
  isLost: boolean;
} {
  return typeof body.legacyId === "string" && legacyIdPattern.test(body.legacyId) && !uuidPattern.test(body.legacyId)
    && typeof body.ownerToken === "string" && /^[a-f0-9]{64}$/.test(body.ownerToken)
    && typeof body.name === "string" && body.name.trim().length > 0 && body.name.length <= 120
    && typeof body.category === "string" && body.category.length <= 60
    && typeof body.owner === "string" && body.owner.trim().length > 0 && body.owner.length <= 120
    && typeof body.contact === "string" && body.contact.length <= 240
    && typeof body.reward === "string" && body.reward.length <= 120
    && typeof body.message === "string" && body.message.length <= 500
    && typeof body.offlineInstructions === "string" && body.offlineInstructions.length <= 240
    && typeof body.isLost === "boolean";
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Could not sync this older tag.";
  const status = error instanceof BackendNotConfiguredError ? 503
    : error instanceof SupabaseRequestError ? error.status : 502;
  return NextResponse.json({ error: message }, { status });
}

export async function POST(request: Request) {
  let body: LegacyItemBody;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as LegacyItemBody;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (!isValidBody(body)) {
    return NextResponse.json({ error: "Older tag details are missing or exceed allowed limits." }, { status: 400 });
  }

  const ownerTokenHash = hashOwnerToken(body.ownerToken);
  const existingQuery = new URLSearchParams({
    legacy_id: `eq.${body.legacyId}`,
    select: "id,owner_token_hash",
    limit: "1",
  });

  try {
    const existing = await supabaseRest<LegacyItemRow[]>(`tag_items?${existingQuery}`);
    if (existing[0]) {
      if (existing[0].owner_token_hash !== ownerTokenHash) {
        return NextResponse.json({ error: "This older tag is already linked to another owner key." }, { status: 403 });
      }
      const updateQuery = new URLSearchParams({
        id: `eq.${existing[0].id}`,
        owner_token_hash: `eq.${ownerTokenHash}`,
      });
      await supabaseRest(`tag_items?${updateQuery}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          name: body.name.trim(),
          category: body.category,
          owner_name: body.owner.trim(),
          contact: body.contact,
          reward: body.reward,
          message: body.message,
          offline_instructions: body.offlineInstructions,
          is_lost: body.isLost,
        }),
      });
      return NextResponse.json({ publicId: existing[0].id });
    }

    const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const clientAddress = request.headers.get("x-real-ip") || forwardedFor || "unknown";
    await supabaseRest<boolean>("rpc/check_tag_creation_rate_limit", {
      method: "POST",
      body: JSON.stringify({ p_ip_hash: hashRateLimitKey(`tag-create:${clientAddress}`) }),
    });

    const publicId = await supabaseRest<string>("rpc/register_legacy_tag", {
      method: "POST",
      body: JSON.stringify({
        p_legacy_id: body.legacyId,
        p_owner_token_hash: ownerTokenHash,
        p_name: body.name.trim(),
        p_category: body.category,
        p_owner_name: body.owner.trim(),
        p_contact: body.contact,
        p_reward: body.reward,
        p_message: body.message,
        p_offline_instructions: body.offlineInstructions,
        p_is_lost: body.isLost,
      }),
    });
    if (!uuidPattern.test(publicId)) throw new Error("The cloud service did not return a valid tag ID.");
    return NextResponse.json({ publicId }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
