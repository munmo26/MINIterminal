import type {
  BenchmarkPayload,
  DailySeriesPoint,
  FilingRow,
  InsiderTransactionRow,
  SymbolBundle,
} from "@/lib/types";

export type EventStudySourceMode = "CF" | "GPTR";

export type EventStudyType =
  | "EARN_8K"
  | "EXEC_502"
  | "FORM_10K"
  | "BUY_P_DISC"
  | "BUY_P_ALL"
  | "SELL_DISC";

export type AbnormalReturnModel = "MARKET_ADJ" | "OLS";
export type AggregationMethod = "CAR" | "BHAR";
export type PriceBasis = "ADJ" | "CLOSE";
export type ShockFilter = "ALL" | "POS" | "NEG";

export interface EventStudyOptions {
  eventType: EventStudyType;
  model: AbnormalReturnModel;
  aggMethod: AggregationMethod;
  priceBasis: PriceBasis;
  shockFilter: ShockFilter;
}

export interface EventStudyItem {
  id: string;
  eventDate: string;
  snappedDate: string;
  secondaryDate: string | null;
  label: string;
  detail: string;
  secUrl: string | null;
  mergedCount: number;
  valueUsd: number | null;
  insiderCount: number | null;
  isCluster: boolean;
  has10b51: boolean;
  betaEst: number | null;
  alphaEstDaily: number | null;
  ar01: number | null;
  arDrift5: number | null;
  arDrift20: number | null;
  ar020: number | null;
  arDrift60: number | null;
  stock01: number | null;
  bench01: number | null;
  /** Relative path from offset -5..+20 (length 26), cumulative abnormal return */
  relCumPath: (number | null)[];
}

export interface WindowSummary {
  n: number;
  mean: number | null;
  median: number | null;
  absMean: number | null;
  hitRate: number | null;
  std: number | null;
  tStat: number | null;
  lowN: boolean;
}

export interface CaarPoint {
  offset: number;
  allMean: number | null;
  allN: number;
  posMean: number | null;
  posN: number;
  negMean: number | null;
  negN: number;
}

export interface EventStudyResult {
  symbol: string;
  benchmarkSymbol: string;
  options: EventStudyOptions;
  totalCandidates: number;
  excludedOutOfRange: number;
  excludedOlsInsufficient: number;
  events: EventStudyItem[];
  filteredEvents: EventStudyItem[];
  summary: {
    ar01: WindowSummary;
    arDrift5: WindowSummary;
    arDrift20: WindowSummary;
    ar020: WindowSummary;
    arDrift60: WindowSummary;
  };
  posShock: {
    count: number;
    ar01: WindowSummary;
    arDrift5: WindowSummary;
    arDrift20: WindowSummary;
  };
  negShock: {
    count: number;
    ar01: WindowSummary;
    arDrift5: WindowSummary;
    arDrift20: WindowSummary;
  };
  caarPath: CaarPoint[];
}

export const EVENT_TYPE_META: Record<
  EventStudyType,
  { mode: EventStudySourceMode; shortLabel: string; description: string; dedupDays: number }
> = {
  EARN_8K: {
    mode: "CF",
    shortLabel: "8-K 2.02 EARNINGS",
    description: "SEC Form 8-K Item 2.02 earnings releases anchored to filing_date",
    dedupDays: 3,
  },
  EXEC_502: {
    mode: "CF",
    shortLabel: "8-K 5.02 EXEC/BRD",
    description: "SEC Form 8-K Item 5.02 executive & board changes anchored to filing_date",
    dedupDays: 3,
  },
  FORM_10K: {
    mode: "CF",
    shortLabel: "10-K ANNUAL",
    description: "Annual 10-K filings anchored to filing_date",
    dedupDays: 5,
  },
  BUY_P_DISC: {
    mode: "GPTR",
    shortLabel: "BUY P (EX-10b5)",
    description: "Discretionary open-market insider purchases (Code P, non-10b5-1) anchored to filing_date",
    dedupDays: 5,
  },
  BUY_P_ALL: {
    mode: "GPTR",
    shortLabel: "ALL BUY P",
    description: "All open-market insider purchases (Code P, incl. 10b5-1) anchored to filing_date",
    dedupDays: 5,
  },
  SELL_DISC: {
    mode: "GPTR",
    shortLabel: "DISC SELL (S)",
    description: "Discretionary open-market insider sales (Code S, non-10b5-1) anchored to filing_date",
    dedupDays: 5,
  },
};

export const REL_OFFSETS: number[] = Array.from({ length: 26 }, (_, i) => i - 5);

const OLS_EST_START = -150;
const OLS_EST_END = -21;
const OLS_MIN_OBS = 60;

interface RawCandidate {
  id: string;
  eventDate: string;
  secondaryDate: string | null;
  label: string;
  detail: string;
  secUrl: string | null;
  valueUsd: number | null;
  insiderKey: string | null;
  is10b51: boolean;
}

interface MergedCandidate {
  id: string;
  t0Idx: number;
  eventDate: string;
  snappedDate: string;
  secondaryDate: string | null;
  label: string;
  detail: string;
  secUrl: string | null;
  mergedCount: number;
  valueUsd: number | null;
  insiderCount: number | null;
  isCluster: boolean;
  has10b51: boolean;
}

function daysBetweenIso(a: string, b: string): number {
  const ma = Date.parse(a);
  const mb = Date.parse(b);
  if (!Number.isFinite(ma) || !Number.isFinite(mb)) return Number.POSITIVE_INFINITY;
  return (mb - ma) / 86400000;
}

function snapDateIndex(target: string, tradingDates: string[]): number {
  const n = tradingDates.length;
  if (n < 2 || !target) return -1;
  if (target < tradingDates[1] || target > tradingDates[n - 1]) return -1;

  let lo = 1;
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
  if (candidate === target) return lo;
  return daysBetweenIso(target, candidate) <= 5 ? lo : -1;
}

function buildSecDocUrl(
  cik: string,
  accessionNumber: string,
  primaryDocument: string | null
): string | null {
  const cikNum = String(Number.parseInt(cik, 10) || cik).trim();
  const accNoDash = accessionNumber.replaceAll("-", "").trim();
  if (!cikNum || !accNoDash) return null;
  const base = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}`;
  const cleanDoc = primaryDocument?.trim().replace(/^\/+/, "") || null;
  return cleanDoc ? `${base}/${cleanDoc}` : `${base}/${accessionNumber}-index.htm`;
}

function fmtCompactUsd(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(abs / 1e3).toFixed(0)}K`;
  return `$${Math.round(abs).toLocaleString("en-US")}`;
}

function resolveDailyPx(pt: DailySeriesPoint, basis: PriceBasis): number | null {
  const raw = basis === "ADJ" ? (pt.adjClose ?? pt.close) : pt.close;
  return raw !== null && Number.isFinite(raw) && raw > 0 ? raw : null;
}

function extractCandidates(bundle: SymbolBundle, eventType: EventStudyType): RawCandidate[] {
  const out: RawCandidate[] = [];

  if (eventType === "EARN_8K" || eventType === "EXEC_502" || eventType === "FORM_10K") {
    const filings: FilingRow[] = bundle.filings ?? [];
    for (const f of filings) {
      if (!f.filingDate) continue;
      if (eventType === "EARN_8K") {
        if ((f.form === "8-K" || f.form === "8-K/A") && f.items.includes("2.02")) {
          out.push({
            id: f.accessionNumber,
            eventDate: f.filingDate,
            secondaryDate: f.reportDate,
            label: f.form === "8-K/A" ? "8-K/A 2.02" : "8-K 2.02",
            detail: f.reportDate ? `Period ${f.reportDate}` : "Earnings Release",
            secUrl: buildSecDocUrl(f.cik, f.accessionNumber, f.primaryDocument),
            valueUsd: null,
            insiderKey: null,
            is10b51: false,
          });
        }
      } else if (eventType === "EXEC_502") {
        if ((f.form === "8-K" || f.form === "8-K/A") && f.items.includes("5.02")) {
          out.push({
            id: f.accessionNumber,
            eventDate: f.filingDate,
            secondaryDate: f.reportDate,
            label: f.form === "8-K/A" ? "8-K/A 5.02" : "8-K 5.02",
            detail: "Exec / Board Change",
            secUrl: buildSecDocUrl(f.cik, f.accessionNumber, f.primaryDocument),
            valueUsd: null,
            insiderKey: null,
            is10b51: false,
          });
        }
      } else if (eventType === "FORM_10K") {
        if (f.form === "10-K") {
          out.push({
            id: f.accessionNumber,
            eventDate: f.filingDate,
            secondaryDate: f.reportDate,
            label: "10-K",
            detail: f.reportDate ? `FY ${f.reportDate}` : "Annual Report",
            secUrl: buildSecDocUrl(f.cik, f.accessionNumber, f.primaryDocument),
            valueUsd: null,
            insiderKey: null,
            is10b51: false,
          });
        }
      }
    }
    return out;
  }

  const insiders: InsiderTransactionRow[] = bundle.insiders ?? [];
  for (const t of insiders) {
    if (!t.filingDate) continue;
    const code = t.transactionCode.toUpperCase();
    const match =
      (eventType === "BUY_P_DISC" && code === "P" && !t.is10b51) ||
      (eventType === "BUY_P_ALL" && code === "P") ||
      (eventType === "SELL_DISC" && code === "S" && !t.is10b51);

    if (!match) continue;
    const val =
      t.transactionValue !== null && Number.isFinite(t.transactionValue) && t.transactionValue > 0
        ? t.transactionValue
        : 0;
    const normName = t.insiderName.trim().toUpperCase();
    out.push({
      id: `${t.accessionNumber}-${t.transactionIndex}`,
      eventDate: t.filingDate,
      secondaryDate: t.transactionDate,
      label: code === "P" ? (t.is10b51 ? "BUY P (10b5)" : "BUY P") : "SELL DISC",
      detail: t.insiderName.trim() || "Insider",
      secUrl: buildSecDocUrl(t.cik, t.accessionNumber, t.primaryDocument),
      valueUsd: val,
      insiderKey: normName || "INSIDER",
      is10b51: t.is10b51,
    });
  }
  return out;
}

function summarizeValues(vals: (number | null)[]): WindowSummary {
  const clean = vals.filter((v): v is number => v !== null && Number.isFinite(v));
  const n = clean.length;
  if (n === 0) {
    return {
      n: 0,
      mean: null,
      median: null,
      absMean: null,
      hitRate: null,
      std: null,
      tStat: null,
      lowN: true,
    };
  }

  let sum = 0;
  let absSum = 0;
  let posCnt = 0;
  for (const v of clean) {
    sum += v;
    absSum += Math.abs(v);
    if (v > 0) posCnt += 1;
  }
  const mean = sum / n;
  const absMean = absSum / n;
  const hitRate = posCnt / n;

  const sorted = [...clean].sort((a, b) => a - b);
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;

  let std: number | null = null;
  let tStat: number | null = null;
  if (n >= 2) {
    let sq = 0;
    for (const v of clean) {
      const d = v - mean;
      sq += d * d;
    }
    std = Math.sqrt(sq / (n - 1));
    if (n >= 5 && std > 1e-12) {
      tStat = mean / (std / Math.sqrt(n));
    }
  }

  return {
    n,
    mean,
    median,
    absMean,
    hitRate,
    std,
    tStat,
    lowN: n < 5,
  };
}

function estimateOls(
  rStock: number[],
  rBench: number[],
  t0Idx: number
): { alpha: number; beta: number; nEst: number } | null {
  const start = Math.max(1, t0Idx + OLS_EST_START);
  const end = Math.min(rStock.length - 1, t0Idx + OLS_EST_END);
  if (end - start + 1 < OLS_MIN_OBS) return null;

  let n = 0;
  let sumS = 0;
  let sumM = 0;
  for (let i = start; i <= end; i++) {
    const rs = rStock[i];
    const rm = rBench[i];
    if (Number.isFinite(rs) && Number.isFinite(rm)) {
      sumS += rs;
      sumM += rm;
      n += 1;
    }
  }
  if (n < OLS_MIN_OBS) return null;

  const meanS = sumS / n;
  const meanM = sumM / n;
  let cov = 0;
  let varM = 0;
  for (let i = start; i <= end; i++) {
    const rs = rStock[i];
    const rm = rBench[i];
    if (Number.isFinite(rs) && Number.isFinite(rm)) {
      const dm = rm - meanM;
      cov += dm * (rs - meanS);
      varM += dm * dm;
    }
  }
  if (varM <= 1e-14) return null;
  const beta = cov / varM;
  const alpha = meanS - beta * meanM;
  return { alpha, beta, nEst: n };
}

function computeWindowReturn(
  rStock: number[],
  rBench: number[],
  t0Idx: number,
  a: number,
  b: number,
  model: AbnormalReturnModel,
  aggMethod: AggregationMethod,
  alpha: number,
  beta: number
): number | null {
  const lo = t0Idx + a;
  const hi = t0Idx + b;
  if (lo < 1 || hi >= rStock.length || hi < lo) return null;

  if (aggMethod === "CAR") {
    let sum = 0;
    for (let i = lo; i <= hi; i++) {
      const rs = rStock[i];
      const rm = rBench[i];
      if (!Number.isFinite(rs) || !Number.isFinite(rm)) return null;
      const exp = model === "OLS" ? alpha + beta * rm : rm;
      sum += rs - exp;
    }
    return sum;
  }

  let prodS = 1;
  let prodExp = 1;
  for (let i = lo; i <= hi; i++) {
    const rs = rStock[i];
    const rm = rBench[i];
    if (!Number.isFinite(rs) || !Number.isFinite(rm)) return null;
    const exp = model === "OLS" ? alpha + beta * rm : rm;
    prodS *= 1 + rs;
    prodExp *= 1 + exp;
  }
  return prodS - prodExp;
}

function computeRawWindowCompounded(series: number[], t0Idx: number, a: number, b: number): number | null {
  const lo = t0Idx + a;
  const hi = t0Idx + b;
  if (lo < 1 || hi >= series.length || hi < lo) return null;
  let prod = 1;
  for (let i = lo; i <= hi; i++) {
    const r = series[i];
    if (!Number.isFinite(r)) return null;
    prod *= 1 + r;
  }
  return prod - 1;
}

export function computeEventStudy(
  bundle: SymbolBundle,
  benchmark: BenchmarkPayload | null,
  options: EventStudyOptions
): EventStudyResult {
  const benchSymbol = benchmark?.symbol ?? "SPY";
  const emptySum = summarizeValues([]);

  if (!benchmark || benchmark.points.length < 30 || bundle.dailySeries.length < 30) {
    return {
      symbol: bundle.company.symbol,
      benchmarkSymbol: benchSymbol,
      options,
      totalCandidates: 0,
      excludedOutOfRange: 0,
      excludedOlsInsufficient: 0,
      events: [],
      filteredEvents: [],
      summary: {
        ar01: emptySum,
        arDrift5: emptySum,
        arDrift20: emptySum,
        ar020: emptySum,
        arDrift60: emptySum,
      },
      posShock: { count: 0, ar01: emptySum, arDrift5: emptySum, arDrift20: emptySum },
      negShock: { count: 0, ar01: emptySum, arDrift5: emptySum, arDrift20: emptySum },
      caarPath: REL_OFFSETS.map((offset) => ({
        offset,
        allMean: null,
        allN: 0,
        posMean: null,
        posN: 0,
        negMean: null,
        negN: 0,
      })),
    };
  }

  // 1. Align stock and benchmark prices on overlapping trading dates
  const benchMap = new Map<string, number>();
  for (const bp of benchmark.points) {
    const px = options.priceBasis === "ADJ" ? bp.adjClose : bp.close;
    if (Number.isFinite(px) && px > 0) benchMap.set(bp.date, px);
  }

  const dates: string[] = [];
  const stockPx: number[] = [];
  const benchPx: number[] = [];
  for (const pt of bundle.dailySeries) {
    const sp = resolveDailyPx(pt, options.priceBasis);
    const bp = benchMap.get(pt.date);
    if (sp !== null && bp !== undefined) {
      dates.push(pt.date);
      stockPx.push(sp);
      benchPx.push(bp);
    }
  }

  const nDays = dates.length;
  const rStock = new Array<number>(nDays).fill(Number.NaN);
  const rBench = new Array<number>(nDays).fill(Number.NaN);
  for (let i = 1; i < nDays; i++) {
    rStock[i] = stockPx[i] / stockPx[i - 1] - 1;
    rBench[i] = benchPx[i] / benchPx[i - 1] - 1;
  }

  // 2. Extract and snap raw candidate events to PIT trading indices
  const raw = extractCandidates(bundle, options.eventType);
  const snapped: Array<RawCandidate & { t0Idx: number; snappedDate: string }> = [];
  let excludedOutOfRange = 0;

  for (const c of raw) {
    const idx = snapDateIndex(c.eventDate, dates);
    if (idx < 1) {
      excludedOutOfRange += 1;
      continue;
    }
    snapped.push({ ...c, t0Idx: idx, snappedDate: dates[idx] });
  }

  snapped.sort((a, b) => a.t0Idx - b.t0Idx || a.eventDate.localeCompare(b.eventDate));

  // 3. De-duplicate / cluster nearby events within dedupDays trading days
  const dedupDays = EVENT_TYPE_META[options.eventType].dedupDays;
  const isInsiderMode = EVENT_TYPE_META[options.eventType].mode === "GPTR";
  const merged: MergedCandidate[] = [];

  interface GroupAcc {
    base: RawCandidate & { t0Idx: number; snappedDate: string };
    count: number;
    totalUsd: number;
    maxUsd: number;
    bestUrl: string | null;
    bestDetail: string;
    insiders: Set<string>;
    has10b51: boolean;
  }

  let cur: GroupAcc | null = null;

  const flushGroup = (g: GroupAcc) => {
    const insiderCnt = isInsiderMode ? g.insiders.size : null;
    const isCluster = Boolean(isInsiderMode && insiderCnt !== null && insiderCnt >= 2);
    let detail = g.bestDetail;
    if (isInsiderMode) {
      const usdPart = g.totalUsd > 0 ? fmtCompactUsd(g.totalUsd) : "$0";
      detail = isCluster
        ? `${insiderCnt} insiders (${usdPart})`
        : `${g.bestDetail} (${usdPart})`;
    } else if (g.count > 1) {
      detail = `${g.bestDetail} (+${g.count - 1} amend)`;
    }

    merged.push({
      id: g.base.id,
      t0Idx: g.base.t0Idx,
      eventDate: g.base.eventDate,
      snappedDate: g.base.snappedDate,
      secondaryDate: g.base.secondaryDate,
      label: isCluster ? `${g.base.label} x${insiderCnt}` : g.base.label,
      detail,
      secUrl: g.bestUrl,
      mergedCount: g.count,
      valueUsd: isInsiderMode ? g.totalUsd : null,
      insiderCount: insiderCnt,
      isCluster,
      has10b51: g.has10b51,
    });
  };

  for (const item of snapped) {
    if (cur && item.t0Idx - cur.base.t0Idx <= dedupDays) {
      cur.count += 1;
      const v = item.valueUsd ?? 0;
      cur.totalUsd += v;
      if (v > cur.maxUsd) {
        cur.maxUsd = v;
        if (item.secUrl) cur.bestUrl = item.secUrl;
        cur.bestDetail = item.detail;
      }
      if (item.insiderKey) cur.insiders.add(item.insiderKey);
      cur.has10b51 = cur.has10b51 || item.is10b51;
    } else {
      if (cur) flushGroup(cur);
      const initIns = new Set<string>();
      if (item.insiderKey) initIns.add(item.insiderKey);
      cur = {
        base: item,
        count: 1,
        totalUsd: item.valueUsd ?? 0,
        maxUsd: item.valueUsd ?? 0,
        bestUrl: item.secUrl,
        bestDetail: item.detail,
        insiders: initIns,
        has10b51: item.is10b51,
      };
    }
  }
  if (cur) flushGroup(cur);

  // 4. Compute per-event abnormal returns & relative path
  const events: EventStudyItem[] = [];
  let excludedOlsInsufficient = 0;

  for (const ev of merged) {
    let alpha = 0;
    let beta = 1;
    let betaEst: number | null = null;
    let alphaEstDaily: number | null = null;

    if (options.model === "OLS") {
      const ols = estimateOls(rStock, rBench, ev.t0Idx);
      if (!ols) {
        excludedOlsInsufficient += 1;
        continue;
      }
      alpha = ols.alpha;
      beta = ols.beta;
      betaEst = ols.beta;
      alphaEstDaily = ols.alpha;
    }

    const ar01 = computeWindowReturn(
      rStock, rBench, ev.t0Idx, 0, 1, options.model, options.aggMethod, alpha, beta
    );
    const arDrift5 = computeWindowReturn(
      rStock, rBench, ev.t0Idx, 2, 5, options.model, options.aggMethod, alpha, beta
    );
    const arDrift20 = computeWindowReturn(
      rStock, rBench, ev.t0Idx, 2, 20, options.model, options.aggMethod, alpha, beta
    );
    const ar020 = computeWindowReturn(
      rStock, rBench, ev.t0Idx, 0, 20, options.model, options.aggMethod, alpha, beta
    );
    const arDrift60 = computeWindowReturn(
      rStock, rBench, ev.t0Idx, 2, 60, options.model, options.aggMethod, alpha, beta
    );

    const stock01 = computeRawWindowCompounded(rStock, ev.t0Idx, 0, 1);
    const bench01 = computeRawWindowCompounded(rBench, ev.t0Idx, 0, 1);

    // Cumulative abnormal path anchored at T-5 (step-by-step from -5..+20)
    const relCumPath: (number | null)[] = [];
    let cumAr = 0;
    let prodS = 1;
    let prodExp = 1;
    let pathBroken = false;

    for (const off of REL_OFFSETS) {
      const idx = ev.t0Idx + off;
      if (pathBroken || idx < 1 || idx >= nDays) {
        relCumPath.push(null);
        if (idx >= nDays) pathBroken = true;
        continue;
      }
      const rs = rStock[idx];
      const rm = rBench[idx];
      if (!Number.isFinite(rs) || !Number.isFinite(rm)) {
        relCumPath.push(null);
        pathBroken = true;
        continue;
      }
      const exp = options.model === "OLS" ? alpha + beta * rm : rm;
      if (options.aggMethod === "CAR") {
        cumAr += rs - exp;
        relCumPath.push(cumAr);
      } else {
        prodS *= 1 + rs;
        prodExp *= 1 + exp;
        relCumPath.push(prodS - prodExp);
      }
    }

    events.push({
      id: ev.id,
      eventDate: ev.eventDate,
      snappedDate: ev.snappedDate,
      secondaryDate: ev.secondaryDate,
      label: ev.label,
      detail: ev.detail,
      secUrl: ev.secUrl,
      mergedCount: ev.mergedCount,
      valueUsd: ev.valueUsd,
      insiderCount: ev.insiderCount,
      isCluster: ev.isCluster,
      has10b51: ev.has10b51,
      betaEst,
      alphaEstDaily,
      ar01,
      arDrift5,
      arDrift20,
      ar020,
      arDrift60,
      stock01,
      bench01,
      relCumPath,
    });
  }

  // Sort newest first for table display
  events.sort((a, b) => b.eventDate.localeCompare(a.eventDate));

  const posEvents = events.filter((e) => e.ar01 !== null && e.ar01 > 0);
  const negEvents = events.filter((e) => e.ar01 !== null && e.ar01 < 0);

  const filteredEvents =
    options.shockFilter === "POS"
      ? posEvents
      : options.shockFilter === "NEG"
        ? negEvents
        : events;

  const summary = {
    ar01: summarizeValues(filteredEvents.map((e) => e.ar01)),
    arDrift5: summarizeValues(filteredEvents.map((e) => e.arDrift5)),
    arDrift20: summarizeValues(filteredEvents.map((e) => e.arDrift20)),
    ar020: summarizeValues(filteredEvents.map((e) => e.ar020)),
    arDrift60: summarizeValues(filteredEvents.map((e) => e.arDrift60)),
  };

  const caarPath: CaarPoint[] = REL_OFFSETS.map((offset, idx) => {
    const avgOf = (list: EventStudyItem[]): { mean: number | null; n: number } => {
      let s = 0;
      let c = 0;
      for (const e of list) {
        const v = e.relCumPath[idx];
        if (v !== null && Number.isFinite(v)) {
          s += v;
          c += 1;
        }
      }
      return { mean: c > 0 ? s / c : null, n: c };
    };
    const all = avgOf(events);
    const pos = avgOf(posEvents);
    const neg = avgOf(negEvents);
    return {
      offset,
      allMean: all.mean,
      allN: all.n,
      posMean: pos.mean,
      posN: pos.n,
      negMean: neg.mean,
      negN: neg.n,
    };
  });

  return {
    symbol: bundle.company.symbol,
    benchmarkSymbol: benchSymbol,
    options,
    totalCandidates: merged.length,
    excludedOutOfRange,
    excludedOlsInsufficient,
    events,
    filteredEvents,
    summary,
    posShock: {
      count: posEvents.length,
      ar01: summarizeValues(posEvents.map((e) => e.ar01)),
      arDrift5: summarizeValues(posEvents.map((e) => e.arDrift5)),
      arDrift20: summarizeValues(posEvents.map((e) => e.arDrift20)),
    },
    negShock: {
      count: negEvents.length,
      ar01: summarizeValues(negEvents.map((e) => e.ar01)),
      arDrift5: summarizeValues(negEvents.map((e) => e.arDrift5)),
      arDrift20: summarizeValues(negEvents.map((e) => e.arDrift20)),
    },
    caarPath,
  };
}
