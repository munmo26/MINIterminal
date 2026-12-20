import { NextResponse } from "next/server";
import { getMacroRatesHistory } from "@/lib/queries";

export async function GET() {
  const payload = await getMacroRatesHistory();
  return NextResponse.json(payload, {
    headers: {
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}