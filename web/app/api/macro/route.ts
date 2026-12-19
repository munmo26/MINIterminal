import { NextResponse } from "next/server";
import { getMacroRatesHistory } from "@/lib/queries";

export async function GET() {
  try {
    const payload = await getMacroRatesHistory();
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load macro rates";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}