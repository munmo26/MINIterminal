"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  type Time,
} from "lightweight-charts";
import {
  computeBenchmarkMetrics,
  extractBenchmarkReturns,
  type BenchmarkRelativeMetrics,
} from "@/lib/benchmarkAnalytics";
import type { BenchmarkPayload, DailySeriesPoint, MacroSnapshot, ScreenerRow, SymbolBundle } from "@/lib/types";

type ChartMode = "DRAWDOWN" | "ROLL_VOL" | "ROLL_BETA";
type PriceBasis = "ADJ" | "CLOSE";
type TimeRange = "1Y" | "3Y" | "5Y" | "ALL";
type RollWindow = 21 | 63 | 126 | 252;

interface Props {
  bundle: SymbolBundle;
  rows: ScreenerRow[];
  validSymbols: Set<string>;
  bundles: Record<string, SymbolBundle>;
  bundleErrors: Record<string, string>;
  macroSnapshot?: MacroSnapshot;
  benchmark?: BenchmarkPayload | null;
  monoFontFamily?: string;
  onRequestSymbols: (symbols: string[]) => void;
}

interface ReturnPoint {
  date: string;
  ret: number;
}

interface DrawdownPoint {
  date: string;
  ddPct: number;
}

interface RiskSummary {
  nDays: number;
  startDate: string;
  endDate: string;
  cagr: number | null;
  annMean: number | null;
  annVol: number | null;
  downsideDev: number | null;
  sharpe: number | null;
  sortino: number | null;
  maxDd: number;
  maxDdPeakDate: string;
  maxDdTroughDate: string;
  recoveryDate: string | null;
  maxDdDurationDays: number;
  var95: number | null;
  es95: number | null;
  var99: number | null;
  es99: number | null;
  skewness: number | null;
  excessKurtosis: number | null;
  worstDay: { date: string; ret: number } | null;
  bestDay: { date: string; ret: number } | null;
  drawdownSeries: DrawdownPoint[];
}

interface PairStats {
  n: number;
  corr: number | null;
  beta: number | null;
  rSquared: number | null;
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

function fmtPct2(v: number | null | undefined, signed = false): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const p = v * 100;
  return `${signed && p >= 0 ? "+" : ""}${p.toFixed(2)}%`;
}

function fmtRatio(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return v.toFixed(2);
}

function extractReturns(
  series: DailySeriesPoint[],
  cutoffDate: string | null,
  basis: PriceBasis
): { prices: { date: string; price: number }[]; returns: ReturnPoint[] } {
  const prices: { date: string; price: number }[] = [];
  for (const pt of series) {
    if (cutoffDate && pt.date < cutoffDate) continue;
    const px = resolvePx(pt, basis);
    if (px !== null) {
      prices.push({ date: pt.date, price: px });
    }
  }
  const returns: ReturnPoint[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1].price;
    const curr = prices[i].price;
    if (prev > 0 && curr > 0) {
      returns.push({ date: prices[i].date, ret: curr / prev - 1 });
    }
  }
  return { prices, returns };
}

function computePairStats(a: ReturnPoint[], b: ReturnPoint[]): PairStats {
  const bMap = new Map(b.map((p) => [p.date, p.ret]));
  const xs: number[] = [];
  const ys: number[] = [];
  for (const pt of a) {
    const bv = bMap.get(pt.date);
    if (bv !== undefined) {
      xs.push(pt.ret);
      ys.push(bv);
    }
  }
  const n = xs.length;
  if (n < 20) return { n, corr: null, beta: null, rSquared: null };

  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  const corr = vx > 1e-16 && vy > 1e-16 ? cov / Math.sqrt(vx * vy) : null;
  const beta = vy > 1e-16 ? cov / vy : null;
  const rSquared = corr !== null ? corr * corr : null;
  return { n, corr, beta, rSquared };
}

function corrCellClass(c: number | null, isDiag: boolean): string {
  if (isDiag) return "bg-slate-800/70 text-slate-300";
  if (c === null) return "bg-[#0B0E13] text-slate-600";
  if (c >= 0.75) return "bg-emerald-500/25 text-emerald-200";
  if (c >= 0.45) return "bg-sky-500/20 text-sky-200";
  if (c >= 0.15) return "bg-slate-700/30 text-slate-200";
  if (c > -0.15) return "bg-[#0F141C] text-slate-400";
  return "bg-rose-500/25 text-rose-200";
}

export default function RiskPane({
  bundle,
  rows,
  validSymbols,
  bundles,
  bundleErrors,
  macroSnapshot,
  benchmark,
  monoFontFamily,
  onRequestSymbols,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const primarySym = bundle.company.symbol;

  const [chartMode, setChartMode] = useState<ChartMode>("DRAWDOWN");
  const [basis, setBasis] = useState<PriceBasis>("ADJ");
  const [range, setRange] = useState<TimeRange>("3Y");
  const [rollWindow, setRollWindow] = useState<RollWindow>(63);
  const live3m = macroSnapshot?.latest?.DGS3MO ?? null;
  const [rfInput, setRfInput] = useState(() =>
    live3m && Number.isFinite(live3m.value) ? live3m.value.toFixed(2) : "0.0"
  );
  const [basketBySym, setBasketBySym] = useState<Record<string, string[]>>({});
  const [refBySym, setRefBySym] = useState<Record<string, string>>({});
  const [addInput, setAddInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const rfAnnual = useMemo(() => {
    const parsed = Number.parseFloat(rfInput);
    if (!Number.isFinite(parsed) || parsed < -5 || parsed > 25) return 0;
    return parsed / 100;
  }, [rfInput]);

  const defaultSectorPeers = useMemo(() => {
    return rows
      .filter((r) => r.sector === bundle.company.sector && r.symbol !== primarySym)
      .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
      .slice(0, 3)
      .map((r) => r.symbol);
  }, [rows, bundle.company.sector, primarySym]);

  const basketPeers = useMemo(() => {
    const saved = basketBySym[primarySym];
    return saved !== undefined ? saved : defaultSectorPeers;
  }, [basketBySym, primarySym, defaultSectorPeers]);

  const hasSpy = Boolean(benchmark && benchmark.points.length > 0);

  const refOptions = useMemo(
    () => (hasSpy ? ["SPY", ...basketPeers] : basketPeers),
    [hasSpy, basketPeers]
  );

  const refSymbol = useMemo(() => {
    const saved = refBySym[primarySym];
    if (saved && refOptions.includes(saved)) return saved;
    return refOptions[0] ?? null;
  }, [refBySym, primarySym, refOptions]);

  const matrixSymbols = useMemo(
    () => [primarySym, ...basketPeers],
    [primarySym, basketPeers]
  );

  // Lazy-load peer bundles for correlation & rolling beta
  useEffect(() => {
    const missing = basketPeers.filter((s) => !bundles[s] && !bundleErrors[s]);
    if (missing.length > 0) {
      onRequestSymbols(missing);
    }
  }, [basketPeers, bundles, bundleErrors, onRequestSymbols]);

  const cutoffDate = useMemo(() => {
    const all = bundle.dailySeries;
    if (all.length === 0 || range === "ALL") return null;
    const latest = all[all.length - 1].date;
    const yrs = range === "1Y" ? 1 : range === "3Y" ? 3 : 5;
    return subtractYears(latest, yrs);
  }, [bundle.dailySeries, range]);

  const primaryData = useMemo(
    () => extractReturns(bundle.dailySeries, cutoffDate, basis),
    [bundle.dailySeries, cutoffDate, basis]
  );

  const returnsBySym = useMemo(() => {
    const out: Record<string, ReturnPoint[]> = {
      [primarySym]: primaryData.returns,
    };
    if (hasSpy && benchmark) {
      out["SPY"] = extractBenchmarkReturns(benchmark.points, cutoffDate, basis).returns;
    }
    for (const sym of basketPeers) {
      const b = bundles[sym];
      if (b) {
        out[sym] = extractReturns(b.dailySeries, cutoffDate, basis).returns;
      }
    }
    return out;
  }, [primarySym, primaryData.returns, hasSpy, benchmark, basketPeers, bundles, cutoffDate, basis]);

  // Core risk & tail statistics on primary symbol
  const riskSummary = useMemo<RiskSummary | null>(() => {
    const { prices, returns } = primaryData;
    if (prices.length < 20 || returns.length < 19) return null;

    const n = returns.length;
    const rets = returns.map((r) => r.ret);
    const mean = rets.reduce((s, x) => s + x, 0) / n;
    const annMean = mean * 252;

    const d0 = Date.parse(prices[0].date);
    const d1 = Date.parse(prices[prices.length - 1].date);
    const years = (d1 - d0) / (365.25 * 24 * 3600 * 1000);
    const cagr =
      years >= 0.25 && prices[0].price > 0
        ? Math.pow(prices[prices.length - 1].price / prices[0].price, 1 / years) - 1
        : null;

    const sqDiffs = rets.map((x) => (x - mean) * (x - mean));
    const variance = sqDiffs.reduce((s, x) => s + x, 0) / (n - 1);
    const dailyVol = Math.sqrt(variance);
    const annVol = dailyVol * Math.sqrt(252);

    const rfDaily = rfAnnual / 252;
    const downSq =
      rets.reduce((s, x) => {
        const diff = x - rfDaily;
        return diff < 0 ? s + diff * diff : s;
      }, 0) / n;
    const downsideDev = Math.sqrt(downSq) * Math.sqrt(252);

    const sharpe = annVol > 1e-12 ? (annMean - rfAnnual) / annVol : null;
    const sortino = downsideDev > 1e-12 ? (annMean - rfAnnual) / downsideDev : null;

    // Drawdown series + exact peak/trough/recovery
    const drawdownSeries: DrawdownPoint[] = [];
    let peakPx = prices[0].price;
    let peakDate = prices[0].date;
    let peakIdx = 0;

    let maxDd = 0;
    let maxDdPeakPx = prices[0].price;
    let maxDdPeakDate = prices[0].date;
    let maxDdPeakIdx = 0;
    let maxDdTroughDate = prices[0].date;
    let maxDdTroughIdx = 0;

    for (let i = 0; i < prices.length; i++) {
      const { date, price } = prices[i];
      if (price > peakPx) {
        peakPx = price;
        peakDate = date;
        peakIdx = i;
      }
      const dd = peakPx > 0 ? price / peakPx - 1 : 0;
      drawdownSeries.push({ date, ddPct: dd * 100 });
      if (dd < maxDd) {
        maxDd = dd;
        maxDdPeakPx = peakPx;
        maxDdPeakDate = peakDate;
        maxDdPeakIdx = peakIdx;
        maxDdTroughDate = date;
        maxDdTroughIdx = i;
      }
    }

    let recoveryDate: string | null = null;
    let recoveryIdx = prices.length - 1;
    if (maxDd < 0) {
      for (let i = maxDdTroughIdx + 1; i < prices.length; i++) {
        if (prices[i].price >= maxDdPeakPx) {
          recoveryDate = prices[i].date;
          recoveryIdx = i;
          break;
        }
      }
    }
    const maxDdDurationDays = maxDd < 0 ? recoveryIdx - maxDdPeakIdx : 0;

    // Historical empirical VaR & Expected Shortfall (CVaR)
    const sorted = [...rets].sort((a, b) => a - b);
    const var95 = n >= 20 ? quantile(sorted, 0.05) : null;
    let es95: number | null = null;
    if (var95 !== null) {
      const tail95 = sorted.filter((x) => x <= var95);
      es95 =
        tail95.length > 0
          ? tail95.reduce((s, x) => s + x, 0) / tail95.length
          : sorted[0];
    }

    const var99 = n >= 100 ? quantile(sorted, 0.01) : null;
    let es99: number | null = null;
    if (var99 !== null) {
      const tail99 = sorted.filter((x) => x <= var99);
      es99 =
        tail99.length > 0
          ? tail99.reduce((s, x) => s + x, 0) / tail99.length
          : sorted[0];
    }

    // Adjusted sample skewness (G1) & excess kurtosis (G2)
    let skewness: number | null = null;
    let excessKurtosis: number | null = null;
    if (n >= 30 && variance > 1e-16) {
      const m2 = sqDiffs.reduce((s, x) => s + x, 0) / n;
      const m3 = rets.reduce((s, x) => s + Math.pow(x - mean, 3), 0) / n;
      const m4 = rets.reduce((s, x) => s + Math.pow(x - mean, 4), 0) / n;
      const g1 = m3 / Math.pow(m2, 1.5);
      const g2 = m4 / (m2 * m2) - 3;
      skewness = (Math.sqrt(n * (n - 1)) / (n - 2)) * g1;
      excessKurtosis = ((n - 1) / ((n - 2) * (n - 3))) * ((n + 1) * g2 + 6);
    }

    let worstDay = returns[0];
    let bestDay = returns[0];
    for (const pt of returns) {
      if (pt.ret < worstDay.ret) worstDay = pt;
      if (pt.ret > bestDay.ret) bestDay = pt;
    }

    return {
      nDays: n,
      startDate: prices[0].date,
      endDate: prices[prices.length - 1].date,
      cagr,
      annMean,
      annVol,
      downsideDev,
      sharpe,
      sortino,
      maxDd,
      maxDdPeakDate,
      maxDdTroughDate,
      recoveryDate,
      maxDdDurationDays,
      var95,
      es95,
      var99,
      es99,
      skewness,
      excessKurtosis,
      worstDay,
      bestDay,
      drawdownSeries,
    };
  }, [primaryData, rfAnnual]);

  // Rolling annualized volatility series (%)
  const rollVolSeries = useMemo(() => {
    const rets = primaryData.returns;
    if (rets.length < rollWindow) return [];
    const out: { date: string; value: number }[] = [];
    for (let i = rollWindow - 1; i < rets.length; i++) {
      let sum = 0;
      for (let j = i - rollWindow + 1; j <= i; j++) sum += rets[j].ret;
      const mean = sum / rollWindow;
      let sq = 0;
      for (let j = i - rollWindow + 1; j <= i; j++) {
        const d = rets[j].ret - mean;
        sq += d * d;
      }
      const volPct = Math.sqrt(sq / (rollWindow - 1)) * Math.sqrt(252) * 100;
      out.push({ date: rets[i].date, value: volPct });
    }
    return out;
  }, [primaryData.returns, rollWindow]);

  // Full-window & rolling beta against refSymbol
  const refPairStats = useMemo<PairStats | null>(() => {
    if (!refSymbol || !returnsBySym[refSymbol]) return null;
    return computePairStats(primaryData.returns, returnsBySym[refSymbol]);
  }, [refSymbol, primaryData.returns, returnsBySym]);

  const refBenchMetrics = useMemo<BenchmarkRelativeMetrics | null>(() => {
    if (!refSymbol || !returnsBySym[refSymbol]) return null;
    return computeBenchmarkMetrics(primaryData.returns, returnsBySym[refSymbol], rfAnnual);
  }, [refSymbol, primaryData.returns, returnsBySym, rfAnnual]);

  const rollBetaSeries = useMemo(() => {
    if (!refSymbol || !returnsBySym[refSymbol]) return [];
    const refMap = new Map(returnsBySym[refSymbol].map((p) => [p.date, p.ret]));
    const aligned: { date: string; x: number; y: number }[] = [];
    for (const pt of primaryData.returns) {
      const y = refMap.get(pt.date);
      if (y !== undefined) {
        aligned.push({ date: pt.date, x: pt.ret, y });
      }
    }
    const w = Math.max(rollWindow, 21);
    if (aligned.length < w) return [];
    const out: { date: string; value: number }[] = [];
    for (let i = w - 1; i < aligned.length; i++) {
      let sx = 0;
      let sy = 0;
      for (let j = i - w + 1; j <= i; j++) {
        sx += aligned[j].x;
        sy += aligned[j].y;
      }
      const mx = sx / w;
      const my = sy / w;
      let cov = 0;
      let vy = 0;
      for (let j = i - w + 1; j <= i; j++) {
        const dx = aligned[j].x - mx;
        const dy = aligned[j].y - my;
        cov += dx * dy;
        vy += dy * dy;
      }
      if (vy > 1e-14) {
        out.push({ date: aligned[i].date, value: cov / vy });
      }
    }
    return out;
  }, [refSymbol, primaryData.returns, returnsBySym, rollWindow]);

  // Pairwise correlation matrix across matrixSymbols
  const corrMatrix = useMemo(() => {
    const map = new Map<string, PairStats>();
    for (let i = 0; i < matrixSymbols.length; i++) {
      for (let j = 0; j < matrixSymbols.length; j++) {
        const a = matrixSymbols[i];
        const b = matrixSymbols[j];
        if (i === j) {
          map.set(`${a}|${b}`, {
            n: returnsBySym[a]?.length ?? 0,
            corr: 1,
            beta: 1,
            rSquared: 1,
          });
          continue;
        }
        const ra = returnsBySym[a];
        const rb = returnsBySym[b];
        if (!ra || !rb) {
          map.set(`${a}|${b}`, { n: 0, corr: null, beta: null, rSquared: null });
          continue;
        }
        map.set(`${a}|${b}`, computePairStats(ra, rb));
      }
    }
    return map;
  }, [matrixSymbols, returnsBySym]);

  // Render active chart
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const ddData = riskSummary?.drawdownSeries ?? [];
    if (chartMode === "DRAWDOWN" && ddData.length < 2) return;
    if (chartMode === "ROLL_VOL" && rollVolSeries.length < 2) return;
    if (chartMode === "ROLL_BETA" && rollBetaSeries.length < 2) return;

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

    if (chartMode === "DRAWDOWN") {
      const area = chart.addSeries(AreaSeries, {
        lineColor: "#FB7185",
        topColor: "rgba(251, 113, 133, 0.04)",
        bottomColor: "rgba(251, 113, 133, 0.32)",
        invertFilledArea: true,
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          minMove: 0.01,
          formatter: (v: number) => `${v.toFixed(1)}%`,
        },
      });
      area.setData(ddData.map((p) => ({ time: p.date as Time, value: p.ddPct })));
      if (riskSummary && riskSummary.maxDd < 0) {
        area.createPriceLine({
          price: riskSummary.maxDd * 100,
          color: "#F43F5E",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "MAX DD",
        });
      }
    } else if (chartMode === "ROLL_VOL") {
      const line = chart.addSeries(LineSeries, {
        color: "#F59E0B",
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          minMove: 0.01,
          formatter: (v: number) => `${v.toFixed(1)}%`,
        },
      });
      line.setData(rollVolSeries.map((p) => ({ time: p.date as Time, value: p.value })));
      const sortedV = rollVolSeries.map((p) => p.value).sort((a, b) => a - b);
      const medV = quantile(sortedV, 0.5);
      line.createPriceLine({
        price: medV,
        color: "#38BDF8",
        lineWidth: 1,
        lineStyle: LineStyle.Dotted,
        axisLabelVisible: true,
        title: "MED",
      });
    } else {
      const line = chart.addSeries(LineSeries, {
        color: "#38BDF8",
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          minMove: 0.01,
          formatter: (v: number) => v.toFixed(2),
        },
      });
      line.setData(rollBetaSeries.map((p) => ({ time: p.date as Time, value: p.value })));
      line.createPriceLine({
        price: 1.0,
        color: "#F59E0B",
        lineWidth: 1,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: true,
        title: "1.00",
      });
    }

    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((param) => {
      setHoveredDate(timeToIso(param.time));
    });

    return () => {
      chart.remove();
    };
  }, [chartMode, riskSummary, rollVolSeries, rollBetaSeries, monoFontFamily]);

  function addBasketPeer(raw: string) {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    if (clean === primarySym) {
      setInputError(`${clean} is already the active symbol`);
      return;
    }
    if (!validSymbols.has(clean)) {
      setInputError(`Unknown S&P 100 symbol "${clean}"`);
      return;
    }
    if (basketPeers.includes(clean)) {
      setInputError(`${clean} is already in the correlation matrix`);
      return;
    }
    if (basketPeers.length >= 5) {
      setInputError("Max 6 symbols in correlation matrix");
      return;
    }
    setInputError(null);
    setBasketBySym((prev) => ({ ...prev, [primarySym]: [...basketPeers, clean] }));
    setAddInput("");
  }

  function removeBasketPeer(sym: string) {
    setInputError(null);
    setBasketBySym((prev) => ({
      ...prev,
      [primarySym]: basketPeers.filter((s) => s !== sym),
    }));
  }

  // Hover readout for chart
  const chartReadout = useMemo(() => {
    if (chartMode === "DRAWDOWN") {
      const arr = riskSummary?.drawdownSeries ?? [];
      if (arr.length === 0) return null;
      const pt = hoveredDate ? arr.find((p) => p.date === hoveredDate) ?? arr[arr.length - 1] : arr[arr.length - 1];
      return { date: pt.date, label: "DRAWDOWN", val: `${pt.ddPct.toFixed(2)}%` };
    }
    if (chartMode === "ROLL_VOL") {
      if (rollVolSeries.length === 0) return null;
      const pt = hoveredDate
        ? rollVolSeries.find((p) => p.date === hoveredDate) ?? rollVolSeries[rollVolSeries.length - 1]
        : rollVolSeries[rollVolSeries.length - 1];
      return { date: pt.date, label: `${rollWindow}D ANN VOL`, val: `${pt.value.toFixed(1)}%` };
    }
    if (rollBetaSeries.length === 0) return null;
    const pt = hoveredDate
      ? rollBetaSeries.find((p) => p.date === hoveredDate) ?? rollBetaSeries[rollBetaSeries.length - 1]
      : rollBetaSeries[rollBetaSeries.length - 1];
    return {
      date: pt.date,
      label: `${rollWindow}D BETA vs ${refSymbol ?? "—"}`,
      val: pt.value.toFixed(2),
    };
  }, [chartMode, riskSummary, rollVolSeries, rollBetaSeries, hoveredDate, rollWindow, refSymbol]);

  if (!riskSummary) {
    return (
      <div className="flex h-full items-center justify-center bg-[#0B0E13] p-6 font-mono text-xs text-slate-400">
        Insufficient daily trading history for {primarySym} in the selected window.
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(
              [
                { id: "DRAWDOWN", label: "DRAWDOWN" },
                { id: "ROLL_VOL", label: "ROLL VOL" },
                { id: "ROLL_BETA", label: "ROLL BETA" },
              ] as { id: ChartMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setChartMode(m.id)}
                className={`rounded px-1.5 py-0.5 font-semibold ${
                  chartMode === m.id
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {chartMode !== "DRAWDOWN" && (
            <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
              {([21, 63, 126, 252] as RollWindow[]).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setRollWindow(w)}
                  className={`rounded px-1.5 py-0.5 ${
                    rollWindow === w
                      ? "bg-sky-500/20 text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {w}D
                </button>
              ))}
            </div>
          )}

          {refOptions.length > 0 && (
            <label className="flex items-center gap-1 text-slate-400">
              <span>REF</span>
              <select
                value={refSymbol ?? ""}
                onChange={(e) =>
                  setRefBySym((prev) => ({ ...prev, [primarySym]: e.target.value }))
                }
                className="rounded border border-[#263040] bg-[#07090C] px-1.5 py-0.5 text-[10px] text-sky-300 focus:border-amber-500 focus:outline-none"
              >
                {refOptions.map((s) => (
                  <option key={s} value={s}>
                    {s === "SPY" ? "SPY (S&P 500)" : s}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Explicit Risk-Free Rate Input */}
          <label
            title="Annual risk-free rate (%) used for Sharpe, Sortino, Jensen Alpha & Treynor (defaults to live US 3M T-Bill DGS3MO)."
            className="flex items-center gap-1 rounded border border-[#232A34] bg-[#07090C] px-1.5 py-0.5 text-slate-400"
          >
            <span title={live3m ? `Defaulted to live US 3M T-Bill DGS3MO (${live3m.value.toFixed(2)}% on ${live3m.date})` : "Annual Risk-Free Rate (%)"}>Rf%{live3m ? " 3M" : ""}</span>
            <input
              type="number"
              step="0.25"
              min="-5"
              max="25"
              value={rfInput}
              onChange={(e) => setRfInput(e.target.value)}
              className="w-11 bg-transparent text-right text-amber-200 focus:outline-none"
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

      {/* Main Scrollable Content */}
      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        <div className="space-y-3">
          {/* Key Risk & Empirical Tail KPI Strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">ANN VOL ({range})</div>
              <div className="mt-0.5 text-sm font-bold text-amber-300">
                {fmtPct2(riskSummary.annVol)}
              </div>
              <div className="text-[9px] text-slate-500">
                DOWN {fmtPct2(riskSummary.downsideDev)}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">
                SHARPE (Rf {(rfAnnual * 100).toFixed(1)}%)
              </div>
              <div
                className={`mt-0.5 text-sm font-bold ${
                  riskSummary.sharpe !== null && riskSummary.sharpe < 0
                    ? "text-rose-400"
                    : "text-emerald-400"
                }`}
              >
                {fmtRatio(riskSummary.sharpe)}
              </div>
              <div className="text-[9px] text-slate-500">
                SORTINO {fmtRatio(riskSummary.sortino)}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">MAX DRAWDOWN</div>
              <div className="mt-0.5 text-sm font-bold text-rose-400">
                {fmtPct2(riskSummary.maxDd)}
              </div>
              <div className="truncate text-[9px] text-slate-500">
                {riskSummary.recoveryDate
                  ? `REC ${riskSummary.maxDdDurationDays}D`
                  : `ACTIVE ${riskSummary.maxDdDurationDays}D`}
              </div>
            </div>

            <div
              title="Empirical 1-day Historical Value at Risk (5th percentile of observed daily returns)"
              className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono"
            >
              <div className="text-[9px] text-slate-400">1D VaR 95%</div>
              <div className="mt-0.5 text-sm font-bold text-rose-300">
                {fmtPct2(riskSummary.var95)}
              </div>
              <div className="text-[9px] text-rose-400/90">
                ES 95% {fmtPct2(riskSummary.es95)}
              </div>
            </div>

            <div
              title="Empirical 1-day Historical VaR & Expected Shortfall (CVaR) at 99% confidence (requires N >= 100)"
              className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono"
            >
              <div className="text-[9px] text-slate-400">1D VaR 99%</div>
              <div className="mt-0.5 text-sm font-bold text-rose-400">
                {fmtPct2(riskSummary.var99)}
              </div>
              <div className="text-[9px] text-rose-400">
                ES 99% {fmtPct2(riskSummary.es99)}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">CAGR / MEAN</div>
              <div
                className={`mt-0.5 text-sm font-bold ${
                  riskSummary.cagr !== null && riskSummary.cagr < 0
                    ? "text-rose-400"
                    : "text-emerald-400"
                }`}
              >
                {fmtPct2(riskSummary.cagr, true)}
              </div>
              <div className="text-[9px] text-slate-500">
                MEAN {fmtPct2(riskSummary.annMean, true)}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">SKEW / EX. KURT</div>
              <div className="mt-0.5 text-sm font-bold text-slate-100">
                {fmtRatio(riskSummary.skewness)}
              </div>
              <div className="text-[9px] text-amber-300/90">
                KURT {fmtRatio(riskSummary.excessKurtosis)}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="truncate text-[9px] text-slate-400">
                BETA vs {refSymbol ?? "—"}
              </div>
              <div className="mt-0.5 text-sm font-bold text-sky-300">
                {fmtRatio(refPairStats?.beta)}
              </div>
              <div className="text-[9px] text-slate-500">
                r={fmtRatio(refPairStats?.corr)} (N={refPairStats?.n ?? 0})
              </div>
            </div>
          </div>

          {/* Benchmark-Relative Active Risk Strip (Default: SPY S&P 500) */}
          {refSymbol && refBenchMetrics && refBenchMetrics.n >= 20 && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              <div
                title="Annualized Jensen's Alpha = [(Mean_asset - Rf) - Beta * (Mean_bench - Rf)] * 252"
                className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
              >
                <div className="truncate text-[9px] text-slate-400">
                  JENSEN ALPHA ({refSymbol})
                </div>
                <div
                  className={`mt-0.5 text-sm font-bold ${
                    refBenchMetrics.alphaAnnual !== null && refBenchMetrics.alphaAnnual < 0
                      ? "text-rose-400"
                      : "text-emerald-400"
                  }`}
                >
                  {fmtPct2(refBenchMetrics.alphaAnnual, true)}
                </div>
                <div className="text-[9px] text-slate-500">
                  ACTIVE {fmtPct2(refBenchMetrics.activeReturnAnnual, true)}
                </div>
              </div>

              <div
                title="Information Ratio = Annualized Active Return / Tracking Error"
                className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
              >
                <div className="text-[9px] text-slate-400">INFORMATION RATIO</div>
                <div
                  className={`mt-0.5 text-sm font-bold ${
                    refBenchMetrics.informationRatio !== null &&
                    refBenchMetrics.informationRatio < 0
                      ? "text-rose-400"
                      : "text-sky-300"
                  }`}
                >
                  {fmtRatio(refBenchMetrics.informationRatio)}
                </div>
                <div className="text-[9px] text-slate-500">
                  N={refBenchMetrics.n}D vs {refSymbol}
                </div>
              </div>

              <div
                title="Annualized Tracking Error = StdDev(R_asset - R_bench) * sqrt(252)"
                className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
              >
                <div className="text-[9px] text-slate-400">TRACKING ERROR</div>
                <div className="mt-0.5 text-sm font-bold text-amber-300">
                  {fmtPct2(refBenchMetrics.trackingError)}
                </div>
                <div className="text-[9px] text-slate-500">
                  R² {refBenchMetrics.rSquared !== null ? `${(refBenchMetrics.rSquared * 100).toFixed(1)}%` : "—"}
                </div>
              </div>

              <div
                title="Treynor Ratio = Annualized Excess Return / Beta (requires |Beta| > 0.05)"
                className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
              >
                <div className="text-[9px] text-slate-400">TREYNOR RATIO</div>
                <div
                  className={`mt-0.5 text-sm font-bold ${
                    refBenchMetrics.treynorRatio !== null && refBenchMetrics.treynorRatio < 0
                      ? "text-rose-400"
                      : "text-emerald-300"
                  }`}
                >
                  {fmtRatio(refBenchMetrics.treynorRatio)}
                </div>
                <div className="text-[9px] text-slate-500">
                  BETA {fmtRatio(refBenchMetrics.beta)}
                </div>
              </div>

              <div
                title="Arithmetic Mean Up / Down Market Capture Ratios on positive vs negative reference days"
                className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono"
              >
                <div className="text-[9px] text-slate-400">UP / DOWN CAPTURE</div>
                <div className="mt-0.5 text-sm font-bold text-slate-100">
                  <span className="text-emerald-400">
                    {refBenchMetrics.upCapture !== null
                      ? `${(refBenchMetrics.upCapture * 100).toFixed(0)}%`
                      : "—"}
                  </span>
                  <span className="mx-1 text-slate-600">/</span>
                  <span className="text-rose-300">
                    {refBenchMetrics.downCapture !== null
                      ? `${(refBenchMetrics.downCapture * 100).toFixed(0)}%`
                      : "—"}
                  </span>
                </div>
                <div className="text-[9px] text-slate-500">
                  {refBenchMetrics.upCapture !== null &&
                  refBenchMetrics.downCapture !== null &&
                  refBenchMetrics.downCapture > 0.01
                    ? `RATIO ${(refBenchMetrics.upCapture / refBenchMetrics.downCapture).toFixed(2)}x`
                    : "vs " + refSymbol}
                </div>
              </div>

              <div className="rounded border border-[#232A34] bg-[#0D1219] p-2 font-mono">
                <div className="truncate text-[9px] text-slate-400">
                  {refSymbol} BENCHMARK
                </div>
                <div
                  className={`mt-0.5 text-sm font-bold ${
                    refBenchMetrics.benchCagr !== null && refBenchMetrics.benchCagr < 0
                      ? "text-rose-400"
                      : "text-sky-300"
                  }`}
                >
                  {fmtPct2(refBenchMetrics.benchCagr, true)}
                </div>
                <div className="text-[9px] text-slate-500">
                  VOL {fmtPct2(refBenchMetrics.benchAnnVol)}
                </div>
              </div>
            </div>
          )}

          {/* Interactive Chart Box */}
          <div className="overflow-hidden rounded border border-[#232A34] bg-[#0F1318]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] bg-[#121720] px-2.5 py-1 font-mono text-[10px] tabular-nums">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-200">
                  {chartReadout?.label ?? chartMode}
                </span>
                <span className="text-slate-400">{chartReadout?.date ?? "—"}</span>
                <span className="font-bold text-amber-300">{chartReadout?.val ?? "—"}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-slate-400">
                <span>
                  WORST{" "}
                  <strong className="text-rose-400">
                    {fmtPct2(riskSummary.worstDay?.ret, true)}
                  </strong>{" "}
                  ({riskSummary.worstDay?.date})
                </span>
                <span>
                  BEST{" "}
                  <strong className="text-emerald-400">
                    {fmtPct2(riskSummary.bestDay?.ret, true)}
                  </strong>{" "}
                  ({riskSummary.bestDay?.date})
                </span>
                <span>
                  N={riskSummary.nDays}D ({riskSummary.startDate} → {riskSummary.endDate})
                </span>
              </div>
            </div>

            <div className="h-[220px] w-full">
              {chartMode === "ROLL_BETA" && rollBetaSeries.length < 2 ? (
                <div className="flex h-full items-center justify-center font-mono text-xs text-slate-400">
                  {!refSymbol
                    ? "Add a reference ticker below to compute rolling OLS beta."
                    : refSymbol === "SPY"
                      ? !benchmark
                        ? "Loading SPY benchmark history..."
                        : `Insufficient overlapping days (${rollWindow}D window) between ${primarySym} and SPY.`
                    : !bundles[refSymbol] && !bundleErrors[refSymbol]
                      ? `Loading ${refSymbol} history...`
                      : `Insufficient overlapping days (${rollWindow}D window) between ${primarySym} and ${refSymbol}.`}
                </div>
              ) : (
                <div ref={containerRef} className="h-full w-full" />
              )}
            </div>

            {chartMode === "DRAWDOWN" && riskSummary.maxDd < 0 && (
              <div className="flex flex-wrap items-center gap-4 border-t border-[#1D2430] bg-[#0D1117] px-2.5 py-1 font-mono text-[10px] text-slate-400">
                <span>
                  PEAK <strong className="text-slate-200">{riskSummary.maxDdPeakDate}</strong>
                </span>
                <span>
                  TROUGH <strong className="text-rose-400">{riskSummary.maxDdTroughDate}</strong>
                </span>
                <span>
                  RECOVERY{" "}
                  <strong className="text-emerald-400">
                    {riskSummary.recoveryDate ?? "UNRECOVERED"}
                  </strong>
                </span>
                <span>
                  DURATION{" "}
                  <strong className="text-amber-300">
                    {riskSummary.maxDdDurationDays} trading days
                  </strong>
                </span>
              </div>
            )}
          </div>

          {/* Correlation & Pairwise Beta Matrix */}
          <div className="rounded border border-[#232A34] bg-[#0F1318]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] bg-[#121720] px-2.5 py-1.5 font-mono text-[10px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-semibold text-slate-200">
                  CORRELATION MATRIX ({range} DAILY {basis})
                </span>
                {basketPeers.map((s) => (
                  <span
                    key={s}
                    className={`flex items-center gap-1 rounded border px-1.5 py-0.5 ${
                      s === refSymbol
                        ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                        : "border-[#283140] bg-[#0A0D12] text-slate-300"
                    }`}
                  >
                    <button
                      type="button"
                      title={`Set ${s} as Beta reference`}
                      onClick={() => setRefBySym((prev) => ({ ...prev, [primarySym]: s }))}
                      className="font-semibold hover:text-amber-300"
                    >
                      {s}
                    </button>
                    {!bundles[s] && !bundleErrors[s] && (
                      <span className="text-[9px] text-amber-400">...</span>
                    )}
                    <button
                      type="button"
                      title={`Remove ${s}`}
                      onClick={() => removeBasketPeer(s)}
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>

              {basketPeers.length < 5 && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    addBasketPeer(addInput);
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
                    className="w-20 rounded-l border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-[10px] uppercase text-amber-200 placeholder:normal-case placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="rounded-r border border-l-0 border-[#283140] bg-[#161D27] px-1.5 py-0.5 text-slate-300 hover:bg-amber-500 hover:text-slate-950"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </form>
              )}
            </div>

            {inputError && (
              <div className="border-b border-rose-500/30 bg-rose-500/10 px-2.5 py-1 font-mono text-[10px] text-rose-300">
                {inputError}
              </div>
            )}

            <div className="overflow-x-auto p-2">
              <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                <thead>
                  <tr className="text-[10px] text-slate-400">
                    <th className="px-2 py-1 text-left">TICKER</th>
                    {matrixSymbols.map((col) => (
                      <th key={col} className="px-2 py-1 text-center font-semibold">
                        {col}
                      </th>
                    ))}
                    <th className="px-2 py-1 text-right font-semibold text-sky-300">
                      BETA ({primarySym}/X)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#181E27]">
                  {matrixSymbols.map((rowSym) => {
                    const pairToPrimary = corrMatrix.get(`${primarySym}|${rowSym}`);
                    return (
                      <tr key={rowSym}>
                        <td className="px-2 py-1 font-semibold text-slate-200">
                          {rowSym}
                          {rowSym === primarySym && (
                            <span className="ml-1 rounded bg-sky-500/15 px-1 text-[9px] text-sky-300">
                              BASE
                            </span>
                          )}
                        </td>
                        {matrixSymbols.map((colSym) => {
                          const cell = corrMatrix.get(`${rowSym}|${colSym}`);
                          const isDiag = rowSym === colSym;
                          return (
                            <td
                              key={colSym}
                              title={
                                cell
                                  ? `${rowSym} vs ${colSym}: r=${fmtRatio(cell.corr)}, N=${cell.n} overlapping days`
                                  : undefined
                              }
                              className={`border border-[#0B0E13] px-2 py-1 text-center ${corrCellClass(
                                cell?.corr ?? null,
                                isDiag
                              )}`}
                            >
                              {isDiag ? "1.00" : fmtRatio(cell?.corr)}
                            </td>
                          );
                        })}
                        <td className="px-2 py-1 text-right text-sky-300">
                          {rowSym === primarySym ? "1.00" : fmtRatio(pairToPrimary?.beta)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}