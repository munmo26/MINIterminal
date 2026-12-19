"use client";

import { useMemo, useState } from "react";
import { fmtCap, fmtDays, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import type { MetricHistoryRow, SymbolBundle } from "@/lib/types";

type MetView = "SNAPSHOT" | "HISTORY";
type HistGroup = "ALL" | "MARGINS" | "RETURNS" | "LIQ_LEV" | "EFFICIENCY" | "QUALITY";

interface Props {
  bundle: SymbolBundle;
}

interface MetricItem {
  label: string;
  value: string;
  tone?: "pos" | "neg" | "muted" | "default";
  finExempt?: boolean;
}

interface HistoryRowSpec {
  label: string;
  key: keyof MetricHistoryRow;
  group: Exclude<HistGroup, "ALL">;
  kind: "pct" | "x" | "x1" | "days" | "price" | "cap" | "int9" | "score";
  finExempt?: boolean;
}

const HISTORY_SPECS: HistoryRowSpec[] = [
  // Margins
  { label: "Gross Margin", key: "grossMargin", group: "MARGINS", kind: "pct", finExempt: true },
  { label: "Operating Margin (EBIT)", key: "operatingMargin", group: "MARGINS", kind: "pct", finExempt: true },
  { label: "Pretax Margin", key: "pretaxMargin", group: "MARGINS", kind: "pct" },
  { label: "Net Profit Margin", key: "netProfitMargin", group: "MARGINS", kind: "pct" },
  { label: "FCF Margin", key: "fcfMargin", group: "MARGINS", kind: "pct", finExempt: true },
  { label: "SG&A / Revenue", key: "sgaMargin", group: "MARGINS", kind: "pct", finExempt: true },
  { label: "R&D / Revenue", key: "rdMargin", group: "MARGINS", kind: "pct", finExempt: true },
  // Returns & DuPont
  { label: "ROA", key: "roa", group: "RETURNS", kind: "pct" },
  { label: "Operating ROA", key: "operatingRoa", group: "RETURNS", kind: "pct", finExempt: true },
  { label: "ROE (Avg Equity)", key: "roeAvg", group: "RETURNS", kind: "pct" },
  { label: "ROCE (Common)", key: "roceCommon", group: "RETURNS", kind: "pct" },
  { label: "ROIC (Pre-Tax)", key: "roicPretax", group: "RETURNS", kind: "pct", finExempt: true },
  { label: "ROIC (After-Tax)", key: "roic", group: "RETURNS", kind: "pct", finExempt: true },
  { label: "ROCE (Capital Emp.)", key: "roce", group: "RETURNS", kind: "pct", finExempt: true },
  { label: "Tax Burden", key: "taxBurden", group: "RETURNS", kind: "x" },
  { label: "Interest Burden", key: "interestBurden", group: "RETURNS", kind: "x", finExempt: true },
  // Liquidity & Leverage
  { label: "Current Ratio", key: "currentRatio", group: "LIQ_LEV", kind: "x", finExempt: true },
  { label: "Quick Ratio", key: "quickRatio", group: "LIQ_LEV", kind: "x", finExempt: true },
  { label: "Cash Ratio", key: "cashRatio", group: "LIQ_LEV", kind: "x", finExempt: true },
  { label: "OCF / Curr. Liab.", key: "ocfRatio", group: "LIQ_LEV", kind: "x", finExempt: true },
  { label: "Interest Coverage", key: "interestCoverage", group: "LIQ_LEV", kind: "x1", finExempt: true },
  { label: "Debt / Assets", key: "debtToAssets", group: "LIQ_LEV", kind: "pct", finExempt: true },
  { label: "Debt / Capital", key: "debtToCapital", group: "LIQ_LEV", kind: "pct", finExempt: true },
  { label: "Equity Ratio", key: "equityRatio", group: "LIQ_LEV", kind: "pct" },
  { label: "Financial Leverage", key: "financialLeverage", group: "LIQ_LEV", kind: "x" },
  { label: "Dividend Payout", key: "dividendPayoutRatio", group: "LIQ_LEV", kind: "pct" },
  { label: "Sustainable Growth", key: "sustainableGrowthRate", group: "LIQ_LEV", kind: "pct" },
  // Efficiency & Cash Flow
  { label: "Asset Turnover", key: "assetTurnover", group: "EFFICIENCY", kind: "x" },
  { label: "Fixed Asset Turn.", key: "fixedAssetTurnover", group: "EFFICIENCY", kind: "x", finExempt: true },
  { label: "Working Cap. Turn.", key: "workingCapitalTurnover", group: "EFFICIENCY", kind: "x", finExempt: true },
  { label: "Cash Turnover", key: "cashTurnover", group: "EFFICIENCY", kind: "x", finExempt: true },
  { label: "Receivables Turn.", key: "receivablesTurnover", group: "EFFICIENCY", kind: "x", finExempt: true },
  { label: "DSO", key: "dso", group: "EFFICIENCY", kind: "days", finExempt: true },
  { label: "Inventory Turn.", key: "inventoryTurnover", group: "EFFICIENCY", kind: "x", finExempt: true },
  { label: "DOH", key: "doh", group: "EFFICIENCY", kind: "days", finExempt: true },
  { label: "BVPS", key: "bvps", group: "EFFICIENCY", kind: "price" },
  { label: "FCF (TTM)", key: "fcfTtm", group: "EFFICIENCY", kind: "cap", finExempt: true },
  { label: "FCFF (TTM)", key: "fcffTtm", group: "EFFICIENCY", kind: "cap", finExempt: true },
  { label: "CapEx / OCF", key: "capexToOcf", group: "EFFICIENCY", kind: "pct", finExempt: true },
  // Quality & Distress Scores
  { label: "Piotroski F-Score", key: "piotroskiFScore", group: "QUALITY", kind: "int9", finExempt: true },
  { label: "Altman Z-Score", key: "altmanZScore", group: "QUALITY", kind: "score", finExempt: true },
  { label: "Beneish M-Score", key: "beneishMScore", group: "QUALITY", kind: "score", finExempt: true },
];

function formatByKind(v: number | null, kind: HistoryRowSpec["kind"]): string {
  if (kind === "int9") return v === null ? "?" : `${Math.round(v)}/9`;
  if (kind === "score") return fmtNum(v, "", 2);
  switch (kind) {
    case "pct":
      return fmtPct(v);
    case "x":
      return fmtNum(v, "x", 2);
    case "x1":
      return fmtNum(v, "x", 1);
    case "days":
      return fmtDays(v);
    case "price":
      return fmtPrice(v);
    case "cap":
      return fmtCap(v);
  }
}

function toneForSigned(v: number | null): MetricItem["tone"] {
  if (v === null) return "muted";
  if (v < 0) return "neg";
  if (v > 0) return "pos";
  return "default";
}

function shortDate(iso: string): string {
  return iso.slice(2, 7);
}

export default function MetricsPane({ bundle }: Props) {
  const [view, setView] = useState<MetView>("SNAPSHOT");
  const [histGroup, setHistGroup] = useState<HistGroup>("ALL");
  const [fyOnly, setFyOnly] = useState(false);

  const isFin = bundle.company.isFinancial;
  const latestMet = bundle.metrics[0] ?? null;
  const latestDaily = bundle.dailySeries[bundle.dailySeries.length - 1] ?? null;

  const historyCols = useMemo(() => {
    const src = fyOnly
      ? bundle.metrics.filter((m) => m.period === "FY" || m.period === "Q4")
      : bundle.metrics;
    return src.slice(0, 12);
  }, [bundle.metrics, fyOnly]);

  const visibleSpecs = useMemo(() => {
    return HISTORY_SPECS.filter((s) => {
      if (isFin && s.finExempt) return false;
      if (histGroup !== "ALL" && s.group !== histGroup) return false;
      return true;
    });
  }, [isFin, histGroup]);

  if (!latestMet) {
    return (
      <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-slate-400">
        No PIT accounting metric snapshots available for {bundle.company.symbol}.
      </div>
    );
  }

  const has5Factor =
    !isFin &&
    latestMet.taxBurden !== null &&
    latestMet.interestBurden !== null &&
    latestMet.operatingMargin !== null &&
    latestMet.assetTurnover !== null &&
    latestMet.financialLeverage !== null &&
    latestMet.roeAvg !== null;

  const has3Factor =
    latestMet.netProfitMargin !== null &&
    latestMet.assetTurnover !== null &&
    latestMet.financialLeverage !== null &&
    latestMet.roeAvg !== null;

  const groups: { title: string; items: MetricItem[] }[] = [
    {
      title: "VALUATION MULTIPLES",
      items: [
        { label: "P/E (TTM)", value: fmtNum(latestDaily?.peRatio, "x", 1) },
        { label: "P/B", value: fmtNum(latestDaily?.pbRatio, "x", 2) },
        { label: "EV / EBITDA", value: fmtNum(latestDaily?.evEbitda, "x", 1), finExempt: true },
        { label: "EV / EBIT", value: fmtNum(latestDaily?.evEbit, "x", 1), finExempt: true },
        { label: "EV / Revenue", value: fmtNum(latestDaily?.evRevenue, "x", 2), finExempt: true },
        { label: "P / FCF", value: fmtNum(latestDaily?.pFcf, "x", 1), finExempt: true },
        {
          label: "FCF Yield",
          value: fmtPct(latestDaily?.fcfYield),
          tone: toneForSigned(latestDaily?.fcfYield ?? null),
          finExempt: true,
        },
        { label: "Book Value / Sh", value: fmtPrice(latestMet.bvps) },
      ],
    },
    {
      title: "PROFITABILITY MARGINS",
      items: [
        { label: "Gross Margin", value: fmtPct(latestMet.grossMargin), finExempt: true },
        { label: "Operating Margin", value: fmtPct(latestMet.operatingMargin), finExempt: true },
        { label: "Pretax Margin", value: fmtPct(latestMet.pretaxMargin) },
        {
          label: "Net Profit Margin",
          value: fmtPct(latestMet.netProfitMargin),
          tone: toneForSigned(latestMet.netProfitMargin),
        },
        {
          label: "FCF Margin",
          value: fmtPct(latestMet.fcfMargin),
          tone: toneForSigned(latestMet.fcfMargin),
          finExempt: true,
        },
        { label: "SG&A / Revenue", value: fmtPct(latestMet.sgaMargin), finExempt: true },
        { label: "R&D / Revenue", value: fmtPct(latestMet.rdMargin), finExempt: true },
      ],
    },
    {
      title: "RETURNS ON CAPITAL",
      items: [
        { label: "ROA (Avg Assets)", value: fmtPct(latestMet.roa), tone: toneForSigned(latestMet.roa) },
        { label: "Operating ROA", value: fmtPct(latestMet.operatingRoa), finExempt: true },
        {
          label: "ROE (End Equity)",
          value: fmtPct(latestDaily?.roe),
          tone: toneForSigned(latestDaily?.roe ?? null),
        },
        { label: "ROE (Avg Equity)", value: fmtPct(latestMet.roeAvg), tone: toneForSigned(latestMet.roeAvg) },
        { label: "ROCE (Common)", value: fmtPct(latestMet.roceCommon) },
        { label: "ROIC (Pre-Tax)", value: fmtPct(latestMet.roicPretax), finExempt: true },
        {
          label: "ROIC (After-Tax)",
          value: fmtPct(latestMet.roic),
          tone: toneForSigned(latestMet.roic),
          finExempt: true,
        },
        { label: "ROCE (Cap. Emp.)", value: fmtPct(latestMet.roce), finExempt: true },
      ],
    },
    {
      title: "LIQUIDITY & COVERAGE",
      items: [
        { label: "Current Ratio", value: fmtNum(latestMet.currentRatio, "x"), finExempt: true },
        { label: "Quick Ratio", value: fmtNum(latestMet.quickRatio, "x"), finExempt: true },
        { label: "Cash Ratio", value: fmtNum(latestMet.cashRatio, "x"), finExempt: true },
        { label: "OCF / Curr. Liab.", value: fmtNum(latestMet.ocfRatio, "x"), finExempt: true },
        { label: "Interest Coverage", value: fmtNum(latestMet.interestCoverage, "x", 1), finExempt: true },
      ],
    },
    {
      title: "EFFICIENCY & ACTIVITY",
      items: [
        { label: "Asset Turnover", value: fmtNum(latestMet.assetTurnover, "x") },
        { label: "Fixed Asset Turn.", value: fmtNum(latestMet.fixedAssetTurnover, "x"), finExempt: true },
        { label: "Working Cap. Turn.", value: fmtNum(latestMet.workingCapitalTurnover, "x"), finExempt: true },
        { label: "Cash Turnover", value: fmtNum(latestMet.cashTurnover, "x"), finExempt: true },
        { label: "Receivables Turn.", value: fmtNum(latestMet.receivablesTurnover, "x"), finExempt: true },
        { label: "Days Sales Out (DSO)", value: fmtDays(latestMet.dso), finExempt: true },
        { label: "Inventory Turn.", value: fmtNum(latestMet.inventoryTurnover, "x"), finExempt: true },
        { label: "Days Inv. Held (DOH)", value: fmtDays(latestMet.doh), finExempt: true },
      ],
    },
    {
      title: "LEVERAGE, FCF & DIVIDENDS",
      items: [
        { label: "Debt / Equity", value: fmtNum(latestDaily?.debtToEquity, "x"), finExempt: true },
        { label: "Debt / Assets", value: fmtPct(latestMet.debtToAssets), finExempt: true },
        { label: "Debt / Capital", value: fmtPct(latestMet.debtToCapital), finExempt: true },
        { label: "Equity Ratio", value: fmtPct(latestMet.equityRatio) },
        { label: "Fin. Leverage", value: fmtNum(latestMet.financialLeverage, "x") },
        { label: "FCF (TTM)", value: fmtCap(latestMet.fcfTtm), finExempt: true },
        { label: "FCFF (TTM)", value: fmtCap(latestMet.fcffTtm), finExempt: true },
        { label: "CapEx / OCF", value: fmtPct(latestMet.capexToOcf), finExempt: true },
        { label: "Dividend Payout", value: fmtPct(latestMet.dividendPayoutRatio) },
        { label: "Retention Rate", value: fmtPct(latestMet.retentionRate) },
        {
          label: "Sustainable Growth",
          value: fmtPct(latestMet.sustainableGrowthRate),
          tone: toneForSigned(latestMet.sustainableGrowthRate),
        },
      ],
    },
    {
      title: "QUALITY & DISTRESS SCORES",
      items: [
        {
          label: "Piotroski F-Score (0-9)",
          value:
            typeof latestMet.piotroskiFScore === "number" &&
            Number.isFinite(latestMet.piotroskiFScore)
              ? `${Math.round(latestMet.piotroskiFScore)}/9`
              : "?",
          tone:
            typeof latestMet.piotroskiFScore !== "number" ||
            !Number.isFinite(latestMet.piotroskiFScore)
              ? "muted"
              : latestMet.piotroskiFScore >= 7
                ? "pos"
                : latestMet.piotroskiFScore <= 3
                  ? "neg"
                  : "default",
          finExempt: true,
        },
        {
          label: "Altman Z-Score (PIT)",
          value:
            typeof latestMet.altmanZScore === "number" &&
            Number.isFinite(latestMet.altmanZScore)
              ? `${latestMet.altmanZScore.toFixed(2)} (${
                  latestMet.altmanZScore > 2.99
                    ? "SAFE"
                    : latestMet.altmanZScore < 1.81
                      ? "DISTRESS"
                      : "GREY"
                })`
              : "?",
          tone:
            typeof latestMet.altmanZScore !== "number" ||
            !Number.isFinite(latestMet.altmanZScore)
              ? "muted"
              : latestMet.altmanZScore > 2.99
                ? "pos"
                : latestMet.altmanZScore < 1.81
                  ? "neg"
                  : "default",
          finExempt: true,
        },
        {
          label: "Beneish M-Score",
          value:
            typeof latestMet.beneishMScore === "number" &&
            Number.isFinite(latestMet.beneishMScore)
              ? `${latestMet.beneishMScore.toFixed(2)} (${
                  latestMet.beneishMScore < -1.78 ? "CLEAN" : "FLAG"
                })`
              : "?",
          tone:
            typeof latestMet.beneishMScore !== "number" ||
            !Number.isFinite(latestMet.beneishMScore)
              ? "muted"
              : latestMet.beneishMScore < -1.78
                ? "pos"
                : "neg",
          finExempt: true,
        },
      ],
    },
  ];

  const histTabs: { id: HistGroup; label: string }[] = [
    { id: "ALL", label: "ALL" },
    { id: "MARGINS", label: "MARGINS" },
    { id: "RETURNS", label: "RETURNS" },
    { id: "LIQ_LEV", label: "LIQ & LEV" },
    { id: "EFFICIENCY", label: "EFFICIENCY" },
    { id: "QUALITY", label: "QUALITY" },
  ];

  return (
    <div className="flex h-full flex-col">
      {/* Compact Header & Sub-View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[11px]">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setView("SNAPSHOT")}
            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
              view === "SNAPSHOT"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#171D26] hover:text-slate-100"
            }`}
          >
            SNAPSHOT
          </button>
          <button
            type="button"
            onClick={() => setView("HISTORY")}
            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
              view === "HISTORY"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#171D26] hover:text-slate-100"
            }`}
          >
            HISTORY ({bundle.metrics.length})
          </button>

          {view === "HISTORY" && (
            <div className="ml-1 flex items-center gap-1 border-l border-[#232A34] pl-2">
              {histTabs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setHistGroup(t.id)}
                  className={`rounded px-1.5 py-0.5 text-[10px] ${
                    histGroup === t.id
                      ? "bg-sky-500/20 text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {t.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => setFyOnly((v) => !v)}
                className={`ml-1 rounded border px-1.5 py-0.5 text-[10px] ${
                  fyOnly
                    ? "border-amber-500/60 bg-amber-500/15 text-amber-300"
                    : "border-[#263040] text-slate-400 hover:text-slate-200"
                }`}
              >
                FY ONLY
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 text-[10px] text-slate-400">
          <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-300">
            {latestMet.basis} {latestMet.period}
          </span>
          <span>RPT {latestMet.reportDate}</span>
          <span className="hidden sm:inline">FIL {latestMet.filingDate}</span>
        </div>
      </div>

      {/* Body */}
      {view === "SNAPSHOT" ? (
        <div className="min-h-0 flex-1 space-y-2.5 overflow-auto p-2.5">
          {/* DuPont Decomposition Strip */}
          <div className="rounded border border-[#232A34] bg-[#0B0E13] p-2 font-mono">
            <div className="mb-1.5 flex items-center justify-between text-[10px]">
              <span className="font-semibold tracking-wider text-amber-400">
                {has5Factor
                  ? "5-FACTOR DUPONT DECOMPOSITION"
                  : "3-FACTOR DUPONT DECOMPOSITION"}
              </span>
              <span className="text-slate-500">
                PIT AVG ASSETS & EQUITY ({latestMet.reportDate})
              </span>
            </div>

            {has5Factor ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">TAX BURDEN</div>
                  <div className="text-slate-200">{fmtNum(latestMet.taxBurden, "x", 2)}</div>
                </div>
                <span className="text-slate-500">×</span>
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">INT BURDEN</div>
                  <div className="text-slate-200">{fmtNum(latestMet.interestBurden, "x", 2)}</div>
                </div>
                <span className="text-slate-500">×</span>
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">EBIT MARGIN</div>
                  <div className="text-slate-200">{fmtPct(latestMet.operatingMargin)}</div>
                </div>
                <span className="text-slate-500">×</span>
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">ASSET TURN</div>
                  <div className="text-slate-200">{fmtNum(latestMet.assetTurnover, "x", 2)}</div>
                </div>
                <span className="text-slate-500">×</span>
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">FIN LEV</div>
                  <div className="text-slate-200">{fmtNum(latestMet.financialLeverage, "x", 2)}</div>
                </div>
                <span className="text-amber-400">=</span>
                <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1">
                  <div className="text-[9px] text-amber-300">ROE (AVG)</div>
                  <div className="font-bold text-amber-200">{fmtPct(latestMet.roeAvg)}</div>
                </div>
              </div>
            ) : has3Factor ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">NET MARGIN</div>
                  <div className="text-slate-200">{fmtPct(latestMet.netProfitMargin)}</div>
                </div>
                <span className="text-slate-500">×</span>
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">ASSET TURN</div>
                  <div className="text-slate-200">{fmtNum(latestMet.assetTurnover, "x", 2)}</div>
                </div>
                <span className="text-slate-500">×</span>
                <div className="rounded border border-[#1E2530] bg-[#10151C] px-2 py-1">
                  <div className="text-[9px] text-slate-500">FIN LEV</div>
                  <div className="text-slate-200">{fmtNum(latestMet.financialLeverage, "x", 2)}</div>
                </div>
                <span className="text-amber-400">=</span>
                <div className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1">
                  <div className="text-[9px] text-amber-300">ROE (AVG)</div>
                  <div className="font-bold text-amber-200">{fmtPct(latestMet.roeAvg)}</div>
                </div>
              </div>
            ) : (
              <div className="text-[11px] text-slate-400">
                DuPont decomposition suppressed (negative or sign-crossing average equity in trailing 12M).
              </div>
            )}
          </div>

          {/* Categorized Ratio Cards */}
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 xl:grid-cols-3">
            {groups.map((grp) => (
              <div
                key={grp.title}
                className="rounded border border-[#232A34] bg-[#0B0E13] p-2"
              >
                <div className="mb-1.5 border-b border-[#1D242E] pb-1 font-mono text-[10px] font-semibold tracking-wider text-amber-400">
                  {grp.title}
                </div>
                <div className="divide-y divide-[#151B23] font-mono text-[11px] tabular-nums">
                  {grp.items.map((it) => {
                    const exempt = isFin && Boolean(it.finExempt);
                    const colorClass = exempt
                      ? "text-slate-600"
                      : it.tone === "neg"
                        ? "text-rose-400"
                        : it.tone === "pos"
                          ? "text-emerald-400"
                          : it.tone === "muted"
                            ? "text-slate-500"
                            : "text-slate-200";
                    return (
                      <div key={it.label} className="flex items-center justify-between py-0.5">
                        <span className="font-sans text-[11px] text-slate-400">{it.label}</span>
                        <span className={colorClass}>{exempt ? "N/A (FIN)" : it.value}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-auto">
          <table className="min-w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead className="sticky top-0 z-10 border-b border-[#232A34] bg-[#0D1117] text-[10px] text-slate-400">
              <tr>
                <th className="sticky left-0 z-20 min-w-[165px] border-r border-[#232A34] bg-[#0D1117] px-2.5 py-1.5 uppercase">
                  METRIC ({latestMet.basis})
                </th>
                {historyCols.map((c) => (
                  <th key={c.reportDate} className="whitespace-nowrap px-2 py-1.5 text-right">
                    <div className="text-slate-200">
                      {c.period} {shortDate(c.reportDate)}
                    </div>
                    <div className="text-[9px] font-normal text-slate-500">{c.reportDate}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181E27]">
              {visibleSpecs.map((spec) => (
                <tr key={spec.key} className="hover:bg-[#161D27]">
                  <td className="sticky left-0 z-10 border-r border-[#232A34] bg-[#0F1318] px-2.5 py-1 font-sans text-[11px] text-slate-300">
                    {spec.label}
                  </td>
                  {historyCols.map((c) => {
                    const raw = c[spec.key];
                    const num = typeof raw === "number" ? raw : null;
                    let toneCls = num !== null && num < 0 ? "text-rose-400" : "text-slate-200";
                    if (num !== null) {
                      if (spec.key === "piotroskiFScore") {
                        toneCls = num >= 7 ? "text-emerald-400" : num <= 3 ? "text-rose-400" : "text-amber-300";
                      } else if (spec.key === "altmanZScore") {
                        toneCls = num > 2.99 ? "text-emerald-400" : num < 1.81 ? "text-rose-400" : "text-amber-300";
                      } else if (spec.key === "beneishMScore") {
                        toneCls = num < -1.78 ? "text-emerald-400" : "text-rose-400";
                      }
                    }
                    return (
                      <td
                        key={`${spec.key}-${c.reportDate}`}
                        className={`whitespace-nowrap px-2 py-1 text-right ${toneCls}`}
                      >
                        {formatByKind(num, spec.kind)}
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
  );
}