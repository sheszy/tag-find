import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import {
  BackendNotConfiguredError,
  getBearerToken,
  getSupabaseUser,
  hashOwnerToken,
  hasValidOwnerToken,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

type ClaimRow = {
  id: string;
  item_id: string;
  finder_user_id: string | null;
  finder_token_hash: string | null;
  closed_at: string | null;
};

type MessageRow = {
  id: string;
  claim_session_id: string;
  sender_user_id: string | null;
  sender_role: "owner" | "finder";
  body: string;
  created_at: string;
};

type PendingClaimRow = {
  legacy_item_id: string;
  claim_session_id: string;
  finder_user_id: string | null;
  finder_token_hash: string;
};

type PendingMessageRow = {
  id: string;
  claim_session_id: string;
  sender_role: "finder";
  body: string;
  created_at: string;
};

type AuthorizedClaim = {
  claim: ClaimRow;
  senderRole: "owner" | "finder";
  senderUserId: string | null;
  pending: boolean;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hasFinderCapability(token: string, claim: ClaimRow): boolean {
  if (!claim.finder_token_hash || !/^[a-f0-9]{64}$/i.test(claim.finder_token_hash)) return false;
  const tokenHash = Buffer.from(hashOwnerToken(token), "hex");
  const claimHash = Buffer.from(claim.finder_token_hash, "hex");
  return timingSafeEqual(tokenHash, claimHash);
}

async function authorizeClaim(request: Request, itemId: string, claimId: string): Promise<AuthorizedClaim> {
  const token = getBearerToken(request);
  if (!token) throw new SupabaseRequestError("Sign in or provide item owner access to open this chat.", 401);

  const claimQuery = new URLSearchParams({
    id: `eq.${claimId}`,
    item_id: `eq.${itemId}`,
    select: "id,item_id,finder_user_id,finder_token_hash,closed_at",
    limit: "1",
  });
  const claims = await supabaseRest<ClaimRow[]>(`tag_claim_sessions?${claimQuery}`);
  let claim = claims[0];
  let pending = false;
  if (!claim) {
    const pendingQuery = new URLSearchParams({
      legacy_item_id: `eq.${itemId}`,
      claim_session_id: `eq.${claimId}`,
      select: "legacy_item_id,claim_session_id,finder_user_id,finder_token_hash",
      limit: "1",
    });
    const pendingClaims = await supabaseRest<PendingClaimRow[]>(`legacy_pending_reports?${pendingQuery}`);
    const pendingClaim = pendingClaims[0];
    if (!pendingClaim) throw new SupabaseRequestError("Claim not found.", 404);
    claim = {
      id: pendingClaim.claim_session_id,
      item_id: pendingClaim.legacy_item_id,
      finder_user_id: pendingClaim.finder_user_id,
      finder_token_hash: pendingClaim.finder_token_hash,
      closed_at: null,
    };
    pending = true;
  }

  if (hasValidOwnerToken(token)) {
    const ownerQuery = new URLSearchParams({
      id: `eq.${itemId}`,
      owner_token_hash: `eq.${hashOwnerToken(token)}`,
      select: "id",
      limit: "1",
    });
    const owners = await supabaseRest<Array<{ id: string }>>(`tag_items?${ownerQuery}`);
    if (owners.length) return { claim, senderRole: "owner" as const, senderUserId: null, pending: false };
  }

  if (hasFinderCapability(token, claim)) {
    return { claim, senderRole: "finder" as const, senderUserId: claim.finder_user_id, pending };
  }

  const user = await getSupabaseUser(token);
  if (claim.finder_user_id !== user.id) {
    throw new SupabaseRequestError("This chat belongs to another finder account.", 403);
  }
  return { claim, senderRole: "finder" as const, senderUserId: user.id, pending };
}

function errorResponse(error: unknown) {
  const message = error instanceof Error ? error.message : "Could not access this chat.";
  const status = error instanceof BackendNotConfiguredError ? 503
    : error instanceof SupabaseRequestError ? error.status : 502;
  return NextResponse.json({ error: message }, { status });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; claimId: string }> },
) {
  const { id, claimId } = await params;
  if (!uuidPattern.test(id) || !uuidPattern.test(claimId)) {
    return NextResponse.json({ error: "Claim not found." }, { status: 404 });
  }

  try {
    const { claim, pending } = await authorizeClaim(request, id, claimId);
    const closed = claim.closed_at !== null;
    if (closed) return NextResponse.json({ closed: true, messages: [] });

    if (pending) {
      const pendingMessagesQuery = new URLSearchParams({
        claim_session_id: `eq.${claimId}`,
        select: "id,claim_session_id,sender_role,body,created_at",
        order: "created_at.asc",
        limit: "200",
      });
      const pendingMessages = await supabaseRest<PendingMessageRow[]>(`legacy_pending_messages?${pendingMessagesQuery}`);
      return NextResponse.json({
        closed: false,
        messages: pendingMessages.map(message => ({ ...message, sender_user_id: null })),
      });
    }

    const messagesQuery = new URLSearchParams({
      claim_session_id: `eq.${claimId}`,
      select: "id,claim_session_id,sender_user_id,sender_role,body,created_at",
      order: "created_at.asc",
      limit: "200",
    });
    const messages = await supabaseRest<MessageRow[]>(`messages?${messagesQuery}`);
    return NextResponse.json({ closed: false, messages });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; claimId: string }> },
) {
  const { id, claimId } = await params;
  if (!uuidPattern.test(id) || !uuidPattern.test(claimId)) {
    return NextResponse.json({ error: "Claim not found." }, { status: 404 });
  }

  let body: { message?: unknown };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (typeof body.message !== "string" || body.message.trim().length < 1 || body.message.length > 4000) {
    return NextResponse.json({ error: "Enter a message of at most 4,000 characters." }, { status: 400 });
  }

  try {
    const { claim, senderRole, senderUserId, pending } = await authorizeClaim(request, id, claimId);
    if (claim.closed_at) {
      return NextResponse.json({ error: "This chat is closed because the item was returned." }, { status: 410 });
    }
    if (pending) {
      if (senderRole !== "finder") {
        return NextResponse.json({ error: "The owner chat is available after this tag syncs." }, { status: 409 });
      }
      const pendingResult = await supabaseRest<PendingMessageRow[]>("legacy_pending_messages", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          claim_session_id: claimId,
          sender_role: "finder",
          body: body.message.trim(),
        }),
      });
      if (!pendingResult[0]) throw new Error("Supabase returned no saved message.");
      return NextResponse.json({ message: { ...pendingResult[0], sender_user_id: null } }, { status: 201 });
    }
    const result = await supabaseRest<MessageRow[]>("rpc/send_tag_message", {
      method: "POST",
      body: JSON.stringify({
        p_item_id: id,
        p_claim_session_id: claimId,
        p_sender_role: senderRole,
        p_sender_user_id: senderUserId,
        p_body: body.message.trim(),
      }),
    });
    if (!result[0]) throw new Error("Supabase returned no saved message.");
    return NextResponse.json({ message: result[0] }, { status: 201 });
  } catch (error) {
    return errorResponse(error);
  }
}
