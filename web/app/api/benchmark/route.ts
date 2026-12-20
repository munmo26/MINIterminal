import { NextRequest, NextResponse } from "next/server";
import { getBenchmarkSeries } from "@/lib/queries";

export async function GET(req: NextRequest) {
  try {
    const rawSym = req.nextUrl.searchParams.get("symbol") ?? "SPY";
    const sym = rawSym.trim().toUpperCase().replace(/[^A-Z0-9^.-]/g, "") || "SPY";
    const payload = await getBenchmarkSeries(sym);
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to load benchmark series";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}