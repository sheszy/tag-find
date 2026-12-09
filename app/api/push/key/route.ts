import { NextResponse } from "next/server";
import { configureVapid } from "@/lib/Locatelly-push";

export async function GET() {
  try {
    const { publicKey } = configureVapid();
    return NextResponse.json({ publicKey });
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : "Nearby push alerts could not be configured on this server.";
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
