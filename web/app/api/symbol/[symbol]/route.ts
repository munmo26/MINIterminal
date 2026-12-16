import { NextResponse } from "next/server";
import { getSymbolBundle } from "@/lib/queries";

const SYMBOL_RE = /^[A-Z0-9.-]{1,10}$/;

export async function GET(
  _req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol } = await context.params;
  let clean: string;
  try {
    clean = decodeURIComponent(symbol).trim().toUpperCase();
  } catch {
    return NextResponse.json({ error: "Malformed ticker symbol encoding" }, { status: 400 });
  }

  if (!SYMBOL_RE.test(clean)) {
    return NextResponse.json({ error: "Invalid ticker symbol" }, { status: 400 });
  }

  const bundle = await getSymbolBundle(clean);
  if (!bundle) {
    return NextResponse.json({ error: `Symbol '${clean}' not found` }, { status: 404 });
  }

  return NextResponse.json(bundle, {
    headers: {
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}