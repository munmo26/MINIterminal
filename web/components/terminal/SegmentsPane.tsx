"use client";

import { useMemo, useState } from "react";
import { fmtPct } from "@/lib/format";
import type { SegmentDimension, SegmentRow, SymbolBundle } from "@/lib/types";

type ViewMode = "BREAKDOWN" | "HISTORY";
type HistoryMetric = "REVENUE" | "PROFIT" | "MARGIN";

const DIMENSIONS: { id: SegmentDimension; label: string }[] = [
  { id: "operating_segment", label: "OPERATING" },
  { id: "product", label: "PRODUCTS" },
  { id: "geography", label: "GEOGRAPHY" },
];

const BAR_COLORS = [
  "#38BDF8",
  "#F59E0B",
  "#10B981",
  "#A78BFA",
  "#FB7185",
  "#2DD4BF",
  "#F97316",
  "#60A5FA",
  "#C084FC",
  "#94A3B8",
];

function fmtUsdCompact(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : "";
  const abs = Math.abs(v);
  if (abs >= 1e12) return `${sign}$${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${abs.toFixed(0)}`;
}

function fmtSignedPct(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const p = v * 100;
  return `${p >= 0 ? "+" : ""}${p.toFixed(1)}%`;
}

function computeYoY(curr: number | null, prev: number | null): number | null {
  if (curr === null || prev === null || !Number.isFinite(curr) || !Number.isFinite(prev)) {
    return null;
  }
  if (Math.abs(prev) < 1e-6) return null;
  return (curr - prev) / Math.abs(prev);
}

interface Props {
  bundle: SymbolBundle;
}

export default function SegmentsPane({ bundle }: Props) {
  const [selectedDim, setSelectedDim] = useState<SegmentDimension>("operating_segment");
  const [viewMode, setViewMode] = useState<ViewMode>("BREAKDOWN");
  const [historyMetric, setHistoryMetric] = useState<HistoryMetric>("REVENUE");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const byDim = useMemo(() => {
    const map: Record<SegmentDimension, SegmentRow[]> = {
      operating_segment: [],
      product: [],
      geography: [],
    };
    for (const row of bundle.segments) {
      map[row.dimensionType].push(row);
    }
    return map;
  }, [bundle.segments]);

  const availableDims = useMemo(
    () => DIMENSIONS.filter((d) => byDim[d.id].length > 0),
    [byDim]
  );

  const effectiveDim: SegmentDimension = useMemo(() => {
    if (byDim[selectedDim].length > 0) return selectedDim;
    return availableDims[0]?.id ?? "operating_segment";
  }, [selectedDim, byDim, availableDims]);

  const dimRows = byDim[effectiveDim];

  const reportDates = useMemo(() => {
    const uniq = Array.from(new Set(dimRows.map((r) => r.reportDate)));
    uniq.sort((a, b) => b.localeCompare(a));
    return uniq;
  }, [dimRows]);

  const effectiveDate = useMemo(() => {
    if (selectedDate && reportDates.includes(selectedDate)) return selectedDate;
    return reportDates[0] ?? null;
  }, [selectedDate, reportDates]);

  const prevDate = useMemo(() => {
    if (!effectiveDate) return null;
    const idx = reportDates.indexOf(effectiveDate);
    return idx >= 0 && idx + 1 < reportDates.length ? reportDates[idx + 1] : null;
  }, [effectiveDate, reportDates]);

  const currentRows = useMemo(() => {
    if (!effectiveDate) return [];
    const list = dimRows.filter((r) => r.reportDate === effectiveDate);
    list.sort((a, b) => {
      if (a.isReconciling !== b.isReconciling) return a.isReconciling ? 1 : -1;
      const aVal = a.revenue ?? a.profit ?? -1e18;
      const bVal = b.revenue ?? b.profit ?? -1e18;
      return bVal - aVal;
    });
    return list;
  }, [dimRows, effectiveDate]);

  const prevMap = useMemo(() => {
    const map = new Map<string, SegmentRow>();
    if (!prevDate) return map;
    for (const r of dimRows) {
      if (r.reportDate === prevDate) {
        map.set(r.memberKey, r);
      }
    }
    return map;
  }, [dimRows, prevDate]);

  const hasProfitData = useMemo(
    () => dimRows.some((r) => r.profit !== null),
    [dimRows]
  );

  const effectiveHistoryMetric: HistoryMetric =
    !hasProfitData && historyMetric !== "REVENUE" ? "REVENUE" : historyMetric;

  const historyMembers = useMemo(() => {
    const meta = new Map<
      string,
      {
        memberKey: string;
        segmentName: string;
        isReconciling: boolean;
        latestSortVal: number;
        byDate: Map<string, SegmentRow>;
      }
    >();

    const latestRd = reportDates[0];
    for (const r of dimRows) {
      let entry = meta.get(r.memberKey);
      if (!entry) {
        entry = {
          memberKey: r.memberKey,
          segmentName: r.segmentName,
          isReconciling: r.isReconciling,
          latestSortVal: -1e18,
          byDate: new Map(),
        };
        meta.set(r.memberKey, entry);
      }
      entry.byDate.set(r.reportDate, r);
      if (r.reportDate === latestRd) {
        entry.segmentName = r.segmentName;
        entry.latestSortVal = r.revenue ?? r.profit ?? -1e18;
      }
    }

    return Array.from(meta.values()).sort((a, b) => {
      if (a.isReconciling !== b.isReconciling) return a.isReconciling ? 1 : -1;
      return b.latestSortVal - a.latestSortVal;
    });
  }, [dimRows, reportDates]);

  if (bundle.segments.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-[#0B0E13] p-6 text-center font-mono text-xs text-slate-400">
        <div className="text-amber-400">
          NO 10-K SEGMENT DISCLOSURES INDEXED FOR {bundle.company.symbol}
        </div>
        <div className="max-w-md font-sans text-[11px] text-slate-500">
          ASC 280 operating segments, product revenue, and geographic breakouts are extracted from
          SEC 10-K XBRL filings across the S{"&"}P 100 universe. Single-segment filers without
          disaggregated axes omit this table.
        </div>
      </div>
    );
  }

  const nonRecCurrent = currentRows.filter((r) => !r.isReconciling);
  const recCurrent = currentRows.filter((r) => r.isReconciling);

  const posRevTotal = nonRecCurrent.reduce(
    (acc, r) => acc + (r.revenue !== null && r.revenue > 0 ? r.revenue : 0),
    0
  );
  const netRevTotal = currentRows.reduce((acc, r) => acc + (r.revenue ?? 0), 0);
  const hasCurrentRev = currentRows.some((r) => r.revenue !== null);
  const hasCurrentProfit = currentRows.some((r) => r.profit !== null);
  const netProfitTotal = currentRows.reduce((acc, r) => acc + (r.profit ?? 0), 0);

  const maxAbsProfit = nonRecCurrent.reduce(
    (mx, r) => (r.profit !== null ? Math.max(mx, Math.abs(r.profit)) : mx),
    0
  );

  const profitBasis =
    currentRows.find((r) => r.profitMetric)?.profitMetric ?? null;
  const isReconciled = currentRows[0]?.reconciled ?? false;
  const reconDiffPct = currentRows[0]?.reconDiffPct ?? null;
  const filingDate = currentRows[0]?.filingDate ?? null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          {DIMENSIONS.map((d) => {
            const count = byDim[d.id].length;
            const disabled = count === 0;
            return (
              <button
                key={d.id}
                type="button"
                disabled={disabled}
                onClick={() => setSelectedDim(d.id)}
                className={`rounded px-2 py-0.5 font-semibold transition-colors ${
                  effectiveDim === d.id
                    ? "bg-amber-500 text-slate-950"
                    : disabled
                      ? "cursor-not-allowed text-slate-600"
                      : "text-slate-400 hover:bg-[#171D26] hover:text-slate-100"
                }`}
              >
                {d.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {viewMode === "BREAKDOWN" && reportDates.length > 0 && (
            <select
              value={effectiveDate ?? ""}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="rounded border border-[#263040] bg-[#07090C] px-1.5 py-0.5 font-mono text-[10px] text-amber-200 focus:border-amber-500 focus:outline-none"
            >
              {reportDates.map((rd) => (
                <option key={rd} value={rd}>
                  FY {rd.slice(0, 4)} ({rd})
                </option>
              ))}
            </select>
          )}

          {viewMode === "HISTORY" && hasProfitData && (
            <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
              {(["REVENUE", "PROFIT", "MARGIN"] as HistoryMetric[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setHistoryMetric(m)}
                  className={`rounded px-1.5 py-0.5 ${
                    effectiveHistoryMetric === m
                      ? "bg-sky-500/20 text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["BREAKDOWN", "HISTORY"] as ViewMode[]).map((vm) => (
              <button
                key={vm}
                type="button"
                onClick={() => setViewMode(vm)}
                className={`rounded px-1.5 py-0.5 ${
                  viewMode === vm
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {vm}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Audit & Profit Basis Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1A2029] bg-[#0E1218] px-2.5 py-1 font-mono text-[10px] text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <span>
            10-K FILED <span className="text-slate-200">{filingDate ?? "—"}</span>
          </span>
          {profitBasis && (
            <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
              PROFIT: {profitBasis}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {!hasCurrentRev && hasCurrentProfit ? (
            <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-sky-300">
              PROFIT-ONLY DISCLOSURE
            </span>
          ) : isReconciled ? (
            <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300">
              RECONCILED ({reconDiffPct !== null ? `${(reconDiffPct * 100).toFixed(2)}%` : "0%"})
            </span>
          ) : (
            <span
              title="Sum of disclosed lines differs from consolidated revenue (e.g. gross before incentives or partial disclosure). Shares reflect disclosed lines only."
              className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-amber-300"
            >
              PARTIAL / UNRECONCILED
              {reconDiffPct !== null ? ` (${(reconDiffPct * 100).toFixed(1)}%)` : ""}
            </span>
          )}
        </div>
      </div>

      {/* Main Scrollable Area */}
      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        {viewMode === "BREAKDOWN" ? (
          <div className="space-y-3">
            {/* Visual Mix & Profit Bars */}
            <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
              {posRevTotal > 0 && (
                <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between font-mono text-[10px]">
                    <span className="font-semibold text-slate-300">REVENUE MIX</span>
                    <span className="text-slate-400">
                      TOTAL <strong className="text-slate-100">{fmtUsdCompact(netRevTotal)}</strong>
                    </span>
                  </div>

                  <div className="flex h-3.5 w-full overflow-hidden rounded bg-[#07090C]">
                    {nonRecCurrent.map((r, idx) => {
                      if (r.revenue === null || r.revenue <= 0) return null;
                      const pct = (r.revenue / posRevTotal) * 100;
                      const color = BAR_COLORS[idx % BAR_COLORS.length];
                      return (
                        <div
                          key={r.memberKey}
                          style={{ width: `${pct}%`, backgroundColor: color }}
                          title={`${r.segmentName}: ${fmtUsdCompact(r.revenue)} (${pct.toFixed(1)}%)`}
                          className="h-full border-r border-[#0B0E13] last:border-r-0"
                        />
                      );
                    })}
                  </div>

                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[10px]">
                    {nonRecCurrent.map((r, idx) => {
                      if (r.revenue === null || r.revenue <= 0) return null;
                      const pct = (r.revenue / posRevTotal) * 100;
                      const color = BAR_COLORS[idx % BAR_COLORS.length];
                      return (
                        <span key={r.memberKey} className="flex items-center gap-1 text-slate-300">
                          <span
                            className="inline-block h-2 w-2 rounded-[2px]"
                            style={{ backgroundColor: color }}
                          />
                          <span className="max-w-[140px] truncate">{r.segmentName}</span>
                          <span className="text-slate-400">{pct.toFixed(1)}%</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {hasCurrentProfit && maxAbsProfit > 0 && (
                <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5">
                  <div className="mb-1.5 flex items-center justify-between font-mono text-[10px]">
                    <span className="font-semibold text-slate-300">SEGMENT PROFIT / LOSS</span>
                    <span className="text-slate-400">
                      NET <strong className="text-slate-100">{fmtUsdCompact(netProfitTotal)}</strong>
                    </span>
                  </div>

                  <div className="space-y-1.5 font-mono text-[10px] tabular-nums">
                    {nonRecCurrent.map((r) => {
                      if (r.profit === null) return null;
                      const widthPct = Math.max(2, (Math.abs(r.profit) / maxAbsProfit) * 100);
                      const isPos = r.profit >= 0;
                      const margin =
                        r.revenue && r.revenue > 0 ? r.profit / r.revenue : null;
                      return (
                        <div key={r.memberKey} className="space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-slate-300">{r.segmentName}</span>
                            <span className="shrink-0">
                              <span className={isPos ? "text-emerald-400" : "text-rose-400"}>
                                {fmtUsdCompact(r.profit)}
                              </span>
                              {margin !== null && (
                                <span className="ml-1.5 text-slate-500">
                                  ({(margin * 100).toFixed(1)}%)
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="h-1.5 w-full overflow-hidden rounded bg-[#07090C]">
                            <div
                              style={{ width: `${widthPct}%` }}
                              className={`h-full rounded ${
                                isPos ? "bg-emerald-500/80" : "bg-rose-500/80"
                              }`}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Detailed Table */}
            <div className="overflow-x-auto rounded border border-[#232A34]">
              <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
                <thead>
                  <tr className="border-b border-[#232A34] bg-[#131820] text-[10px] text-slate-400">
                    <th className="px-2.5 py-1.5 text-left font-semibold">SEGMENT</th>
                    {hasCurrentRev && (
                      <>
                        <th className="px-2 py-1.5 text-right font-semibold">REVENUE</th>
                        <th className="px-2 py-1.5 text-right font-semibold">REV %</th>
                      </>
                    )}
                    {hasCurrentProfit && (
                      <>
                        <th className="px-2 py-1.5 text-right font-semibold">PROFIT</th>
                        {hasCurrentRev && (
                          <th className="px-2 py-1.5 text-right font-semibold">MARGIN</th>
                        )}
                      </>
                    )}
                    {prevDate && hasCurrentRev && (
                      <th className="px-2 py-1.5 text-right font-semibold">REV YoY</th>
                    )}
                    {prevDate && hasCurrentProfit && (
                      <th className="px-2 py-1.5 text-right font-semibold">PROF YoY</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#181E27]">
                  {nonRecCurrent.map((r, idx) => {
                    const prev = prevMap.get(r.memberKey);
                    const revShare =
                      posRevTotal > 0 && r.revenue !== null && r.revenue > 0
                        ? r.revenue / posRevTotal
                        : null;
                    const margin =
                      r.revenue !== null && r.revenue > 0 && r.profit !== null
                        ? r.profit / r.revenue
                        : null;
                    const revYoY = computeYoY(r.revenue, prev?.revenue ?? null);
                    const profYoY = computeYoY(r.profit, prev?.profit ?? null);
                    const color = BAR_COLORS[idx % BAR_COLORS.length];

                    return (
                      <tr key={r.memberKey} className="hover:bg-[#141A24]">
                        <td className="px-2.5 py-1.5 font-sans text-slate-200">
                          <div className="flex items-center gap-1.5">
                            <span
                              className="inline-block h-2 w-2 shrink-0 rounded-[2px]"
                              style={{ backgroundColor: color }}
                            />
                            <span>{r.segmentName}</span>
                          </div>
                        </td>
                        {hasCurrentRev && (
                          <>
                            <td className="px-2 py-1.5 text-right text-slate-100">
                              {fmtUsdCompact(r.revenue)}
                            </td>
                            <td className="px-2 py-1.5 text-right text-slate-400">
                              {fmtPct(revShare)}
                            </td>
                          </>
                        )}
                        {hasCurrentProfit && (
                          <>
                            <td
                              className={`px-2 py-1.5 text-right font-semibold ${
                                r.profit === null
                                  ? "text-slate-500"
                                  : r.profit < 0
                                    ? "text-rose-400"
                                    : "text-emerald-400"
                              }`}
                            >
                              {fmtUsdCompact(r.profit)}
                            </td>
                            {hasCurrentRev && (
                              <td
                                className={`px-2 py-1.5 text-right ${
                                  margin === null
                                    ? "text-slate-500"
                                    : margin < 0
                                      ? "text-rose-400"
                                      : "text-sky-300"
                                }`}
                              >
                                {fmtPct(margin)}
                              </td>
                            )}
                          </>
                        )}
                        {prevDate && hasCurrentRev && (
                          <td
                            className={`px-2 py-1.5 text-right ${
                              revYoY === null
                                ? "text-slate-500"
                                : revYoY < 0
                                  ? "text-rose-400"
                                  : "text-emerald-400"
                            }`}
                          >
                            {fmtSignedPct(revYoY)}
                          </td>
                        )}
                        {prevDate && hasCurrentProfit && (
                          <td
                            className={`px-2 py-1.5 text-right ${
                              profYoY === null
                                ? "text-slate-500"
                                : profYoY < 0
                                  ? "text-rose-400"
                                  : "text-emerald-400"
                            }`}
                          >
                            {fmtSignedPct(profYoY)}
                          </td>
                        )}
                      </tr>
                    );
                  })}

                  {recCurrent.map((r) => (
                    <tr key={r.memberKey} className="bg-[#0D1117] text-slate-400">
                      <td className="px-2.5 py-1.5 font-sans italic">
                        <span>{r.segmentName}</span>
                        <span className="ml-1.5 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] not-italic text-slate-400">
                          REC
                        </span>
                      </td>
                      {hasCurrentRev && (
                        <>
                          <td className="px-2 py-1.5 text-right">{fmtUsdCompact(r.revenue)}</td>
                          <td className="px-2 py-1.5 text-right text-slate-600">—</td>
                        </>
                      )}
                      {hasCurrentProfit && (
                        <>
                          <td
                            className={`px-2 py-1.5 text-right ${
                              r.profit !== null && r.profit < 0 ? "text-rose-400/80" : ""
                            }`}
                          >
                            {fmtUsdCompact(r.profit)}
                          </td>
                          {hasCurrentRev && (
                            <td className="px-2 py-1.5 text-right text-slate-600">—</td>
                          )}
                        </>
                      )}
                      {prevDate && hasCurrentRev && (
                        <td className="px-2 py-1.5 text-right text-slate-600">—</td>
                      )}
                      {prevDate && hasCurrentProfit && (
                        <td className="px-2 py-1.5 text-right text-slate-600">—</td>
                      )}
                    </tr>
                  ))}

                  <tr className="border-t border-[#2D3748] bg-[#131820] font-semibold text-slate-100">
                    <td className="px-2.5 py-1.5 font-mono text-[10px] text-amber-300">
                      TOTAL ({effectiveDate?.slice(0, 4)})
                    </td>
                    {hasCurrentRev && (
                      <>
                        <td className="px-2 py-1.5 text-right">{fmtUsdCompact(netRevTotal)}</td>
                        <td className="px-2 py-1.5 text-right text-slate-400">100.0%</td>
                      </>
                    )}
                    {hasCurrentProfit && (
                      <>
                        <td className="px-2 py-1.5 text-right text-amber-300">
                          {fmtUsdCompact(netProfitTotal)}
                        </td>
                        {hasCurrentRev && (
                          <td className="px-2 py-1.5 text-right text-sky-300">
                            {netRevTotal > 0 ? fmtPct(netProfitTotal / netRevTotal) : "—"}
                          </td>
                        )}
                      </>
                    )}
                    {prevDate && hasCurrentRev && <td className="px-2 py-1.5" />}
                    {prevDate && hasCurrentProfit && <td className="px-2 py-1.5" />}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto rounded border border-[#232A34]">
            <table className="w-full border-collapse font-mono text-[11px] tabular-nums">
              <thead>
                <tr className="border-b border-[#232A34] bg-[#131820] text-[10px] text-slate-400">
                  <th className="sticky left-0 bg-[#131820] px-2.5 py-1.5 text-left font-semibold">
                    SEGMENT ({effectiveHistoryMetric})
                  </th>
                  {reportDates.map((rd) => (
                    <th key={rd} className="whitespace-nowrap px-2.5 py-1.5 text-right font-semibold">
                      FY{rd.slice(0, 4)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#181E27]">
                {historyMembers.map((m) => (
                  <tr
                    key={m.memberKey}
                    className={m.isReconciling ? "bg-[#0D1117] text-slate-400" : "hover:bg-[#141A24]"}
                  >
                    <td className="sticky left-0 bg-inherit px-2.5 py-1.5 font-sans">
                      <span className={m.isReconciling ? "italic" : "text-slate-200"}>
                        {m.segmentName}
                      </span>
                      {m.isReconciling && (
                        <span className="ml-1.5 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-400">
                          REC
                        </span>
                      )}
                    </td>
                    {reportDates.map((rd) => {
                      const row = m.byDate.get(rd);
                      if (!row) {
                        return (
                          <td key={rd} className="px-2.5 py-1.5 text-right text-slate-600">
                            —
                          </td>
                        );
                      }
                      if (effectiveHistoryMetric === "MARGIN") {
                        const mg =
                          row.revenue && row.revenue > 0 && row.profit !== null
                            ? row.profit / row.revenue
                            : null;
                        return (
                          <td
                            key={rd}
                            className={`px-2.5 py-1.5 text-right ${
                              mg === null
                                ? "text-slate-600"
                                : mg < 0
                                  ? "text-rose-400"
                                  : "text-sky-300"
                            }`}
                          >
                            {fmtPct(mg)}
                          </td>
                        );
                      }
                      const val = effectiveHistoryMetric === "PROFIT" ? row.profit : row.revenue;
                      return (
                        <td
                          key={rd}
                          className={`px-2.5 py-1.5 text-right ${
                            val === null
                              ? "text-slate-600"
                              : effectiveHistoryMetric === "PROFIT"
                                ? val < 0
                                  ? "text-rose-400"
                                  : "text-emerald-400"
                                : "text-slate-100"
                          }`}
                        >
                          {fmtUsdCompact(val)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}