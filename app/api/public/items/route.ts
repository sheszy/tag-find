import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  getBearerToken,
  getSupabaseUser,
  hashOwnerToken,
  hashRateLimitKey,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

type NewItemBody = {
  ownerToken?: string;
  name?: string;
  category?: string;
  owner?: string;
  contact?: string;
  reward?: string;
  message?: string;
  offlineInstructions?: string;
  legacyId?: string;
  isLost?: boolean;
  coinBounty?: number;
};

const textWithin = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit;
const legacyIdPattern = /^[a-zA-Z0-9._-]{1,120}$/;

export async function POST(request: Request) {
  let body: NewItemBody;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as NewItemBody;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  if (
    !textWithin(body.name, 120) || !body.name.trim() ||
    !textWithin(body.category, 60) ||
    !textWithin(body.owner, 120) || !body.owner.trim() ||
    !textWithin(body.contact, 240) ||
    !textWithin(body.reward, 120) ||
    !textWithin(body.message, 500) ||
    !textWithin(body.offlineInstructions, 240) ||
    (body.coinBounty !== undefined && (!Number.isSafeInteger(body.coinBounty) || body.coinBounty < 0 || body.coinBounty > 1000000)) ||
    (body.legacyId !== undefined && (
      typeof body.legacyId !== "string" ||
      !legacyIdPattern.test(body.legacyId) ||
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.legacyId)
    )) ||
    typeof body.isLost !== "boolean" ||
    typeof body.ownerToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(body.ownerToken)
  ) {
    return NextResponse.json({ error: "Item details are missing or exceed allowed limits." }, { status: 400 });
  }

  try {
    const id = crypto.randomUUID();
    const accessToken = getBearerToken(request);
    const owner = accessToken ? await getSupabaseUser(accessToken) : null;
    const coinBounty = body.coinBounty ?? 0;
    if (coinBounty > 0 && !owner) {
      return NextResponse.json({ error: "Sign in before offering a coin bounty." }, { status: 401 });
    }
    const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const clientAddress = request.headers.get("x-real-ip") || forwardedFor || "unknown";
    await supabaseRest<boolean>("rpc/check_tag_creation_rate_limit", {
      method: "POST",
      body: JSON.stringify({ p_ip_hash: hashRateLimitKey(`tag-create:${clientAddress}`) }),
    });
    const created = await supabaseRest<Array<{ item_id: string; coins_balance: number | null }>>("rpc/create_tag_item_with_bounty", {
      method: "POST",
      body: JSON.stringify({
        p_item_id: id,
        p_legacy_id: body.legacyId?.trim() || null,
        p_owner_token_hash: hashOwnerToken(body.ownerToken),
        p_name: body.name.trim(),
        p_category: body.category,
        p_owner_name: body.owner.trim(),
        p_contact: body.contact,
        p_reward: body.reward,
        p_message: body.message,
        p_offline_instructions: body.offlineInstructions,
        p_is_lost: body.isLost,
        p_owner_user_id: owner?.id ?? null,
        p_coin_bounty: coinBounty,
      }),
    });
    if (created[0]?.item_id !== id) throw new Error("The cloud service did not confirm the item.");
    return NextResponse.json({
      publicId: id,
      coinBounty,
      coinsBalance: created[0].coins_balance,
    }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not publish this item.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
