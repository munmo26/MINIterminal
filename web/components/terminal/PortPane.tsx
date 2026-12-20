"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Plus, Trash2, X } from "lucide-react";
import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  type Time,
} from "lightweight-charts";
import PortOptimizerView from "@/components/terminal/PortOptimizerView";
import { fmtCap, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import {
  computeBenchmarkMetrics,
  type BenchmarkRelativeMetrics,
} from "@/lib/benchmarkAnalytics";
import type { BenchmarkPayload, DailySeriesPoint, MacroSnapshot, ScreenerRow, SymbolBundle } from "@/lib/types";

type RebalMode = "BUY_HOLD" | "MONTHLY" | "DAILY";
type ChartMode = "EQUITY" | "DRAWDOWN";
type PriceBasis = "ADJ" | "CLOSE";
type TimeRange = "1Y" | "3Y" | "5Y" | "ALL";
type BenchMode = "SPY" | "EQUAL_WT" | "TICKER" | "NONE";

interface PortfolioHolding {
  symbol: string;
  weight: number;
}

interface SavedPortfolio {
  id: string;
  name: string;
  holdings: PortfolioHolding[];
}

interface PortfolioStoreState {
  activeId: string;
  portfolios: SavedPortfolio[];
}

const STORAGE_KEY = "sp100_terminal_portfolios_v1";

const DEFAULT_STORE: PortfolioStoreState = {
  activeId: "core-sp100",
  portfolios: [
    {
      id: "core-sp100",
      name: "CORE SP100",
      holdings: [
        { symbol: "AAPL", weight: 20 },
        { symbol: "MSFT", weight: 20 },
        { symbol: "NVDA", weight: 15 },
        { symbol: "JPM", weight: 15 },
        { symbol: "LLY", weight: 15 },
        { symbol: "XOM", weight: 15 },
      ],
    },
    {
      id: "watchlist-1",
      name: "WATCHLIST",
      holdings: [
        { symbol: "AMZN", weight: 25 },
        { symbol: "GOOGL", weight: 25 },
        { symbol: "META", weight: 25 },
        { symbol: "BRK-B", weight: 25 },
      ],
    },
  ],
};

const SECTOR_COLORS = [
  "#38BDF8",
  "#F59E0B",
  "#10B981",
  "#A78BFA",
  "#FB7185",
  "#2DD4BF",
  "#F97316",
  "#60A5FA",
  "#C084FC",
  "#84CC16",
  "#94A3B8",
];

let cachedRaw: string | null = null;
let cachedSnapshot: PortfolioStoreState = DEFAULT_STORE;
const storeListeners = new Set<() => void>();

function sanitizeStore(parsed: unknown): PortfolioStoreState {
  if (!parsed || typeof parsed !== "object") return DEFAULT_STORE;
  const obj = parsed as Partial<PortfolioStoreState>;
  if (!Array.isArray(obj.portfolios) || obj.portfolios.length === 0) return DEFAULT_STORE;

  const cleanPorts: SavedPortfolio[] = [];
  for (const p of obj.portfolios) {
    if (!p || typeof p !== "object") continue;
    const id = typeof p.id === "string" && p.id.trim() ? p.id.trim() : `port-${cleanPorts.length + 1}`;
    const name = typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 24) : "PORTFOLIO";
    const holdings: PortfolioHolding[] = [];
    const seen = new Set<string>();
    if (Array.isArray(p.holdings)) {
      for (const h of p.holdings) {
        if (!h || typeof h !== "object") continue;
        const sym = typeof h.symbol === "string" ? h.symbol.trim().toUpperCase() : "";
        const wt = typeof h.weight === "number" && Number.isFinite(h.weight) && h.weight >= 0 ? h.weight : 0;
        if (sym && !seen.has(sym)) {
          seen.add(sym);
          holdings.push({ symbol: sym, weight: wt });
        }
      }
    }
    cleanPorts.push({ id, name, holdings });
  }
  if (cleanPorts.length === 0) return DEFAULT_STORE;
  const activeId =
    typeof obj.activeId === "string" && cleanPorts.some((p) => p.id === obj.activeId)
      ? obj.activeId
      : cleanPorts[0].id;
  return { activeId, portfolios: cleanPorts };
}

function getStoreSnapshot(): PortfolioStoreState {
  if (typeof window === "undefined") return DEFAULT_STORE;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === cachedRaw) return cachedSnapshot;
    cachedRaw = raw;
    if (!raw) {
      cachedSnapshot = DEFAULT_STORE;
      return cachedSnapshot;
    }
    cachedSnapshot = sanitizeStore(JSON.parse(raw));
    return cachedSnapshot;
  } catch {
    return DEFAULT_STORE;
  }
}

function getServerSnapshot(): PortfolioStoreState {
  return DEFAULT_STORE;
}

function subscribeStore(cb: () => void): () => void {
  storeListeners.add(cb);
  if (typeof window !== "undefined") {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === STORAGE_KEY) cb();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      storeListeners.delete(cb);
      window.removeEventListener("storage", onStorage);
    };
  }
  return () => {
    storeListeners.delete(cb);
  };
}

function saveStore(next: PortfolioStoreState) {
  if (typeof window === "undefined") return;
  try {
    const raw = JSON.stringify(next);
    window.localStorage.setItem(STORAGE_KEY, raw);
    cachedRaw = raw;
    cachedSnapshot = next;
  } catch {
    cachedSnapshot = next;
  }
  storeListeners.forEach((fn) => fn());
}

function subtractYears(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${y - years}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function resolvePx(pt: DailySeriesPoint, basis: PriceBasis): number | null {
  if (basis === "ADJ" && pt.adjClose !== null && Number.isFinite(pt.adjClose) && pt.adjClose > 0) {
    return pt.adjClose;
  }
  return pt.close !== null && Number.isFinite(pt.close) && pt.close > 0 ? pt.close : null;
}

function timeToIso(t: Time | undefined): string | null {
  if (!t) return null;
  if (typeof t === "string") return t;
  if (typeof t === "object" && "year" in t && "month" in t && "day" in t) {
    return `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
  }
  return null;
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  return next !== undefined ? sorted[base] + rest * (next - sorted[base]) : sorted[base];
}

function fmtSignedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const p = v * 100;
  return `${p >= 0 ? "+" : ""}${p.toFixed(digits)}%`;
}

function weightedHarmonic(
  items: { w: number; val: number | null }[]
): { value: number | null; cov: number } {
  let wSum = 0;
  let invSum = 0;
  for (const it of items) {
    if (it.w > 0 && it.val !== null && Number.isFinite(it.val) && it.val > 0) {
      wSum += it.w;
      invSum += it.w / it.val;
    }
  }
  if (wSum <= 1e-9 || invSum <= 1e-12) return { value: null, cov: 0 };
  return { value: wSum / invSum, cov: wSum };
}

function weightedMean(
  items: { w: number; val: number | null }[]
): { value: number | null; cov: number } {
  let wSum = 0;
  let num = 0;
  for (const it of items) {
    if (it.w > 0 && it.val !== null && Number.isFinite(it.val)) {
      wSum += it.w;
      num += it.w * it.val;
    }
  }
  if (wSum <= 1e-9) return { value: null, cov: 0 };
  return { value: num / wSum, cov: wSum };
}

interface Props {
  activeSymbol: string;
  rows: ScreenerRow[];
  validSymbols: Set<string>;
  bundles: Record<string, SymbolBundle>;
  bundleErrors: Record<string, string>;
  macroSnapshot?: MacroSnapshot;
  benchmark?: BenchmarkPayload | null;
  monoFontFamily?: string;
  onRequestSymbols: (symbols: string[]) => void;
}

interface HoldingAnalytics {
  symbol: string;
  sector: string;
  rawWeight: number;
  normWeight: number;
  endWeight: number | null;
  price: number | null;
  peRatio: number | null;
  roic: number | null;
  fScore: number | null;
  periodReturn: number | null;
  annVol: number | null;
  retContribution: number | null;
  riskSharePct: number | null;
  loading: boolean;
  error: string | null;
}

interface BacktestOutput {
  benchMetrics: BenchmarkRelativeMetrics | null;
  dates: string[];
  equitySeries: { date: string; value: number }[];
  benchSeries: { date: string; value: number }[];
  drawdownSeries: { date: string; value: number }[];
  nDays: number;
  loadedCount: number;
  totalReturn: number;
  benchTotalReturn: number | null;
  cagr: number | null;
  annVol: number | null;
  sharpe: number | null;
  sortino: number | null;
  maxDd: number;
  maxDdPeakDate: string;
  maxDdTroughDate: string;
  var95: number | null;
  es95: number | null;
  divRatio: number | null;
  bySymbol: Map<
    string,
    {
      endWeight: number;
      periodReturn: number;
      annVol: number | null;
      retContribution: number;
      riskSharePct: number | null;
    }
  >;
}

export default function PortPane({
  activeSymbol,
  rows,
  validSymbols,
  bundles,
  bundleErrors,
  macroSnapshot,
  benchmark,
  monoFontFamily,
  onRequestSymbols,
}: Props) {
  const store = useSyncExternalStore(subscribeStore, getStoreSnapshot, getServerSnapshot);
  const chartRef = useRef<HTMLDivElement>(null);

  const [portView, setPortView] = useState<"ANALYTICS" | "OPTIMIZER">("ANALYTICS");
  const [rebalMode, setRebalMode] = useState<RebalMode>("BUY_HOLD");
  const [chartMode, setChartMode] = useState<ChartMode>("EQUITY");
  const [basis, setBasis] = useState<PriceBasis>("ADJ");
  const [range, setRange] = useState<TimeRange>("3Y");
  const live3m = macroSnapshot?.latest?.DGS3MO ?? null;
  const [rfInput, setRfInput] = useState(() =>
    live3m && Number.isFinite(live3m.value) ? live3m.value.toFixed(2) : "0.0"
  );
  const [benchMode, setBenchMode] = useState<BenchMode>("SPY");
  const [benchTicker, setBenchTicker] = useState("BRK-B");
  const [addInput, setAddInput] = useState("");
  const [newPortName, setNewPortName] = useState("");
  const [showNewPortForm, setShowNewPortForm] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const activePort = useMemo(
    () => store.portfolios.find((p) => p.id === store.activeId) ?? store.portfolios[0],
    [store]
  );

  const rowMap = useMemo(() => new Map(rows.map((r) => [r.symbol, r])), [rows]);

  function applyOptimizedWeights(weightsBySym: Map<string, number>) {
    const nextPortfolios = store.portfolios.map((p) => {
      if (p.id !== activePort.id) return p;
      return {
        ...p,
        holdings: p.holdings.map((h) => {
          const w = weightsBySym.get(h.symbol);
          if (w === undefined || !Number.isFinite(w)) return h;
          return { ...h, weight: Math.round(w * 1000) / 10 };
        }),
      };
    });
    const nextStore: PortfolioStoreState = { ...store, portfolios: nextPortfolios };
    if (typeof window !== "undefined") {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextStore));
    }
    storeListeners.forEach((fn) => fn());
  }

  const rfAnnual = useMemo(() => {
    const parsed = Number.parseFloat(rfInput);
    if (!Number.isFinite(parsed) || parsed < -5 || parsed > 25) return 0;
    return parsed / 100;
  }, [rfInput]);

  // Valid holdings in current portfolio
  const holdings = useMemo(
    () => activePort.holdings.filter((h) => validSymbols.has(h.symbol)),
    [activePort.holdings, validSymbols]
  );

  const holdingSymbols = useMemo(() => holdings.map((h) => h.symbol), [holdings]);

  // Lazy-load all holdings + optional benchmark ticker
  useEffect(() => {
    const req: string[] = [];
    for (const s of holdingSymbols) {
      if (!bundles[s] && !bundleErrors[s]) req.push(s);
    }
    if (
      benchMode === "TICKER" &&
      validSymbols.has(benchTicker) &&
      !bundles[benchTicker] &&
      !bundleErrors[benchTicker]
    ) {
      req.push(benchTicker);
    }
    if (req.length > 0) {
      onRequestSymbols(req);
    }
  }, [holdingSymbols, benchMode, benchTicker, validSymbols, bundles, bundleErrors, onRequestSymbols]);

  // Normalized target weights
  const rawWeightSum = useMemo(
    () => holdings.reduce((s, h) => s + Math.max(0, h.weight), 0),
    [holdings]
  );

  const normWeights = useMemo(() => {
    const map = new Map<string, number>();
    if (holdings.length === 0) return map;
    if (rawWeightSum <= 1e-9) {
      const eq = 1 / holdings.length;
      holdings.forEach((h) => map.set(h.symbol, eq));
      return map;
    }
    holdings.forEach((h) => map.set(h.symbol, Math.max(0, h.weight) / rawWeightSum));
    return map;
  }, [holdings, rawWeightSum]);

  // Weighted Portfolio Fundamentals (exact harmonic P/E & P/B, weighted mean ROIC/FCF/F/Z)
  const fundamentalSummary = useMemo(() => {
    const enriched = holdings.map((h) => ({
      w: normWeights.get(h.symbol) ?? 0,
      row: rowMap.get(h.symbol) ?? null,
    }));

    const pe = weightedHarmonic(enriched.map((e) => ({ w: e.w, val: e.row?.peRatio ?? null })));
    const pb = weightedHarmonic(enriched.map((e) => ({ w: e.w, val: e.row?.pbRatio ?? null })));
    const roic = weightedMean(
      enriched.map((e) => ({
        w: e.w,
        val: e.row && !e.row.isFinancial ? e.row.roic : null,
      }))
    );
    const roe = weightedMean(enriched.map((e) => ({ w: e.w, val: e.row?.roeAvg ?? null })));
    const fcfYield = weightedMean(
      enriched.map((e) => ({
        w: e.w,
        val: e.row && !e.row.isFinancial ? e.row.fcfYield : null,
      }))
    );
    const fScore = weightedMean(
      enriched.map((e) => ({
        w: e.w,
        val: e.row && !e.row.isFinancial ? e.row.piotroskiFScore : null,
      }))
    );
    const zScore = weightedMean(
      enriched.map((e) => ({
        w: e.w,
        val: e.row && !e.row.isFinancial ? e.row.altmanZScore : null,
      }))
    );
    const wAvgMcap = weightedMean(enriched.map((e) => ({ w: e.w, val: e.row?.marketCap ?? null })));

    // GICS sector breakdown
    const secMap = new Map<string, { sector: string; weight: number; count: number }>();
    for (const e of enriched) {
      const sec = e.row?.sector ?? "Unknown";
      const cur = secMap.get(sec) ?? { sector: sec, weight: 0, count: 0 };
      cur.weight += e.w;
      cur.count += 1;
      secMap.set(sec, cur);
    }
    const sectors = Array.from(secMap.values()).sort((a, b) => b.weight - a.weight);

    return { pe, pb, roic, roe, fcfYield, fScore, zScore, wAvgMcap, sectors };
  }, [holdings, normWeights, rowMap]);

  // Historical Backtest & Portfolio Risk Simulation (strictly real Neon prices)
  const backtest = useMemo<BacktestOutput | null>(() => {
    const loadedSyms = holdingSymbols.filter((s) => {
      const b = bundles[s];
      return b && b.dailySeries.length >= 20;
    });
    if (loadedSyms.length === 0) return null;

    // Determine global latest date across loaded holdings
    let latestDate = "";
    for (const s of loadedSyms) {
      const ds = bundles[s].dailySeries;
      const last = ds[ds.length - 1]?.date ?? "";
      if (last > latestDate) latestDate = last;
    }
    const cutoff =
      range === "ALL" || !latestDate
        ? null
        : subtractYears(latestDate, range === "1Y" ? 1 : range === "3Y" ? 3 : 5);

    // Build per-symbol date -> price maps within range
    const pxMaps = new Map<string, Map<string, number>>();
    for (const s of loadedSyms) {
      const mp = new Map<string, number>();
      for (const pt of bundles[s].dailySeries) {
        if (cutoff && pt.date < cutoff) continue;
        const px = resolvePx(pt, basis);
        if (px !== null) mp.set(pt.date, px);
      }
      if (mp.size >= 20) pxMaps.set(s, mp);
    }

    const activeSyms = Array.from(pxMaps.keys());
    if (activeSyms.length === 0) return null;

    // Exact common trading dates across all loaded holdings
    const firstMap = pxMaps.get(activeSyms[0])!;
    const commonDates = Array.from(firstMap.keys())
      .filter((dt) => activeSyms.every((s) => pxMaps.get(s)!.has(dt)))
      .sort();

    if (commonDates.length < 20) return null;

    // Normalize weights across the loaded holdings
    let loadedWSum = 0;
    for (const s of activeSyms) loadedWSum += normWeights.get(s) ?? 0;
    const wVec = activeSyms.map((s) =>
      loadedWSum > 1e-9 ? (normWeights.get(s) ?? 0) / loadedWSum : 1 / activeSyms.length
    );

    // Simulate weighted portfolio & equal-weight (1/N) benchmark
    const nSyms = activeSyms.length;
    const nDates = commonDates.length;
    const eqW = 1 / nSyms;

    const vals = wVec.map((w) => 100 * w);
    const eqVals = activeSyms.map(() => 100 * eqW);
    const cumPnl = new Array<number>(nSyms).fill(0);
    const symRets: number[][] = activeSyms.map(() => []);
    const symContribRets: number[][] = activeSyms.map(() => []);
    const symWeightSum = new Array<number>(nSyms).fill(0);
    const portRets: number[] = [];

    const equitySeries: { date: string; value: number }[] = [
      { date: commonDates[0], value: 100 },
    ];
    const eqBenchSeries: { date: string; value: number }[] = [
      { date: commonDates[0], value: 100 },
    ];

    let portVal = 100;
    let eqPortVal = 100;

    for (let t = 1; t < nDates; t++) {
      const prevDt = commonDates[t - 1];
      const currDt = commonDates[t];
      const monthEndsToday =
        t + 1 < nDates && currDt.slice(0, 7) !== commonDates[t + 1].slice(0, 7);

      let nextPortVal = 0;
      let nextEqVal = 0;

      for (let i = 0; i < nSyms; i++) {
        const mp = pxMaps.get(activeSyms[i])!;
        const r = mp.get(currDt)! / mp.get(prevDt)! - 1;
        symRets[i].push(r);

        const prevAlloc = vals[i];
        const wPrev = portVal > 0 ? prevAlloc / portVal : wVec[i];
        symWeightSum[i] += wPrev;
        symContribRets[i].push(wPrev * r);

        cumPnl[i] += prevAlloc * r;
        vals[i] = prevAlloc * (1 + r);
        nextPortVal += vals[i];

        eqVals[i] = eqVals[i] * (1 + r);
        nextEqVal += eqVals[i];
      }

      const pr = portVal > 0 ? nextPortVal / portVal - 1 : 0;
      portRets.push(pr);
      portVal = nextPortVal;
      eqPortVal = nextEqVal;

      equitySeries.push({ date: currDt, value: portVal });
      eqBenchSeries.push({ date: currDt, value: eqPortVal });

      if (rebalMode === "DAILY" || (rebalMode === "MONTHLY" && monthEndsToday)) {
        for (let i = 0; i < nSyms; i++) {
          vals[i] = portVal * wVec[i];
          eqVals[i] = eqPortVal * eqW;
        }
      }
    }

    // Optional single-ticker benchmark series aligned to commonDates
    let benchSeries: { date: string; value: number }[] = [];
    if (benchMode === "SPY" && benchmark && benchmark.points.length > 0) {
      const bMap = new Map<string, number>();
      for (const bp of benchmark.points) {
        const px = basis === "ADJ" ? bp.adjClose : bp.close;
        if (Number.isFinite(px) && px > 0) bMap.set(bp.date, px);
      }
      const b0 = bMap.get(commonDates[0]);
      if (b0 !== undefined && b0 > 0) {
        for (const dt of commonDates) {
          const bp = bMap.get(dt);
          if (bp !== undefined) {
            benchSeries.push({ date: dt, value: (bp / b0) * 100 });
          }
        }
      }
    } else if (benchMode === "EQUAL_WT") {
      benchSeries = eqBenchSeries;
    } else if (benchMode === "TICKER" && bundles[benchTicker]) {
      const bMap = new Map<string, number>();
      for (const pt of bundles[benchTicker].dailySeries) {
        const px = resolvePx(pt, basis);
        if (px !== null) bMap.set(pt.date, px);
      }
      const b0 = bMap.get(commonDates[0]);
      if (b0 !== undefined && b0 > 0) {
        for (const dt of commonDates) {
          const bp = bMap.get(dt);
          if (bp !== undefined) {
            benchSeries.push({ date: dt, value: (bp / b0) * 100 });
          }
        }
      }
    }

    const nRets = portRets.length;
    const totalReturn = portVal / 100 - 1;
    const benchTotalReturn =
      benchSeries.length >= 2
        ? benchSeries[benchSeries.length - 1].value / benchSeries[0].value - 1
        : null;

    const d0 = Date.parse(commonDates[0]);
    const d1 = Date.parse(commonDates[nDates - 1]);
    const years = (d1 - d0) / (365.25 * 24 * 3600 * 1000);
    const cagr = years >= 0.25 && portVal > 0 ? Math.pow(portVal / 100, 1 / years) - 1 : null;

    const meanR = portRets.reduce((s, x) => s + x, 0) / nRets;
    const annMean = meanR * 252;
    const varP =
      portRets.reduce((s, x) => s + (x - meanR) * (x - meanR), 0) / Math.max(1, nRets - 1);
    const annVol = Math.sqrt(varP) * Math.sqrt(252);

    const rfDaily = rfAnnual / 252;
    const downSq =
      portRets.reduce((s, x) => {
        const diff = x - rfDaily;
        return diff < 0 ? s + diff * diff : s;
      }, 0) / nRets;
    const downsideDev = Math.sqrt(downSq) * Math.sqrt(252);

    const sharpe = annVol > 1e-12 ? (annMean - rfAnnual) / annVol : null;
    const sortino = downsideDev > 1e-12 ? (annMean - rfAnnual) / downsideDev : null;

    // Underwater Drawdown
    const drawdownSeries: { date: string; value: number }[] = [];
    let peak = equitySeries[0].value;
    let peakDt = equitySeries[0].date;
    let maxDd = 0;
    let maxDdPeakDate = peakDt;
    let maxDdTroughDate = peakDt;

    for (const pt of equitySeries) {
      if (pt.value > peak) {
        peak = pt.value;
        peakDt = pt.date;
      }
      const dd = peak > 0 ? pt.value / peak - 1 : 0;
      drawdownSeries.push({ date: pt.date, value: dd * 100 });
      if (dd < maxDd) {
        maxDd = dd;
        maxDdPeakDate = peakDt;
        maxDdTroughDate = pt.date;
      }
    }

    // Empirical 1D VaR 95% & ES 95%
    const sorted = [...portRets].sort((a, b) => a - b);
    const var95 = nRets >= 20 ? quantile(sorted, 0.05) : null;
    let es95: number | null = null;
    if (var95 !== null) {
      const tail = sorted.filter((x) => x <= var95);
      es95 = tail.length > 0 ? tail.reduce((s, x) => s + x, 0) / tail.length : sorted[0];
    }

    // Per-holding volatility, return contribution & variance risk share
    let weightedIndVol = 0;
    const rawRiskContribs: number[] = [];
    const symVols: (number | null)[] = [];

    for (let i = 0; i < nSyms; i++) {
      const arr = symRets[i];
      const mi = arr.reduce((s, x) => s + x, 0) / nRets;
      const cArr = symContribRets[i];
      const mci = cArr.reduce((s, x) => s + x, 0) / nRets;
      let vi = 0;
      let covContribP = 0;
      for (let t = 0; t < nRets; t++) {
        const di = arr[t] - mi;
        vi += di * di;
        covContribP += (cArr[t] - mci) * (portRets[t] - meanR);
      }
      vi /= Math.max(1, nRets - 1);
      covContribP /= Math.max(1, nRets - 1);
      const volI = Math.sqrt(vi) * Math.sqrt(252);
      symVols.push(volI);
      const avgW = symWeightSum[i] / nRets;
      weightedIndVol += avgW * volI;
      rawRiskContribs.push(covContribP);
    }

    const totalRiskContrib = rawRiskContribs.reduce((s, x) => s + x, 0);
    const divRatio = annVol > 1e-12 ? weightedIndVol / annVol : null;

    const bySymbol = new Map<
      string,
      {
        endWeight: number;
        periodReturn: number;
        annVol: number | null;
        retContribution: number;
        riskSharePct: number | null;
      }
    >();

    for (let i = 0; i < nSyms; i++) {
      const s = activeSyms[i];
      const mp = pxMaps.get(s)!;
      const p0 = mp.get(commonDates[0])!;
      const p1 = mp.get(commonDates[nDates - 1])!;
      bySymbol.set(s, {
        endWeight: portVal > 0 ? vals[i] / portVal : wVec[i],
        periodReturn: p0 > 0 ? p1 / p0 - 1 : 0,
        annVol: symVols[i],
        retContribution: cumPnl[i] / 100,
        riskSharePct:
          Math.abs(totalRiskContrib) > 1e-16
            ? rawRiskContribs[i] / totalRiskContrib
            : null,
      });
    }

    let benchMetrics: BenchmarkRelativeMetrics | null = null;
    if (benchSeries.length >= 21 && portRets.length >= 20) {
      const portRetPts = [];
      for (let t = 0; t < portRets.length; t++) {
        portRetPts.push({ date: commonDates[t + 1], ret: portRets[t] });
      }
      const benchRetPts = [];
      for (let t = 1; t < benchSeries.length; t++) {
        const prev = benchSeries[t - 1].value;
        const curr = benchSeries[t].value;
        if (prev > 0 && curr > 0) {
          benchRetPts.push({ date: benchSeries[t].date, ret: curr / prev - 1 });
        }
      }
      benchMetrics = computeBenchmarkMetrics(portRetPts, benchRetPts, rfAnnual);
    }

    return {
      dates: commonDates,
      equitySeries,
      benchSeries,
      benchMetrics,
      drawdownSeries,
      nDays: nRets,
      loadedCount: activeSyms.length,
      totalReturn,
      benchTotalReturn,
      cagr,
      annVol,
      sharpe,
      sortino,
      maxDd,
      maxDdPeakDate,
      maxDdTroughDate,
      var95,
      es95,
      divRatio,
      bySymbol,
    };
  }, [holdingSymbols, bundles, benchmark, range, basis, normWeights, rebalMode, benchMode, benchTicker, rfAnnual]);

  // Render Lightweight Charts
  useEffect(() => {
    if (portView !== "ANALYTICS") return;
    const el = chartRef.current;
    if (!el || !backtest) return;

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#0B0E13" },
        textColor: "#94A3B8",
        fontFamily: monoFontFamily || "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: 10,
      },
      grid: {
        vertLines: { color: "#151B24" },
        horzLines: { color: "#151B24" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: "#475569",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#1E293B",
        },
        horzLine: {
          color: "#475569",
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: "#1E293B",
        },
      },
      rightPriceScale: { borderColor: "#232A34" },
      timeScale: { borderColor: "#232A34", timeVisible: false },
    });

    if (chartMode === "EQUITY") {
      const portLine = chart.addSeries(LineSeries, {
        color: "#38BDF8",
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          minMove: 0.01,
          formatter: (v: number) => v.toFixed(1),
        },
      });
      portLine.setData(backtest.equitySeries.map((p) => ({ time: p.date as Time, value: p.value })));
      portLine.createPriceLine({
        price: 100,
        color: "#475569",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
        title: "",
      });

      if (backtest.benchSeries.length >= 2) {
        const bLine = chart.addSeries(LineSeries, {
          color: "#F59E0B",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          priceFormat: {
            type: "custom",
            minMove: 0.01,
            formatter: (v: number) => v.toFixed(1),
          },
        });
        bLine.setData(backtest.benchSeries.map((p) => ({ time: p.date as Time, value: p.value })));
      }
    } else {
      const ddArea = chart.addSeries(AreaSeries, {
        lineColor: "#FB7185",
        topColor: "rgba(251, 113, 133, 0.04)",
        bottomColor: "rgba(251, 113, 133, 0.30)",
        invertFilledArea: true,
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          minMove: 0.01,
          formatter: (v: number) => `${v.toFixed(1)}%`,
        },
      });
      ddArea.setData(backtest.drawdownSeries.map((p) => ({ time: p.date as Time, value: p.value })));
    }

    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((param) => {
      setHoveredDate(timeToIso(param.time));
    });

    return () => {
      chart.remove();
    };
  }, [backtest, chartMode, monoFontFamily, portView]);

  // Store Mutation Helpers
  function updateActiveHoldings(nextHoldings: PortfolioHolding[]) {
    saveStore({
      ...store,
      portfolios: store.portfolios.map((p) =>
        p.id === activePort.id ? { ...p, holdings: nextHoldings } : p
      ),
    });
  }

  function addTicker(raw: string) {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    if (!validSymbols.has(clean)) {
      setInputError(`Unknown S&P 100 symbol "${clean}"`);
      return;
    }
    if (holdings.some((h) => h.symbol === clean)) {
      setInputError(`${clean} is already in ${activePort.name}`);
      return;
    }
    if (holdings.length >= 25) {
      setInputError("Max 25 holdings per portfolio");
      return;
    }
    setInputError(null);
    const defaultWt = holdings.length === 0 ? 100 : Math.round((100 / (holdings.length + 1)) * 10) / 10;
    updateActiveHoldings([...holdings, { symbol: clean, weight: defaultWt }]);
    setAddInput("");
  }

  function removeTicker(sym: string) {
    setInputError(null);
    updateActiveHoldings(holdings.filter((h) => h.symbol !== sym));
  }

  function setHoldingWeight(sym: string, valStr: string) {
    const num = Number.parseFloat(valStr);
    const wt = Number.isFinite(num) && num >= 0 ? num : 0;
    updateActiveHoldings(holdings.map((h) => (h.symbol === sym ? { ...h, weight: wt } : h)));
  }

  function setEqualWeights() {
    if (holdings.length === 0) return;
    const eq = Math.round((100 / holdings.length) * 100) / 100;
    updateActiveHoldings(holdings.map((h) => ({ ...h, weight: eq })));
  }

  function setMarketCapWeights() {
    if (holdings.length === 0) return;
    const mcaps = holdings.map((h) => Math.max(0, rowMap.get(h.symbol)?.marketCap ?? 0));
    const sum = mcaps.reduce((a, b) => a + b, 0);
    if (sum <= 0) return;
    updateActiveHoldings(
      holdings.map((h, i) => ({
        ...h,
        weight: Math.round(((mcaps[i] / sum) * 100) * 100) / 100,
      }))
    );
  }

  function normalizeWeights() {
    if (holdings.length === 0 || rawWeightSum <= 0) return;
    updateActiveHoldings(
      holdings.map((h) => ({
        ...h,
        weight: Math.round(((h.weight / rawWeightSum) * 100) * 100) / 100,
      }))
    );
  }

  function createPortfolio() {
    const clean = newPortName.trim().toUpperCase().slice(0, 20);
    if (!clean) return;
    const id = `port-${Date.now()}`;
    saveStore({
      activeId: id,
      portfolios: [
        ...store.portfolios,
        {
          id,
          name: clean,
          holdings: validSymbols.has(activeSymbol) ? [{ symbol: activeSymbol, weight: 100 }] : [],
        },
      ],
    });
    setNewPortName("");
    setShowNewPortForm(false);
  }

  function deleteActivePortfolio() {
    if (store.portfolios.length <= 1) return;
    const remaining = store.portfolios.filter((p) => p.id !== activePort.id);
    saveStore({
      activeId: remaining[0].id,
      portfolios: remaining,
    });
  }

  // Enriched holding rows for the table
  const holdingRows = useMemo<HoldingAnalytics[]>(() => {
    return holdings.map((h) => {
      const meta = rowMap.get(h.symbol);
      const bt = backtest?.bySymbol.get(h.symbol);
      const err = bundleErrors[h.symbol] ?? null;
      const loading = !bundles[h.symbol] && !err;
      return {
        symbol: h.symbol,
        sector: meta?.sector ?? "Unknown",
        rawWeight: h.weight,
        normWeight: normWeights.get(h.symbol) ?? 0,
        endWeight: bt?.endWeight ?? null,
        price: meta?.price ?? null,
        peRatio: meta?.peRatio ?? null,
        roic: meta && !meta.isFinancial ? meta.roic : null,
        fScore: meta && !meta.isFinancial ? meta.piotroskiFScore : null,
        periodReturn: bt?.periodReturn ?? null,
        annVol: bt?.annVol ?? null,
        retContribution: bt?.retContribution ?? null,
        riskSharePct: bt?.riskSharePct ?? null,
        loading,
        error: err,
      };
    });
  }, [holdings, rowMap, backtest, bundleErrors, bundles, normWeights]);

  // Chart live readout
  const chartReadout = useMemo(() => {
    if (!backtest) return null;
    if (chartMode === "DRAWDOWN") {
      const arr = backtest.drawdownSeries;
      const pt = hoveredDate ? arr.find((p) => p.date === hoveredDate) ?? arr[arr.length - 1] : arr[arr.length - 1];
      return { date: pt.date, portVal: `${pt.value.toFixed(2)}%`, benchVal: null };
    }
    const arr = backtest.equitySeries;
    const pt = hoveredDate ? arr.find((p) => p.date === hoveredDate) ?? arr[arr.length - 1] : arr[arr.length - 1];
    let bVal: string | null = null;
    if (backtest.benchSeries.length > 0) {
      const bPt = hoveredDate
        ? backtest.benchSeries.find((p) => p.date === hoveredDate) ??
          backtest.benchSeries[backtest.benchSeries.length - 1]
        : backtest.benchSeries[backtest.benchSeries.length - 1];
      bVal = bPt.value.toFixed(1);
    }
    return { date: pt.date, portVal: pt.value.toFixed(1), benchVal: bVal };
  }, [backtest, chartMode, hoveredDate]);

  const activeNotInPort = validSymbols.has(activeSymbol) && !holdings.some((h) => h.symbol === activeSymbol);
  const benchLabel =
    benchMode === "SPY"
      ? "SPY (S&P 500)"
      : benchMode === "EQUAL_WT"
        ? "EQUAL-WT (1/N)"
        : benchMode === "TICKER"
          ? benchTicker
          : null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      <div className="flex items-center justify-between border-b border-[#1D2430] bg-[#0D1118] px-2.5 py-1 font-mono text-[10px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setPortView("ANALYTICS")}
            className={`rounded px-2 py-0.5 font-semibold ${
              portView === "ANALYTICS"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#161D29] hover:text-slate-100"
            }`}
          >
            BACKTEST &amp; HOLDINGS
          </button>
          <button
            type="button"
            onClick={() => setPortView("OPTIMIZER")}
            className={`rounded px-2 py-0.5 font-semibold ${
              portView === "OPTIMIZER"
                ? "bg-sky-500 text-slate-950"
                : "text-slate-400 hover:bg-[#161D29] hover:text-slate-100"
            }`}
          >
            OPTIMIZE &amp; STRESS
          </button>
        </div>
        <span className="text-[9px] text-slate-500">
          {portView === "OPTIMIZER"
            ? "Min-Var, Max Sharpe, Risk Parity & Historical Regimes"
            : `${activePort.name} (${holdings.length} holdings)`}
        </span>
      </div>
{/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Portfolio Switcher */}
          <select
            value={activePort.id}
            onChange={(e) => saveStore({ ...store, activeId: e.target.value })}
            className="rounded border border-amber-500/50 bg-[#07090C] px-2 py-0.5 font-semibold text-amber-300 focus:outline-none"
          >
            {store.portfolios.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.holdings.length})
              </option>
            ))}
          </select>

          {showNewPortForm ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createPortfolio();
              }}
              className="flex items-center gap-1"
            >
              <input
                type="text"
                value={newPortName}
                onChange={(e) => setNewPortName(e.target.value)}
                placeholder="Name..."
                autoFocus
                className="w-24 rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 uppercase text-amber-200 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                className="rounded bg-amber-500 px-1.5 py-0.5 font-bold text-slate-950"
              >
                SAVE
              </button>
              <button
                type="button"
                onClick={() => setShowNewPortForm(false)}
                className="text-slate-400 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              onClick={() => setShowNewPortForm(true)}
              className="rounded border border-[#283140] bg-[#11161E] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/50 hover:text-amber-300"
            >
              + NEW
            </button>
          )}

          {store.portfolios.length > 1 && (
            <button
              type="button"
              title={`Delete ${activePort.name}`}
              onClick={deleteActivePortfolio}
              className="rounded border border-[#283140] bg-[#11161E] p-1 text-slate-400 hover:border-rose-500/50 hover:text-rose-400"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}

          {/* Add Ticker */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              addTicker(addInput);
            }}
            className="flex items-center"
          >
            <input
              type="text"
              value={addInput}
              onChange={(e) => {
                setAddInput(e.target.value);
                if (inputError) setInputError(null);
              }}
              placeholder="+ Ticker"
              className="w-20 rounded-l border border-[#283140] bg-[#07090C] px-1.5 py-0.5 uppercase text-amber-200 placeholder:normal-case placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
            />
            <button
              type="submit"
              className="rounded-r border border-l-0 border-[#283140] bg-[#161D27] px-1.5 py-0.5 text-slate-300 hover:bg-amber-500 hover:text-slate-950"
            >
              <Plus className="h-3 w-3" />
            </button>
          </form>

          {activeNotInPort && (
            <button
              type="button"
              onClick={() => addTicker(activeSymbol)}
              className="rounded border border-dashed border-sky-500/50 px-1.5 py-0.5 text-sky-300 hover:bg-sky-500/15"
            >
              +{activeSymbol}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Rebalance Mode */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(
              [
                { id: "BUY_HOLD", label: "B&H" },
                { id: "MONTHLY", label: "MONTHLY" },
                { id: "DAILY", label: "DAILY" },
              ] as { id: RebalMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                title={
                  m.id === "BUY_HOLD"
                    ? "Buy & Hold (drifting weights)"
                    : m.id === "MONTHLY"
                      ? "Monthly Rebalance to Target Weights"
                      : "Daily Constant-Weight Rebalance"
                }
                onClick={() => setRebalMode(m.id)}
                className={`rounded px-1.5 py-0.5 ${
                  rebalMode === m.id
                    ? "bg-amber-500 font-semibold text-slate-950"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Benchmark Selector */}
          <div className="flex items-center gap-1 rounded border border-[#232A34] bg-[#07090C] px-1 py-0.5">
            <span className="text-slate-500">VS</span>
            <select
              value={benchMode}
              onChange={(e) => setBenchMode(e.target.value as BenchMode)}
              className="bg-transparent text-amber-200 focus:outline-none"
            >
              <option value="SPY" className="bg-[#0B0E13]">
                SPY (S&amp;P 500)
              </option>
              <option value="EQUAL_WT" className="bg-[#0B0E13]">
                1/N EQ-WT
              </option>
              <option value="TICKER" className="bg-[#0B0E13]">
                SP100 REF
              </option>
              <option value="NONE" className="bg-[#0B0E13]">
                NONE
              </option>
            </select>
            {benchMode === "TICKER" && (
              <select
                value={benchTicker}
                onChange={(e) => setBenchTicker(e.target.value)}
                className="bg-transparent text-sky-300 focus:outline-none"
              >
                {rows.map((r) => (
                  <option key={r.symbol} value={r.symbol} className="bg-[#0B0E13]">
                    {r.symbol}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Explicit Rf% */}
          <label
            title={live3m ? `Annual risk-free rate (%) for Sharpe & Sortino (live US 3M T-Bill DGS3MO ${live3m.value.toFixed(2)}% on ${live3m.date})` : "Annual risk-free rate (%) for Sharpe & Sortino"}
            className="flex items-center gap-1 rounded border border-[#232A34] bg-[#07090C] px-1.5 py-0.5 text-slate-400"
          >
            <span>Rf%{live3m ? " 3M" : ""}</span>
            <input
              type="number"
              step="0.25"
              min="-5"
              max="25"
              value={rfInput}
              onChange={(e) => setRfInput(e.target.value)}
              className="w-10 bg-transparent text-right text-amber-200 focus:outline-none"
            />
          </label>

          {/* Price Basis */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["ADJ", "CLOSE"] as PriceBasis[]).map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setBasis(b)}
                className={`rounded px-1.5 py-0.5 ${
                  basis === b ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {b}
              </button>
            ))}
          </div>

          {/* Range */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["1Y", "3Y", "5Y", "ALL"] as TimeRange[]).map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`rounded px-1.5 py-0.5 ${
                  range === r ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      </div>

      {inputError && (
        <div className="border-b border-rose-500/30 bg-rose-500/10 px-2.5 py-1 font-mono text-[10px] text-rose-300">
          {inputError}
        </div>
      )}

      {/* Main Scrollable Content */}
      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        {portView === "OPTIMIZER" ? (
          <PortOptimizerView
            symbols={holdingSymbols}
            currentWeights={holdingSymbols.map((s) => normWeights.get(s) ?? 0)}
            bundles={bundles}
            benchmark={benchmark ?? null}
            basis={basis}
            range={range}
            rfAnnual={rfAnnual}
            onApplyWeights={applyOptimizedWeights}
          />
        ) : holdings.length === 0 ? (
          <div className="flex h-full items-center justify-center font-mono text-xs text-slate-400">
            Add S&amp;P 100 tickers above to build and backtest {activePort.name}.
          </div>
        ) : (
          <div className="space-y-3">
            {/* KPI Row 1: Weighted Fundamentals (Exact Harmonic P/E & P/B) */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
              <div
                title="Weighted Harmonic Mean P/E = 1 / sum(w_i / PE_i) across positive-earnings holdings"
                className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono"
              >
                <div className="text-[9px] text-slate-400">WTD P/E (HARM)</div>
                <div className="mt-0.5 text-sm font-bold text-slate-100">
                  {fmtNum(fundamentalSummary.pe.value, "x", 1)}
                </div>
                <div className="text-[9px] text-slate-500">
                  cov {(fundamentalSummary.pe.cov * 100).toFixed(0)}%
                </div>
              </div>

              <div
                title="Weighted Harmonic Mean P/B across positive book-value holdings"
                className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono"
              >
                <div className="text-[9px] text-slate-400">WTD P/B (HARM)</div>
                <div className="mt-0.5 text-sm font-bold text-slate-100">
                  {fmtNum(fundamentalSummary.pb.value, "x", 2)}
                </div>
                <div className="text-[9px] text-slate-500">
                  cov {(fundamentalSummary.pb.cov * 100).toFixed(0)}%
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
                <div className="text-[9px] text-slate-400">WTD ROIC / ROE</div>
                <div className="mt-0.5 text-sm font-bold text-sky-300">
                  {fmtPct(fundamentalSummary.roic.value)}
                </div>
                <div className="text-[9px] text-slate-500">
                  ROE {fmtPct(fundamentalSummary.roe.value)}
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
                <div className="text-[9px] text-slate-400">WTD FCF YIELD</div>
                <div className="mt-0.5 text-sm font-bold text-emerald-400">
                  {fmtPct(fundamentalSummary.fcfYield.value)}
                </div>
                <div className="text-[9px] text-slate-500">
                  F {fundamentalSummary.fScore.value !== null ? fundamentalSummary.fScore.value.toFixed(1) : "—"} | Z{" "}
                  {fundamentalSummary.zScore.value !== null ? fundamentalSummary.zScore.value.toFixed(1) : "—"}
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
                <div className="text-[9px] text-slate-400">{range} RET / CAGR</div>
                <div
                  className={`mt-0.5 text-sm font-bold ${
                    backtest && backtest.totalReturn < 0 ? "text-rose-400" : "text-emerald-400"
                  }`}
                >
                  {backtest ? fmtSignedPct(backtest.totalReturn) : "—"}
                </div>
                <div className="text-[9px] text-slate-500">
                  CAGR {backtest ? fmtSignedPct(backtest.cagr) : "—"}
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
                <div className="text-[9px] text-slate-400">PORT ANN VOL</div>
                <div className="mt-0.5 text-sm font-bold text-amber-300">
                  {backtest ? fmtPct(backtest.annVol) : "—"}
                </div>
                <div
                  title="Diversification Ratio = Weighted Avg Asset Vol / Realized Portfolio Vol (>= 1.00)"
                  className="text-[9px] text-sky-300"
                >
                  DIV RATIO {backtest?.divRatio ? `${backtest.divRatio.toFixed(2)}x` : "—"}
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
                <div className="text-[9px] text-slate-400">SHARPE / SORTINO</div>
                <div
                  className={`mt-0.5 text-sm font-bold ${
                    backtest?.sharpe !== null && (backtest?.sharpe ?? 0) < 0
                      ? "text-rose-400"
                      : "text-emerald-400"
                  }`}
                >
                  {backtest?.sharpe !== null && backtest?.sharpe !== undefined
                    ? backtest.sharpe.toFixed(2)
                    : "—"}
                </div>
                <div className="text-[9px] text-slate-500">
                  SORT{" "}
                  {backtest?.sortino !== null && backtest?.sortino !== undefined
                    ? backtest.sortino.toFixed(2)
                    : "—"}
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
                <div className="text-[9px] text-slate-400">MAX DD / 1D VaR95</div>
                <div className="mt-0.5 text-sm font-bold text-rose-400">
                  {backtest ? fmtPct(backtest.maxDd) : "—"}
                </div>
                <div className="text-[9px] text-rose-300/90">
                  VaR {backtest ? fmtPct(backtest.var95) : "—"} | ES {backtest ? fmtPct(backtest.es95) : "—"}
                </div>
              </div>
            </div>

            {/* KPI Row 2: Benchmark-Relative Active Analytics (Default: SPY S&P 500) */}
            {benchLabel && backtest?.benchMetrics && backtest.benchMetrics.n >= 20 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                <div
                  title="Realized OLS Portfolio Beta, Correlation (r), and R-Squared vs active benchmark"
                  className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
                >
                  <div className="truncate text-[9px] text-slate-400">
                    PORT BETA vs {benchLabel}
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-sky-300">
                    {backtest.benchMetrics.beta !== null
                      ? backtest.benchMetrics.beta.toFixed(2)
                      : "—"}
                  </div>
                  <div className="text-[9px] text-slate-500">
                    R²{" "}
                    {backtest.benchMetrics.rSquared !== null
                      ? `${(backtest.benchMetrics.rSquared * 100).toFixed(1)}%`
                      : "—"}{" "}
                    · r=
                    {backtest.benchMetrics.corr !== null
                      ? backtest.benchMetrics.corr.toFixed(2)
                      : "—"}
                  </div>
                </div>

                <div
                  title="Annualized Jensen's Alpha = [(Mean_port - Rf) - Beta * (Mean_bench - Rf)] * 252"
                  className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
                >
                  <div className="text-[9px] text-slate-400">JENSEN ALPHA (ANN)</div>
                  <div
                    className={`mt-0.5 text-sm font-bold ${
                      backtest.benchMetrics.alphaAnnual !== null &&
                      backtest.benchMetrics.alphaAnnual < 0
                        ? "text-rose-400"
                        : "text-emerald-400"
                    }`}
                  >
                    {fmtSignedPct(backtest.benchMetrics.alphaAnnual, 2)}
                  </div>
                  <div className="text-[9px] text-slate-500">
                    ACTIVE {fmtSignedPct(backtest.benchMetrics.activeReturnAnnual, 2)}
                  </div>
                </div>

                <div
                  title="Information Ratio = Annualized Active Return / Tracking Error"
                  className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
                >
                  <div className="text-[9px] text-slate-400">INFORMATION RATIO</div>
                  <div
                    className={`mt-0.5 text-sm font-bold ${
                      backtest.benchMetrics.informationRatio !== null &&
                      backtest.benchMetrics.informationRatio < 0
                        ? "text-rose-400"
                        : "text-sky-300"
                    }`}
                  >
                    {backtest.benchMetrics.informationRatio !== null
                      ? backtest.benchMetrics.informationRatio.toFixed(2)
                      : "—"}
                  </div>
                  <div className="text-[9px] text-slate-500">
                    TREYNOR{" "}
                    {backtest.benchMetrics.treynorRatio !== null
                      ? backtest.benchMetrics.treynorRatio.toFixed(2)
                      : "—"}
                  </div>
                </div>

                <div
                  title="Annualized Tracking Error = StdDev(R_port - R_bench) * sqrt(252)"
                  className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
                >
                  <div className="text-[9px] text-slate-400">TRACKING ERROR</div>
                  <div className="mt-0.5 text-sm font-bold text-amber-300">
                    {fmtPct(backtest.benchMetrics.trackingError)}
                  </div>
                  <div className="text-[9px] text-slate-500">
                    N={backtest.benchMetrics.n}D
                  </div>
                </div>

                <div
                  title="Arithmetic Mean Up / Down Market Capture Ratios on positive vs negative benchmark days"
                  className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
                >
                  <div className="text-[9px] text-slate-400">UP / DOWN CAPTURE</div>
                  <div className="mt-0.5 text-sm font-bold text-slate-100">
                    <span className="text-emerald-400">
                      {backtest.benchMetrics.upCapture !== null
                        ? `${(backtest.benchMetrics.upCapture * 100).toFixed(0)}%`
                        : "—"}
                    </span>
                    <span className="mx-1 text-slate-600">/</span>
                    <span className="text-rose-300">
                      {backtest.benchMetrics.downCapture !== null
                        ? `${(backtest.benchMetrics.downCapture * 100).toFixed(0)}%`
                        : "—"}
                    </span>
                  </div>
                  <div className="text-[9px] text-slate-500">
                    {backtest.benchMetrics.upCapture !== null &&
                    backtest.benchMetrics.downCapture !== null &&
                    backtest.benchMetrics.downCapture > 0.01
                      ? `RATIO ${(backtest.benchMetrics.upCapture / backtest.benchMetrics.downCapture).toFixed(2)}x`
                      : "CAPTURE"}
                  </div>
                </div>

                <div className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono">
                  <div className="truncate text-[9px] text-slate-400">
                    {benchLabel} ({range})
                  </div>
                  <div
                    className={`mt-0.5 text-sm font-bold ${
                      backtest.benchTotalReturn !== null && backtest.benchTotalReturn < 0
                        ? "text-rose-400"
                        : "text-sky-300"
                    }`}
                  >
                    {fmtSignedPct(backtest.benchTotalReturn)}
                  </div>
                  <div className="text-[9px] text-slate-500">
                    VOL {fmtPct(backtest.benchMetrics.benchAnnVol)}
                  </div>
                </div>
              </div>
            )}

            {/* Chart + GICS Allocation Grid */}
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              {/* Backtest Chart */}
              <div className="overflow-hidden rounded border border-[#232A34] bg-[#0F1318] lg:col-span-8">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] bg-[#121720] px-2.5 py-1 font-mono text-[10px] tabular-nums">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
                      {(["EQUITY", "DRAWDOWN"] as ChartMode[]).map((cm) => (
                        <button
                          key={cm}
                          type="button"
                          onClick={() => setChartMode(cm)}
                          className={`rounded px-1.5 py-0.5 ${
                            chartMode === cm
                              ? "bg-sky-500/20 text-sky-300"
                              : "text-slate-400 hover:text-slate-200"
                          }`}
                        >
                          {cm}
                        </button>
                      ))}
                    </div>
                    <span className="text-slate-400">{chartReadout?.date ?? "—"}</span>
                    <span className="font-bold text-sky-300">
                      PORT {chartReadout?.portVal ?? "—"}
                    </span>
                    {chartMode === "EQUITY" && benchLabel && chartReadout?.benchVal && (
                      <span className="text-amber-300">
                        {benchLabel} {chartReadout.benchVal}
                      </span>
                    )}
                  </div>

                  {backtest && (
                    <span className="text-slate-500">
                      {backtest.loadedCount}/{holdings.length} loaded • {backtest.nDays}D (
                      {backtest.dates[0]} → {backtest.dates[backtest.dates.length - 1]})
                      {backtest.benchTotalReturn !== null && benchLabel
                        ? ` • SPREAD ${fmtSignedPct(backtest.totalReturn - backtest.benchTotalReturn)}`
                        : ""}
                    </span>
                  )}
                </div>

                <div className="h-[220px] w-full">
                  {!backtest ? (
                    <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-slate-400">
                      <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                      <span>Loading Neon price histories for portfolio backtest...</span>
                    </div>
                  ) : (
                    <div ref={chartRef} className="h-full w-full" />
                  )}
                </div>
              </div>

              {/* GICS Sector Allocation */}
              <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono lg:col-span-4">
                <div className="mb-1.5 flex items-center justify-between text-[10px]">
                  <span className="font-bold text-slate-200">GICS SECTOR ALLOCATION</span>
                  <span className="text-slate-500">
                    WTD MCAP {fmtCap(fundamentalSummary.wAvgMcap.value)}
                  </span>
                </div>

                {/* Stacked Bar */}
                <div className="mb-2.5 flex h-3 w-full overflow-hidden rounded bg-[#07090C]">
                  {fundamentalSummary.sectors.map((sec, idx) => (
                    <div
                      key={sec.sector}
                      style={{
                        width: `${sec.weight * 100}%`,
                        backgroundColor: SECTOR_COLORS[idx % SECTOR_COLORS.length],
                      }}
                      title={`${sec.sector}: ${(sec.weight * 100).toFixed(1)}%`}
                      className="h-full border-r border-[#0B0E13] last:border-r-0"
                    />
                  ))}
                </div>

                <div className="space-y-1.5 text-[10px] tabular-nums">
                  {fundamentalSummary.sectors.map((sec, idx) => {
                    const color = SECTOR_COLORS[idx % SECTOR_COLORS.length];
                    return (
                      <div key={sec.sector} className="space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 text-slate-300">
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-[2px]"
                              style={{ backgroundColor: color }}
                            />
                            <span className="truncate font-sans">{sec.sector}</span>
                            <span className="text-slate-500">({sec.count})</span>
                          </span>
                          <span className="shrink-0 font-semibold text-slate-200">
                            {(sec.weight * 100).toFixed(1)}%
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded bg-[#07090C]">
                          <div
                            style={{ width: `${sec.weight * 100}%`, backgroundColor: color }}
                            className="h-full rounded opacity-80"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Holdings, Weights & Risk/Return Attribution Table */}
            <div className="rounded border border-[#232A34] bg-[#0F1318]">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] bg-[#121720] px-2.5 py-1.5 font-mono text-[10px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-200">
                    HOLDINGS &amp; RISK / RETURN ATTRIBUTION
                  </span>
                  <span
                    className={
                      Math.abs(rawWeightSum - 100) > 0.25 ? "text-amber-300" : "text-emerald-400"
                    }
                  >
                    RAW SUM {rawWeightSum.toFixed(1)}%
                    {Math.abs(rawWeightSum - 100) > 0.25 ? " (AUTO-NORMALIZED)" : ""}
                  </span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={setEqualWeights}
                    className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/50 hover:text-amber-300"
                  >
                    EQUAL WT
                  </button>
                  <button
                    type="button"
                    onClick={setMarketCapWeights}
                    className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/50 hover:text-amber-300"
                  >
                    MCAP WT
                  </button>
                  <button
                    type="button"
                    onClick={normalizeWeights}
                    className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/50 hover:text-amber-300"
                  >
                    NORM 100%
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[#232A34] bg-[#10151D] text-[10px] text-slate-400">
                      <th className="px-2 py-1 text-left">SYM</th>
                      <th className="px-2 py-1 text-left">SECTOR</th>
                      <th className="px-2 py-1 text-right">WEIGHT</th>
                      <th className="px-2 py-1 text-right">NORM %</th>
                      {rebalMode === "BUY_HOLD" && (
                        <th className="px-2 py-1 text-right">END WT</th>
                      )}
                      <th className="px-2 py-1 text-right">PX</th>
                      <th className="px-2 py-1 text-right">P/E</th>
                      <th className="px-2 py-1 text-right">ROIC</th>
                      <th className="px-2 py-1 text-right">F-SCR</th>
                      <th className="px-2 py-1 text-right">{range} RET</th>
                      <th className="px-2 py-1 text-right">RET ATTR</th>
                      <th className="px-2 py-1 text-right">ANN VOL</th>
                      <th
                        title="Exact share of portfolio variance = w_i * Cov(r_i, r_p) / Var(r_p)"
                        className="px-2 py-1 text-right text-amber-300"
                      >
                        RISK %
                      </th>
                      <th className="px-1.5 py-1 text-center">DEL</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#181E27]">
                    {holdingRows.map((h) => (
                      <tr key={h.symbol} className="hover:bg-[#141A24]">
                        <td className="px-2 py-1 font-semibold text-amber-300">
                          {h.symbol}
                          {h.loading && <span className="ml-1 text-[9px] text-slate-400">...</span>}
                          {h.error && <span className="ml-1 text-[9px] text-rose-400">err</span>}
                        </td>
                        <td className="max-w-[120px] truncate px-2 py-1 font-sans text-[10px] text-slate-400">
                          {h.sector}
                        </td>
                        <td className="px-2 py-1 text-right">
                          <input
                            type="number"
                            step="1"
                            min="0"
                            max="1000"
                            value={h.rawWeight}
                            onChange={(e) => setHoldingWeight(h.symbol, e.target.value)}
                            className="w-14 rounded border border-[#263040] bg-[#07090C] px-1 py-0.5 text-right text-slate-100 focus:border-amber-500 focus:outline-none"
                          />
                        </td>
                        <td className="px-2 py-1 text-right text-slate-300">
                          {(h.normWeight * 100).toFixed(1)}%
                        </td>
                        {rebalMode === "BUY_HOLD" && (
                          <td className="px-2 py-1 text-right text-sky-300">
                            {h.endWeight !== null ? `${(h.endWeight * 100).toFixed(1)}%` : "—"}
                          </td>
                        )}
                        <td className="px-2 py-1 text-right text-slate-200">{fmtPrice(h.price)}</td>
                        <td className="px-2 py-1 text-right text-slate-300">
                          {fmtNum(h.peRatio, "x", 1)}
                        </td>
                        <td className="px-2 py-1 text-right text-sky-300">{fmtPct(h.roic)}</td>
                        <td className="px-2 py-1 text-right text-slate-300">
                          {h.fScore !== null ? `${Math.round(h.fScore)}/9` : "—"}
                        </td>
                        <td
                          className={`px-2 py-1 text-right ${
                            h.periodReturn === null
                              ? "text-slate-500"
                              : h.periodReturn < 0
                                ? "text-rose-400"
                                : "text-emerald-400"
                          }`}
                        >
                          {fmtSignedPct(h.periodReturn)}
                        </td>
                        <td
                          className={`px-2 py-1 text-right font-semibold ${
                            h.retContribution === null
                              ? "text-slate-500"
                              : h.retContribution < 0
                                ? "text-rose-400"
                                : "text-emerald-400"
                          }`}
                        >
                          {fmtSignedPct(h.retContribution)}
                        </td>
                        <td className="px-2 py-1 text-right text-slate-300">
                          {fmtPct(h.annVol)}
                        </td>
                        <td className="px-2 py-1 text-right font-semibold text-amber-300">
                          {h.riskSharePct !== null ? `${(h.riskSharePct * 100).toFixed(1)}%` : "—"}
                        </td>
                        <td className="px-1.5 py-1 text-center">
                          <button
                            type="button"
                            title={`Remove ${h.symbol}`}
                            onClick={() => removeTicker(h.symbol)}
                            className="text-slate-500 hover:text-rose-400"
                          >
                            <X className="inline h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
