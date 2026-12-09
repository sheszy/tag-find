import { NextResponse } from "next/server";
import {
  BackendNotConfiguredError,
  requireSupabaseUser,
  supabaseRest,
  SupabaseRequestError,
} from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

const PAYMENT_METHODS = new Set(["gcash", "stripe", "paymongo", "other"]);

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid payment reference request." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Invalid payment reference request." }, { status: 400 });
  }

  const { paymentMethod, referenceCode } = body as Record<string, unknown>;
  if (
    typeof paymentMethod !== "string" ||
    !PAYMENT_METHODS.has(paymentMethod) ||
    typeof referenceCode !== "string" ||
    !/^[A-Za-z0-9._/-]{4,128}$/.test(referenceCode.trim())
  ) {
    return NextResponse.json({ error: "Choose a payment method and enter a valid reference code." }, { status: 400 });
  }

  try {
    const user = await requireSupabaseUser(request);
    const rows = await supabaseRest<Array<{ id: string; status: string }>>(
      "tag_membership_requests",
      {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({
          user_id: user.id,
          payment_method: paymentMethod,
          reference_code: referenceCode.trim(),
        }),
      },
    );
    if (!rows[0]) throw new Error("Your payment reference could not be recorded.");
    return NextResponse.json({ requestId: rows[0].id, status: rows[0].status }, { status: 201 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not submit your payment reference.";
    const status = error instanceof BackendNotConfiguredError ? 503
      : error instanceof SupabaseRequestError ? error.status : 502;
    return NextResponse.json({
      error: status === 409
        ? "That payment reference has already been submitted."
        : message,
    }, { status });
  }
}
