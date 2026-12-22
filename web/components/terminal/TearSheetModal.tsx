"use client";

import { useEffect, useMemo } from "react";
import { Printer, X } from "lucide-react";
import { fmtCap, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import { computeQuantScores } from "@/lib/quantRanker";
import type { BeneficialOwnershipRow, ScreenerRow, SymbolBundle } from "@/lib/types";

interface Props {
  symbol: string;
  row: ScreenerRow | null;
  allRows: ScreenerRow[];
  bundle: SymbolBundle | null;
  loading: boolean;
  error: string | null;
  latestCalcDate: string | null;
  onClose: () => void;
}

function fmtSignedPct(v: number | null | undefined, dec = 1): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const pct = v * 100;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(dec)}%`;
}

function fmtCompactUsd(v: number | null | undefined, signed = false): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  if (v === 0) return "$0";
  const sign = v < 0 ? "-" : signed ? "+" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(0)}K`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
}

export default function TearSheetModal({
  symbol,
  row,
  allRows,
  bundle,
  loading,
  error,
  latestCalcDate,
  onClose,
}: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const { uniScore, secScore, annualRows, topOwners, recentFilings } = useMemo(() => {
    const uni = computeQuantScores(allRows, "UNIVERSE", "BALANCED").get(symbol) ?? null;
    const sec = computeQuantScores(allRows, "SECTOR", "BALANCED").get(symbol) ?? null;

    const fy = (bundle?.fundamentals ?? [])
      .filter((f) => f.period === "FY")
      .slice(0, 5);

    // Deduplicate 13D/13G co-filers per accession, then take latest filing per entity
    const byAcc = new Map<string, BeneficialOwnershipRow[]>();
    for (const o of bundle?.ownership ?? []) {
      const list = byAcc.get(o.accessionNumber);
      if (list) list.push(o);
      else byAcc.set(o.accessionNumber, [o]);
    }
    const leads: Array<{ lead: BeneficialOwnershipRow; coCount: number; entityKey: string }> = [];
    for (const grp of byAcc.values()) {
      const sorted = [...grp].sort(
        (a, b) =>
          (b.percentOfClass ?? -1) - (a.percentOfClass ?? -1) ||
          (b.sharesOwned ?? -1) - (a.sharesOwned ?? -1) ||
          a.reportingPersonIndex - b.reportingPersonIndex
      );
      const lead = sorted[0];
      leads.push({
        lead,
        coCount: sorted.length - 1,
        entityKey: lead.reportingPersonCik || lead.reportingPersonName.trim().toUpperCase(),
      });
    }
    leads.sort((a, b) => b.lead.filingDate.localeCompare(a.lead.filingDate));
    const latestByEntity = new Map<string, { lead: BeneficialOwnershipRow; coCount: number }>();
    for (const item of leads) {
      if (!latestByEntity.has(item.entityKey)) {
        latestByEntity.set(item.entityKey, { lead: item.lead, coCount: item.coCount });
      }
    }
    const owners = Array.from(latestByEntity.values())
      .filter((x) => (x.lead.percentOfClass ?? 0) >= 5.0 || (x.lead.scheduleType === "13D" && (x.lead.percentOfClass ?? 0) > 0))
      .sort((a, b) => {
        const a13d = a.lead.scheduleType === "13D" ? 1 : 0;
        const b13d = b.lead.scheduleType === "13D" ? 1 : 0;
        if (b13d !== a13d) return b13d - a13d;
        return (b.lead.percentOfClass ?? -1) - (a.lead.percentOfClass ?? -1);
      })
      .slice(0, 5);

    const filings = (bundle?.filings ?? [])
      .filter((f) => f.form === "10-K" || f.form === "10-Q" || f.form === "8-K")
      .slice(0, 6);

    return {
      uniScore: uni,
      secScore: sec,
      annualRows: fy,
      topOwners: owners,
      recentFilings: filings,
    };
  }, [allRows, bundle, symbol]);

  const isFin = row?.isFinancial ?? bundle?.company.isFinancial ?? false;
  const companyName = bundle?.company.companyName ?? row?.companyName ?? symbol;
  const sector = bundle?.company.sector ?? row?.sector ?? "Unknown";
  const calcDate = row?.calcDate ?? latestCalcDate ?? new Date().toISOString().slice(0, 10);
  const pos52w = uniScore?.pos52w ?? null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-auto bg-black/80 p-3 backdrop-blur-[1px] print:static print:inset-auto print:block print:overflow-visible print:bg-white print:p-0"
      onClick={onClose}
    >
      <div
        id="tear-sheet-page"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[920px] rounded border border-slate-700 bg-white text-slate-900 shadow-2xl print:max-w-none print:rounded-none print:border-0 print:shadow-none"
      >
        {/* Screen-only Action Bar */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-900 px-4 py-2 font-mono text-xs text-slate-100 print:hidden">
          <div className="flex items-center gap-2">
            <span className="font-bold text-amber-400">RESEARCH TEAR SHEET</span>
            <span className="text-slate-400">|</span>
            <span>{symbol} — One-Page Printable Summary</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded bg-amber-500 px-3 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
            >
              <Printer className="h-3.5 w-3.5" />
              PRINT / SAVE PDF
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded border border-slate-600 p-1 text-slate-300 hover:border-slate-400 hover:text-white"
              title="Close (Esc)"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Printable Document Content */}
        <div className="p-5 print:p-0">
          {/* 1. Header Banner */}
          <div className="flex flex-wrap items-start justify-between gap-3 border-b-2 border-slate-900 pb-3">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="font-mono text-2xl font-extrabold tracking-tight text-slate-950">
                  {symbol}
                </h1>
                <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-slate-700">
                  {sector}
                </span>
                {isFin && (
                  <span className="rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                    FINANCIALS EXEMPT
                  </span>
                )}
                {row?.hasActive13d && (
                  <span className="rounded border border-rose-400 bg-rose-50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-700">
                    ACTIVE 13D
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-sm font-semibold text-slate-700">{companyName}</div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                SEC CIK {bundle?.company.cik ?? "—"} · As of {calcDate} · Basis:{" "}
                {row?.basis ?? "TTM"} (Report {row?.sourceReportDate ?? "—"})
              </div>
            </div>

            <div className="text-right font-mono">
              <div className="text-2xl font-extrabold tabular-nums text-slate-950">
                {fmtPrice(row?.price)}
              </div>
              <div className="text-xs font-semibold tabular-nums text-slate-700">
                MCap {fmtCap(row?.marketCap)}
              </div>
              <div className="mt-0.5 text-[10px] tabular-nums text-slate-500">
                52W: {fmtPrice(row?.low52w)} – {fmtPrice(row?.high52w)}
                {pos52w !== null ? ` (${(pos52w * 100).toFixed(0)}%)` : ""}
              </div>
            </div>
          </div>

          {/* 2. Quant Factor Scorecard + Performance Strip */}
          <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-8 font-mono text-[10px] tabular-nums">
            <div className="rounded border border-slate-300 bg-slate-50 px-2 py-1.5">
              <div className="text-[8.5px] font-semibold text-slate-500">QUANT GRADE</div>
              <div className="mt-0.5 text-sm font-extrabold text-slate-950">
                {uniScore?.grade ?? "—"}{" "}
                <span className="text-[10px] font-semibold text-slate-600">
                  {uniScore?.composite !== null && uniScore?.composite !== undefined
                    ? uniScore.composite.toFixed(1)
                    : ""}
                </span>
              </div>
              <div className="text-[8.5px] text-slate-500">
                {uniScore?.rank ? `#${uniScore.rank}/100` : "—"}
                {secScore?.composite !== null && secScore?.composite !== undefined
                  ? ` | Sec ${secScore.composite.toFixed(0)}`
                  : ""}
              </div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">VALUE</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900">
                {uniScore?.value !== null && uniScore?.value !== undefined ? uniScore.value.toFixed(0) : "—"}
              </div>
              <div className="text-[8.5px] text-slate-400">0–100 pct</div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">QUALITY</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900">
                {uniScore?.quality !== null && uniScore?.quality !== undefined ? uniScore.quality.toFixed(0) : "—"}
              </div>
              <div className="text-[8.5px] text-slate-400">0–100 pct</div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">MOMENTUM</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900">
                {uniScore?.momentum !== null && uniScore?.momentum !== undefined ? uniScore.momentum.toFixed(0) : "—"}
              </div>
              <div className="text-[8.5px] text-slate-400">0–100 pct</div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">SMART MONEY</div>
              <div className="mt-0.5 text-sm font-bold text-slate-900">
                {uniScore?.ownership !== null && uniScore?.ownership !== undefined ? uniScore.ownership.toFixed(0) : "—"}
              </div>
              <div className="text-[8.5px] text-slate-400">Form 4 + 13D</div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">1Y RET</div>
              <div className={`mt-0.5 text-sm font-bold ${(row?.ret1y ?? 0) >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                {fmtSignedPct(row?.ret1y)}
              </div>
              <div className="text-[8.5px] text-slate-400">Adj Close</div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">12M-1M</div>
              <div className={`mt-0.5 text-sm font-bold ${(row?.ret12m1m ?? 0) >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                {fmtSignedPct(row?.ret12m1m)}
              </div>
              <div className="text-[8.5px] text-slate-400">Momentum</div>
            </div>
            <div className="rounded border border-slate-200 px-2 py-1.5">
              <div className="text-[8.5px] text-slate-500">3M RET</div>
              <div className={`mt-0.5 text-sm font-bold ${(row?.ret3m ?? 0) >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                {fmtSignedPct(row?.ret3m)}
              </div>
              <div className="text-[8.5px] text-slate-400">Short-Term</div>
            </div>
          </div>

          {/* 3. Valuation & Quality Two-Column Snapshot */}
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Valuation & Capital Structure */}
            <div className="rounded border border-slate-300 p-2.5">
              <div className="mb-1.5 border-b border-slate-200 pb-1 font-mono text-[10px] font-bold uppercase text-slate-800">
                Valuation &amp; Capital Structure
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[10.5px] tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-500">P/E (TTM)</span>
                  <span className="font-semibold">{fmtNum(row?.peRatio, "x", 1)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">P/B</span>
                  <span className="font-semibold">{fmtNum(row?.pbRatio, "x", 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">EV/EBITDA</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtNum(row?.evEbitda, "x", 1)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">EV/Revenue</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtNum(row?.evRevenue, "x", 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">FCF Yield</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtPct(row?.fcfYield)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">P/FCF</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtNum(row?.pFcf, "x", 1)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Debt / Equity</span>
                  <span className="font-semibold">{fmtNum(row?.debtToEquity, "x", 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">{isFin ? "Equity Ratio" : "Current Ratio"}</span>
                  <span className="font-semibold">
                    {isFin ? fmtPct(row?.equityRatio) : fmtNum(row?.currentRatio, "x", 2)}
                  </span>
                </div>
              </div>
            </div>

            {/* Profitability, Quality & Forensic Scores */}
            <div className="rounded border border-slate-300 p-2.5">
              <div className="mb-1.5 border-b border-slate-200 pb-1 font-mono text-[10px] font-bold uppercase text-slate-800">
                Profitability, Returns &amp; Accounting Health
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[10.5px] tabular-nums">
                <div className="flex justify-between">
                  <span className="text-slate-500">ROE (Avg Eq)</span>
                  <span className="font-semibold">{fmtPct(row?.roeAvg ?? row?.roe)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">ROA</span>
                  <span className="font-semibold">{fmtPct(row?.roa)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">ROIC</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtPct(row?.roic)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Net Margin</span>
                  <span className="font-semibold">{fmtPct(row?.netProfitMargin)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Operating Margin</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtPct(row?.operatingMargin)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Piotroski F-Score</span>
                  <span className="font-semibold">
                    {isFin ? "FIN" : row?.piotroskiFScore !== null && row?.piotroskiFScore !== undefined ? `${Math.round(row.piotroskiFScore)}/9` : "—"}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Altman Z-Score</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtNum(row?.altmanZScore, "", 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Beneish M-Score</span>
                  <span className="font-semibold">{isFin ? "FIN" : fmtNum(row?.beneishMScore, "", 2)}</span>
                </div>
              </div>
            </div>
          </div>

          {/* 4. 5-Year Annual Financials Table */}
          <div className="mt-3 rounded border border-slate-300 p-2.5">
            <div className="mb-1.5 flex items-center justify-between border-b border-slate-200 pb-1 font-mono text-[10px]">
              <span className="font-bold uppercase text-slate-800">
                5-Year Annual Financial Summary (SEC 10-K / FY)
              </span>
              {loading && <span className="text-amber-700">Loading detailed SEC bundle...</span>}
              {error && <span className="text-rose-700">{error}</span>}
            </div>
            {annualRows.length === 0 ? (
              <div className="py-3 text-center font-mono text-[10px] text-slate-500">
                {loading ? "Fetching annual statements from Neon..." : "No annual FY rows available."}
              </div>
            ) : (
              <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
                <thead>
                  <tr className="border-b border-slate-300 bg-slate-100 text-[9px] text-slate-600">
                    <th className="px-1.5 py-1 text-left">FISCAL YEAR</th>
                    <th className="px-1.5 py-1 text-left">FILED</th>
                    <th className="px-1.5 py-1 text-right">REVENUE</th>
                    <th className="px-1.5 py-1 text-right">{isFin ? "PRETAX INC" : "EBIT"}</th>
                    <th className="px-1.5 py-1 text-right">NET INCOME</th>
                    <th className="px-1.5 py-1 text-right">EPS</th>
                    <th className="px-1.5 py-1 text-right">EQUITY</th>
                    <th className="px-1.5 py-1 text-right">DEBT</th>
                    <th className="px-1.5 py-1 text-right">{isFin ? "OCF" : "FCF"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {annualRows.map((f) => {
                    const fcf =
                      !isFin && f.operatingCashFlow !== null && f.capitalExpenditure !== null
                        ? f.operatingCashFlow - Math.abs(f.capitalExpenditure)
                        : null;
                    return (
                      <tr key={f.reportDate}>
                        <td className="px-1.5 py-1 font-semibold text-slate-900">
                          FY {f.reportDate.slice(0, 4)} ({f.reportDate})
                        </td>
                        <td className="px-1.5 py-1 text-slate-500">{f.filingDate ?? "—"}</td>
                        <td className="px-1.5 py-1 text-right">{fmtCap(f.revenue)}</td>
                        <td className="px-1.5 py-1 text-right">
                          {fmtCap(isFin ? f.pretaxIncome : f.operatingIncome)}
                        </td>
                        <td className="px-1.5 py-1 text-right font-semibold">{fmtCap(f.netIncome)}</td>
                        <td className="px-1.5 py-1 text-right">{fmtPrice(f.eps)}</td>
                        <td className="px-1.5 py-1 text-right">{fmtCap(f.shareholdersEquity)}</td>
                        <td className="px-1.5 py-1 text-right">{fmtCap(f.totalDebt)}</td>
                        <td className="px-1.5 py-1 text-right font-semibold">
                          {fmtCap(isFin ? f.operatingCashFlow : fcf)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {/* 5. Bottom Two-Column: Smart Money (Form 4 + 13D/13G) & Recent SEC Filings */}
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {/* Ownership & Insiders */}
            <div className="rounded border border-slate-300 p-2.5">
              <div className="mb-1.5 border-b border-slate-200 pb-1 font-mono text-[10px] font-bold uppercase text-slate-800">
                Insider Flow (90D) &amp; 5%+ Beneficial Owners (13D/13G)
              </div>
              <div className="mb-2 grid grid-cols-3 gap-1.5 rounded bg-slate-50 p-1.5 font-mono text-[9.5px] tabular-nums">
                <div>
                  <div className="text-[8.5px] text-slate-500">BUY P (90D)</div>
                  <div className="font-bold text-emerald-700">
                    {fmtCompactUsd(row?.insiderBuy90d)} ({row?.insiderBuyers90d ?? 0})
                  </div>
                </div>
                <div>
                  <div className="text-[8.5px] text-slate-500">DISC SELL</div>
                  <div className="font-bold text-rose-700">
                    {fmtCompactUsd(row?.insiderDiscSell90d)}
                  </div>
                </div>
                <div>
                  <div className="text-[8.5px] text-slate-500">EX-10b5 NET</div>
                  <div className="font-bold text-slate-900">
                    {fmtCompactUsd(row?.insiderNetEx10b590d, true)}
                  </div>
                </div>
              </div>

              {topOwners.length === 0 ? (
                <div className="font-mono text-[9.5px] text-slate-500">
                  No active ≥5% Schedule 13D/13G XML filings recorded since Dec 2024.
                </div>
              ) : (
                <div className="space-y-1 font-mono text-[9.5px] tabular-nums">
                  {topOwners.map(({ lead, coCount }) => (
                    <div key={lead.accessionNumber} className="flex items-center justify-between gap-2">
                      <span className="truncate text-slate-800" title={lead.reportingPersonName}>
                        <span
                          className={`mr-1 rounded px-1 py-0 text-[8.5px] font-bold ${
                            lead.scheduleType === "13D"
                              ? "bg-rose-100 text-rose-800"
                              : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {lead.scheduleType}
                        </span>
                        {lead.reportingPersonName}
                        {coCount > 0 ? ` (+${coCount})` : ""}
                      </span>
                      <span className="shrink-0 font-bold text-slate-950">
                        {lead.percentOfClass !== null ? `${lead.percentOfClass.toFixed(2)}%` : "—"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Recent SEC Filings */}
            <div className="rounded border border-slate-300 p-2.5">
              <div className="mb-1.5 border-b border-slate-200 pb-1 font-mono text-[10px] font-bold uppercase text-slate-800">
                Recent Material SEC Filings (10-K / 10-Q / 8-K)
              </div>
              {recentFilings.length === 0 ? (
                <div className="font-mono text-[9.5px] text-slate-500">
                  {loading ? "Loading SEC filings..." : "No recent filings recorded."}
                </div>
              ) : (
                <div className="space-y-1 font-mono text-[9.5px] tabular-nums">
                  {recentFilings.map((f) => (
                    <div key={f.accessionNumber} className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="shrink-0 text-slate-500">{f.filingDate}</span>
                        <span className="shrink-0 rounded bg-slate-200 px-1 py-0 text-[8.5px] font-bold text-slate-800">
                          {f.form}
                        </span>
                        <span className="truncate text-slate-700">
                          {f.items.length > 0
                            ? `Items ${f.items.join(", ")}`
                            : f.reportDate
                              ? `Period ${f.reportDate}`
                              : f.primaryDocDescription ?? "Filing"}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 6. Document Footer */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-300 pt-2 font-mono text-[8.5px] text-slate-500">
            <span>
              S&amp;P 100 Fundamentals Terminal · Strictly Point-in-Time (SEC filing_date aligned, zero look-ahead)
            </span>
            <span>
              Source: SEC EDGAR XBRL/XML, FRED &amp; Yahoo Finance via Neon PostgreSQL · As of {calcDate}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
