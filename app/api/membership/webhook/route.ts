import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseRest } from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

type StripeEvent = {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
};

function verifyStripeSignature(payload: string, header: string, secret: string) {
  const parts = header.split(",").map((part) => part.split("=", 2));
  const timestamp = parts.find(([key]) => key === "t")?.[1];
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || !/^\d+$/.test(timestamp) || !signatures.length
    || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest();
  return signatures.some((signature) => {
    if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
    const supplied = Buffer.from(signature, "hex");
    return supplied.length === expected.length && timingSafeEqual(supplied, expected);
  });
}

function isUuid(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function unixDate(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? new Date(value * 1000).toISOString()
    : null;
}

export async function POST(request: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const signature = request.headers.get("stripe-signature");
  if (!secret || !signature) {
    return NextResponse.json({ error: "Webhook is not configured." }, { status: 503 });
  }
  const contentLength = Number(request.headers.get("content-length") || 0);
  if (contentLength > 1_000_000) {
    return NextResponse.json({ error: "Webhook payload is too large." }, { status: 413 });
  }
  const rawBody = await request.text();
  if (Buffer.byteLength(rawBody) > 1_000_000) {
    return NextResponse.json({ error: "Webhook payload is too large." }, { status: 413 });
  }
  if (!verifyStripeSignature(rawBody, signature, secret)) {
    return NextResponse.json({ error: "Invalid Stripe webhook signature." }, { status: 400 });
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(rawBody) as StripeEvent;
  } catch {
    return NextResponse.json({ error: "Invalid webhook payload." }, { status: 400 });
  }
  if (!event || typeof event.id !== "string" || typeof event.type !== "string"
    || typeof event.created !== "number" || !Number.isFinite(event.created)
    || !event.data?.object || typeof event.data.object !== "object") {
    return NextResponse.json({ error: "Invalid webhook event." }, { status: 400 });
  }

  const object = event.data.object;
  let userId: unknown;
  let providerId: unknown;
  let status: "active" | "inactive" | null = null;
  let expiresAt: string | null = null;
  if (event.type === "customer.subscription.created"
    || event.type === "customer.subscription.updated"
    || event.type === "customer.subscription.deleted") {
    const metadata = object.metadata;
    userId = metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>).user_id : null;
    providerId = object.id;
    const subscriptionStatus = object.status;
    status = event.type !== "customer.subscription.deleted"
      && (subscriptionStatus === "active" || subscriptionStatus === "trialing")
      ? "active" : "inactive";
    expiresAt = unixDate(object.current_period_end);
  }
  if (status === "active" && !expiresAt) {
    console.error("Stripe subscription event did not include a valid current period end:", event.id);
    return NextResponse.json({ error: "Subscription expiry was missing from the event." }, { status: 502 });
  }
  if (status && isUuid(userId) && typeof providerId === "string") {
    await supabaseRest("rpc/process_tag_membership_event", {
      method: "POST",
      body: JSON.stringify({
        p_event_id: event.id,
        p_user_id: userId,
        p_provider_subscription_id: providerId,
        p_status: status,
        p_expires_at: expiresAt,
        p_provider_created_at: unixDate(event.created),
      }),
    });
  }
  return NextResponse.json({ received: true });
}
