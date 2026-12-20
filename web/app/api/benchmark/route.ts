import { NextRequest, NextResponse } from "next/server";
import { getBenchmarkSeries } from "@/lib/queries";

const ALLOWED_BENCHMARKS = new Set(["SPY"]);

export async function GET(req: NextRequest) {
  const rawSym = req.nextUrl.searchParams.get("symbol") ?? "SPY";
  const sym = rawSym.trim().toUpperCase().replace(/[^A-Z0-9^.-]/g, "") || "SPY";

  if (!ALLOWED_BENCHMARKS.has(sym)) {
    return NextResponse.json(
      { error: `Unsupported benchmark symbol: ${sym}` },
      { status: 400, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }

  try {
    const payload = await getBenchmarkSeries(sym);
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load benchmark series" },
      { status: 500, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  }
}