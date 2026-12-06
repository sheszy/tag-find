import { NextResponse } from "next/server";
import { adConfig } from "@/config/ads";

export function GET() {
  return NextResponse.json(adConfig, {
    headers: { "Cache-Control": "public, max-age=60, stale-while-revalidate=300" },
  });
}
