import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  requireSupabaseUser,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const user = await requireSupabaseUser(request);
    const result = await supabaseRest<Array<{
      claimed: boolean;
      coins: number;
      coins_awarded: number;
      checkin_streak: number;
      next_checkin_at: string | null;
    }>>("rpc/claim_tag_daily_checkin", {
      method: "POST",
      body: JSON.stringify({ p_user_id: user.id }),
    });
    const row = result[0];
    if (!row) throw new Error("Supabase returned no daily check-in result.");
    if (!row.claimed) {
      return NextResponse.json({ error: "A check-in is not available yet.", ...row }, { status: 409 });
    }
    return NextResponse.json(row);
  } catch (error) {
    const databaseCode = error instanceof SupabaseRequestError ? error.code : undefined;
    const message = databaseCode === "42501"
      ? "Supabase denied the check-in operation. Apply the daily check-in migration and verify the service-role function grant."
      : databaseCode === "23505"
        ? "A check-in is already recorded for this 24-hour period. Refresh your account balance."
        : error instanceof Error ? error.message : "Could not claim your daily check-in.";
    const status = databaseCode === "23505" ? 409
      : error instanceof BackendNotConfiguredError ? 503
        : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({ error: message }, { status });
  }
}
