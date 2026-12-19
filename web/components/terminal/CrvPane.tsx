"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries,
  ColorType,
  CrosshairMode,
  LineSeries,
  LineStyle,
  createChart,
  type Time,
} from "lightweight-charts";
import type {
  MacroHistoryPayload,
  MacroRatePoint,
  MacroSnapshot,
} from "@/lib/types";

type HistoryView = "RATES" | "SPREADS" | "REAL_INFL" | "CREDIT";
type TimeRange = "1Y" | "3Y" | "5Y" | "ALL";

interface TenorDef {
  id: string;
  label: string;
  years: number;
}

const CURVE_TENORS: TenorDef[] = [
  { id: "DGS1MO", label: "1M", years: 1 / 12 },
  { id: "DGS3MO", label: "3M", years: 0.25 },
  { id: "DGS6MO", label: "6M", years: 0.5 },
  { id: "DGS1", label: "1Y", years: 1 },
  { id: "DGS2", label: "2Y", years: 2 },
  { id: "DGS5", label: "5Y", years: 5 },
  { id: "DGS10", label: "10Y", years: 10 },
  { id: "DGS20", label: "20Y", years: 20 },
  { id: "DGS30", label: "30Y", years: 30 },
];

// Module-level cache so multiple CRV panes or tab switches do not re-fetch /api/macro
let cachedMacroPayload: MacroHistoryPayload | null = null;
let inflightMacroPromise: Promise<MacroHistoryPayload> | null = null;

function fetchMacroOnce(): Promise<MacroHistoryPayload> {
  if (cachedMacroPayload) return Promise.resolve(cachedMacroPayload);
  if (!inflightMacroPromise) {
    inflightMacroPromise = fetch("/api/macro")
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const json = (await res.json()) as MacroHistoryPayload;
        cachedMacroPayload = json;
        return json;
      })
      .finally(() => {
        inflightMacroPromise = null;
      });
  }
  return inflightMacroPromise;
}

function shiftIsoDate(isoDate: string, monthsBack: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 - monthsBack, d));
  return dt.toISOString().slice(0, 10);
}

function subtractYears(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${y - years}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function lookupOnOrBefore(
  pts: MacroRatePoint[] | undefined,
  targetIso: string,
  maxGapDays = 14
): MacroRatePoint | null {
  if (!pts || pts.length === 0) return null;
  let lo = 0;
  let hi = pts.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].date <= targetIso) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (idx === -1) return null;
  const gapDays = (Date.parse(targetIso) - Date.parse(pts[idx].date)) / 86400000;
  return gapDays <= maxGapDays ? pts[idx] : null;
}

function timeToIso(t: Time | undefined): string | null {
  if (!t) return null;
  if (typeof t === "string") return t;
  if (typeof t === "object" && "year" in t && "month" in t && "day" in t) {
    return `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}`;
  }
  return null;
}

function fmtRate(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v.toFixed(2)}%`;
}

function fmtBpsDelta(cur: number | null, prev: number | null): string {
  if (cur === null || prev === null || !Number.isFinite(cur) || !Number.isFinite(prev)) return "—";
  const bps = Math.round((cur - prev) * 100);
  return `${bps >= 0 ? "+" : ""}${bps}`;
}

interface Props {
  initialSnapshot?: MacroSnapshot;
  monoFontFamily?: string;
}

export default function CrvPane({ initialSnapshot, monoFontFamily }: Props) {
  const [payload, setPayload] = useState<MacroHistoryPayload | null>(() => cachedMacroPayload);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<HistoryView>("RATES");
  const [range, setRange] = useState<TimeRange>("3Y");
  const [show1M, setShow1M] = useState(true);
  const [show3M, setShow3M] = useState(false);
  const [show1Y, setShow1Y] = useState(true);
  const [hoveredTenorIdx, setHoveredTenorIdx] = useState<number | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const chartRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (payload) return;
    let cancelled = false;
    fetchMacroOnce()
      .then((res) => {
        if (!cancelled) setPayload(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load macro rates");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const latestMap = useMemo(() => {
    const out: Record<string, { value: number; date: string }> = {
      ...(initialSnapshot?.latest ?? {}),
    };
    if (payload) {
      for (const [sid, pts] of Object.entries(payload.series)) {
        if (pts.length > 0) {
          const last = pts[pts.length - 1];
          out[sid] = { value: last.value, date: last.date };
        }
      }
    }
    return out;
  }, [initialSnapshot, payload]);

  // Exact common-date 10Y Real Yield series = DGS10 - T10YIE
  const real10ySeries = useMemo<MacroRatePoint[]>(() => {
    if (!payload) return [];
    const d10 = payload.series["DGS10"] ?? [];
    const bei = payload.series["T10YIE"] ?? [];
    const beiMap = new Map(bei.map((p) => [p.date, p.value]));
    const out: MacroRatePoint[] = [];
    for (const p of d10) {
      const b = beiMap.get(p.date);
      if (b !== undefined) {
        out.push({ date: p.date, value: Math.round((p.value - b) * 1000) / 1000 });
      }
    }
    return out;
  }, [payload]);

  const latestReal10y =
    real10ySeries.length > 0
      ? real10ySeries[real10ySeries.length - 1]
      : latestMap["DGS10"] && latestMap["T10YIE"]
        ? {
            date:
              latestMap["DGS10"].date <= latestMap["T10YIE"].date
                ? latestMap["DGS10"].date
                : latestMap["T10YIE"].date,
            value: latestMap["DGS10"].value - latestMap["T10YIE"].value,
          }
        : null;

  // Build Yield Curve comparison snapshots (Live, 1M Ago, 3M Ago, 1Y Ago)
  const curveData = useMemo(() => {
    const d10Latest = latestMap["DGS10"]?.date ?? null;
    const anchorDate =
      d10Latest ??
      Object.values(latestMap).reduce<string | null>(
        (max, cur) => (max === null || cur.date > max ? cur.date : max),
        null
      );

    const target1M = anchorDate ? shiftIsoDate(anchorDate, 1) : null;
    const target3M = anchorDate ? shiftIsoDate(anchorDate, 3) : null;
    const target1Y = anchorDate ? shiftIsoDate(anchorDate, 12) : null;

    const rows = CURVE_TENORS.map((t) => {
      const pts = payload?.series[t.id];
      const livePt =
        pts && pts.length > 0
          ? pts[pts.length - 1]
          : latestMap[t.id]
            ? { date: latestMap[t.id].date, value: latestMap[t.id].value }
            : null;
      const p1m = target1M ? lookupOnOrBefore(pts, target1M) : null;
      const p3m = target3M ? lookupOnOrBefore(pts, target3M) : null;
      const p1y = target1Y ? lookupOnOrBefore(pts, target1Y) : null;

      return {
        ...t,
        live: livePt?.value ?? null,
        liveDate: livePt?.date ?? null,
        m1: p1m?.value ?? null,
        m3: p3m?.value ?? null,
        y1: p1y?.value ?? null,
      };
    });

    const allVals: number[] = [];
    for (const r of rows) {
      if (r.live !== null) allVals.push(r.live);
      if (show1M && r.m1 !== null) allVals.push(r.m1);
      if (show3M && r.m3 !== null) allVals.push(r.m3);
      if (show1Y && r.y1 !== null) allVals.push(r.y1);
    }

    const rawMin = allVals.length > 0 ? Math.min(...allVals) : 0;
    const rawMax = allVals.length > 0 ? Math.max(...allVals) : 6;
    const pad = Math.max(0.25, (rawMax - rawMin) * 0.14);
    const yMin = Math.floor((rawMin - pad) * 4) / 4;
    const yMax = Math.ceil((rawMax + pad) * 4) / 4;

    return { anchorDate, target1M, target3M, target1Y, rows, yMin, yMax };
  }, [latestMap, payload, show1M, show3M, show1Y]);

  // Filter historical series for lightweight-charts
  const activeHistory = useMemo(() => {
    if (!payload) return null;
    const latestDt =
      curveData.anchorDate ??
      payload.asOfDate ??
      null;
    const cutoff =
      range === "ALL" || !latestDt
        ? null
        : subtractYears(latestDt, range === "1Y" ? 1 : range === "3Y" ? 3 : 5);

    const filt = (arr: MacroRatePoint[] | undefined): MacroRatePoint[] => {
      if (!arr) return [];
      return cutoff ? arr.filter((p) => p.date >= cutoff) : arr;
    };

    if (view === "RATES") {
      return [
        { id: "DGS10", label: "10Y UST", color: "#F59E0B", width: 2 as const, dashed: false, data: filt(payload.series["DGS10"]) },
        { id: "DGS2", label: "2Y UST", color: "#38BDF8", width: 2 as const, dashed: false, data: filt(payload.series["DGS2"]) },
        { id: "DGS3MO", label: "3M BILL", color: "#10B981", width: 1 as const, dashed: false, data: filt(payload.series["DGS3MO"]) },
        { id: "DFF", label: "FED FUNDS", color: "#A78BFA", width: 1 as const, dashed: true, data: filt(payload.series["DFF"]) },
      ];
    }
    if (view === "SPREADS") {
      return [
        { id: "T10Y2Y", label: "10Y-2Y", color: "#38BDF8", width: 2 as const, dashed: false, data: filt(payload.series["T10Y2Y"]) },
        { id: "T10Y3M", label: "10Y-3M", color: "#F59E0B", width: 2 as const, dashed: false, data: filt(payload.series["T10Y3M"]) },
      ];
    }
    if (view === "REAL_INFL") {
      return [
        { id: "DGS10", label: "10Y NOMINAL", color: "#94A3B8", width: 1 as const, dashed: true, data: filt(payload.series["DGS10"]) },
        { id: "REAL10Y", label: "10Y REAL", color: "#10B981", width: 2 as const, dashed: false, data: filt(real10ySeries) },
        { id: "T10YIE", label: "10Y BREAKEVEN", color: "#F59E0B", width: 2 as const, dashed: false, data: filt(payload.series["T10YIE"]) },
      ];
    }
    return [
      { id: "BAMLH0A0HYM2", label: "US HY OAS", color: "#FB7185", width: 2 as const, dashed: false, data: filt(payload.series["BAMLH0A0HYM2"]) },
    ];
  }, [payload, curveData.anchorDate, range, view, real10ySeries]);

  // Render Lightweight Charts time-series panel
  useEffect(() => {
    const el = chartRef.current;
    if (!el || !activeHistory) return;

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

    if (view === "CREDIT") {
      const s = activeHistory[0];
      if (s && s.data.length > 0) {
        const area = chart.addSeries(AreaSeries, {
          lineColor: "#FB7185",
          topColor: "rgba(251, 113, 133, 0.25)",
          bottomColor: "rgba(251, 113, 133, 0.02)",
          lineWidth: 2,
          priceFormat: {
            type: "custom",
            minMove: 0.01,
            formatter: (v: number) => `${v.toFixed(2)}%`,
          },
        });
        area.setData(s.data.map((p) => ({ time: p.date as Time, value: p.value })));
      }
    } else {
      activeHistory.forEach((s, idx) => {
        if (s.data.length === 0) return;
        const line = chart.addSeries(LineSeries, {
          color: s.color,
          lineWidth: s.width,
          lineStyle: s.dashed ? LineStyle.Dashed : LineStyle.Solid,
          priceFormat: {
            type: "custom",
            minMove: 0.01,
            formatter: (v: number) => `${v.toFixed(2)}%`,
          },
        });
        line.setData(s.data.map((p) => ({ time: p.date as Time, value: p.value })));
        if ((view === "SPREADS" || view === "REAL_INFL") && idx === 0) {
          line.createPriceLine({
            price: 0,
            color: "#64748B",
            lineWidth: 1,
            lineStyle: LineStyle.Dashed,
            axisLabelVisible: true,
            title: "0%",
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
  }, [activeHistory, view, monoFontFamily]);

  // Crosshair readout values
  const readout = useMemo(() => {
    if (!activeHistory) return null;
    const items = activeHistory.map((s) => {
      const pt = hoveredDate
        ? lookupOnOrBefore(s.data, hoveredDate, 7) ?? s.data[s.data.length - 1]
        : s.data[s.data.length - 1];
      return {
        id: s.id,
        label: s.label,
        color: s.color,
        date: pt?.date ?? null,
        value: pt?.value ?? null,
      };
    });
    const refDate = hoveredDate ?? items[0]?.date ?? "—";
    return { refDate, items };
  }, [activeHistory, hoveredDate]);

  // SVG Yield Curve geometry
  const svgW = 620;
  const svgH = 225;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const xPos = (i: number) => padL + (i / (CURVE_TENORS.length - 1)) * plotW;
  const yPos = (v: number) => {
    const span = Math.max(0.25, curveData.yMax - curveData.yMin);
    return padT + ((curveData.yMax - v) / span) * plotH;
  };

  function buildPolyline(getter: (r: (typeof curveData.rows)[number]) => number | null): string {
    const pts: string[] = [];
    curveData.rows.forEach((r, idx) => {
      const val = getter(r);
      if (val !== null) {
        pts.push(`${xPos(idx).toFixed(1)},${yPos(val).toFixed(1)}`);
      }
    });
    return pts.join(" ");
  }

  const yTicks = useMemo(() => {
    const out: number[] = [];
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      out.push(curveData.yMin + ((curveData.yMax - curveData.yMin) * i) / steps);
    }
    return out;
  }, [curveData.yMin, curveData.yMax]);

  const d10 = latestMap["DGS10"];
  const d3m = latestMap["DGS3MO"];
  const d2 = latestMap["DGS2"];
  const dff = latestMap["DFF"];
  const s2s10 = latestMap["T10Y2Y"];
  const s3m10 = latestMap["T10Y3M"];
  const hyOas = latestMap["BAMLH0A0HYM2"];
  const bei = latestMap["T10YIE"];

  const hoveredTenor = hoveredTenorIdx !== null ? curveData.rows[hoveredTenorIdx] : null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-bold text-amber-300">US TREASURY CURVE &amp; MACRO RATES</span>
          <span className="rounded border border-[#232A34] bg-[#07090C] px-1.5 py-0.5 text-slate-400">
            AS OF {curveData.anchorDate ?? "—"}
          </span>
          <span className="hidden text-slate-500 sm:inline">
            SOURCE: U.S. TREASURY H.15 / FRED (NEON)
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Curve Comparison Toggles */}
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setShow1M((v) => !v)}
              className={`rounded border px-1.5 py-0.5 ${
                show1M
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500"
              }`}
            >
              1M AGO
            </button>
            <button
              type="button"
              onClick={() => setShow3M((v) => !v)}
              className={`rounded border px-1.5 py-0.5 ${
                show3M
                  ? "border-purple-500/50 bg-purple-500/15 text-purple-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500"
              }`}
            >
              3M AGO
            </button>
            <button
              type="button"
              onClick={() => setShow1Y((v) => !v)}
              className={`rounded border px-1.5 py-0.5 ${
                show1Y
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500"
              }`}
            >
              1Y AGO
            </button>
          </div>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        <div className="space-y-3">
          {/* Top 8-Card Live Macro Strip */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
            <div
              title="3-Month US Treasury (DGS3MO) — live Rf anchor for RISK & PORT Sharpe/Sortino"
              className="rounded border border-emerald-500/30 bg-[#0E1514] p-2 font-mono"
            >
              <div className="text-[9px] text-emerald-300">3M T-BILL (Rf SHARPE)</div>
              <div className="mt-0.5 text-sm font-bold text-slate-100">{fmtRate(d3m?.value)}</div>
              <div className="text-[9px] text-slate-500">{d3m?.date ?? "—"}</div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">2Y TREASURY (DGS2)</div>
              <div className="mt-0.5 text-sm font-bold text-sky-300">{fmtRate(d2?.value)}</div>
              <div className="text-[9px] text-slate-500">{d2?.date ?? "—"}</div>
            </div>

            <div
              title="10-Year US Treasury (DGS10) — live Rf anchor for VAL WACC & DCF"
              className="rounded border border-amber-500/30 bg-[#15120D] p-2 font-mono"
            >
              <div className="text-[9px] text-amber-300">10Y UST (Rf DCF)</div>
              <div className="mt-0.5 text-sm font-bold text-amber-200">{fmtRate(d10?.value)}</div>
              <div className="text-[9px] text-slate-500">{d10?.date ?? "—"}</div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">10Y − 2Y SPREAD</div>
              <div
                className={`mt-0.5 text-sm font-bold ${
                  s2s10 && s2s10.value < 0 ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {s2s10 ? `${s2s10.value >= 0 ? "+" : ""}${s2s10.value.toFixed(2)}%` : "—"}
              </div>
              <div className="text-[9px] text-slate-500">
                {s2s10 ? (s2s10.value < 0 ? "INVERTED" : "NORMAL") : "—"}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">10Y − 3M SPREAD</div>
              <div
                className={`mt-0.5 text-sm font-bold ${
                  s3m10 && s3m10.value < 0 ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {s3m10 ? `${s3m10.value >= 0 ? "+" : ""}${s3m10.value.toFixed(2)}%` : "—"}
              </div>
              <div className="text-[9px] text-slate-500">
                {s3m10 ? (s3m10.value < 0 ? "INVERTED" : "NORMAL") : "—"}
              </div>
            </div>

            <div
              title="10Y Real Yield = DGS10 minus 10Y Breakeven Inflation (T10YIE) on exact common date"
              className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono"
            >
              <div className="text-[9px] text-slate-400">10Y REAL / BEI</div>
              <div className="mt-0.5 text-sm font-bold text-emerald-300">
                {fmtRate(latestReal10y?.value)}
              </div>
              <div className="text-[9px] text-amber-300/90">BEI {fmtRate(bei?.value)}</div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">FED FUNDS (DFF)</div>
              <div className="mt-0.5 text-sm font-bold text-purple-300">{fmtRate(dff?.value)}</div>
              <div className="text-[9px] text-slate-500">{dff?.date ?? "—"}</div>
            </div>

            <div
              title="ICE BofA US High Yield Index Option-Adjusted Spread (BAMLH0A0HYM2)"
              className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono"
            >
              <div className="text-[9px] text-slate-400">US HY OAS</div>
              <div
                className={`mt-0.5 text-sm font-bold ${
                  hyOas && hyOas.value >= 5 ? "text-rose-400" : "text-slate-100"
                }`}
              >
                {fmtRate(hyOas?.value)}
              </div>
              <div className="text-[9px] text-slate-500">
                {hyOas ? `${Math.round(hyOas.value * 100)} bps` : "—"}
              </div>
            </div>
          </div>

          {error && (
            <div className="rounded border border-rose-500/40 bg-rose-500/10 p-2 font-mono text-[11px] text-rose-300">
              Error loading macro history: {error}
            </div>
          )}

          {/* Middle Grid: Yield Curve SVG + Tenor Shift Table */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* Yield Curve SVG */}
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono lg:col-span-7">
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-200">US TREASURY YIELD CURVE</span>
                  <span className="text-amber-300">● LIVE</span>
                  {show1M && <span className="text-sky-300">--- 1M</span>}
                  {show3M && <span className="text-purple-300">··· 3M</span>}
                  {show1Y && <span className="text-emerald-400">--- 1Y</span>}
                </div>
                <span className="text-slate-400 tabular-nums">
                  {hoveredTenor
                    ? `${hoveredTenor.label}: LIVE ${fmtRate(hoveredTenor.live)} | 1M ${fmtBpsDelta(hoveredTenor.live, hoveredTenor.m1)}bp | 1Y ${fmtBpsDelta(hoveredTenor.live, hoveredTenor.y1)}bp`
                    : "Hover tenor points for bps shifts"}
                </span>
              </div>

              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                className="h-[225px] w-full select-none overflow-visible"
              >
                {/* Horizontal gridlines */}
                {yTicks.map((tv, i) => {
                  const y = yPos(tv);
                  return (
                    <g key={i}>
                      <line
                        x1={padL}
                        y1={y}
                        x2={svgW - padR}
                        y2={y}
                        stroke="#1A222E"
                        strokeWidth={1}
                      />
                      <text
                        x={padL - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize={9}
                      >
                        {tv.toFixed(2)}%
                      </text>
                    </g>
                  );
                })}

                {/* X-axis vertical guide + tenor labels */}
                {curveData.rows.map((r, i) => {
                  const x = xPos(i);
                  return (
                    <g key={r.id}>
                      <line
                        x1={x}
                        y1={padT}
                        x2={x}
                        y2={svgH - padB}
                        stroke={hoveredTenorIdx === i ? "#334155" : "#141A24"}
                        strokeWidth={1}
                      />
                      <text
                        x={x}
                        y={svgH - 8}
                        textAnchor="middle"
                        fill={hoveredTenorIdx === i ? "#FCD34D" : "#94A3B8"}
                        fontSize={9.5}
                        fontWeight={hoveredTenorIdx === i ? "700" : "500"}
                      >
                        {r.label}
                      </text>
                    </g>
                  );
                })}

                {/* 1Y Ago Curve */}
                {show1Y && (
                  <polyline
                    fill="none"
                    stroke="#10B981"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                    opacity={0.8}
                    points={buildPolyline((r) => r.y1)}
                  />
                )}

                {/* 3M Ago Curve */}
                {show3M && (
                  <polyline
                    fill="none"
                    stroke="#A78BFA"
                    strokeWidth={1.5}
                    strokeDasharray="2 3"
                    opacity={0.85}
                    points={buildPolyline((r) => r.m3)}
                  />
                )}

                {/* 1M Ago Curve */}
                {show1M && (
                  <polyline
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth={1.6}
                    strokeDasharray="5 3"
                    opacity={0.9}
                    points={buildPolyline((r) => r.m1)}
                  />
                )}

                {/* Live Curve */}
                <polyline
                  fill="none"
                  stroke="#F59E0B"
                  strokeWidth={2.4}
                  points={buildPolyline((r) => r.live)}
                />

                {/* Interactive Tenor Nodes */}
                {curveData.rows.map((r, i) => {
                  const x = xPos(i);
                  const yLive = r.live !== null ? yPos(r.live) : null;
                  return (
                    <g
                      key={`hit-${r.id}`}
                      onMouseEnter={() => setHoveredTenorIdx(i)}
                      onMouseLeave={() => setHoveredTenorIdx(null)}
                      className="cursor-crosshair"
                    >
                      <rect
                        x={x - 24}
                        y={padT}
                        width={48}
                        height={plotH}
                        fill="transparent"
                      />
                      {yLive !== null && (
                        <>
                          <circle
                            cx={x}
                            cy={yLive}
                            r={hoveredTenorIdx === i ? 5 : 3.5}
                            fill="#F59E0B"
                            stroke="#0B0E13"
                            strokeWidth={1.5}
                          />
                          <text
                            x={x}
                            y={yLive - 8}
                            textAnchor="middle"
                            fill="#FDE68A"
                            fontSize={8.5}
                            fontWeight="600"
                          >
                            {r.live!.toFixed(2)}
                          </text>
                        </>
                      )}
                    </g>
                  );
                })}
              </svg>
            </div>

            {/* Tenor Comparison Table */}
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono lg:col-span-5">
              <div className="mb-1.5 flex items-center justify-between text-[10px]">
                <span className="font-bold text-slate-200">CURVE TENORS &amp; SHIFTS (BPS)</span>
                <span className="text-slate-500">{payload ? "LOADED" : "LOADING..."}</span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[10px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[#232A34] bg-[#131820] text-slate-400">
                      <th className="px-1.5 py-1 text-left">TENOR</th>
                      <th className="px-1.5 py-1 text-right text-amber-300">LIVE</th>
                      <th className="px-1.5 py-1 text-right">1M AGO</th>
                      <th className="px-1.5 py-1 text-right">Δ1M bp</th>
                      <th className="px-1.5 py-1 text-right">1Y AGO</th>
                      <th className="px-1.5 py-1 text-right">Δ1Y bp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#181E27]">
                    {curveData.rows.map((r, i) => {
                      const d1m = r.live !== null && r.m1 !== null ? r.live - r.m1 : null;
                      const d1y = r.live !== null && r.y1 !== null ? r.live - r.y1 : null;
                      return (
                        <tr
                          key={r.id}
                          onMouseEnter={() => setHoveredTenorIdx(i)}
                          onMouseLeave={() => setHoveredTenorIdx(null)}
                          className={hoveredTenorIdx === i ? "bg-[#18202C]" : "hover:bg-[#141A24]"}
                        >
                          <td className="px-1.5 py-1 font-semibold text-slate-200">{r.label}</td>
                          <td className="px-1.5 py-1 text-right font-semibold text-amber-300">
                            {fmtRate(r.live)}
                          </td>
                          <td className="px-1.5 py-1 text-right text-slate-400">
                            {fmtRate(r.m1)}
                          </td>
                          <td
                            className={`px-1.5 py-1 text-right ${
                              d1m === null
                                ? "text-slate-500"
                                : d1m > 0
                                  ? "text-rose-400"
                                  : d1m < 0
                                    ? "text-emerald-400"
                                    : "text-slate-300"
                            }`}
                          >
                            {fmtBpsDelta(r.live, r.m1)}
                          </td>
                          <td className="px-1.5 py-1 text-right text-slate-400">
                            {fmtRate(r.y1)}
                          </td>
                          <td
                            className={`px-1.5 py-1 text-right ${
                              d1y === null
                                ? "text-slate-500"
                                : d1y > 0
                                  ? "text-rose-400"
                                  : d1y < 0
                                    ? "text-emerald-400"
                                    : "text-slate-300"
                            }`}
                          >
                            {fmtBpsDelta(r.live, r.y1)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Bottom Historical Time-Series Chart */}
          <div className="overflow-hidden rounded border border-[#232A34] bg-[#0F1318]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] bg-[#121720] px-2.5 py-1.5 font-mono text-[10px]">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
                  {(
                    [
                      { id: "RATES", label: "KEY RATES" },
                      { id: "SPREADS", label: "2s10s / 3m10s" },
                      { id: "REAL_INFL", label: "REAL / BEI" },
                      { id: "CREDIT", label: "HY OAS" },
                    ] as { id: HistoryView; label: string }[]
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setView(tab.id)}
                      className={`rounded px-1.5 py-0.5 ${
                        view === tab.id
                          ? "bg-amber-500 font-semibold text-slate-950"
                          : "text-slate-400 hover:text-slate-100"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {readout && (
                  <div className="flex flex-wrap items-center gap-2 tabular-nums">
                    <span className="text-slate-400">{readout.refDate}</span>
                    {readout.items.map((it) => (
                      <span key={it.id} style={{ color: it.color }} className="font-semibold">
                        {it.label} {fmtRate(it.value)}
                      </span>
                    ))}
                  </div>
                )}
              </div>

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

            <div className="h-[245px] w-full">
              {!payload ? (
                <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-slate-400">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
                  <span>Loading US Treasury &amp; FRED rate history from Neon...</span>
                </div>
              ) : (
                <div ref={chartRef} className="h-full w-full" />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}