import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { BackendNotConfiguredError, getBearerToken, getSupabaseUser, hashOwnerToken, hashRateLimitKey, hasValidOwnerToken, supabaseRest, SupabaseRequestError } from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

type ReportRow = {
  id: string;
  item_id: string;
  note?: string;
  notes?: string;
  coords: string;
  claim_session_id: string | null;
  photo_data_url: string;
  created_at: string;
  ping_count?: number;
  last_pinged_at?: string | null;
};

type FinderReportResponse = Omit<ReportRow, "note" | "notes"> & { notes: string };

type FinderSnapshot = {
  name?: unknown;
  category?: unknown;
  owner?: unknown;
  isLost?: unknown;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const legacyIdPattern = /^[a-zA-Z0-9._-]{1,120}$/;

function isValidCoordinates(value: string): boolean {
  const match = /^(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(value);
  if (!match) return false;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!uuidPattern.test(id) && !legacyIdPattern.test(id)) {
    return NextResponse.json({ error: "Item not found." }, { status: 404 });
  }

  let body: { notes?: unknown; note?: unknown; coords?: unknown; photoDataUrl?: unknown; snapshot?: unknown; isPing?: unknown };
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    body = parsed as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }

  const submittedNotes = body.notes ?? body.note;
  if (
    typeof submittedNotes !== "string" || submittedNotes.trim().length < 2 ||
    submittedNotes.length > 1000 ||
    (body.coords !== undefined && (typeof body.coords !== "string" || (body.coords !== "" && !isValidCoordinates(body.coords)))) ||
    (body.photoDataUrl !== undefined && typeof body.photoDataUrl !== "string") ||
    (body.isPing !== undefined && typeof body.isPing !== "boolean") ||
    (body.snapshot !== undefined && (!body.snapshot || typeof body.snapshot !== "object" || Array.isArray(body.snapshot)))
  ) {
    return NextResponse.json({ error: "Add a short message and valid optional coordinates." }, { status: 400 });
  }

  const photoDataUrl = typeof body.photoDataUrl === "string" ? body.photoDataUrl : "";
  if (photoDataUrl.length > 600000 || (photoDataUrl && !/^data:image\/(?:jpeg|webp|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(photoDataUrl))) {
    return NextResponse.json({ error: "The finder photo is invalid or too large." }, { status: 400 });
  }
  const snapshot = body.snapshot as FinderSnapshot | undefined;

  try {
    let itemId = id;
    let legacyId = "";
    let pendingLegacyItem = false;
    if (!uuidPattern.test(id)) {
      legacyId = id;
      const itemQuery = new URLSearchParams({
        legacy_id: `eq.${id}`,
        select: "id",
        limit: "1",
      });
      const items = await supabaseRest<Array<{ id: string }>>(`tag_items?${itemQuery}`);
      if (items[0]) {
        itemId = items[0].id;
      } else {
        if (
          typeof snapshot?.name !== "string" || !snapshot.name.trim() || snapshot.name.length > 120 ||
          typeof snapshot.owner !== "string" || !snapshot.owner.trim() || snapshot.owner.length > 120 ||
          typeof snapshot.category !== "string" || snapshot.category.length > 60 ||
          typeof snapshot.isLost !== "boolean"
        ) {
          return NextResponse.json({ error: "This QR tag does not contain enough item details to save a finder report." }, { status: 400 });
        }
        pendingLegacyItem = true;
      }
    }

    const accessToken = getBearerToken(request);
    const finder = accessToken ? await getSupabaseUser(accessToken) : null;
    const finderAccessToken = randomBytes(32).toString("hex");
    const forwardedFor = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    const clientAddress = forwardedFor || request.headers.get("x-real-ip") || "unknown";
    const reports = await supabaseRest<ReportRow[]>(
      pendingLegacyItem ? "rpc/submit_pending_legacy_finder_report" : "rpc/submit_finder_report",
      {
        method: "POST",
        body: JSON.stringify(pendingLegacyItem
          ? {
              p_legacy_id: legacyId,
              p_name: snapshot?.name,
              p_category: snapshot?.category,
              p_owner_name: snapshot?.owner,
              p_is_lost: snapshot?.isLost,
              p_notes: submittedNotes.trim(),
              p_coords: typeof body.coords === "string" ? body.coords.trim() : "",
              p_photo_data_url: photoDataUrl,
              p_ip_hash: hashRateLimitKey(`finder-report:${clientAddress}`),
              p_finder_user_id: finder?.id ?? null,
              p_finder_token_hash: hashOwnerToken(finderAccessToken),
              ...(body.isPing === true ? { p_is_ping: true } : {}),
            }
          : {
              p_item_id: itemId,
              p_notes: submittedNotes.trim(),
              p_coords: typeof body.coords === "string" ? body.coords.trim() : "",
              p_photo_data_url: photoDataUrl,
              p_ip_hash: hashRateLimitKey(`finder-report:${clientAddress}`),
              p_finder_user_id: finder?.id ?? null,
              p_finder_token_hash: hashOwnerToken(finderAccessToken),
              ...(body.isPing === true ? { p_is_ping: true } : {}),
            }),
      },
    );
    if (!reports[0]) throw new Error("The cloud service did not return the saved finder report.");
    const report = toFinderReportResponse(reports[0]);
    return NextResponse.json({ report, itemId: reports[0].item_id, finderAccessToken }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not send this finder report.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!uuidPattern.test(id)) {
    return NextResponse.json({ error: "Item not found." }, { status: 404 });
  }

  const ownerToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  if (!hasValidOwnerToken(ownerToken)) {
    return NextResponse.json({ error: "Owner authorization required." }, { status: 401 });
  }

  try {
    const ownerQuery = new URLSearchParams({
      id: `eq.${id}`,
      owner_token_hash: `eq.${hashOwnerToken(ownerToken)}`,
      select: "id",
      limit: "1",
    });
    const ownedItems = await supabaseRest<Array<{ id: string }>>(`tag_items?${ownerQuery}`);
    if (!ownedItems.length) {
      return NextResponse.json({ error: "Owner authorization failed." }, { status: 403 });
    }

    const reportsQuery = new URLSearchParams({
      item_id: `eq.${id}`,
      select: "id,item_id,note,coords,photo_data_url,claim_session_id,created_at,ping_count,last_pinged_at",
      order: "created_at.desc",
      limit: "100",
    });
    const reports = await supabaseRest<ReportRow[]>(`finder_reports?${reportsQuery}`);
    return NextResponse.json({ reports: reports.map(toFinderReportResponse) });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load finder reports.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }

}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!uuidPattern.test(id)) {
    return NextResponse.json({ error: "Item not found." }, { status: 404 });
  }

  const ownerToken = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  if (!hasValidOwnerToken(ownerToken)) {
    return NextResponse.json({ error: "Owner authorization required." }, { status: 401 });
  }

  let reportId: unknown;
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }
    reportId = "reportId" in body ? body.reportId : undefined;
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
  }
  if (typeof reportId !== "string" || !uuidPattern.test(reportId)) {
    return NextResponse.json({ error: "Choose a valid finder report." }, { status: 400 });
  }

  try {
    const result = await supabaseRest<Array<{ deleted: boolean }>>(
      "rpc/delete_owner_finder_report",
      {
        method: "POST",
        body: JSON.stringify({
          p_item_id: id,
          p_report_id: reportId,
          p_owner_token_hash: hashOwnerToken(ownerToken),
        }),
      },
    );
    if (!result[0]?.deleted) {
      return NextResponse.json({ error: "Owner authorization failed." }, { status: 403 });
    }
    return NextResponse.json({ deleted: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not delete the finder report.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }
}

function toFinderReportResponse(row: ReportRow): FinderReportResponse {
  const { note, notes, ...report } = row;
  return { ...report, notes: note ?? notes ?? "" };
}
