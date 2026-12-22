import { timingSafeEqual } from "node:crypto";
import { revalidatePath, revalidateTag } from "next/cache";
import { NextRequest, NextResponse } from "next/server";

const ALLOWED_STATIC_TAGS = new Set(["market-data", "macro-rates"]);
const SYMBOL_RE = /^[A-Z0-9.-]{1,10}$/;

function safeSecretEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function extractToken(request: NextRequest): string | null {
  const auth = request.headers.get("authorization");
  if (auth && auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token) return token;
  }
  const headerToken = request.headers.get("x-revalidate-secret")?.trim();
  return headerToken || null;
}

export async function POST(request: NextRequest) {
  const expectedSecret = process.env.REVALIDATE_SECRET?.trim();
  if (!expectedSecret) {
    return NextResponse.json(
      { ok: false, error: "REVALIDATE_SECRET is not configured on server" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const providedToken = extractToken(request);
  if (!providedToken || !safeSecretEqual(providedToken, expectedSecret)) {
    return NextResponse.json(
      { ok: false, error: "Unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const tagsToPurge = new Set<string>();
  let customRequested = false;

  try {
    const rawBody = await request.text();
    if (rawBody.trim().length > 0) {
      const parsed = JSON.parse(rawBody) as {
        tags?: unknown;
        symbols?: unknown;
      };
      if (Array.isArray(parsed.tags)) {
        for (const item of parsed.tags) {
          if (typeof item !== "string") continue;
          const t = item.trim();
          if (ALLOWED_STATIC_TAGS.has(t)) {
            tagsToPurge.add(t);
            customRequested = true;
          } else if (t.startsWith("symbol-")) {
            const sym = t.slice(7).toUpperCase();
            if (SYMBOL_RE.test(sym)) {
              tagsToPurge.add(`symbol-${sym}`);
              customRequested = true;
            }
          }
        }
      }
      if (Array.isArray(parsed.symbols)) {
        for (const item of parsed.symbols) {
          if (typeof item !== "string") continue;
          const sym = item.trim().toUpperCase();
          if (SYMBOL_RE.test(sym)) {
            tagsToPurge.add(`symbol-${sym}`);
            customRequested = true;
          }
        }
      }
    }
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON payload" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!customRequested) {
    tagsToPurge.add("market-data");
    tagsToPurge.add("macro-rates");
  }

  const revalidatedTags = Array.from(tagsToPurge);
  for (const tag of revalidatedTags) {
    revalidateTag(tag, { expire: 0 });
  }
  revalidatePath("/");

  return NextResponse.json(
    {
      ok: true,
      revalidatedTags,
      revalidatedPaths: ["/"],
      timestamp: new Date().toISOString(),
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
