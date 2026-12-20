import { NextResponse } from "next/server";
import { getSymbolBundle, getValidSymbols } from "@/lib/queries";

const SYMBOL_RE = /^[A-Z0-9.-]{1,10}$/;
const NO_STORE_HEADERS = { "Cache-Control": "no-store, max-age=0" };

export async function GET(
  _req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol } = await context.params;
  let clean: string;
  try {
    clean = decodeURIComponent(symbol).trim().toUpperCase();
  } catch {
    return NextResponse.json(
      { error: "Malformed ticker symbol encoding" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  if (!SYMBOL_RE.test(clean)) {
    return NextResponse.json(
      { error: "Invalid ticker symbol" },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const validSymbols = await getValidSymbols();
    if (!validSymbols.includes(clean)) {
      return NextResponse.json(
        { error: `Symbol '${clean}' not found` },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    const bundle = await getSymbolBundle(clean);
    if (!bundle) {
      return NextResponse.json(
        { error: `Symbol '${clean}' not found` },
        { status: 404, headers: NO_STORE_HEADERS }
      );
    }

    return NextResponse.json(bundle, {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load symbol data" },
      { status: 500, headers: NO_STORE_HEADERS }
    );
  }
}