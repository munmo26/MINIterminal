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
import { fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import type { DailySeriesPoint, ScreenerRow, SymbolBundle } from "@/lib/types";

type CompMode = "BASE100" | "RET_PCT" | "RATIO";
type PriceBasis = "ADJ" | "CLOSE";
type TimeRange = "1Y" | "3Y" | "5Y" | "ALL";

const LINE_COLORS = [
  "#38BDF8", // primary (sky)
  "#F59E0B", // amber
  "#10B981", // emerald
  "#A78BFA", // violet
  "#FB7185", // rose
];

interface Props {
  bundle: SymbolBundle;
  rows: ScreenerRow[];
  validSymbols: Set<string>;
  bundles: Record<string, SymbolBundle>;
  bundleErrors: Record<string, string>;
  monoFontFamily?: string;
  onRequestSymbols: (symbols: string[]) => void;
}

interface CompStatRow {
  symbol: string;
  color: string;
  isPrimary: boolean;
  startPrice: number | null;
  endPrice: number | null;
  totalReturn: number | null;
  cagr: number | null;
  annVol: number | null;
  maxDrawdown: number | null;
  peRatio: number | null;
  roic: number | null;
  loading: boolean;
  error: string | null;
}

interface RatioStats {
  p25: number;
  median: number;
  p75: number;
  current: number;
  start: number;
  changePct: number | null;
  percentileRank: number;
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

function fmtSignedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const p = v * 100;
  return `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
}

export default function CompPane({
  bundle,
  rows,
  validSymbols,
  bundles,
  bundleErrors,
  monoFontFamily,
  onRequestSymbols,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const primarySym = bundle.company.symbol;

  const [mode, setMode] = useState<CompMode>("BASE100");
  const [basis, setBasis] = useState<PriceBasis>("ADJ");
  const [range, setRange] = useState<TimeRange>("3Y");
  const [peersBySymbol, setPeersBySymbol] = useState<Record<string, string[]>>({});
  const [addInput, setAddInput] = useState("");
  const [inputError, setInputError] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const rowMap = useMemo(() => new Map(rows.map((r) => [r.symbol, r])), [rows]);

  const sectorPeerSuggestions = useMemo(() => {
    const sector = bundle.company.sector;
    return rows
      .filter((r) => r.sector === sector && r.symbol !== primarySym)
      .sort((a, b) => (b.marketCap ?? 0) - (a.marketCap ?? 0))
      .slice(0, 6)
      .map((r) => r.symbol);
  }, [rows, bundle.company.sector, primarySym]);

  const activePeers = useMemo(() => {
    const saved = peersBySymbol[primarySym];
    if (saved !== undefined) return saved;
    return sectorPeerSuggestions.slice(0, 1);
  }, [peersBySymbol, primarySym, sectorPeerSuggestions]);

  const comparedSymbols = useMemo(
    () => [primarySym, ...activePeers],
    [primarySym, activePeers]
  );

  // Trigger lazy fetches for any comparison symbol not yet cached
  useEffect(() => {
    const missing = activePeers.filter((s) => !bundles[s] && !bundleErrors[s]);
    if (missing.length > 0) {
      onRequestSymbols(missing);
    }
  }, [activePeers, bundles, bundleErrors, onRequestSymbols]);

  const cutoffDate = useMemo(() => {
    const all = bundle.dailySeries;
    if (all.length === 0 || range === "ALL") return null;
    const latest = all[all.length - 1].date;
    const yrs = range === "1Y" ? 1 : range === "3Y" ? 3 : 5;
    return subtractYears(latest, yrs);
  }, [bundle.dailySeries, range]);

  // Build filtered price maps per loaded symbol
  const rawSeriesBySym = useMemo(() => {
    const out: Record<string, { date: string; price: number }[]> = {};
    for (const sym of comparedSymbols) {
      const b = sym === primarySym ? bundle : bundles[sym];
      if (!b) continue;
      const pts: { date: string; price: number }[] = [];
      for (const pt of b.dailySeries) {
        if (cutoffDate && pt.date < cutoffDate) continue;
        const px = resolvePx(pt, basis);
        if (px !== null) {
          pts.push({ date: pt.date, price: px });
        }
      }
      if (pts.length > 0) {
        out[sym] = pts;
      }
    }
    return out;
  }, [comparedSymbols, primarySym, bundle, bundles, cutoffDate, basis]);

  // Align all loaded symbols to the latest common start date inside the chosen range
  const commonStartDate = useMemo(() => {
    let maxStart: string | null = null;
    for (const sym of comparedSymbols) {
      const pts = rawSeriesBySym[sym];
      if (!pts || pts.length === 0) continue;
      const first = pts[0].date;
      if (maxStart === null || first > maxStart) {
        maxStart = first;
      }
    }
    return maxStart;
  }, [comparedSymbols, rawSeriesBySym]);

  const alignedBySym = useMemo(() => {
    const out: Record<string, { date: string; price: number; base100: number; retPct: number }[]> = {};
    if (!commonStartDate) return out;
    for (const sym of comparedSymbols) {
      const pts = rawSeriesBySym[sym];
      if (!pts) continue;
      const sliced = pts.filter((p) => p.date >= commonStartDate);
      if (sliced.length === 0) continue;
      const base = sliced[0].price;
      if (base <= 0) continue;
      out[sym] = sliced.map((p) => ({
        date: p.date,
        price: p.price,
        base100: (p.price / base) * 100,
        retPct: (p.price / base - 1) * 100,
      }));
    }
    return out;
  }, [comparedSymbols, rawSeriesBySym, commonStartDate]);

  // Ratio series (Primary / First Peer)
  const ratioPeerSym = activePeers[0] ?? null;

  const ratioSeries = useMemo(() => {
    if (!ratioPeerSym) return [];
    const aPts = alignedBySym[primarySym];
    const bPts = alignedBySym[ratioPeerSym];
    if (!aPts || !bPts) return [];
    const bMap = new Map(bPts.map((p) => [p.date, p.price]));
    const res: { date: string; value: number }[] = [];
    for (const p of aPts) {
      const bp = bMap.get(p.date);
      if (bp !== undefined && bp > 0) {
        res.push({ date: p.date, value: p.price / bp });
      }
    }
    return res;
  }, [alignedBySym, primarySym, ratioPeerSym]);

  const ratioStats = useMemo<RatioStats | null>(() => {
    if (ratioSeries.length < 5) return null;
    const vals = ratioSeries.map((p) => p.value);
    const start = vals[0];
    const current = vals[vals.length - 1];
    const sorted = [...vals].sort((a, b) => a - b);
    const belowOrEq = sorted.filter((x) => x <= current).length;
    return {
      p25: quantile(sorted, 0.25),
      median: quantile(sorted, 0.5),
      p75: quantile(sorted, 0.75),
      current,
      start,
      changePct: start > 0 ? (current - start) / start : null,
      percentileRank: (belowOrEq / sorted.length) * 100,
    };
  }, [ratioSeries]);

  // Summary statistics per symbol over the aligned window
  const statRows = useMemo<CompStatRow[]>(() => {
    return comparedSymbols.map((sym, idx) => {
      const color = LINE_COLORS[idx % LINE_COLORS.length];
      const meta = rowMap.get(sym);
      const pts = alignedBySym[sym];
      const err = bundleErrors[sym] ?? null;
      const loading = sym !== primarySym && !bundles[sym] && !err;

      if (!pts || pts.length < 2) {
        return {
          symbol: sym,
          color,
          isPrimary: sym === primarySym,
          startPrice: null,
          endPrice: null,
          totalReturn: null,
          cagr: null,
          annVol: null,
          maxDrawdown: null,
          peRatio: meta?.peRatio ?? null,
          roic: meta?.roic ?? null,
          loading,
          error: err,
        };
      }

      const startPrice = pts[0].price;
      const endPrice = pts[pts.length - 1].price;
      const totalReturn = startPrice > 0 ? endPrice / startPrice - 1 : null;

      const d0 = Date.parse(pts[0].date);
      const d1 = Date.parse(pts[pts.length - 1].date);
      const years = (d1 - d0) / (365.25 * 24 * 3600 * 1000);
      const cagr =
        years >= 0.25 && startPrice > 0 && endPrice > 0
          ? Math.pow(endPrice / startPrice, 1 / years) - 1
          : null;

      const rets: number[] = [];
      let peak = pts[0].price;
      let maxDd = 0;
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1].price;
        const curr = pts[i].price;
        if (prev > 0) {
          rets.push(curr / prev - 1);
        }
        if (curr > peak) peak = curr;
        const dd = peak > 0 ? curr / peak - 1 : 0;
        if (dd < maxDd) maxDd = dd;
      }

      let annVol: number | null = null;
      if (rets.length >= 10) {
        const mean = rets.reduce((s, x) => s + x, 0) / rets.length;
        const variance =
          rets.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (rets.length - 1);
        annVol = Math.sqrt(variance) * Math.sqrt(252);
      }

      return {
        symbol: sym,
        color,
        isPrimary: sym === primarySym,
        startPrice,
        endPrice,
        totalReturn,
        cagr,
        annVol,
        maxDrawdown: maxDd,
        peRatio: meta?.peRatio ?? null,
        roic: meta?.roic ?? null,
        loading,
        error: err,
      };
    });
  }, [comparedSymbols, alignedBySym, rowMap, bundleErrors, bundles, primarySym]);

  // Render Lightweight Charts
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    if (mode === "RATIO" && ratioSeries.length < 2) return;
    if (mode !== "RATIO" && (!alignedBySym[primarySym] || alignedBySym[primarySym].length < 2)) {
      return;
    }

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
      rightPriceScale: {
        borderColor: "#232A34",
      },
      timeScale: {
        borderColor: "#232A34",
        timeVisible: false,
      },
    });

    if (mode === "RATIO") {
      const area = chart.addSeries(AreaSeries, {
        lineColor: "#F59E0B",
        topColor: "rgba(245, 158, 11, 0.25)",
        bottomColor: "rgba(245, 158, 11, 0.01)",
        lineWidth: 2,
        priceFormat: {
          type: "custom",
          minMove: 0.0001,
          formatter: (v: number) => (v >= 10 ? v.toFixed(2) : v.toFixed(3)),
        },
      });
      area.setData(ratioSeries.map((p) => ({ time: p.date as Time, value: p.value })));

      if (ratioStats) {
        area.createPriceLine({
          price: ratioStats.p75,
          color: "#FB7185",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "P75",
        });
        area.createPriceLine({
          price: ratioStats.median,
          color: "#FBBF24",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: "MED",
        });
        area.createPriceLine({
          price: ratioStats.p25,
          color: "#34D399",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "P25",
        });
      }
    } else {
      let refAdded = false;
      comparedSymbols.forEach((sym, idx) => {
        const pts = alignedBySym[sym];
        if (!pts || pts.length < 2) return;
        const color = LINE_COLORS[idx % LINE_COLORS.length];
        const s = chart.addSeries(LineSeries, {
          color,
          lineWidth: sym === primarySym ? 2 : 1,
          priceFormat: {
            type: "custom",
            minMove: 0.01,
            formatter: (v: number) =>
              mode === "RET_PCT"
                ? `${v >= 0 ? "+" : ""}${v.toFixed(1)}%`
                : v.toFixed(1),
          },
        });
        s.setData(
          pts.map((p) => ({
            time: p.date as Time,
            value: mode === "RET_PCT" ? p.retPct : p.base100,
          }))
        );
        if (!refAdded) {
          refAdded = true;
          s.createPriceLine({
            price: mode === "RET_PCT" ? 0 : 100,
            color: "#475569",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: false,
            title: "",
          });
        }
      });
    }

    chart.timeScale().fitContent();
    chart.subscribeCrosshairMove((param) => {
      setHoveredDate(timeToIso(param.time));
    });

    return () => {
      chart.remove();
    };
  }, [mode, comparedSymbols, alignedBySym, primarySym, ratioSeries, ratioStats, monoFontFamily]);

  function addPeer(raw: string) {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    if (clean === primarySym) {
      setInputError(`${clean} is already the primary ticker`);
      return;
    }
    if (!validSymbols.has(clean)) {
      setInputError(`Unknown S&P 100 symbol "${clean}"`);
      return;
    }
    if (activePeers.includes(clean)) {
      setInputError(`${clean} is already added`);
      return;
    }
    if (activePeers.length >= 4) {
      setInputError("Max 5 symbols per comparison (remove one first)");
      return;
    }
    setInputError(null);
    setPeersBySymbol((prev) => ({
      ...prev,
      [primarySym]: [...activePeers, clean],
    }));
    setAddInput("");
  }

  function removePeer(sym: string) {
    setInputError(null);
    setPeersBySymbol((prev) => ({
      ...prev,
      [primarySym]: activePeers.filter((s) => s !== sym),
    }));
  }

  // Live hover readout
  const readoutDate = useMemo(() => {
    if (hoveredDate) return hoveredDate;
    const pPts = alignedBySym[primarySym];
    return pPts && pPts.length > 0 ? pPts[pPts.length - 1].date : null;
  }, [hoveredDate, alignedBySym, primarySym]);

  const hoveredRatioVal = useMemo(() => {
    if (ratioSeries.length === 0) return null;
    if (hoveredDate) {
      const found = ratioSeries.find((p) => p.date === hoveredDate);
      if (found) return found.value;
    }
    return ratioSeries[ratioSeries.length - 1].value;
  }, [ratioSeries, hoveredDate]);

  const quickAddChoices = sectorPeerSuggestions
    .filter((s) => !activePeers.includes(s))
    .slice(0, 3);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Active ticker chips */}
          {comparedSymbols.map((sym, idx) => {
            const color = LINE_COLORS[idx % LINE_COLORS.length];
            const isPrim = sym === primarySym;
            const isLoading = sym !== primarySym && !bundles[sym] && !bundleErrors[sym];
            return (
              <span
                key={sym}
                className="flex items-center gap-1 rounded border border-[#283140] bg-[#11161E] px-1.5 py-0.5 text-[10px] font-semibold text-slate-200"
              >
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ backgroundColor: color }}
                />
                <span>{sym}</span>
                {isLoading && <span className="text-[9px] text-amber-400">...</span>}
                {!isPrim && (
                  <button
                    type="button"
                    title={`Remove ${sym}`}
                    onClick={() => removePeer(sym)}
                    className="text-slate-500 hover:text-rose-400"
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            );
          })}

          {activePeers.length < 4 && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                addPeer(addInput);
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
                className="w-20 rounded-l border border-[#283140] bg-[#07090C] px-1.5 py-0.5 font-mono text-[10px] uppercase text-amber-200 placeholder:normal-case placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
              />
              <button
                type="submit"
                title="Add ticker to comparison"
                className="rounded-r border border-l-0 border-[#283140] bg-[#161D27] px-1.5 py-0.5 text-slate-300 hover:bg-amber-500 hover:text-slate-950"
              >
                <Plus className="h-3 w-3" />
              </button>
            </form>
          )}

          {activePeers.length < 4 &&
            quickAddChoices.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => addPeer(s)}
                className="hidden rounded border border-dashed border-[#2A3444] px-1.5 py-0.5 text-[10px] text-slate-400 hover:border-amber-500/60 hover:text-amber-300 xl:inline-block"
              >
                +{s}
              </button>
            ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Mode */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(
              [
                { id: "BASE100", label: "BASE 100" },
                { id: "RET_PCT", label: "RET %" },
                { id: "RATIO", label: "RATIO A/B" },
              ] as { id: CompMode; label: string }[]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setMode(m.id)}
                className={`rounded px-1.5 py-0.5 font-semibold ${
                  mode === m.id
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Basis */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["ADJ", "CLOSE"] as PriceBasis[]).map((b) => (
              <button
                key={b}
                type="button"
                title={b === "ADJ" ? "Dividend-Adjusted Total Return" : "Split-Adjusted Close"}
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

      {/* Live Readout Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1A2029] bg-[#0E1218] px-2.5 py-1 font-mono text-[10px] tabular-nums">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="text-slate-400">{readoutDate ?? "—"}</span>
          {mode === "RATIO" ? (
            ratioPeerSym ? (
              <span className="text-amber-300">
                {primarySym} / {ratioPeerSym} ={" "}
                <strong>
                  {hoveredRatioVal !== null
                    ? hoveredRatioVal >= 10
                      ? hoveredRatioVal.toFixed(2)
                      : hoveredRatioVal.toFixed(3)
                    : "—"}
                </strong>
              </span>
            ) : (
              <span className="text-slate-500">Add a second ticker for A/B ratio</span>
            )
          ) : (
            comparedSymbols.map((sym, idx) => {
              const pts = alignedBySym[sym];
              if (!pts || pts.length === 0) return null;
              const match = readoutDate
                ? pts.find((p) => p.date === readoutDate) ?? pts[pts.length - 1]
                : pts[pts.length - 1];
              const color = LINE_COLORS[idx % LINE_COLORS.length];
              return (
                <span key={sym} className="flex items-center gap-1">
                  <span style={{ color }} className="font-bold">
                    {sym}
                  </span>
                  <span className="text-slate-200">
                    {mode === "RET_PCT"
                      ? `${match.retPct >= 0 ? "+" : ""}${match.retPct.toFixed(1)}%`
                      : match.base100.toFixed(1)}
                  </span>
                </span>
              );
            })
          )}
        </div>

        {mode === "RATIO" && ratioStats ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-emerald-400">
              P25 {ratioStats.p25 >= 10 ? ratioStats.p25.toFixed(2) : ratioStats.p25.toFixed(3)}
            </span>
            <span className="text-amber-300">
              MED{" "}
              {ratioStats.median >= 10 ? ratioStats.median.toFixed(2) : ratioStats.median.toFixed(3)}
            </span>
            <span className="text-rose-400">
              P75 {ratioStats.p75 >= 10 ? ratioStats.p75.toFixed(2) : ratioStats.p75.toFixed(3)}
            </span>
            <span className="rounded border border-[#263040] bg-[#090B0E] px-1.5 py-0.5 text-slate-200">
              PCTL {ratioStats.percentileRank.toFixed(0)}%
            </span>
            <span
              className={
                ratioStats.changePct !== null && ratioStats.changePct < 0
                  ? "text-rose-400"
                  : "text-emerald-400"
              }
            >
              {range} {fmtSignedPct(ratioStats.changePct)}
            </span>
          </div>
        ) : (
          <span className="text-slate-500">
            BASE {commonStartDate ?? "—"} ({basis})
          </span>
        )}
      </div>

      {/* Chart Area */}
      <div className="relative min-h-[180px] flex-1">
        {mode === "RATIO" && !ratioPeerSym ? (
          <div className="flex h-full items-center justify-center font-mono text-xs text-slate-400">
            Add at least one comparison ticker above to plot {primarySym} / Peer relative strength.
          </div>
        ) : mode === "RATIO" && ratioSeries.length < 2 ? (
          <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-slate-400">
            <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
            <span>Loading {ratioPeerSym} price history...</span>
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
      </div>

      {/* Comparative Performance Table */}
      <div className="shrink-0 overflow-x-auto border-t border-[#232A34] bg-[#0D1117]">
        <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
          <thead>
            <tr className="border-b border-[#1F2631] bg-[#121720] text-slate-400">
              <th className="px-2.5 py-1 text-left font-semibold">TICKER</th>
              <th className="px-2 py-1 text-right font-semibold">PRICE</th>
              <th className="px-2 py-1 text-right font-semibold">{range} RET</th>
              <th className="px-2 py-1 text-right font-semibold">CAGR</th>
              <th className="px-2 py-1 text-right font-semibold">ANN VOL</th>
              <th className="px-2 py-1 text-right font-semibold">MAX DD</th>
              <th className="px-2 py-1 text-right font-semibold">P/E</th>
              <th className="px-2 py-1 text-right font-semibold">ROIC</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#171D26]">
            {statRows.map((r) => (
              <tr key={r.symbol} className="hover:bg-[#141A24]">
                <td className="px-2.5 py-1 font-semibold text-slate-200">
                  <span className="flex items-center gap-1.5">
                    <span
                      className="inline-block h-2 w-2 rounded-full"
                      style={{ backgroundColor: r.color }}
                    />
                    <span>{r.symbol}</span>
                    {r.isPrimary && (
                      <span className="rounded bg-sky-500/15 px-1 text-[9px] text-sky-300">
                        BASE
                      </span>
                    )}
                    {r.loading && <span className="text-amber-400">loading...</span>}
                    {r.error && <span className="text-rose-400">err</span>}
                  </span>
                </td>
                <td className="px-2 py-1 text-right text-slate-200">{fmtPrice(r.endPrice)}</td>
                <td
                  className={`px-2 py-1 text-right font-semibold ${
                    r.totalReturn === null
                      ? "text-slate-500"
                      : r.totalReturn < 0
                        ? "text-rose-400"
                        : "text-emerald-400"
                  }`}
                >
                  {fmtSignedPct(r.totalReturn)}
                </td>
                <td
                  className={`px-2 py-1 text-right ${
                    r.cagr === null
                      ? "text-slate-500"
                      : r.cagr < 0
                        ? "text-rose-400"
                        : "text-emerald-400"
                  }`}
                >
                  {fmtSignedPct(r.cagr)}
                </td>
                <td className="px-2 py-1 text-right text-amber-300">{fmtPct(r.annVol)}</td>
                <td className="px-2 py-1 text-right text-rose-400">{fmtPct(r.maxDrawdown)}</td>
                <td className="px-2 py-1 text-right text-slate-300">{fmtNum(r.peRatio, "x")}</td>
                <td className="px-2 py-1 text-right text-sky-300">{fmtPct(r.roic)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}