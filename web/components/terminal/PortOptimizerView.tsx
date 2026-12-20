"use client";

import { useMemo, useState } from "react";
import { Check } from "lucide-react";
import {
  computePortfolioOptimization,
  type OptPriceBasis,
  type OptStrategyId,
  type OptTimeRange,
} from "@/lib/portfolioOptimizer";
import type { BenchmarkPayload, SymbolBundle } from "@/lib/types";

type TargetStrategy = Exclude<OptStrategyId, "CURRENT">;

interface Props {
  symbols: string[];
  currentWeights: number[];
  bundles: Record<string, SymbolBundle>;
  benchmark: BenchmarkPayload | null;
  basis: OptPriceBasis;
  range: OptTimeRange;
  rfAnnual: number;
  onApplyWeights: (weightsBySym: Map<string, number>) => void;
}

const MAX_WT_OPTIONS = [0.25, 0.35, 0.5, 1.0];

function fmtPctSigned(v: number | null, dec = 1): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const p = v * 100;
  return `${p > 0 ? "+" : ""}${p.toFixed(dec)}%`;
}

function fmtPctPlain(v: number | null, dec = 1): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return `${(v * 100).toFixed(dec)}%`;
}

function toneClass(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "text-slate-500";
  if (v > 0.0005) return "text-emerald-400";
  if (v < -0.0005) return "text-rose-400";
  return "text-slate-200";
}

export default function PortOptimizerView({
  symbols,
  currentWeights,
  bundles,
  benchmark,
  basis,
  range,
  rfAnnual,
  onApplyWeights,
}: Props) {
  const [selectedStrat, setSelectedStrat] = useState<TargetStrategy>("RISK_PARITY");
  const [maxWeight, setMaxWeight] = useState<number>(0.35);
  const [useShrinkage, setUseShrinkage] = useState<boolean>(true);
  const [appliedTag, setAppliedTag] = useState<string | null>(null);

  const result = useMemo(
    () =>
      computePortfolioOptimization({
        symbols,
        currentWeights,
        bundles,
        benchmark,
        basis,
        range,
        rfAnnual,
        maxWeight,
        useShrinkage,
      }),
    [symbols, currentWeights, bundles, benchmark, basis, range, rfAnnual, maxWeight, useShrinkage]
  );

  if (!result) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 font-mono text-xs text-slate-400">
        Add at least 2 loaded S&amp;P 100 holdings to run portfolio optimization and historical stress tests.
      </div>
    );
  }

  const curr = result.strategies.CURRENT;
  const opt = result.strategies[selectedStrat];
  const stressRows = result.stressByStrategy[selectedStrat];

  function handleApply(stratId: TargetStrategy) {
    if (!result) return;
    const target = result.strategies[stratId];
    const map = new Map<string, number>();
    result.symbols.forEach((sym, i) => {
      map.set(sym, target.weights[i]);
    });
    onApplyWeights(map);
    setAppliedTag(target.label);
    setTimeout(() => setAppliedTag(null), 2200);
  }

  const cards: OptStrategyId[] = ["CURRENT", "MIN_VAR", "MAX_SHARPE", "RISK_PARITY"];

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto bg-[#0B0E13] p-2.5 font-mono text-[10px]">
      {/* Controls Strip */}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded border border-[#232A34] bg-[#0D1118] px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[9px] text-slate-400">MAX WEIGHT CAP:</span>
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {MAX_WT_OPTIONS.map((cap) => (
              <button
                key={cap}
                type="button"
                onClick={() => setMaxWeight(cap)}
                className={`rounded px-1.5 py-0.5 ${
                  maxWeight === cap
                    ? "bg-amber-500 font-semibold text-slate-950"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {Math.round(cap * 100)}%
              </button>
            ))}
          </div>

          <button
            type="button"
            title="Apply 15% diagonal shrinkage to the sample covariance matrix to reduce estimation noise"
            onClick={() => setUseShrinkage((v) => !v)}
            className={`rounded border px-2 py-0.5 ${
              useShrinkage
                ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                : "border-[#232A34] bg-[#07090C] text-slate-400"
            }`}
          >
            COV SHRINK {useShrinkage ? "15%" : "OFF"}
          </button>
        </div>

        <div className="flex items-center gap-2 text-[9px] text-slate-400">
          <span>
            {result.symbols.length} assets · {result.nDays}D ({result.startDate} → {result.endDate}) ·
            Rf {(result.rfAnnual * 100).toFixed(2)}% · Eff Cap {(result.effectiveMaxWeight * 100).toFixed(0)}%
          </span>
          {appliedTag && (
            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
              <Check className="h-3 w-3" /> Applied {appliedTag}
            </span>
          )}
        </div>
      </div>

      {/* 4 Strategy Comparison Cards */}
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {cards.map((cid) => {
          const st = result.strategies[cid];
          const isCurr = cid === "CURRENT";
          const isSel = cid === selectedStrat;
          return (
            <div
              key={cid}
              onClick={() => {
                if (!isCurr) setSelectedStrat(cid as TargetStrategy);
              }}
              className={`rounded border p-2.5 transition-colors ${
                isCurr
                  ? "border-[#283140] bg-[#0F141D]"
                  : isSel
                    ? "cursor-pointer border-amber-500/60 bg-[#141922]"
                    : "cursor-pointer border-[#232A34] bg-[#0E131B] hover:border-slate-500/60"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span
                  className={`text-[10px] font-bold ${
                    isCurr ? "text-slate-300" : isSel ? "text-amber-300" : "text-sky-300"
                  }`}
                >
                  {st.label}
                </span>
                {!isCurr && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedStrat(cid as TargetStrategy);
                      handleApply(cid as TargetStrategy);
                    }}
                    className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300 hover:bg-emerald-500/25"
                  >
                    APPLY WEIGHTS
                  </button>
                )}
              </div>

              <div className="mt-2 grid grid-cols-2 gap-x-2 gap-y-1 text-[10px] tabular-nums">
                <div>
                  <div className="text-[8.5px] text-slate-500">ANN RET (ARITH)</div>
                  <div className={`font-semibold ${toneClass(st.annReturn)}`}>
                    {fmtPctSigned(st.annReturn)}
                  </div>
                </div>
                <div>
                  <div className="text-[8.5px] text-slate-500">ANN VOL</div>
                  <div className="font-semibold text-slate-200">{fmtPctPlain(st.annVol)}</div>
                </div>
                <div>
                  <div className="text-[8.5px] text-slate-500">SHARPE</div>
                  <div className="font-semibold text-amber-200">
                    {st.sharpe !== null ? st.sharpe.toFixed(2) : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[8.5px] text-slate-500">DIV RATIO / EFF N</div>
                  <div className="text-slate-300">
                    {st.divRatio !== null ? `${st.divRatio.toFixed(2)}x` : "—"} ·{" "}
                    {st.effectiveN.toFixed(1)}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Weights & Risk Share Comparison Table */}
      <div className="mb-3 rounded border border-[#232A34] bg-[#0D1118]">
        <div className="flex items-center justify-between border-b border-[#1D2430] px-2.5 py-1.5">
          <span className="font-semibold text-slate-200">
            ALLOCATION &amp; RISK ATTRIBUTION: CURRENT vs {opt.label}
          </span>
          <button
            type="button"
            onClick={() => handleApply(selectedStrat)}
            className="rounded bg-amber-500 px-2 py-0.5 text-[9px] font-bold text-slate-950 hover:bg-amber-400"
          >
            APPLY {opt.label} TO PORTFOLIO
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[10px] tabular-nums">
            <thead className="bg-[#10151E] text-[9px] text-slate-400">
              <tr className="border-b border-[#232A34]">
                <th className="px-2 py-1.5 text-left">SYMBOL</th>
                <th className="px-2 py-1.5 text-right">ANN VOL</th>
                <th className="px-2 py-1.5 text-right">CURR WT</th>
                <th className="px-2 py-1.5 text-right">{opt.label} WT</th>
                <th className="px-2 py-1.5 text-right">DELTA WT</th>
                <th className="px-2 py-1.5 text-right">CURR RISK %</th>
                <th className="px-2 py-1.5 text-right">{opt.label} RISK %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181F2B]">
              {result.symbols.map((sym, i) => {
                const delta = opt.weights[i] - curr.weights[i];
                return (
                  <tr key={sym} className="hover:bg-[#131924]">
                    <td className="px-2 py-1 font-semibold text-amber-300">{sym}</td>
                    <td className="px-2 py-1 text-right text-slate-300">
                      {fmtPctPlain(result.assetAnnVols[i])}
                    </td>
                    <td className="px-2 py-1 text-right text-slate-300">
                      {fmtPctPlain(curr.weights[i])}
                    </td>
                    <td className="px-2 py-1 text-right font-semibold text-sky-300">
                      {fmtPctPlain(opt.weights[i])}
                    </td>
                    <td className={`px-2 py-1 text-right ${toneClass(delta)}`}>
                      {fmtPctSigned(delta)}
                    </td>
                    <td className="px-2 py-1 text-right text-slate-400">
                      {fmtPctPlain(curr.riskShares[i])}
                    </td>
                    <td className="px-2 py-1 text-right font-semibold text-amber-200">
                      {fmtPctPlain(opt.riskShares[i])}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Historical Stress-Test Regimes */}
      <div className="rounded border border-[#232A34] bg-[#0D1118]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1D2430] px-2.5 py-1.5">
          <span className="font-semibold text-slate-200">
            HISTORICAL STRESS-TEST REGIMES (CURRENT vs {opt.label} vs SPY)
          </span>
          <span className="text-[9px] text-slate-500">
            Full 2020–2026 history ({basis}); weights re-normalized across holdings live during each regime
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[10px] tabular-nums">
            <thead className="bg-[#10151E] text-[9px] text-slate-400">
              <tr className="border-b border-[#232A34]">
                <th className="px-2 py-1.5 text-left">REGIME</th>
                <th className="px-2 py-1.5 text-left">WINDOW</th>
                <th className="px-2 py-1.5 text-right">COV</th>
                <th className="px-2 py-1.5 text-right">CURR RET</th>
                <th className="px-2 py-1.5 text-right">CURR MAX DD</th>
                <th className="px-2 py-1.5 text-right">{opt.label} RET</th>
                <th className="px-2 py-1.5 text-right">{opt.label} DD</th>
                <th className="px-2 py-1.5 text-right">SPY RET</th>
                <th className="px-2 py-1.5 text-right">OPT vs CURR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181F2B]">
              {stressRows.map((row) => (
                <tr key={row.id} className="hover:bg-[#131924]">
                  <td className="px-2 py-1.5 font-semibold text-slate-200">{row.name}</td>
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-400">
                    {row.start} → {row.end}
                  </td>
                  <td className="px-2 py-1.5 text-right text-slate-400">
                    {row.coveredCount}/{row.totalCount}
                  </td>
                  <td className={`px-2 py-1.5 text-right ${toneClass(row.currReturn)}`}>
                    {fmtPctSigned(row.currReturn)}
                  </td>
                  <td className="px-2 py-1.5 text-right text-rose-400">
                    {fmtPctPlain(row.currMaxDd)}
                  </td>
                  <td className={`px-2 py-1.5 text-right font-semibold ${toneClass(row.optReturn)}`}>
                    {fmtPctSigned(row.optReturn)}
                  </td>
                  <td className="px-2 py-1.5 text-right text-rose-300">
                    {fmtPctPlain(row.optMaxDd)}
                  </td>
                  <td className={`px-2 py-1.5 text-right ${toneClass(row.spyReturn)}`}>
                    {fmtPctSigned(row.spyReturn)}
                  </td>
                  <td className={`px-2 py-1.5 text-right font-semibold ${toneClass(row.optVsCurr)}`}>
                    {fmtPctSigned(row.optVsCurr)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
