import { NextResponse } from "next/server";
import { requireSupabaseUser } from "@/lib/Locatelly-backend";

export const runtime = "nodejs";

function getConfiguredPaymentLink() {
  const configuredUrl =
    process.env.MEMBERSHIP_CHECKOUT_URL ||
    process.env.NEXT_PUBLIC_MEMBERSHIP_CHECKOUT_URL;
  if (!configuredUrl) return null;

  let url: URL;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error("Configure a valid HTTPS membership checkout URL.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("The membership checkout URL must use HTTPS and must not contain credentials.");
  }
  return url.toString();
}

export async function POST(request: Request) {
  try {
    const user = await requireSupabaseUser(request);
    const secretKey = process.env.STRIPE_SECRET_KEY;
    const priceId = process.env.STRIPE_MEMBERSHIP_PRICE_ID;
    const appUrl = process.env.NEXT_PUBLIC_APP_URL;
    if (!secretKey || !priceId || !appUrl) {
      const paymentLink = getConfiguredPaymentLink();
      if (paymentLink) return NextResponse.json({ url: paymentLink, provider: "payment-link" });
      return NextResponse.json({
        error: "Online checkout is unavailable. Configure Stripe or a membership checkout URL, or submit a payment reference for manual verification.",
      }, { status: 503 });
    }

    const baseUrl = new URL(appUrl);
    if (baseUrl.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(baseUrl.hostname)) {
      return NextResponse.json({ error: "NEXT_PUBLIC_APP_URL must use HTTPS." }, { status: 500 });
    }
    const form = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      client_reference_id: user.id,
      "metadata[user_id]": user.id,
      "subscription_data[metadata][user_id]": user.id,
      success_url: new URL("/Locatelly-prototype.html?membership=success", baseUrl).toString(),
      cancel_url: new URL("/Locatelly-prototype.html?membership=cancel", baseUrl).toString(),
    });
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form,
      cache: "no-store",
    });
    const result: unknown = await response.json();
    if (!response.ok || !result || typeof result !== "object" || !("url" in result) || typeof result.url !== "string") {
      console.error("Stripe checkout session creation failed:", response.status, result);
      return NextResponse.json({ error: "Could not start membership checkout." }, { status: 502 });
    }
    const checkoutUrl = new URL(result.url);
    if (checkoutUrl.protocol !== "https:" || checkoutUrl.hostname !== "checkout.stripe.com") {
      console.error("Stripe returned an unexpected membership checkout URL.");
      return NextResponse.json({ error: "Could not start membership checkout." }, { status: 502 });
    }
    return NextResponse.json({ url: checkoutUrl.toString(), provider: "stripe" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not start membership checkout.";
    const status = message.startsWith("Sign in") ? 401 : 503;
    return NextResponse.json({ error: message }, { status });
  }
}
