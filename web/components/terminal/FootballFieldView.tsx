"use client";

import { useMemo } from "react";
import { fmtPrice } from "@/lib/format";
import type { ScreenerRow, SymbolBundle } from "@/lib/types";

export interface LiveModelBar {
  label: string;
  sublabel: string;
  low: number;
  mid: number;
  high: number;
}

interface Props {
  bundle: SymbolBundle;
  rows: ScreenerRow[];
  livePrice: number | null;
  netDebt: number;
  shares: number | null;
  liveModelBar: LiveModelBar | null;
}

interface FieldBar {
  id: string;
  label: string;
  sublabel: string;
  low: number;
  mid: number;
  high: number;
  tone: "amber" | "sky" | "emerald" | "purple" | "slate";
}

function quantileSorted(sorted: number[], q: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  if (n === 1) return sorted[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function barColors(tone: FieldBar["tone"]): { fill: string; border: string; dot: string } {
  if (tone === "amber") return { fill: "bg-amber-500/35", border: "border-amber-400/70", dot: "bg-amber-300" };
  if (tone === "emerald") return { fill: "bg-emerald-500/30", border: "border-emerald-400/70", dot: "bg-emerald-300" };
  if (tone === "purple") return { fill: "bg-purple-500/30", border: "border-purple-400/70", dot: "bg-purple-300" };
  if (tone === "slate") return { fill: "bg-slate-500/30", border: "border-slate-400/60", dot: "bg-slate-200" };
  return { fill: "bg-sky-500/30", border: "border-sky-400/70", dot: "bg-sky-300" };
}

export default function FootballFieldView({
  bundle,
  rows,
  livePrice,
  netDebt,
  shares,
  liveModelBar,
}: Props) {
  const { bars, domainMin, domainMax, blendedMid } = useMemo(() => {
    const out: FieldBar[] = [];
    const series = bundle.dailySeries ?? [];
    const latest = series.length > 0 ? series[series.length - 1] : null;
    const isFin = bundle.company.isFinancial;
    const px = livePrice ?? latest?.close ?? null;

    if (px === null || px <= 0) {
      return { bars: [], domainMin: 0, domainMax: 100, blendedMid: null };
    }

    // 1. Live DCF or Justified P/B range (synced with user sliders)
    if (
      liveModelBar &&
      Number.isFinite(liveModelBar.low) &&
      Number.isFinite(liveModelBar.mid) &&
      Number.isFinite(liveModelBar.high) &&
      liveModelBar.high > 0
    ) {
      const lo = Math.max(0.01, Math.min(liveModelBar.low, liveModelBar.mid, liveModelBar.high));
      const hi = Math.max(liveModelBar.low, liveModelBar.mid, liveModelBar.high);
      const mid = Math.min(hi, Math.max(lo, liveModelBar.mid));
      out.push({
        id: "live-model",
        label: liveModelBar.label,
        sublabel: liveModelBar.sublabel,
        low: lo,
        mid,
        high: hi,
        tone: "amber",
      });
    }

    // 2. 52-Week Trading Range (trailing 252 trading bars)
    const slice52w = series.slice(-252);
    let lo52 = Number.POSITIVE_INFINITY;
    let hi52 = Number.NEGATIVE_INFINITY;
    for (const pt of slice52w) {
      const l = pt.low ?? pt.close;
      const h = pt.high ?? pt.close;
      if (l !== null && l > 0 && l < lo52) lo52 = l;
      if (h !== null && h > 0 && h > hi52) hi52 = h;
    }
    if (Number.isFinite(lo52) && Number.isFinite(hi52) && hi52 > lo52) {
      out.push({
        id: "range-52w",
        label: "52-Week Range",
        sublabel: `${slice52w.length} trading days`,
        low: lo52,
        mid: (lo52 + hi52) / 2,
        high: hi52,
        tone: "slate",
      });
    }

    // Historical 5Y slice (~1260 bars)
    const slice5y = series.slice(-1260);
    const livePe = latest?.peRatio ?? null;
    const livePb = latest?.pbRatio ?? null;
    const liveEvEbitda = latest?.evEbitda ?? null;
    const liveMcap = latest?.marketCap ?? (shares && px ? shares * px : null);

    const impliedEps = livePe !== null && livePe > 0 ? px / livePe : null;
    const impliedBvps =
      livePb !== null && livePb > 0
        ? px / livePb
        : (bundle.metrics[0]?.bvps ?? null);
    const impliedEbitda =
      !isFin && liveEvEbitda !== null && liveEvEbitda > 0 && liveMcap !== null
        ? (liveMcap + netDebt) / liveEvEbitda
        : null;

    // 3. 5Y Historical P/E (P25 - P75)
    if (impliedEps !== null && impliedEps > 0) {
      const histPe = slice5y
        .map((p) => p.peRatio)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 250)
        .sort((a, b) => a - b);
      if (histPe.length >= 60) {
        const p25 = quantileSorted(histPe, 0.25);
        const p50 = quantileSorted(histPe, 0.5);
        const p75 = quantileSorted(histPe, 0.75);
        out.push({
          id: "hist-pe",
          label: "5Y Hist. P/E",
          sublabel: `${p25.toFixed(1)}x–${p75.toFixed(1)}x (med ${p50.toFixed(1)}x)`,
          low: p25 * impliedEps,
          mid: p50 * impliedEps,
          high: p75 * impliedEps,
          tone: "sky",
        });
      }
    }

    // 4. 5Y Historical P/B (P25 - P75)
    if (impliedBvps !== null && impliedBvps > 0) {
      const histPb = slice5y
        .map((p) => p.pbRatio)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 150)
        .sort((a, b) => a - b);
      if (histPb.length >= 60) {
        const p25 = quantileSorted(histPb, 0.25);
        const p50 = quantileSorted(histPb, 0.5);
        const p75 = quantileSorted(histPb, 0.75);
        out.push({
          id: "hist-pb",
          label: "5Y Hist. P/B",
          sublabel: `${p25.toFixed(2)}x–${p75.toFixed(2)}x (med ${p50.toFixed(2)}x)`,
          low: p25 * impliedBvps,
          mid: p50 * impliedBvps,
          high: p75 * impliedBvps,
          tone: "sky",
        });
      }
    }

    // 5. 5Y Historical EV/EBITDA (Non-Financials only)
    if (!isFin && impliedEbitda !== null && impliedEbitda > 0 && shares !== null && shares > 0) {
      const histEv = slice5y
        .map((p) => p.evEbitda)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 120)
        .sort((a, b) => a - b);
      if (histEv.length >= 60) {
        const p25 = quantileSorted(histEv, 0.25);
        const p50 = quantileSorted(histEv, 0.5);
        const p75 = quantileSorted(histEv, 0.75);
        const loPx = (p25 * impliedEbitda - netDebt) / shares;
        const midPx = (p50 * impliedEbitda - netDebt) / shares;
        const hiPx = (p75 * impliedEbitda - netDebt) / shares;
        if (hiPx > 0 && midPx > 0) {
          out.push({
            id: "hist-evebitda",
            label: "5Y Hist. EV/EBITDA",
            sublabel: `${p25.toFixed(1)}x–${p75.toFixed(1)}x (med ${p50.toFixed(1)}x)`,
            low: Math.max(0.01, loPx),
            mid: midPx,
            high: hiPx,
            tone: "sky",
          });
        }
      }
    }

    // Sector Peers (same GICS sector)
    const sameSector = rows.filter((r) => r.sector === bundle.company.sector);
    const peerPool =
      sameSector.length >= 5
        ? sameSector.filter((r) => r.symbol !== bundle.company.symbol)
        : sameSector;

    // 6. Sector Peer P/E (P25 - P75)
    if (impliedEps !== null && impliedEps > 0) {
      const peerPe = peerPool
        .map((r) => r.peRatio)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 200)
        .sort((a, b) => a - b);
      if (peerPe.length >= 3) {
        const p25 = quantileSorted(peerPe, 0.25);
        const p50 = quantileSorted(peerPe, 0.5);
        const p75 = quantileSorted(peerPe, 0.75);
        out.push({
          id: "peer-pe",
          label: "Sector Peer P/E",
          sublabel: `${p25.toFixed(1)}x–${p75.toFixed(1)}x (n=${peerPe.length})`,
          low: p25 * impliedEps,
          mid: p50 * impliedEps,
          high: p75 * impliedEps,
          tone: "purple",
        });
      }
    }

    // 7. Sector Peer P/B (especially informative for Financials)
    if (impliedBvps !== null && impliedBvps > 0 && (isFin || peerPool.length >= 3)) {
      const peerPb = peerPool
        .map((r) => r.pbRatio)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 100)
        .sort((a, b) => a - b);
      if (peerPb.length >= 3) {
        const p25 = quantileSorted(peerPb, 0.25);
        const p50 = quantileSorted(peerPb, 0.5);
        const p75 = quantileSorted(peerPb, 0.75);
        out.push({
          id: "peer-pb",
          label: "Sector Peer P/B",
          sublabel: `${p25.toFixed(2)}x–${p75.toFixed(2)}x (n=${peerPb.length})`,
          low: p25 * impliedBvps,
          mid: p50 * impliedBvps,
          high: p75 * impliedBvps,
          tone: "purple",
        });
      }
    }

    // 8. Sector Peer EV/EBITDA (Non-Financials only)
    if (!isFin && impliedEbitda !== null && impliedEbitda > 0 && shares !== null && shares > 0) {
      const peerEv = peerPool
        .map((r) => r.evEbitda)
        .filter((v): v is number => v !== null && Number.isFinite(v) && v > 0 && v < 100)
        .sort((a, b) => a - b);
      if (peerEv.length >= 3) {
        const p25 = quantileSorted(peerEv, 0.25);
        const p50 = quantileSorted(peerEv, 0.5);
        const p75 = quantileSorted(peerEv, 0.75);
        const loPx = (p25 * impliedEbitda - netDebt) / shares;
        const midPx = (p50 * impliedEbitda - netDebt) / shares;
        const hiPx = (p75 * impliedEbitda - netDebt) / shares;
        if (hiPx > 0 && midPx > 0) {
          out.push({
            id: "peer-evebitda",
            label: "Sector Peer EV/EBITDA",
            sublabel: `${p25.toFixed(1)}x–${p75.toFixed(1)}x (n=${peerEv.length})`,
            low: Math.max(0.01, loPx),
            mid: midPx,
            high: hiPx,
            tone: "emerald",
          });
        }
      }
    }

    // Compute clean visual axis bounds (guarding extreme outliers from squishing bars)
    const lows = out.map((b) => b.low);
    const highs = out.map((b) => b.high);
    const rawMin = Math.min(px * 0.85, ...lows);
    const rawMax = Math.max(px * 1.15, ...highs);
    const cappedMax = Math.min(rawMax, Math.max(px * 2.75, ...out.map((b) => Math.min(b.high, px * 3.0))));
    const dMin = Math.max(0, rawMin * 0.92);
    const dMax = Math.max(dMin + 1, cappedMax * 1.06);

    const valMids = out
      .filter((b) => b.id !== "range-52w")
      .map((b) => b.mid)
      .sort((a, b) => a - b);
    const bMid = valMids.length > 0 ? quantileSorted(valMids, 0.5) : null;

    return { bars: out, domainMin: dMin, domainMax: dMax, blendedMid: bMid };
  }, [bundle, rows, livePrice, netDebt, shares, liveModelBar]);

  if (bars.length === 0 || livePrice === null || livePrice <= 0) return null;

  const span = Math.max(1e-6, domainMax - domainMin);
  const pctOf = (v: number) => Math.max(0, Math.min(100, ((v - domainMin) / span) * 100));
  const liveX = pctOf(livePrice);
  const blendedUpside = blendedMid !== null ? blendedMid / livePrice - 1 : null;

  return (
    <div className="mt-3 rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono text-[10px]">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="font-bold text-slate-200">
            VALUATION FOOTBALL FIELD ({bundle.company.symbol})
          </span>
          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300">
            LIVE {fmtPrice(livePrice)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[9.5px] tabular-nums">
          {blendedMid !== null && (
            <span className="text-slate-300">
              BLENDED MEDIAN:{" "}
              <strong className="text-sky-300">{fmtPrice(blendedMid)}</strong>{" "}
              {blendedUpside !== null && (
                <span className={blendedUpside >= 0 ? "text-emerald-400" : "text-rose-400"}>
                  ({blendedUpside >= 0 ? "+" : ""}
                  {(blendedUpside * 100).toFixed(1)}%)
                </span>
              )}
            </span>
          )}
          <span className="text-slate-500">P25–P75 interquartile bands</span>
        </div>
      </div>

      {/* Axis labels */}
      <div className="mb-1 grid grid-cols-12 items-center text-[8.5px] text-slate-500 tabular-nums">
        <div className="col-span-3" />
        <div className="col-span-6 flex justify-between px-1">
          <span>{fmtPrice(domainMin)}</span>
          <span>{fmtPrice(domainMin + span * 0.25)}</span>
          <span>{fmtPrice(domainMin + span * 0.5)}</span>
          <span>{fmtPrice(domainMin + span * 0.75)}</span>
          <span>{fmtPrice(domainMax)}</span>
        </div>
        <div className="col-span-3 text-right">LOW → HIGH (MID)</div>
      </div>

      {/* Horizontal Bars */}
      <div className="relative space-y-1.5">
        {bars.map((b) => {
          const left = pctOf(b.low);
          const right = pctOf(b.high);
          const width = Math.max(1.5, right - left);
          const midX = pctOf(b.mid);
          const cls = barColors(b.tone);
          const up = b.mid / livePrice - 1;

          return (
            <div key={b.id} className="grid grid-cols-12 items-center gap-1.5">
              <div className="col-span-3 min-w-0 pr-1">
                <div className="truncate font-semibold text-slate-200">{b.label}</div>
                <div className="truncate text-[8.5px] text-slate-500">{b.sublabel}</div>
              </div>

              <div className="relative col-span-6 h-5 rounded bg-[#090C11] ring-1 ring-[#1B222E]">
                {/* Range bar */}
                <div
                  className={`absolute top-1 bottom-1 rounded border ${cls.fill} ${cls.border}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={`${b.label}: ${fmtPrice(b.low)} – ${fmtPrice(b.high)} (Mid ${fmtPrice(b.mid)})`}
                />
                {/* Midpoint marker */}
                <div
                  className={`absolute top-0.5 bottom-0.5 w-0.5 ${cls.dot}`}
                  style={{ left: `${midX}%` }}
                />
                {/* Live price vertical reference line */}
                <div
                  className="pointer-events-none absolute top-0 bottom-0 w-px border-l border-dashed border-amber-400/85"
                  style={{ left: `${liveX}%` }}
                />
              </div>

              <div className="col-span-3 whitespace-nowrap text-right text-[9.5px] tabular-nums">
                <span className="text-slate-300">
                  {fmtPrice(b.low)}–{fmtPrice(b.high)}
                </span>{" "}
                <span className={up >= 0 ? "text-emerald-400" : "text-rose-400"}>
                  ({fmtPrice(b.mid)})
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
