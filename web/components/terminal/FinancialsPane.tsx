"use client";

import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { downloadCsv, type CsvCell } from "@/lib/csvExport";
import { fmtCap, fmtPct, fmtPrice } from "@/lib/format";
import type { FundamentalStatementRow, SymbolBundle } from "@/lib/types";

type StatementTab = "IS" | "BS" | "CF";
type PeriodMode = "QUARTERLY" | "ANNUAL";
type DisplayMode = "VALUES" | "YOY";

interface Props {
  bundle: SymbolBundle;
}

interface LineSpec {
  label: string;
  key: keyof FundamentalStatementRow | "derivedFcf";
  patchKey?: string;
  kind: "currency" | "eps" | "shares";
  bold?: boolean;
  finExempt?: boolean;
  absForYoy?: boolean;
}

const STATEMENT_LINES: Record<StatementTab, LineSpec[]> = {
  IS: [
    { label: "Total Revenue", key: "revenue", kind: "currency", bold: true },
    { label: "Cost of Revenue", key: "costOfRevenue", kind: "currency", finExempt: true },
    { label: "Gross Profit", key: "grossProfit", kind: "currency", bold: true, finExempt: true },
    { label: "SG&A Expense", key: "sgaExpense", kind: "currency", finExempt: true },
    { label: "R&D Expense", key: "rdExpense", kind: "currency", finExempt: true },
    { label: "Operating Income (EBIT)", key: "operatingIncome", kind: "currency", bold: true, finExempt: true },
    { label: "Interest Expense", key: "interestExpense", kind: "currency", finExempt: true },
    { label: "Pretax Income (EBT)", key: "pretaxIncome", kind: "currency" },
    { label: "Income Tax Expense", key: "incomeTaxExpense", kind: "currency" },
    { label: "Net Income", key: "netIncome", kind: "currency", bold: true },
    { label: "EBITDA", key: "ebitda", kind: "currency", finExempt: true },
    { label: "Depreciation & Amort.", key: "depreciationAmortization", kind: "currency", finExempt: true },
    { label: "Diluted EPS", key: "eps", patchKey: "eps", kind: "eps", bold: true },
    { label: "Weighted Avg. Shares", key: "weightedAvgShares", patchKey: "weighted_avg_shares", kind: "shares" },
  ],
  BS: [
    { label: "Total Assets", key: "totalAssets", kind: "currency", bold: true },
    { label: "Current Assets", key: "currentAssets", kind: "currency", finExempt: true },
    { label: "Cash & Equivalents", key: "cashAndEquivalents", kind: "currency" },
    { label: "Short-Term Investments", key: "shortTermInvestments", kind: "currency", finExempt: true },
    { label: "Accounts Receivable", key: "accountsReceivable", kind: "currency", finExempt: true },
    { label: "Inventory", key: "inventory", kind: "currency", finExempt: true },
    { label: "Net PP&E", key: "netPpe", kind: "currency" },
    { label: "Total Liabilities", key: "totalLiabilities", kind: "currency", bold: true },
    { label: "Current Liabilities", key: "currentLiabilities", kind: "currency", finExempt: true },
    { label: "Total Debt", key: "totalDebt", patchKey: "total_debt", kind: "currency" },
    { label: "Shareholders Equity", key: "shareholdersEquity", kind: "currency", bold: true },
  ],
  CF: [
    { label: "Operating Cash Flow", key: "operatingCashFlow", kind: "currency", bold: true },
    { label: "Capital Expenditure", key: "capitalExpenditure", kind: "currency", absForYoy: true },
    { label: "Free Cash Flow (OCF - CapEx)", key: "derivedFcf", kind: "currency", bold: true, finExempt: true },
    { label: "Common Dividends Paid", key: "commonDividends", kind: "currency" },
    { label: "Preferred Dividends", key: "preferredDividends", kind: "currency" },
  ],
};

function fmtShares(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  return v.toLocaleString("en-US", { maximumFractionDigits: 0 });
}

function getLineValue(
  row: FundamentalStatementRow,
  spec: LineSpec,
  isFinancial: boolean
): number | null {
  if (spec.key === "derivedFcf") {
    if (isFinancial) return null;
    if (row.operatingCashFlow === null || row.capitalExpenditure === null) return null;
    return row.operatingCashFlow - Math.abs(row.capitalExpenditure);
  }
  const raw = row[spec.key];
  return typeof raw === "number" ? raw : null;
}

function formatLineValue(v: number | null, kind: LineSpec["kind"]): string {
  if (kind === "currency") return fmtCap(v);
  if (kind === "eps") return fmtPrice(v);
  return fmtShares(v);
}

function findPriorYearMatch(
  curr: FundamentalStatementRow,
  allInMode: FundamentalStatementRow[]
): FundamentalStatementRow | null {
  const currMs = Date.parse(curr.reportDate);
  if (!Number.isFinite(currMs)) return null;

  let best: FundamentalStatementRow | null = null;
  let bestDist = Infinity;

  for (const cand of allInMode) {
    if (cand.reportDate >= curr.reportDate) continue;
    const candMs = Date.parse(cand.reportDate);
    if (!Number.isFinite(candMs)) continue;
    const gapDays = (currMs - candMs) / 86400000;
    if (gapDays >= 320 && gapDays <= 410) {
      const dist = Math.abs(gapDays - 365);
      if (dist < bestDist) {
        bestDist = dist;
        best = cand;
      }
    }
  }
  return best;
}

export default function FinancialsPane({ bundle }: Props) {
  const [stmt, setStmt] = useState<StatementTab>("IS");
  const [periodMode, setPeriodMode] = useState<PeriodMode>("QUARTERLY");
  const [displayMode, setDisplayMode] = useState<DisplayMode>("VALUES");
  const [showAllCols, setShowAllCols] = useState(false);

  const isFin = bundle.company.isFinancial;

  const modeRows = useMemo(() => {
    return bundle.fundamentals.filter((r) =>
      periodMode === "ANNUAL" ? r.period === "FY" : r.period !== "FY"
    );
  }, [bundle.fundamentals, periodMode]);

  const visibleCols = useMemo(() => {
    return showAllCols ? modeRows : modeRows.slice(0, 12);
  }, [modeRows, showAllCols]);

  const priorMap = useMemo(() => {
    const map = new Map<string, FundamentalStatementRow | null>();
    for (const r of visibleCols) {
      map.set(`${r.reportDate}-${r.period}`, findPriorYearMatch(r, modeRows));
    }
    return map;
  }, [visibleCols, modeRows]);

  const lines = useMemo(() => {
    return STATEMENT_LINES[stmt].filter((l) => !(isFin && l.finExempt));
  }, [stmt, isFin]);

  const stmtTabs: { id: StatementTab; label: string }[] = [
    { id: "IS", label: "INCOME" },
    { id: "BS", label: "BALANCE SHEET" },
    { id: "CF", label: "CASH FLOW" },
  ];

  function handleExportCsv() {
    if (visibleCols.length === 0) return;
    const headers = [
      `Line Item (${displayMode === "VALUES" ? "USD / Shares / EPS" : "YoY Change"})`,
      ...visibleCols.map((c) => `${c.period} ${c.reportDate}`),
    ];
    const rowsOut: CsvCell[][] = [
      ["SEC Filing Date", ...visibleCols.map((c) => c.filingDate ?? "")],
    ];
    for (const spec of lines) {
      const rowCells: CsvCell[] = [spec.label];
      for (const col of visibleCols) {
        const colId = `${col.reportDate}-${col.period}`;
        const val = getLineValue(col, spec, isFin);
        if (displayMode === "VALUES") {
          rowCells.push(val);
        } else {
          const prev = priorMap.get(colId) ?? null;
          const prevVal = prev ? getLineValue(prev, spec, isFin) : null;
          let yoy: number | null = null;
          if (val !== null && prevVal !== null) {
            if (spec.absForYoy) {
              const pAbs = Math.abs(prevVal);
              if (pAbs > 0) yoy = (Math.abs(val) - pAbs) / pAbs;
            } else if (prevVal > 0) {
              yoy = (val - prevVal) / prevVal;
            }
          }
          rowCells.push(yoy !== null ? Number(yoy.toFixed(6)) : null);
        }
      }
      rowsOut.push(rowCells);
    }
    downloadCsv(
      `${bundle.company.symbol}_${stmt}_${periodMode.toLowerCase()}_${displayMode.toLowerCase()}.csv`,
      headers,
      rowsOut
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          {stmtTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setStmt(t.id)}
              className={`rounded px-2 py-0.5 font-semibold ${
                stmt === t.id
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-400 hover:bg-[#171D26] hover:text-slate-100"
              }`}
            >
              {t.label}
            </button>
          ))}

          <div className="ml-1 flex items-center gap-1 border-l border-[#232A34] pl-2">
            <button
              type="button"
              onClick={() => setPeriodMode("QUARTERLY")}
              className={`rounded px-1.5 py-0.5 ${
                periodMode === "QUARTERLY"
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              QUARTERLY
            </button>
            <button
              type="button"
              onClick={() => setPeriodMode("ANNUAL")}
              className={`rounded px-1.5 py-0.5 ${
                periodMode === "ANNUAL"
                  ? "bg-sky-500/20 text-sky-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              ANNUAL (FY)
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            <button
              type="button"
              onClick={() => setDisplayMode("VALUES")}
              className={`rounded px-1.5 py-0.5 ${
                displayMode === "VALUES"
                  ? "bg-slate-700 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              VALUES
            </button>
            <button
              type="button"
              onClick={() => setDisplayMode("YOY")}
              className={`rounded px-1.5 py-0.5 ${
                displayMode === "YOY"
                  ? "bg-slate-700 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              YOY %
            </button>
          </div>

          {modeRows.length > 12 && (
            <button
              type="button"
              onClick={() => setShowAllCols((v) => !v)}
              className="rounded border border-[#263040] px-1.5 py-0.5 text-slate-400 hover:border-amber-500/60 hover:text-amber-300"
            >
              {showAllCols ? "12P" : `ALL (${modeRows.length})`}
            </button>
          )}

          <button
            type="button"
            disabled={visibleCols.length === 0}
            onClick={handleExportCsv}
            title={`Export ${bundle.company.symbol} ${stmt} (${periodMode}, ${displayMode}) to CSV`}
            className="inline-flex items-center gap-1 rounded border border-[#263040] bg-[#07090C] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/60 hover:text-amber-300 disabled:opacity-40"
          >
            <Download className="h-3 w-3" />
            CSV
          </button>
        </div>
      </div>

      {/* Statements Table */}
      {visibleCols.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-4 font-mono text-xs text-slate-400">
          No {periodMode.toLowerCase()} filings available for {bundle.company.symbol}.
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="min-w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead className="sticky top-0 z-10 border-b border-[#232A34] bg-[#0D1117] text-[10px] text-slate-400">
              <tr>
                <th className="sticky left-0 z-20 min-w-[180px] border-r border-[#232A34] bg-[#0D1117] px-2.5 py-1.5 uppercase">
                  LINE ITEM ({displayMode === "VALUES" ? "USD" : "YOY %"})
                </th>
                {visibleCols.map((col) => (
                  <th
                    key={`${col.reportDate}-${col.period}`}
                    className="whitespace-nowrap px-2.5 py-1.5 text-right"
                    title={`Report Date: ${col.reportDate} | SEC Filing Date: ${col.filingDate ?? "N/A"}`}
                  >
                    <div className="text-slate-200">
                      {col.period} {col.reportDate.slice(0, 4)}
                    </div>
                    <div className="text-[9px] font-normal text-slate-500">
                      {col.reportDate}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181E27]">
              {lines.map((spec) => (
                <tr
                  key={spec.label}
                  className={`hover:bg-[#161D27] ${spec.bold ? "bg-[#11161E]" : ""}`}
                >
                  <td
                    className={`sticky left-0 z-10 border-r border-[#232A34] px-2.5 py-1 font-sans text-[11px] ${
                      spec.bold
                        ? "bg-[#11161E] font-semibold text-slate-100"
                        : "bg-[#0F1318] text-slate-300"
                    }`}
                  >
                    {spec.label}
                  </td>

                  {visibleCols.map((col) => {
                    const colId = `${col.reportDate}-${col.period}`;
                    const val = getLineValue(col, spec, isFin);
                    const isPatched =
                      Boolean(spec.patchKey) &&
                      col.patchedFields.includes(spec.patchKey ?? "");

                    if (displayMode === "YOY") {
                      const prev = priorMap.get(colId) ?? null;
                      const prevVal = prev ? getLineValue(prev, spec, isFin) : null;
                      let yoy: number | null = null;
                      if (val !== null && prevVal !== null) {
                        if (spec.absForYoy) {
                          const pAbs = Math.abs(prevVal);
                          if (pAbs > 0) yoy = (Math.abs(val) - pAbs) / pAbs;
                        } else if (prevVal > 0) {
                          yoy = (val - prevVal) / prevVal;
                        }
                      }
                      const color =
                        yoy === null
                          ? "text-slate-600"
                          : yoy < 0
                            ? "text-rose-400"
                            : "text-emerald-400";
                      return (
                        <td
                          key={`${spec.label}-${colId}`}
                          className={`whitespace-nowrap px-2.5 py-1 text-right ${color}`}
                        >
                          {yoy === null ? "—" : `${yoy > 0 ? "+" : ""}${fmtPct(yoy)}`}
                        </td>
                      );
                    }

                    const neg = val !== null && val < 0;
                    return (
                      <td
                        key={`${spec.label}-${colId}`}
                        className={`whitespace-nowrap px-2.5 py-1 text-right ${
                          neg
                            ? "text-rose-400"
                            : spec.bold
                              ? "font-semibold text-slate-100"
                              : "text-slate-200"
                        }`}
                      >
                        {isPatched && (
                          <span
                            title={`Verified supplemental patch on ${spec.patchKey}`}
                            className="mr-1.5 inline-block rounded bg-amber-500/20 px-1 text-[9px] text-amber-300"
                          >
                            P
                          </span>
                        )}
                        {formatLineValue(val, spec.kind)}
                      </td>
                    );
                  })}
                </tr>
              ))}

              {/* Filing Date Audit Row */}
              <tr className="border-t border-[#232A34] bg-[#0B0E13] text-[10px] text-slate-500">
                <td className="sticky left-0 z-10 border-r border-[#232A34] bg-[#0B0E13] px-2.5 py-1 font-mono">
                  SEC FILING DATE
                </td>
                {visibleCols.map((col) => (
                  <td
                    key={`fd-${col.reportDate}-${col.period}`}
                    className="whitespace-nowrap px-2.5 py-1 text-right"
                  >
                    {col.filingDate ?? "—"}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}