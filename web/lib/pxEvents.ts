import type { FilingRow, InsiderTransactionRow } from "@/lib/types";

export type PxEventKind = "10-K" | "10-Q" | "8K_EARN" | "BUY_P";

export interface PxEventFilters {
  show10K: boolean;
  show10Q: boolean;
  show8K202: boolean;
  showBuyP: boolean;
}

export interface PxEventMarker {
  id: string;
  kind: PxEventKind;
  /** Trading date snapped onto dailySeries so the marker always renders on a valid bar */
  chartDate: string;
  /** Original filing or insider transaction date (YYYY-MM-DD) */
  eventDate: string;
  shortLabel: string;
  title: string;
  detail: string;
  color: string;
  position: "aboveBar" | "belowBar";
  shape: "arrowUp" | "arrowDown" | "circle" | "square";
  secUrl: string | null;
  valueUsd: number | null;
}

export const DEFAULT_PX_EVENT_FILTERS: PxEventFilters = {
  show10K: true,
  show10Q: true,
  show8K202: true,
  showBuyP: true,
};

function fmtCompactUsd(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `$${(abs / 1e3).toFixed(0)}K`;
  return `$${Math.round(abs).toLocaleString("en-US")}`;
}

function daysBetweenIso(a: string, b: string): number {
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return Number.POSITIVE_INFINITY;
  return (mb - ma) / 86400000;
}

/**
 * Snap an event date onto an existing trading date in ascending `tradingDates`.
 * - Exact match -> same date
 * - Weekend/holiday -> first trading day within +5 calendar days
 * - Filed just after the latest price bar (<= 4 days) -> last trading day
 */
function snapToTradingDate(target: string, tradingDates: string[]): string | null {
  const n = tradingDates.length;
  if (n === 0 || !target) return null;

  const first = tradingDates[0];
  const last = tradingDates[n - 1];
  if (target < first) return null;

  if (target > last) {
    return daysBetweenIso(last, target) <= 4 ? last : null;
  }

  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tradingDates[mid] < target) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }

  const candidate = tradingDates[lo];
  if (candidate === target) return candidate;
  return daysBetweenIso(target, candidate) <= 5 ? candidate : null;
}

function buildSecUrl(
  cik: string,
  accessionNumber: string,
  primaryDocument: string | null
): string {
  const cikNum = String(Number.parseInt(cik, 10) || cik);
  const accNoDash = accessionNumber.replaceAll("-", "");
  const base = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}`;
  const cleanDoc = primaryDocument?.trim().replace(/^\/+/, "") || null;
  return cleanDoc ? `${base}/${cleanDoc}` : `${base}/${accessionNumber}-index.htm`;
}

export function buildPxEventMarkers(
  tradingDates: string[],
  filings: FilingRow[] | undefined,
  insiders: InsiderTransactionRow[] | undefined,
  filters: PxEventFilters = DEFAULT_PX_EVENT_FILTERS
): PxEventMarker[] {
  if (!tradingDates || tradingDates.length === 0) return [];

  const markers: PxEventMarker[] = [];

  // 1. Periodic filings (10-K, 10-Q) and Earnings 8-K (Item 2.02)
  for (const f of filings ?? []) {
    const form = f.form.trim().toUpperCase();
    let kind: PxEventKind | null = null;
    if (form === "10-K" && filters.show10K) {
      kind = "10-K";
    } else if (form === "10-Q" && filters.show10Q) {
      kind = "10-Q";
    } else if (
      form === "8-K" &&
      filters.show8K202 &&
      f.items.some((item) => item.trim() === "2.02")
    ) {
      kind = "8K_EARN";
    }

    if (!kind) continue;
    const chartDate = snapToTradingDate(f.filingDate, tradingDates);
    if (!chartDate) continue;

    const secUrl = buildSecUrl(f.cik, f.accessionNumber, f.primaryDocument);
    if (kind === "10-K") {
      markers.push({
        id: `10k-${f.accessionNumber}`,
        kind,
        chartDate,
        eventDate: f.filingDate,
        shortLabel: "10-K",
        title: "SEC Form 10-K (Annual Report)",
        detail: f.reportDate ? `Period end ${f.reportDate}` : `Filed ${f.filingDate}`,
        color: "#f59e0b",
        position: "aboveBar",
        shape: "square",
        secUrl,
        valueUsd: null,
      });
    } else if (kind === "10-Q") {
      markers.push({
        id: `10q-${f.accessionNumber}`,
        kind,
        chartDate,
        eventDate: f.filingDate,
        shortLabel: "10-Q",
        title: "SEC Form 10-Q (Quarterly Report)",
        detail: f.reportDate ? `Period end ${f.reportDate}` : `Filed ${f.filingDate}`,
        color: "#38bdf8",
        position: "aboveBar",
        shape: "circle",
        secUrl,
        valueUsd: null,
      });
    } else {
      markers.push({
        id: `8k202-${f.accessionNumber}`,
        kind,
        chartDate,
        eventDate: f.filingDate,
        shortLabel: "E",
        title: "SEC Form 8-K Item 2.02 (Earnings Release)",
        detail: `Items: ${f.items.join(", ")}`,
        color: "#c084fc",
        position: "aboveBar",
        shape: "circle",
        secUrl,
        valueUsd: null,
      });
    }
  }

  // 2. Insider Open-Market Buys (Code P), aggregated per snapped trading date
  if (filters.showBuyP && insiders && insiders.length > 0) {
    interface BuyBucket {
      chartDate: string;
      eventDate: string;
      totalUsd: number;
      txCount: number;
      insiders: Set<string>;
      topValue: number;
      topSecUrl: string;
    }

    const byDate = new Map<string, BuyBucket>();
    for (const tx of insiders) {
      if (tx.transactionCode.trim().toUpperCase() !== "P") continue;
      const rawDate = tx.transactionDate ?? tx.filingDate;
      const chartDate = snapToTradingDate(rawDate, tradingDates);
      if (!chartDate) continue;

      const val =
        typeof tx.transactionValue === "number" && Number.isFinite(tx.transactionValue)
          ? tx.transactionValue
          : 0;
      const url = buildSecUrl(tx.cik, tx.accessionNumber, tx.primaryDocument);

      const cur = byDate.get(chartDate);
      if (!cur) {
        byDate.set(chartDate, {
          chartDate,
          eventDate: rawDate,
          totalUsd: val,
          txCount: 1,
          insiders: new Set([tx.insiderName.trim()]),
          topValue: val,
          topSecUrl: url,
        });
      } else {
        cur.totalUsd += val;
        cur.txCount += 1;
        cur.insiders.add(tx.insiderName.trim());
        if (val > cur.topValue) {
          cur.topValue = val;
          cur.topSecUrl = url;
        }
      }
    }

    for (const b of byDate.values()) {
      const names = Array.from(b.insiders);
      const who =
        names.length === 1
          ? names[0]
          : `${names[0]} +${names.length - 1} insider${names.length > 2 ? "s" : ""}`;
      const usdText = b.totalUsd > 0 ? fmtCompactUsd(b.totalUsd) : "Open-Mkt";

      markers.push({
        id: `buyp-${b.chartDate}`,
        kind: "BUY_P",
        chartDate: b.chartDate,
        eventDate: b.eventDate,
        shortLabel: names.length > 1 ? `P×${names.length}` : "P",
        title: `Insider Buy (Code P) · ${usdText}`,
        detail: `${who} (${b.txCount} tx)`,
        color: "#10b981",
        position: "belowBar",
        shape: "arrowUp",
        secUrl: b.topSecUrl,
        valueUsd: b.totalUsd > 0 ? b.totalUsd : null,
      });
    }
  }

  // Sort ascending by chartDate (required by lightweight-charts and clean timeline display)
  const KIND_ORDER: Record<PxEventKind, number> = {
    "BUY_P": 0,
    "8K_EARN": 1,
    "10-Q": 2,
    "10-K": 3,
  };
  markers.sort((a, b) => {
    if (a.chartDate !== b.chartDate) return a.chartDate.localeCompare(b.chartDate);
    return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  });

  return markers;
}