"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type SeriesType,
  type Time,
} from "lightweight-charts";
import { ExternalLink, X } from "lucide-react";
import { fmtCap, fmtPrice } from "@/lib/format";
import {
  DEFAULT_PX_EVENT_FILTERS,
  buildPxEventMarkers,
  type PxEventFilters,
  type PxEventKind,
  type PxEventMarker,
} from "@/lib/pxEvents";
import type { DailySeriesPoint, SymbolBundle } from "@/lib/types";

type ChartStyle = "AREA" | "CANDLE";
type PriceBasis = "CLOSE" | "ADJ";
type TimeRange = "1Y" | "3Y" | "5Y" | "ALL";
type MetricKey =
  | "peRatio"
  | "evEbitda"
  | "evEbit"
  | "evRevenue"
  | "pbRatio"
  | "pFcf"
  | "roe";
type ChartTab = "PRICE" | MetricKey;

interface MetricOption {
  key: MetricKey;
  label: string;
  suffix: string;
  scale: number;
  decimals: number;
  finExempt: boolean;
}

const METRIC_OPTIONS: MetricOption[] = [
  { key: "peRatio", label: "P/E", suffix: "x", scale: 1, decimals: 1, finExempt: false },
  { key: "evEbitda", label: "EV/EBITDA", suffix: "x", scale: 1, decimals: 1, finExempt: true },
  { key: "evEbit", label: "EV/EBIT", suffix: "x", scale: 1, decimals: 1, finExempt: true },
  { key: "evRevenue", label: "EV/REV", suffix: "x", scale: 1, decimals: 2, finExempt: true },
  { key: "pbRatio", label: "P/B", suffix: "x", scale: 1, decimals: 2, finExempt: false },
  { key: "pFcf", label: "P/FCF", suffix: "x", scale: 1, decimals: 1, finExempt: true },
  { key: "roe", label: "ROE", suffix: "%", scale: 100, decimals: 1, finExempt: false },
];

interface Props {
  bundle: SymbolBundle;
  monoFontFamily?: string;
}

interface BandStats {
  p25: number;
  median: number;
  p75: number;
  current: number;
  percentileRank: number;
  count: number;
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[base + 1];
  return next !== undefined ? sorted[base] + rest * (next - sorted[base]) : sorted[base];
}

function timeToIso(t: Time | undefined): string | null {
  if (!t) return null;
  if (typeof t === "string") return t;
  if (typeof t === "object" && "year" in t && "month" in t && "day" in t) {
    const m = String(t.month).padStart(2, "0");
    const d = String(t.day).padStart(2, "0");
    return `${t.year}-${m}-${d}`;
  }
  return null;
}

function subtractYears(isoDate: string, years: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return `${y - years}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function getScaledMetric(pt: DailySeriesPoint, opt: MetricOption): number | null {
  const raw = pt[opt.key];
  if (raw === null || !Number.isFinite(raw)) return null;
  return raw * opt.scale;
}

function fmtMetricVal(v: number | null, opt: MetricOption): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${v.toFixed(opt.decimals)}${opt.suffix}`;
}

function fmtVolume(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(0)}K`;
  return String(Math.round(v));
}

function resolvePrice(pt: DailySeriesPoint, basis: PriceBasis): number | null {
  if (basis === "ADJ" && pt.adjClose !== null && Number.isFinite(pt.adjClose)) {
    return pt.adjClose;
  }
  return pt.close;
}

function resolveOhlc(pt: DailySeriesPoint, basis: PriceBasis) {
  if (pt.open === null || pt.high === null || pt.low === null || pt.close === null) {
    return null;
  }
  if (basis === "ADJ" && pt.adjClose !== null && pt.close > 0) {
    const factor = pt.adjClose / pt.close;
    return {
      open: pt.open * factor,
      high: pt.high * factor,
      low: pt.low * factor,
      close: pt.adjClose,
    };
  }
  return {
    open: pt.open,
    high: pt.high,
    low: pt.low,
    close: pt.close,
  };
}

function eventPillClasses(kind: PxEventKind): string {
  if (kind === "10-K") return "border-amber-500/50 bg-amber-500/15 text-amber-300";
  if (kind === "10-Q") return "border-sky-500/50 bg-sky-500/15 text-sky-300";
  if (kind === "8K_EARN") return "border-purple-500/50 bg-purple-500/15 text-purple-300";
  return "border-emerald-500/50 bg-emerald-500/15 text-emerald-300";
}

export default function PriceChartPane({ bundle, monoFontFamily }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const latestMarkersRef = useRef<SeriesMarker<Time>[]>([]);
  const eventsByDateRef = useRef<Map<string, PxEventMarker[]>>(new Map());

  const [activeTab, setActiveTab] = useState<ChartTab>("PRICE");
  const [chartStyle, setChartStyle] = useState<ChartStyle>("AREA");
  const [priceBasis, setPriceBasis] = useState<PriceBasis>("CLOSE");
  const [showVolume, setShowVolume] = useState(true);
  const [showEvents, setShowEvents] = useState(true);
  const [eventFilters, setEventFilters] = useState<PxEventFilters>(DEFAULT_PX_EVENT_FILTERS);
  const [range, setRange] = useState<TimeRange>("3Y");
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const [pinnedEvent, setPinnedEvent] = useState<{ symbol: string; date: string } | null>(null);

  const isFin = bundle.company.isFinancial;
  const symbol = bundle.company.symbol;

  const availableOptions = useMemo(
    () => METRIC_OPTIONS.filter((o) => !(isFin && o.finExempt)),
    [isFin]
  );

  const effectiveTab: ChartTab = useMemo(() => {
    if (activeTab === "PRICE") return "PRICE";
    return availableOptions.some((o) => o.key === activeTab) ? activeTab : "PRICE";
  }, [activeTab, availableOptions]);

  const effectiveOption = useMemo<MetricOption | null>(() => {
    if (effectiveTab === "PRICE") return null;
    return availableOptions.find((o) => o.key === effectiveTab) ?? null;
  }, [effectiveTab, availableOptions]);

  const visibleSeries = useMemo(() => {
    const all = bundle.dailySeries;
    if (all.length === 0 || range === "ALL") return all;
    const latest = all[all.length - 1].date;
    const years = range === "1Y" ? 1 : range === "3Y" ? 3 : 5;
    const cutoff = subtractYears(latest, years);
    return all.filter((pt) => pt.date >= cutoff);
  }, [bundle.dailySeries, range]);

  const plottedDates = useMemo(() => {
    const out: string[] = [];
    for (const pt of visibleSeries) {
      if (chartStyle === "CANDLE") {
        if (resolveOhlc(pt, priceBasis)) out.push(pt.date);
      } else if (resolvePrice(pt, priceBasis) !== null) {
        out.push(pt.date);
      }
    }
    return out;
  }, [visibleSeries, chartStyle, priceBasis]);

  // All markers in the visible range (for badge counts)
  const allRangeEvents = useMemo(
    () =>
      buildPxEventMarkers(
        plottedDates,
        bundle.filings,
        bundle.insiders,
        DEFAULT_PX_EVENT_FILTERS
      ),
    [plottedDates, bundle.filings, bundle.insiders]
  );

  const eventCounts = useMemo(() => {
    let k10 = 0;
    let q10 = 0;
    let earn8k = 0;
    let buyP = 0;
    for (const ev of allRangeEvents) {
      if (ev.kind === "10-K") k10 += 1;
      else if (ev.kind === "10-Q") q10 += 1;
      else if (ev.kind === "8K_EARN") earn8k += 1;
      else if (ev.kind === "BUY_P") buyP += 1;
    }
    return { total: allRangeEvents.length, k10, q10, earn8k, buyP };
  }, [allRangeEvents]);

  const activeRangeEvents = useMemo(() => {
    if (!showEvents) return [];
    return allRangeEvents.filter((ev) => {
      if (ev.kind === "10-K") return eventFilters.show10K;
      if (ev.kind === "10-Q") return eventFilters.show10Q;
      if (ev.kind === "8K_EARN") return eventFilters.show8K202;
      return eventFilters.showBuyP;
    });
  }, [allRangeEvents, showEvents, eventFilters]);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, PxEventMarker[]>();
    for (const ev of activeRangeEvents) {
      const list = map.get(ev.chartDate);
      if (list) list.push(ev);
      else map.set(ev.chartDate, [ev]);
    }
    return map;
  }, [activeRangeEvents]);

  const lwcMarkers = useMemo<SeriesMarker<Time>[]>(
    () =>
      activeRangeEvents.map((m) => ({
        time: m.chartDate as Time,
        position: m.position,
        shape: m.shape,
        color: m.color,
        text: m.shortLabel,
      })),
    [activeRangeEvents]
  );

  const indexByDate = useMemo(() => {
    const map = new Map<string, number>();
    visibleSeries.forEach((pt, idx) => map.set(pt.date, idx));
    return map;
  }, [visibleSeries]);

  const priceSummary = useMemo(() => {
    let firstPx: number | null = null;
    let lastPx: number | null = null;
    let rangeHigh: number | null = null;
    let rangeLow: number | null = null;

    for (const pt of visibleSeries) {
      const px = resolvePrice(pt, priceBasis);
      if (px !== null) {
        if (firstPx === null) firstPx = px;
        lastPx = px;
      }
      const ohlc = resolveOhlc(pt, priceBasis);
      const hi = ohlc ? ohlc.high : px;
      const lo = ohlc ? ohlc.low : px;
      if (hi !== null && (rangeHigh === null || hi > rangeHigh)) rangeHigh = hi;
      if (lo !== null && (rangeLow === null || lo < rangeLow)) rangeLow = lo;
    }

    const rangeReturn =
      firstPx !== null && lastPx !== null && firstPx > 0
        ? (lastPx - firstPx) / firstPx
        : null;

    return { rangeHigh, rangeLow, rangeReturn };
  }, [visibleSeries, priceBasis]);

  const stats = useMemo<BandStats | null>(() => {
    if (!effectiveOption) return null;
    const vals: number[] = [];
    for (const pt of visibleSeries) {
      const v = getScaledMetric(pt, effectiveOption);
      if (v !== null) vals.push(v);
    }
    if (vals.length < 5) return null;
    const current = vals[vals.length - 1];
    const sorted = [...vals].sort((a, b) => a - b);
    const belowOrEq = sorted.filter((x) => x <= current).length;
    return {
      p25: quantile(sorted, 0.25),
      median: quantile(sorted, 0.5),
      p75: quantile(sorted, 0.75),
      current,
      percentileRank: (belowOrEq / sorted.length) * 100,
      count: sorted.length,
    };
  }, [visibleSeries, effectiveOption]);

  // Sync markers to the active plugin without rebuilding the chart when toggling filters
  useEffect(() => {
    latestMarkersRef.current = lwcMarkers;
    eventsByDateRef.current = eventsByDate;
    markersPluginRef.current?.setMarkers(lwcMarkers);
  }, [lwcMarkers, eventsByDate]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || visibleSeries.length === 0) return;

    const chart = createChart(el, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#0B0E13" },
        textColor: "#94A3B8",
        fontFamily: monoFontFamily || "ui-monospace, SFMono-Regular, Menlo, monospace",
        fontSize: 10,
        panes: {
          separatorColor: "#232A34",
          separatorHoverColor: "#F59E0B",
          enableResize: true,
        },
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

    // Pane 0: Always render Daily Price (Area or Candlestick) + SEC/Insider Event Markers
    let priceSeries: ISeriesApi<SeriesType, Time>;
    if (chartStyle === "CANDLE") {
      const candles = chart.addSeries(CandlestickSeries, {
        upColor: "#10B981",
        downColor: "#F43F5E",
        borderUpColor: "#10B981",
        borderDownColor: "#F43F5E",
        wickUpColor: "#10B981",
        wickDownColor: "#F43F5E",
      });
      const candleData = [];
      for (const p of visibleSeries) {
        const ohlc = resolveOhlc(p, priceBasis);
        if (ohlc) {
          candleData.push({
            time: p.date as Time,
            open: ohlc.open,
            high: ohlc.high,
            low: ohlc.low,
            close: ohlc.close,
          });
        }
      }
      candles.setData(candleData);
      priceSeries = candles;
    } else {
      const area = chart.addSeries(AreaSeries, {
        lineColor: "#38BDF8",
        topColor: "rgba(56, 189, 248, 0.26)",
        bottomColor: "rgba(56, 189, 248, 0.01)",
        lineWidth: 2,
      });
      const areaData = [];
      for (const p of visibleSeries) {
        const px = resolvePrice(p, priceBasis);
        if (px !== null) {
          areaData.push({ time: p.date as Time, value: px });
        }
      }
      area.setData(areaData);
      priceSeries = area;
    }

    markersPluginRef.current = createSeriesMarkers(priceSeries, latestMarkersRef.current);

    // Pane 1: Either Volume Histogram (in PRICE mode) or Valuation Band (in Metric mode)
    if (effectiveOption) {
      const valSeries = chart.addSeries(
        LineSeries,
        {
          color: "#F59E0B",
          lineWidth: 2,
          priceFormat: {
            type: "custom",
            minMove: 0.01,
            formatter: (val: number) =>
              `${val.toFixed(effectiveOption.decimals)}${effectiveOption.suffix}`,
          },
        },
        1
      );

      const valData = visibleSeries.map((pt) => {
        const v = getScaledMetric(pt, effectiveOption);
        return v !== null
          ? { time: pt.date as Time, value: v }
          : { time: pt.date as Time };
      });
      valSeries.setData(valData);

      if (stats) {
        valSeries.createPriceLine({
          price: stats.p75,
          color: "#FB7185",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "P75",
        });
        valSeries.createPriceLine({
          price: stats.median,
          color: "#FBBF24",
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: "MED",
        });
        valSeries.createPriceLine({
          price: stats.p25,
          color: "#34D399",
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: "P25",
        });
      }

      const panes = chart.panes();
      if (panes.length > 1) {
        panes[0].setStretchFactor(1.65);
        panes[1].setStretchFactor(1.0);
      }
    } else if (showVolume) {
      const volSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: "volume" },
        },
        1
      );

      const volData = visibleSeries
        .filter((p) => p.volume !== null)
        .map((p, idx, arr) => {
          const prev = idx > 0 ? arr[idx - 1] : null;
          const up =
            p.open !== null && p.close !== null
              ? p.close >= p.open
              : prev?.close !== null && prev?.close !== undefined && p.close !== null
                ? p.close >= prev.close
                : true;
          return {
            time: p.date as Time,
            value: p.volume as number,
            color: up ? "rgba(16, 185, 129, 0.45)" : "rgba(244, 63, 94, 0.45)",
          };
        });
      volSeries.setData(volData);

      const panes = chart.panes();
      if (panes.length > 1) {
        panes[0].setStretchFactor(3.0);
        panes[1].setStretchFactor(1.0);
      }
    }

    chart.timeScale().fitContent();

    chart.subscribeCrosshairMove((param) => {
      const iso = timeToIso(param.time);
      setHoveredDate(iso);
    });

    chart.subscribeClick((param) => {
      const iso = timeToIso(param.time);
      if (iso && eventsByDateRef.current.has(iso)) {
        setPinnedEvent({ symbol, date: iso });
      } else {
        setPinnedEvent(null);
      }
    });

    return () => {
      markersPluginRef.current = null;
      chart.remove();
    };
  }, [
    visibleSeries,
    chartStyle,
    priceBasis,
    showVolume,
    effectiveOption,
    stats,
    monoFontFamily,
    symbol,
  ]);

  const activeIdx =
    hoveredDate !== null && indexByDate.has(hoveredDate)
      ? (indexByDate.get(hoveredDate) as number)
      : visibleSeries.length - 1;

  const activePoint = activeIdx >= 0 ? visibleSeries[activeIdx] : null;
  const prevPoint = activeIdx > 0 ? visibleSeries[activeIdx - 1] : null;

  const activePx = activePoint ? resolvePrice(activePoint, priceBasis) : null;
  const prevPx = prevPoint ? resolvePrice(prevPoint, priceBasis) : null;
  const activeOhlc = activePoint ? resolveOhlc(activePoint, priceBasis) : null;

  const dayDelta =
    activePx !== null && prevPx !== null ? activePx - prevPx : null;
  const dayDeltaPct =
    dayDelta !== null && prevPx !== null && prevPx > 0 ? dayDelta / prevPx : null;

  const activeMetricVal =
    activePoint && effectiveOption ? getScaledMetric(activePoint, effectiveOption) : null;

  // Determine which events to display in the inspector bar (hovered > pinned > latest in range)
  const validPinnedDate =
    pinnedEvent && pinnedEvent.symbol === symbol && eventsByDate.has(pinnedEvent.date)
      ? pinnedEvent.date
      : null;

  const hoveredEvents = hoveredDate ? eventsByDate.get(hoveredDate) ?? null : null;
  const pinnedEvents = validPinnedDate ? eventsByDate.get(validPinnedDate) ?? null : null;
  const latestEventDate =
    activeRangeEvents.length > 0
      ? activeRangeEvents[activeRangeEvents.length - 1].chartDate
      : null;
  const latestEvents = latestEventDate ? eventsByDate.get(latestEventDate) ?? null : null;

  const inspectorEvents = hoveredEvents ?? pinnedEvents ?? latestEvents;
  const inspectorMode: "HOVER" | "PINNED" | "LATEST" | null = hoveredEvents
    ? "HOVER"
    : pinnedEvents
      ? "PINNED"
      : latestEvents
        ? "LATEST"
        : null;

  const ranges: TimeRange[] = ["1Y", "3Y", "5Y", "ALL"];

  const toggleFilter = (key: keyof PxEventFilters) => {
    setEventFilters((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setActiveTab("PRICE")}
            className={`rounded px-2 py-0.5 font-semibold transition-colors ${
              effectiveTab === "PRICE"
                ? "bg-sky-500 text-slate-950"
                : "text-sky-300 hover:bg-[#171D26]"
            }`}
          >
            PRICE
          </button>

          <span className="mx-0.5 text-slate-700">|</span>

          {availableOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setActiveTab(opt.key)}
              className={`rounded px-1.5 py-0.5 font-semibold transition-colors ${
                effectiveOption?.key === opt.key
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-400 hover:bg-[#171D26] hover:text-slate-100"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {effectiveTab === "PRICE" && (
            <button
              type="button"
              onClick={() => setShowVolume((v) => !v)}
              className={`rounded border px-1.5 py-0.5 ${
                showVolume
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : "border-[#263040] text-slate-400 hover:text-slate-200"
              }`}
            >
              VOL
            </button>
          )}

          <button
            type="button"
            title="Toggle SEC Filings (10-K/10-Q/8-K 2.02) & Insider Buy (Code P) Markers"
            onClick={() => setShowEvents((v) => !v)}
            className={`rounded border px-1.5 py-0.5 ${
              showEvents
                ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                : "border-[#263040] text-slate-400 hover:text-slate-200"
            }`}
          >
            EVT{eventCounts.total > 0 ? ` (${activeRangeEvents.length})` : ""}
          </button>

          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["CLOSE", "ADJ"] as PriceBasis[]).map((b) => (
              <button
                key={b}
                type="button"
                title={b === "ADJ" ? "Dividend-Adjusted Price" : "Split-Adjusted Close Price"}
                onClick={() => setPriceBasis(b)}
                className={`rounded px-1.5 py-0.5 ${
                  priceBasis === b
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {b}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["AREA", "CANDLE"] as ChartStyle[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setChartStyle(st)}
                className={`rounded px-1.5 py-0.5 ${
                  chartStyle === st
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {ranges.map((r) => (
              <button
                key={r}
                type="button"
                onClick={() => setRange(r)}
                className={`rounded px-1.5 py-0.5 ${
                  range === r
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {r}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Live Price OHLCV + Valuation Band Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1A2029] bg-[#0E1218] px-2.5 py-1 font-mono text-[10px] tabular-nums">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="text-slate-400">{activePoint?.date ?? "—"}</span>
          <span className="flex items-center gap-1.5">
            <strong className="text-xs text-sky-300">{fmtPrice(activePx)}</strong>
            {dayDelta !== null && dayDeltaPct !== null && (
              <span className={dayDelta >= 0 ? "text-emerald-400" : "text-rose-400"}>
                {dayDelta >= 0 ? "+" : ""}
                {dayDelta.toFixed(2)} ({dayDelta >= 0 ? "+" : ""}
                {(dayDeltaPct * 100).toFixed(2)}%)
              </span>
            )}
          </span>

          {activeOhlc && (
            <span className="hidden text-slate-400 lg:inline">
              O <span className="text-slate-200">{activeOhlc.open.toFixed(2)}</span>{" "}
              H <span className="text-slate-200">{activeOhlc.high.toFixed(2)}</span>{" "}
              L <span className="text-slate-200">{activeOhlc.low.toFixed(2)}</span>{" "}
              C <span className="text-slate-200">{activeOhlc.close.toFixed(2)}</span>
            </span>
          )}

          <span className="hidden text-slate-400 xl:inline">
            VOL <span className="text-slate-200">{fmtVolume(activePoint?.volume)}</span>
          </span>

          <span className="hidden text-slate-400 sm:inline">
            MCAP <span className="text-slate-200">{fmtCap(activePoint?.marketCap)}</span>
          </span>
        </div>

        {effectiveOption ? (
          <div className="flex flex-wrap items-center gap-2.5 text-[10px]">
            <span>
              {effectiveOption.label}{" "}
              <strong className="text-amber-300">
                {fmtMetricVal(activeMetricVal, effectiveOption)}
              </strong>
            </span>
            {stats ? (
              <>
                <span className="text-emerald-400">
                  P25 {fmtMetricVal(stats.p25, effectiveOption)}
                </span>
                <span className="text-amber-300">
                  MED {fmtMetricVal(stats.median, effectiveOption)}
                </span>
                <span className="text-rose-400">
                  P75 {fmtMetricVal(stats.p75, effectiveOption)}
                </span>
                <span className="rounded border border-[#263040] bg-[#090B0E] px-1.5 py-0.5 text-slate-200">
                  PCTL {stats.percentileRank.toFixed(0)}%
                </span>
              </>
            ) : (
              <span className="text-slate-500">No bands</span>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2.5 text-[10px]">
            {priceSummary.rangeReturn !== null && (
              <span
                className={
                  priceSummary.rangeReturn >= 0 ? "text-emerald-400" : "text-rose-400"
                }
              >
                {range} {priceSummary.rangeReturn >= 0 ? "+" : ""}
                {(priceSummary.rangeReturn * 100).toFixed(1)}%
              </span>
            )}
            <span className="text-slate-400">
              H <span className="text-slate-200">{fmtPrice(priceSummary.rangeHigh)}</span>
            </span>
            <span className="text-slate-400">
              L <span className="text-slate-200">{fmtPrice(priceSummary.rangeLow)}</span>
            </span>
          </div>
        )}
      </div>

      {/* SEC Filings & Insider Code P Marker Controls + Event Inspector Strip */}
      {showEvents && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1A2029] bg-[#0B0F15] px-2.5 py-1 font-mono text-[9.5px]">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => toggleFilter("show10K")}
              className={`rounded border px-1.5 py-0.5 ${
                eventFilters.show10K
                  ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500 hover:text-slate-300"
              }`}
            >
              10-K ({eventCounts.k10})
            </button>
            <button
              type="button"
              onClick={() => toggleFilter("show10Q")}
              className={`rounded border px-1.5 py-0.5 ${
                eventFilters.show10Q
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500 hover:text-slate-300"
              }`}
            >
              10-Q ({eventCounts.q10})
            </button>
            <button
              type="button"
              onClick={() => toggleFilter("show8K202")}
              title="SEC Form 8-K Item 2.02 (Earnings Releases)"
              className={`rounded border px-1.5 py-0.5 ${
                eventFilters.show8K202
                  ? "border-purple-500/50 bg-purple-500/15 text-purple-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500 hover:text-slate-300"
              }`}
            >
              8-K 2.02 ({eventCounts.earn8k})
            </button>
            <button
              type="button"
              onClick={() => toggleFilter("showBuyP")}
              title="SEC Form 4 Open-Market Insider Cash Buys (Code P)"
              className={`rounded border px-1.5 py-0.5 ${
                eventFilters.showBuyP
                  ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                  : "border-[#232A34] bg-[#07090C] text-slate-500 hover:text-slate-300"
              }`}
            >
              BUY P ({eventCounts.buyP})
            </button>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {inspectorEvents && inspectorMode ? (
              <>
                <span className="text-slate-500">
                  {inspectorMode === "PINNED"
                    ? "PINNED"
                    : inspectorMode === "HOVER"
                      ? "EVENT"
                      : "LATEST"}{" "}
                  {inspectorEvents[0].eventDate}:
                </span>
                {inspectorEvents.map((ev) => (
                  <span
                    key={ev.id}
                    title={`${ev.title} — ${ev.detail} (Click a marked bar to pin)`}
                    className={`inline-flex max-w-[340px] items-center gap-1 rounded border px-1.5 py-0.5 ${eventPillClasses(
                      ev.kind
                    )}`}
                  >
                    <strong className="shrink-0">{ev.shortLabel}</strong>
                    <span className="truncate font-sans text-[10px]">
                      {ev.kind === "BUY_P" ? `${ev.title} · ${ev.detail}` : ev.detail}
                    </span>
                    {ev.secUrl && (
                      <a
                        href={ev.secUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="Open SEC filing"
                        className="ml-0.5 inline-flex shrink-0 items-center text-slate-200 hover:text-white"
                      >
                        <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    )}
                  </span>
                ))}
                {inspectorMode === "PINNED" && (
                  <button
                    type="button"
                    onClick={() => setPinnedEvent(null)}
                    title="Clear pinned event"
                    className="rounded border border-[#263040] p-0.5 text-slate-400 hover:text-slate-200"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                )}
              </>
            ) : (
              <span className="text-slate-500">
                No active filing or insider buy markers in {range} range
              </span>
            )}
          </div>
        </div>
      )}

      {/* Lightweight Charts Canvas Container */}
      <div className="relative min-h-0 flex-1">
        {visibleSeries.length === 0 ? (
          <div className="flex h-full items-center justify-center font-mono text-xs text-slate-500">
            No daily price series available for {bundle.company.symbol}.
          </div>
        ) : (
          <div ref={containerRef} className="h-full w-full" />
        )}
      </div>
    </div>
  );
}