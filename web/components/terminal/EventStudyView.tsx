"use client";

import { useMemo, useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  computeEventStudy,
  EVENT_TYPE_META,
  type AbnormalReturnModel,
  type AggregationMethod,
  type CaarPoint,
  type EventStudySourceMode,
  type EventStudyType,
  type PriceBasis,
  type ShockFilter,
  type WindowSummary,
} from "@/lib/eventStudy";
import type { BenchmarkPayload, SymbolBundle } from "@/lib/types";

interface Props {
  mode: EventStudySourceMode;
  bundle: SymbolBundle;
  benchmark: BenchmarkPayload | null;
}

const CF_EVENT_TYPES: EventStudyType[] = ["EARN_8K", "EXEC_502", "FORM_10K"];
const GPTR_EVENT_TYPES: EventStudyType[] = ["BUY_P_DISC", "BUY_P_ALL", "SELL_DISC"];

function fmtSignedAr(v: number | null, decimals = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const pct = v * 100;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(decimals)}%`;
}

function fmtAbsAr(v: number | null, decimals = 2): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${(Math.abs(v) * 100).toFixed(decimals)}%`;
}

function fmtHit(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(0)}%`;
}

function arTone(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "text-slate-500";
  if (v > 0.0005) return "text-emerald-400";
  if (v < -0.0005) return "text-rose-400";
  return "text-slate-200";
}

function tStatBadge(s: WindowSummary): { text: string; cls: string; tip: string } {
  if (s.lowN) {
    return {
      text: `LOW N (${s.n})`,
      cls: "border-[#2B3544] bg-[#131922] text-slate-400",
      tip: "Fewer than 5 complete events; cross-sectional t-stat omitted to avoid false precision.",
    };
  }
  if (s.tStat === null) {
    return {
      text: `N=${s.n}`,
      cls: "border-[#2B3544] bg-[#131922] text-slate-400",
      tip: `Sample size N=${s.n}`,
    };
  }
  const absT = Math.abs(s.tStat);
  const sig = absT >= 1.96;
  const cls = sig
    ? s.tStat > 0
      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
      : "border-rose-500/50 bg-rose-500/15 text-rose-300"
    : "border-[#2B3544] bg-[#131922] text-slate-400";
  return {
    text: `t=${s.tStat >= 0 ? "+" : ""}${s.tStat.toFixed(2)}`,
    cls,
    tip: `Cross-sectional t-statistic (N=${s.n}, |t|>=1.96 highlighted at ~5% two-sided level)`,
  };
}

function CaarChart({
  points,
  shockFilter,
  aggMethod,
}: {
  points: CaarPoint[];
  shockFilter: ShockFilter;
  aggMethod: AggregationMethod;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const W = 680;
  const H = 176;
  const padL = 48;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const { minY, maxY, hasData } = useMemo(() => {
    const vals: number[] = [0];
    for (const p of points) {
      if (shockFilter === "ALL") {
        if (p.allMean !== null) vals.push(p.allMean);
        if (p.posMean !== null) vals.push(p.posMean);
        if (p.negMean !== null) vals.push(p.negMean);
      } else if (shockFilter === "POS") {
        if (p.posMean !== null) vals.push(p.posMean);
      } else {
        if (p.negMean !== null) vals.push(p.negMean);
      }
    }
    if (vals.length <= 1) {
      return { minY: -0.05, maxY: 0.05, hasData: false };
    }
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const span = Math.max(0.02, hi - lo);
    lo -= span * 0.12;
    hi += span * 0.12;
    return { minY: lo, maxY: hi, hasData: true };
  }, [points, shockFilter]);

  const xOf = (idx: number) =>
    padL + (points.length > 1 ? (idx / (points.length - 1)) * plotW : 0);
  const yOf = (v: number) => padT + ((maxY - v) / Math.max(1e-9, maxY - minY)) * plotH;

  const buildPath = (getter: (p: CaarPoint) => number | null): string => {
    let d = "";
    let penDown = false;
    for (let i = 0; i < points.length; i++) {
      const v = getter(points[i]);
      if (v === null || !Number.isFinite(v)) {
        penDown = false;
        continue;
      }
      const x = xOf(i).toFixed(1);
      const y = yOf(v).toFixed(1);
      d += penDown ? ` L ${x} ${y}` : ` M ${x} ${y}`;
      penDown = true;
    }
    return d.trim();
  };

  const zeroY = yOf(0);
  const t0Idx = points.findIndex((p) => p.offset === 0);
  const t0X = t0Idx >= 0 ? xOf(t0Idx) : padL;

  const yTicks = [maxY, (maxY + 0) / 2, 0, (minY + 0) / 2, minY].filter(
    (v, i, arr) => i === 0 || Math.abs(v - arr[i - 1]) > (maxY - minY) * 0.12
  );
  const xTickOffsets = [-5, 0, 1, 5, 10, 15, 20];

  const hov = hoveredIdx !== null ? points[hoveredIdx] : null;
  const allPath = buildPath((p) => p.allMean);
  const posPath = buildPath((p) => p.posMean);
  const negPath = buildPath((p) => p.negMean);

  return (
    <div className="border-b border-[#1D2430] bg-[#090C11] px-2.5 py-2">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-semibold text-slate-300">
            MEAN {aggMethod === "CAR" ? "CAAR" : "BHAR"} PATH (T-5 → T+20)
          </span>
          {shockFilter === "ALL" && (
            <>
              <span className="flex items-center gap-1 text-amber-300">
                <span className="inline-block h-0.5 w-3 bg-amber-400" /> ALL
              </span>
              <span className="flex items-center gap-1 text-emerald-400">
                <span className="inline-block h-0.5 w-3 bg-emerald-400" /> POS SHOCK
              </span>
              <span className="flex items-center gap-1 text-rose-400">
                <span className="inline-block h-0.5 w-3 bg-rose-400" /> NEG SHOCK
              </span>
            </>
          )}
          {shockFilter === "POS" && (
            <span className="flex items-center gap-1 text-emerald-400">
              <span className="inline-block h-0.5 w-3 bg-emerald-400" /> POS SHOCK ONLY
            </span>
          )}
          {shockFilter === "NEG" && (
            <span className="flex items-center gap-1 text-rose-400">
              <span className="inline-block h-0.5 w-3 bg-rose-400" /> NEG SHOCK ONLY
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[10px] tabular-nums text-slate-400">
          {hov ? (
            <>
              <span className="font-semibold text-slate-200">
                T{hov.offset >= 0 ? `+${hov.offset}` : hov.offset}
              </span>
              {shockFilter === "ALL" && (
                <>
                  <span className="text-amber-300">ALL {fmtSignedAr(hov.allMean)}</span>
                  <span className="text-emerald-400">POS {fmtSignedAr(hov.posMean)}</span>
                  <span className="text-rose-400">NEG {fmtSignedAr(hov.negMean)}</span>
                </>
              )}
              {shockFilter === "POS" && (
                <span className="text-emerald-400">
                  POS {fmtSignedAr(hov.posMean)} (N={hov.posN})
                </span>
              )}
              {shockFilter === "NEG" && (
                <span className="text-rose-400">
                  NEG {fmtSignedAr(hov.negMean)} (N={hov.negN})
                </span>
              )}
            </>
          ) : (
            <span>Hover chart for daily T-5..T+20 abnormal drift</span>
          )}
        </div>
      </div>

      {!hasData ? (
        <div className="flex h-[150px] items-center justify-center font-mono text-[11px] text-slate-500">
          Not enough aligned price history to plot CAAR path.
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-[168px] w-full select-none"
          onMouseLeave={() => setHoveredIdx(null)}
        >
          {/* Horizontal gridlines */}
          {yTicks.map((val, i) => {
            const y = yOf(val);
            const isZero = Math.abs(val) < 1e-6;
            return (
              <g key={`yt-${i}`}>
                <line
                  x1={padL}
                  x2={W - padR}
                  y1={y}
                  y2={y}
                  stroke={isZero ? "#475569" : "#1B2330"}
                  strokeWidth={isZero ? 1 : 0.75}
                  strokeDasharray={isZero ? "3 3" : undefined}
                />
                <text
                  x={padL - 5}
                  y={y + 3}
                  textAnchor="end"
                  fill={isZero ? "#94A3B8" : "#64748B"}
                  fontSize="9"
                  fontFamily="monospace"
                >
                  {(val * 100).toFixed(1)}%
                </text>
              </g>
            );
          })}

          {/* Vertical T=0 filing day line */}
          <line
            x1={t0X}
            x2={t0X}
            y1={padT}
            y2={H - padB}
            stroke="#F59E0B"
            strokeOpacity={0.55}
            strokeWidth={1}
            strokeDasharray="3 2"
          />
          <text
            x={t0X + 3}
            y={padT + 9}
            fill="#FBBF24"
            fontSize="8.5"
            fontFamily="monospace"
          >
            T0 (FILE)
          </text>

          {/* X-axis tick labels */}
          {xTickOffsets.map((off) => {
            const idx = points.findIndex((p) => p.offset === off);
            if (idx < 0) return null;
            const x = xOf(idx);
            return (
              <text
                key={`xt-${off}`}
                x={x}
                y={H - 7}
                textAnchor="middle"
                fill={off === 0 ? "#FBBF24" : "#64748B"}
                fontSize="9"
                fontFamily="monospace"
              >
                {off === 0 ? "T0" : off > 0 ? `+${off}` : `${off}`}
              </text>
            );
          })}

          {/* Curves */}
          {(shockFilter === "ALL" || shockFilter === "POS") && posPath && (
            <path
              d={posPath}
              fill="none"
              stroke="#34D399"
              strokeWidth={shockFilter === "POS" ? 2 : 1.4}
              strokeOpacity={shockFilter === "POS" ? 1 : 0.8}
            />
          )}
          {(shockFilter === "ALL" || shockFilter === "NEG") && negPath && (
            <path
              d={negPath}
              fill="none"
              stroke="#FB7185"
              strokeWidth={shockFilter === "NEG" ? 2 : 1.4}
              strokeOpacity={shockFilter === "NEG" ? 1 : 0.8}
            />
          )}
          {shockFilter === "ALL" && allPath && (
            <path d={allPath} fill="none" stroke="#FBBF24" strokeWidth={2} />
          )}

          {/* Hover vertical guide & dots */}
          {hoveredIdx !== null && hov && (
            <g>
              <line
                x1={xOf(hoveredIdx)}
                x2={xOf(hoveredIdx)}
                y1={padT}
                y2={H - padB}
                stroke="#64748B"
                strokeWidth={0.8}
                strokeDasharray="2 2"
              />
              {shockFilter === "ALL" && hov.allMean !== null && (
                <circle cx={xOf(hoveredIdx)} cy={yOf(hov.allMean)} r={3} fill="#FBBF24" />
              )}
              {(shockFilter === "ALL" || shockFilter === "POS") && hov.posMean !== null && (
                <circle cx={xOf(hoveredIdx)} cy={yOf(hov.posMean)} r={2.5} fill="#34D399" />
              )}
              {(shockFilter === "ALL" || shockFilter === "NEG") && hov.negMean !== null && (
                <circle cx={xOf(hoveredIdx)} cy={yOf(hov.negMean)} r={2.5} fill="#FB7185" />
              )}
            </g>
          )}

          {/* Invisible hover columns */}
          {points.map((p, idx) => {
            const step = points.length > 1 ? plotW / (points.length - 1) : plotW;
            const x = xOf(idx) - step / 2;
            return (
              <rect
                key={`hit-${p.offset}`}
                x={Math.max(padL, x)}
                y={padT}
                width={step}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoveredIdx(idx)}
              />
            );
          })}

          {/* Baseline zero-line reference */}
          <line x1={padL} x2={padL} y1={padT} y2={H - padB} stroke="#232A34" strokeWidth={1} />
          <line
            x1={padL}
            x2={W - padR}
            y1={Math.min(H - padB, Math.max(padT, zeroY))}
            y2={Math.min(H - padB, Math.max(padT, zeroY))}
            stroke="transparent"
          />
        </svg>
      )}
    </div>
  );
}

export default function EventStudyView({ mode, bundle, benchmark }: Props) {
  const allowedTypes = mode === "CF" ? CF_EVENT_TYPES : GPTR_EVENT_TYPES;
  const [eventType, setEventType] = useState<EventStudyType>(allowedTypes[0]);
  const [model, setModel] = useState<AbnormalReturnModel>("MARKET_ADJ");
  const [aggMethod, setAggMethod] = useState<AggregationMethod>("CAR");
  const [priceBasis, setPriceBasis] = useState<PriceBasis>("ADJ");
  const [shockFilter, setShockFilter] = useState<ShockFilter>("ALL");

  const activeEventType = allowedTypes.includes(eventType) ? eventType : allowedTypes[0];

  const study = useMemo(
    () =>
      computeEventStudy(bundle, benchmark, {
        eventType: activeEventType,
        model,
        aggMethod,
        priceBasis,
        shockFilter,
      }),
    [bundle, benchmark, activeEventType, model, aggMethod, priceBasis, shockFilter]
  );

  if (!benchmark) {
    return (
      <div className="flex flex-1 items-center justify-center gap-2 bg-[#0B0E13] font-mono text-xs text-slate-400">
        <span className="h-2 w-2 animate-pulse rounded-full bg-amber-400" />
        <span>Loading SPY benchmark series for Event Study abnormal returns...</span>
      </div>
    );
  }

  const t01 = tStatBadge(study.summary.ar01);
  const tD5 = tStatBadge(study.summary.arDrift5);
  const tD20 = tStatBadge(study.summary.arDrift20);
  const tD60 = tStatBadge(study.summary.arDrift60);
  const show60D = mode === "GPTR";

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0B0E13]">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          {allowedTypes.map((et) => (
            <button
              key={et}
              type="button"
              title={EVENT_TYPE_META[et].description}
              onClick={() => setEventType(et)}
              className={`rounded px-1.5 py-0.5 font-semibold ${
                activeEventType === et
                  ? "bg-amber-500 text-slate-950"
                  : "border border-[#232A34] bg-[#07090C] text-slate-400 hover:text-slate-100"
              }`}
            >
              {EVENT_TYPE_META[et].shortLabel}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Abnormal Return Model */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["MARKET_ADJ", "OLS"] as AbnormalReturnModel[]).map((m) => (
              <button
                key={m}
                type="button"
                title={
                  m === "MARKET_ADJ"
                    ? "Market-Adjusted AR = R_stock - R_SPY"
                    : "Market Model OLS AR = R_stock - (alpha + beta * R_SPY), estimated on [-150, -21]"
                }
                onClick={() => setModel(m)}
                className={`rounded px-1.5 py-0.5 ${
                  model === m ? "bg-sky-600/80 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {m === "MARKET_ADJ" ? "MKT-ADJ" : "OLS"}
              </button>
            ))}
          </div>

          {/* CAR vs BHAR */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["CAR", "BHAR"] as AggregationMethod[]).map((a) => (
              <button
                key={a}
                type="button"
                title={
                  a === "CAR"
                    ? "Cumulative Abnormal Return (sum of daily AR)"
                    : "Buy-and-Hold Abnormal Return (compounded stock minus benchmark)"
                }
                onClick={() => setAggMethod(a)}
                className={`rounded px-1.5 py-0.5 ${
                  aggMethod === a
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {a}
              </button>
            ))}
          </div>

          {/* ADJ vs CLOSE */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["ADJ", "CLOSE"] as PriceBasis[]).map((pb) => (
              <button
                key={pb}
                type="button"
                onClick={() => setPriceBasis(pb)}
                className={`rounded px-1.5 py-0.5 ${
                  priceBasis === pb
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {pb}
              </button>
            ))}
          </div>

          {/* Shock filter */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["ALL", "POS", "NEG"] as ShockFilter[]).map((sf) => (
              <button
                key={sf}
                type="button"
                title="Filter events by initial [0, +1] reaction sign"
                onClick={() => setShockFilter(sf)}
                className={`rounded px-1.5 py-0.5 ${
                  shockFilter === sf
                    ? sf === "POS"
                      ? "bg-emerald-500/80 text-slate-950 font-semibold"
                      : sf === "NEG"
                        ? "bg-rose-500/80 text-slate-950 font-semibold"
                        : "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {sf === "ALL"
                  ? `ALL (${study.events.length})`
                  : sf === "POS"
                    ? `POS (${study.posShock.count})`
                    : `NEG (${study.negShock.count})`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {study.events.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center font-mono text-xs text-slate-400">
          <div>
            No aligned{" "}
            <span className="font-semibold text-amber-300">
              {EVENT_TYPE_META[activeEventType].shortLabel}
            </span>{" "}
            events found for <span className="font-semibold text-slate-200">{study.symbol}</span>
            {study.excludedOlsInsufficient > 0
              ? ` (${study.excludedOlsInsufficient} skipped: <60D OLS estimation window)`
              : "."}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-1.5 text-[10px]">
            {allowedTypes
              .filter((et) => et !== activeEventType)
              .map((et) => (
                <button
                  key={et}
                  type="button"
                  onClick={() => setEventType(et)}
                  className="rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-amber-300 hover:bg-amber-500/20"
                >
                  Switch to {EVENT_TYPE_META[et].shortLabel}
                </button>
              ))}
            {model === "OLS" && study.excludedOlsInsufficient > 0 && (
              <button
                type="button"
                onClick={() => setModel("MARKET_ADJ")}
                className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-sky-300 hover:bg-sky-500/20"
              >
                Switch to MKT-ADJ
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          {/* KPI summary strip */}
          <div className="grid grid-cols-2 gap-1.5 border-b border-[#1D2430] bg-[#0C1016] px-2.5 py-2 font-mono sm:grid-cols-3 lg:grid-cols-6">
            {/* 1. Reaction [0, +1] */}
            <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
              <div className="flex items-center justify-between text-[9px] text-slate-400">
                <span>REACT [0,+1]</span>
                <span title={t01.tip} className={`rounded border px-1 py-0 text-[8px] ${t01.cls}`}>
                  {t01.text}
                </span>
              </div>
              <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.summary.ar01.mean)}`}>
                {fmtSignedAr(study.summary.ar01.mean)}
              </div>
              <div className="text-[9px] tabular-nums text-slate-500">
                MED {fmtSignedAr(study.summary.ar01.median)} · HIT {fmtHit(study.summary.ar01.hitRate)}
              </div>
            </div>

            {/* 2. Avg |AR [0, +1]| magnitude */}
            <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
              <div className="text-[9px] text-amber-300">AVG |MOVE| [0,+1]</div>
              <div className="mt-0.5 text-xs font-bold tabular-nums text-amber-200">
                {fmtAbsAr(study.summary.ar01.absMean)}
              </div>
              <div className="text-[9px] tabular-nums text-slate-500">
                POS {study.posShock.count} / NEG {study.negShock.count} (vs {study.benchmarkSymbol})
              </div>
            </div>

            {/* 3. Pure Post-Reaction Drift [+2, +5] */}
            <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
              <div className="flex items-center justify-between text-[9px] text-slate-400">
                <span>DRIFT [+2,+5]</span>
                <span title={tD5.tip} className={`rounded border px-1 py-0 text-[8px] ${tD5.cls}`}>
                  {tD5.text}
                </span>
              </div>
              <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.summary.arDrift5.mean)}`}>
                {fmtSignedAr(study.summary.arDrift5.mean)}
              </div>
              <div className="text-[9px] tabular-nums text-slate-500">
                MED {fmtSignedAr(study.summary.arDrift5.median)} · HIT {fmtHit(study.summary.arDrift5.hitRate)}
              </div>
            </div>

            {/* 4. Pure Post-Reaction Drift [+2, +20] */}
            <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
              <div className="flex items-center justify-between text-[9px] text-slate-400">
                <span>DRIFT [+2,+20]</span>
                <span title={tD20.tip} className={`rounded border px-1 py-0 text-[8px] ${tD20.cls}`}>
                  {tD20.text}
                </span>
              </div>
              <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.summary.arDrift20.mean)}`}>
                {fmtSignedAr(study.summary.arDrift20.mean)}
              </div>
              <div className="text-[9px] tabular-nums text-slate-500">
                MED {fmtSignedAr(study.summary.arDrift20.median)} · HIT {fmtHit(study.summary.arDrift20.hitRate)}
              </div>
            </div>

            {/* 5. POS SHOCK PEAD or 60D Drift for GPTR */}
            {show60D ? (
              <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
                <div className="flex items-center justify-between text-[9px] text-sky-300">
                  <span>DRIFT [+2,+60]</span>
                  <span title={tD60.tip} className={`rounded border px-1 py-0 text-[8px] ${tD60.cls}`}>
                    {tD60.text}
                  </span>
                </div>
                <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.summary.arDrift60.mean)}`}>
                  {fmtSignedAr(study.summary.arDrift60.mean)}
                </div>
                <div className="text-[9px] tabular-nums text-slate-500">
                  MED {fmtSignedAr(study.summary.arDrift60.median)} · HIT {fmtHit(study.summary.arDrift60.hitRate)}
                </div>
              </div>
            ) : (
              <div className="rounded border border-emerald-500/25 bg-[#0D1614] px-2 py-1.5">
                <div className="text-[9px] text-emerald-300">
                  POS SHOCK PEAD ({study.posShock.count})
                </div>
                <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.posShock.arDrift20.mean)}`}>
                  {fmtSignedAr(study.posShock.arDrift20.mean)}
                </div>
                <div className="text-[9px] tabular-nums text-slate-400">
                  [0,+1] {fmtSignedAr(study.posShock.ar01.mean)} · 5D {fmtSignedAr(study.posShock.arDrift5.mean)}
                </div>
              </div>
            )}

            {/* 6. NEG SHOCK PEAD (or Total [0,+20] for GPTR) */}
            {show60D ? (
              <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
                <div className="text-[9px] text-slate-400">TOTAL [0,+20]</div>
                <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.summary.ar020.mean)}`}>
                  {fmtSignedAr(study.summary.ar020.mean)}
                </div>
                <div className="text-[9px] tabular-nums text-slate-500">
                  MED {fmtSignedAr(study.summary.ar020.median)} · N={study.summary.ar020.n}
                </div>
              </div>
            ) : (
              <div className="rounded border border-rose-500/25 bg-[#170E12] px-2 py-1.5">
                <div className="text-[9px] text-rose-300">
                  NEG SHOCK PEAD ({study.negShock.count})
                </div>
                <div className={`mt-0.5 text-xs font-bold tabular-nums ${arTone(study.negShock.arDrift20.mean)}`}>
                  {fmtSignedAr(study.negShock.arDrift20.mean)}
                </div>
                <div className="text-[9px] tabular-nums text-slate-400">
                  [0,+1] {fmtSignedAr(study.negShock.ar01.mean)} · 5D {fmtSignedAr(study.negShock.arDrift5.mean)}
                </div>
              </div>
            )}
          </div>

          {/* CAAR(t) Chart */}
          <CaarChart points={study.caarPath} shockFilter={shockFilter} aggMethod={aggMethod} />

          {/* Methodology footnote */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] bg-[#0B0E13] px-2.5 py-1 font-mono text-[9px] text-slate-500">
            <span>
              PIT anchor: SEC filing_date ({priceBasis} prices vs {study.benchmarkSymbol}).{" "}
              [0,+1] = close T-1 → T+1 (incl. after-hours); [+2,+5]/[+2,+20] = pure post-reaction drift from close T+1.
            </span>
            <span>
              {model === "OLS"
                ? `OLS [-150,-21]${study.excludedOlsInsufficient > 0 ? ` (${study.excludedOlsInsufficient} skipped)` : ""}`
                : "MKT-ADJ (R_i - R_SPY)"}
            </span>
          </div>

          {/* Event-by-Event Table */}
          <div className="overflow-x-auto">
            <table className="w-full border-collapse font-mono text-[10px]">
              <thead className="sticky top-0 z-10 bg-[#10151E] text-[9px] text-slate-400">
                <tr className="border-b border-[#232A34]">
                  <th className="px-2 py-1.5 text-left">FILE DATE (T0)</th>
                  <th className="px-2 py-1.5 text-left">EVENT</th>
                  <th className="px-2 py-1.5 text-left">DETAIL</th>
                  {model === "OLS" && <th className="px-2 py-1.5 text-right">β EST</th>}
                  <th className="px-2 py-1.5 text-right" title="Raw Stock [0,+1] vs SPY [0,+1]">
                    RAW [0,+1]
                  </th>
                  <th className="px-2 py-1.5 text-right">AR [0,+1]</th>
                  <th className="px-2 py-1.5 text-right">DRIFT +2..+5</th>
                  <th className="px-2 py-1.5 text-right">DRIFT +2..+20</th>
                  {show60D ? (
                    <th className="px-2 py-1.5 text-right">DRIFT +2..+60</th>
                  ) : (
                    <th className="px-2 py-1.5 text-right">TOT [0,+20]</th>
                  )}
                  <th className="px-2 py-1.5 text-right">SEC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#181F2B]">
                {study.filteredEvents.map((ev) => (
                  <tr key={ev.id} className="hover:bg-[#131924]">
                    <td className="whitespace-nowrap px-2 py-1.5 text-slate-200 tabular-nums">
                      <div>{ev.eventDate}</div>
                      {ev.snappedDate !== ev.eventDate && (
                        <div className="text-[8.5px] text-slate-500">bar {ev.snappedDate}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      <span
                        className={`rounded border px-1 py-0.5 text-[9px] font-semibold ${
                          ev.isCluster
                            ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                            : ev.label.startsWith("SELL")
                              ? "border-rose-500/40 bg-rose-500/15 text-rose-300"
                              : ev.label.startsWith("BUY")
                                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                                : "border-amber-500/40 bg-amber-500/10 text-amber-200"
                        }`}
                      >
                        {ev.label}
                      </span>
                    </td>
                    <td className="max-w-[200px] truncate px-2 py-1.5 text-slate-300" title={ev.detail}>
                      {ev.detail}
                    </td>
                    {model === "OLS" && (
                      <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-slate-400">
                        {ev.betaEst !== null ? ev.betaEst.toFixed(2) : "—"}
                      </td>
                    )}
                    <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums text-slate-400">
                      <span className={arTone(ev.stock01)}>{fmtSignedAr(ev.stock01, 1)}</span>
                      <span className="text-slate-600"> / </span>
                      <span>{fmtSignedAr(ev.bench01, 1)}</span>
                    </td>
                    <td className={`whitespace-nowrap px-2 py-1.5 text-right font-semibold tabular-nums ${arTone(ev.ar01)}`}>
                      {fmtSignedAr(ev.ar01)}
                    </td>
                    <td className={`whitespace-nowrap px-2 py-1.5 text-right tabular-nums ${arTone(ev.arDrift5)}`}>
                      {fmtSignedAr(ev.arDrift5)}
                    </td>
                    <td className={`whitespace-nowrap px-2 py-1.5 text-right tabular-nums ${arTone(ev.arDrift20)}`}>
                      {fmtSignedAr(ev.arDrift20)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-2 py-1.5 text-right tabular-nums ${arTone(
                        show60D ? ev.arDrift60 : ev.ar020
                      )}`}
                    >
                      {fmtSignedAr(show60D ? ev.arDrift60 : ev.ar020)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      {ev.secUrl ? (
                        <a
                          href={ev.secUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-0.5 text-sky-400 hover:text-sky-300 hover:underline"
                        >
                          DOC <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
