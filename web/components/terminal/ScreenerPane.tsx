"use client";

import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { downloadCsv, type CsvCell } from "@/lib/csvExport";
import { fmtCap, fmtDays, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import {
  computeQuantScores,
  QUANT_PRESETS,
  type QuantPresetId,
  type QuantScope,
  type QuantScoreRow,
} from "@/lib/quantRanker";
import type { ScreenerRow } from "@/lib/types";

type ScreenerTab = "VAL" | "PROF" | "LIQ" | "EFF" | "LEV" | "QUAL" | "INS" | "QUANT";

type SortKey =
  | "symbol"
  | "price"
  | "marketCap"
  | "peRatio"
  | "pbRatio"
  | "evEbitda"
  | "evEbit"
  | "evRevenue"
  | "pFcf"
  | "fcfYield"
  | "grossMargin"
  | "operatingMargin"
  | "netProfitMargin"
  | "roa"
  | "roeAvg"
  | "roic"
  | "roce"
  | "currentRatio"
  | "quickRatio"
  | "cashRatio"
  | "ocfRatio"
  | "interestCoverage"
  | "assetTurnover"
  | "dso"
  | "doh"
  | "fixedAssetTurnover"
  | "capexToOcf"
  | "debtToEquity"
  | "debtToAssets"
  | "debtToCapital"
  | "financialLeverage"
  | "dividendPayoutRatio"
  | "sustainableGrowthRate"
  | "piotroskiFScore"
  | "altmanZScore"
  | "beneishMScore"
  | "insiderBuyers90d"
  | "insiderBuy90d"
  | "insiderDiscSell90d"
  | "insiderPlanSell90d"
  | "insiderNet90d"
  | "insiderNetEx10b590d"
  | "active13dCount"
  | "owners5PctTotalPct"
  | "ret12m1m"
  | "ret3m"
  | "quantComposite"
  | "quantValue"
  | "quantQuality"
  | "quantMomentum"
  | "quantOwnership"
  | "pos52w";

interface Props {
  rows: ScreenerRow[];
  sectors: string[];
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
}

function finCell(isFinancial: boolean, formatted: string) {
  if (isFinancial) {
    return <span className="text-[10px] text-slate-600">FIN</span>;
  }
  return formatted;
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

function insiderTooltip(r: ScreenerRow): string {
  if (r.insiderNet90d === null) return "No SEC Form 4 open-market P/S trades in trailing 90 days";
  return [
    `90D Open-Market Form 4 (${r.symbol}):`,
    `Buys (Code P): ${fmtCompactUsd(r.insiderBuy90d)} (${r.insiderBuyers90d} buyer${r.insiderBuyers90d === 1 ? "" : "s"})`,
    `Discretionary Sells: ${fmtCompactUsd(r.insiderDiscSell90d)}`,
    `10b5-1 Planned Sells: ${fmtCompactUsd(r.insiderPlanSell90d)}`,
    `Net Flow: ${fmtCompactUsd(r.insiderNet90d, true)} | Ex-10b5: ${fmtCompactUsd(r.insiderNetEx10b590d, true)}`,
  ].join("\n");
}

function renderInsiderSignal(r: ScreenerRow) {
  if (r.insiderBuyers90d >= 2) {
    return (
      <span
        title={insiderTooltip(r)}
        className="rounded border border-emerald-500/50 bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300"
      >
        CLUSTER ×{r.insiderBuyers90d}
      </span>
    );
  }
  if (r.insiderBuyers90d === 1) {
    return (
      <span
        title={insiderTooltip(r)}
        className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300"
      >
        BUY P
      </span>
    );
  }
  if (r.insiderDiscSell90d !== null && r.insiderDiscSell90d > 0) {
    return (
      <span
        title={insiderTooltip(r)}
        className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[9px] text-rose-300"
      >
        DISC SELL
      </span>
    );
  }
  if (r.insiderPlanSell90d !== null && r.insiderPlanSell90d > 0) {
    return (
      <span
        title={insiderTooltip(r)}
        className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300"
      >
        10b5 ONLY
      </span>
    );
  }
  return <span className="text-[10px] text-slate-600">QUIET</span>;
}

function renderCompactIns90Cell(r: ScreenerRow) {
  if (r.insiderNet90d === null && r.insiderBuyers90d === 0) {
    return <span className="text-slate-600">—</span>;
  }
  const net = r.insiderNet90d ?? 0;
  const onlyPlanned =
    r.insiderBuyers90d === 0 &&
    (r.insiderDiscSell90d === null || r.insiderDiscSell90d === 0) &&
    r.insiderPlanSell90d !== null &&
    r.insiderPlanSell90d > 0;
  const valCls =
    net > 0
      ? "text-emerald-400"
      : onlyPlanned
        ? "text-amber-300/90"
        : net < 0
          ? "text-rose-400"
          : "text-slate-400";

  return (
    <span title={insiderTooltip(r)} className="inline-flex items-center justify-end gap-1">
      {r.insiderBuyers90d > 0 && (
        <span className="rounded border border-emerald-500/50 bg-emerald-500/15 px-1 text-[9px] font-bold text-emerald-300">
          {r.insiderBuyers90d >= 2 ? `P×${r.insiderBuyers90d}` : "P"}
        </span>
      )}
      <span className={valCls}>{fmtCompactUsd(r.insiderNet90d, true)}</span>
    </span>
  );
}

function renderFScore(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">—</span>;
  const n = Math.round(v);
  const cls = n >= 7 ? "text-emerald-400" : n <= 3 ? "text-rose-400" : "text-amber-300";
  return <span className={`font-semibold ${cls}`}>{n}/9</span>;
}

function renderZScore(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">—</span>;
  const cls = v > 2.99 ? "text-emerald-400" : v < 1.81 ? "text-rose-400" : "text-amber-300";
  return <span className={`font-semibold ${cls}`}>{v.toFixed(2)}</span>;
}

function renderZZone(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">—</span>;
  if (v > 2.99) {
    return (
      <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-300">
        SAFE
      </span>
    );
  }
  if (v < 1.81) {
    return (
      <span className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[9px] text-rose-300">
        DISTRESS
      </span>
    );
  }
  return (
    <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300">
      GREY
    </span>
  );
}

function renderMScore(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">—</span>;
  const cls = v < -1.78 ? "text-emerald-400" : "text-rose-400";
  return <span className={`font-semibold ${cls}`}>{v.toFixed(2)}</span>;
}

function renderMFlag(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">—</span>;
  if (v < -1.78) {
    return (
      <span className="rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 text-[9px] text-emerald-300">
        CLEAN
      </span>
    );
  }
  return (
    <span
      title="M-Score >= -1.78 signals elevated earnings manipulation risk or rapid revenue growth (high SGI)"
      className="rounded border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5 text-[9px] text-rose-300"
    >
      FLAG
    </span>
  );
}

function fmtSignedPct1(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const pct = v * 100;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

function scoreTone(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "text-slate-600";
  if (v >= 75) return "text-emerald-400 font-semibold";
  if (v >= 55) return "text-sky-300";
  if (v >= 35) return "text-amber-300";
  return "text-rose-400";
}

function gradeBadgeCls(grade: QuantScoreRow["grade"]): string {
  if (grade === "A+") return "border-emerald-500/50 bg-emerald-500/20 text-emerald-300";
  if (grade === "A") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  if (grade === "B") return "border-sky-500/40 bg-sky-500/10 text-sky-300";
  if (grade === "C") return "border-amber-500/40 bg-amber-500/10 text-amber-300";
  return "border-rose-500/40 bg-rose-500/10 text-rose-300";
}

function resolveSortNumber(
  r: ScreenerRow,
  q: QuantScoreRow | undefined,
  key: Exclude<SortKey, "symbol">
): number | null {
  if (key === "quantComposite") return q?.composite ?? null;
  if (key === "quantValue") return q?.value ?? null;
  if (key === "quantQuality") return q?.quality ?? null;
  if (key === "quantMomentum") return q?.momentum ?? null;
  if (key === "quantOwnership") return q?.ownership ?? null;
  if (key === "pos52w") return q?.pos52w ?? null;
  const val = r[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export default function ScreenerPane({
  rows,
  sectors,
  activeSymbol,
  onSelectSymbol,
}: Props) {
  const [tab, setTab] = useState<ScreenerTab>("VAL");
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState("ALL");
  const [maxPe, setMaxPe] = useState("");
  const [minRoic, setMinRoic] = useState("");
  const [onlyCodeP, setOnlyCodeP] = useState(false);
  const [only13d, setOnly13d] = useState(false);
  const [quantScope, setQuantScope] = useState<QuantScope>("UNIVERSE");
  const [quantPreset, setQuantPreset] = useState<QuantPresetId>("BALANCED");

  const quantMap = useMemo(
    () => computeQuantScores(rows, quantScope, quantPreset),
    [rows, quantScope, quantPreset]
  );
  const [sortKey, setSortKey] = useState<SortKey>("marketCap");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const codePCount = useMemo(
    () => rows.filter((r) => r.insiderBuyers90d > 0).length,
    [rows]
  );
  const count13d = useMemo(() => rows.filter((r) => r.hasActive13d).length, [rows]);

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "symbol" ? "asc" : "desc");
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const maxPeVal = maxPe.trim() === "" ? null : Number(maxPe);
    const minRoicVal = minRoic.trim() === "" ? null : Number(minRoic) / 100;

    const list = rows.filter((r) => {
      if (sector !== "ALL" && r.sector !== sector) return false;
      if (onlyCodeP && r.insiderBuyers90d <= 0) return false;
      if (only13d && !r.hasActive13d) return false;
      if (q && !r.symbol.toLowerCase().includes(q) && !r.companyName.toLowerCase().includes(q)) {
        return false;
      }
      if (maxPeVal !== null && Number.isFinite(maxPeVal)) {
        if (r.peRatio === null || r.peRatio > maxPeVal) return false;
      }
      if (minRoicVal !== null && Number.isFinite(minRoicVal)) {
        if (r.roic === null || r.roic < minRoicVal) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortKey === "symbol") {
        return sortDir === "asc"
          ? a.symbol.localeCompare(b.symbol)
          : b.symbol.localeCompare(a.symbol);
      }
      const av = resolveSortNumber(a, quantMap.get(a.symbol), sortKey);
      const bv = resolveSortNumber(b, quantMap.get(b.symbol), sortKey);
      if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortDir === "asc" ? av - bv : bv - av;
    });
  }, [rows, query, sector, maxPe, minRoic, onlyCodeP, only13d, sortKey, sortDir, quantMap]);

  function handleExportCsv() {
    const baseHeaders = [
      "Symbol",
      "Company",
      "Sector",
      "IsFinancial",
      "CalcDate",
      "SourceReportDate",
      "Basis",
      "Price",
      "MarketCap_USD",
    ];
    const baseRow = (r: ScreenerRow): CsvCell[] => [
      r.symbol,
      r.companyName,
      r.sector,
      r.isFinancial,
      r.calcDate,
      r.sourceReportDate,
      r.basis,
      r.price,
      r.marketCap,
    ];

    let tabHeaders: string[] = [];
    let tabRow: (r: ScreenerRow) => CsvCell[] = () => [];

    if (tab === "VAL") {
      tabHeaders = ["PE", "PB", "EV_EBITDA", "EV_EBIT", "EV_Revenue", "P_FCF", "FCF_Yield", "InsiderNet90d_USD"];
      tabRow = (r) => [
        r.peRatio,
        r.pbRatio,
        r.isFinancial ? null : r.evEbitda,
        r.isFinancial ? null : r.evEbit,
        r.isFinancial ? null : r.evRevenue,
        r.isFinancial ? null : r.pFcf,
        r.isFinancial ? null : r.fcfYield,
        r.insiderNet90d,
      ];
    } else if (tab === "PROF") {
      tabHeaders = ["GrossMargin", "OperatingMargin", "NetProfitMargin", "ROA", "ROE_Avg", "ROIC", "ROCE"];
      tabRow = (r) => [
        r.isFinancial ? null : r.grossMargin,
        r.isFinancial ? null : r.operatingMargin,
        r.netProfitMargin,
        r.roa,
        r.roeAvg,
        r.isFinancial ? null : r.roic,
        r.isFinancial ? null : r.roce,
      ];
    } else if (tab === "LIQ") {
      tabHeaders = ["CurrentRatio", "QuickRatio", "CashRatio", "OCF_Ratio", "InterestCoverage"];
      tabRow = (r) => [
        r.isFinancial ? null : r.currentRatio,
        r.isFinancial ? null : r.quickRatio,
        r.isFinancial ? null : r.cashRatio,
        r.isFinancial ? null : r.ocfRatio,
        r.isFinancial ? null : r.interestCoverage,
      ];
    } else if (tab === "EFF") {
      tabHeaders = ["AssetTurnover", "DSO_Days", "DOH_Days", "FixedAssetTurnover", "CapexToOCF"];
      tabRow = (r) => [
        r.assetTurnover,
        r.isFinancial ? null : r.dso,
        r.isFinancial ? null : r.doh,
        r.fixedAssetTurnover,
        r.isFinancial ? null : r.capexToOcf,
      ];
    } else if (tab === "LEV") {
      tabHeaders = ["DebtToEquity", "DebtToAssets", "DebtToCapital", "FinancialLeverage", "DividendPayoutRatio", "SustainableGrowthRate"];
      tabRow = (r) => [
        r.debtToEquity,
        r.debtToAssets,
        r.debtToCapital,
        r.financialLeverage,
        r.dividendPayoutRatio,
        r.sustainableGrowthRate,
      ];
    } else if (tab === "QUAL") {
      tabHeaders = ["Piotroski_FScore", "Altman_ZScore", "Beneish_MScore", "ROIC", "FCF_Yield"];
      tabRow = (r) => [
        r.isFinancial ? null : r.piotroskiFScore,
        r.isFinancial ? null : r.altmanZScore,
        r.isFinancial ? null : r.beneishMScore,
        r.isFinancial ? null : r.roic,
        r.isFinancial ? null : r.fcfYield,
      ];
    } else if (tab === "INS") {
      tabHeaders = [
        "InsiderBuyers90d",
        "InsiderBuy90d_USD",
        "InsiderDiscSell90d_USD",
        "InsiderPlanSell90d_USD",
        "InsiderNet90d_USD",
        "InsiderNetEx10b590d_USD",
        "Owners5PctCount",
        "Owners5PctTotal_Pct",
        "Active13DCount",
      ];
      tabRow = (r) => [
        r.insiderBuyers90d,
        r.insiderBuy90d,
        r.insiderDiscSell90d,
        r.insiderPlanSell90d,
        r.insiderNet90d,
        r.insiderNetEx10b590d,
        r.owners5PctCount,
        r.owners5PctTotalPct,
        r.active13dCount,
      ];
    } else {
      tabHeaders = [
        "QuantScope",
        "QuantPreset",
        "QuantRank",
        "QuantGrade",
        "QuantComposite",
        "QuantValue",
        "QuantQuality",
        "QuantMomentum",
        "QuantOwnership",
        "Ret_12M_1M",
        "Ret_3M",
        "Pos_52W",
      ];
      tabRow = (r) => {
        const q = quantMap.get(r.symbol);
        return [
          quantScope,
          quantPreset,
          q?.rank ?? null,
          q?.grade ?? null,
          q?.composite !== null && q?.composite !== undefined ? Number(q.composite.toFixed(2)) : null,
          q?.value !== null && q?.value !== undefined ? Number(q.value.toFixed(2)) : null,
          q?.quality !== null && q?.quality !== undefined ? Number(q.quality.toFixed(2)) : null,
          q?.momentum !== null && q?.momentum !== undefined ? Number(q.momentum.toFixed(2)) : null,
          q?.ownership !== null && q?.ownership !== undefined ? Number(q.ownership.toFixed(2)) : null,
          r.ret12m1m,
          r.ret3m,
          q?.pos52w ?? null,
        ];
      };
    }

    const asOf = filtered[0]?.calcDate ?? rows[0]?.calcDate ?? new Date().toISOString().slice(0, 10);
    downloadCsv(
      `sp100_screener_${tab.toLowerCase()}_${asOf}.csv`,
      [...baseHeaders, ...tabHeaders],
      filtered.map((r) => [...baseRow(r), ...tabRow(r)])
    );
  }

  const arrow = (key: SortKey) =>
    sortKey === key ? (sortDir === "desc" ? "▼" : "▲") : "";

  const tabs: { id: ScreenerTab; label: string }[] = [
    { id: "VAL", label: "VALUATION" },
    { id: "PROF", label: "PROFITABILITY" },
    { id: "LIQ", label: "LIQUIDITY" },
    { id: "EFF", label: "EFFICIENCY" },
    { id: "LEV", label: "LEVERAGE & DIV" },
    { id: "QUAL", label: "QUALITY" },
    { id: "INS", label: "INSIDERS & 13D" },
    { id: "QUANT", label: "QUANT SCORE" },
  ];

  return (
    <div className="flex h-full flex-col">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2 py-1.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setTab(t.id);
                if (t.id === "QUANT" && sortKey === "marketCap") {
                  setSortKey("quantComposite");
                  setSortDir("desc");
                }
              }}
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                tab === t.id
                  ? t.id === "QUANT"
                    ? "bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/40"
                    : t.id === "INS"
                      ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                      : "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                  : "text-slate-400 hover:bg-[#171D26] hover:text-slate-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter ticker..."
          className="h-6 w-28 rounded border border-[#263040] bg-[#07090C] px-2 font-mono text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
        />

        <select
          value={sector}
          onChange={(e) => setSector(e.target.value)}
          className="h-6 rounded border border-[#263040] bg-[#07090C] px-1.5 font-mono text-[11px] text-slate-200 focus:border-amber-500 focus:outline-none"
        >
          <option value="ALL">ALL SECTORS ({sectors.length})</option>
          {sectors.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>

        <input
          type="number"
          step="1"
          min="0"
          value={maxPe}
          onChange={(e) => setMaxPe(e.target.value)}
          placeholder="Max P/E"
          className="h-6 w-20 rounded border border-[#263040] bg-[#07090C] px-1.5 font-mono text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
        />

        <input
          type="number"
          step="1"
          value={minRoic}
          onChange={(e) => setMinRoic(e.target.value)}
          placeholder="Min ROIC%"
          className="h-6 w-24 rounded border border-[#263040] bg-[#07090C] px-1.5 font-mono text-[11px] text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
        />

        <button
          type="button"
          title="Filter to stocks with trailing 90-day SEC Form 4 open-market insider buys (Code P)"
          onClick={() => setOnlyCodeP((v) => !v)}
          className={`h-6 rounded border px-2 font-mono text-[10px] font-semibold transition-colors ${
            onlyCodeP
              ? "border-emerald-500/60 bg-emerald-500 text-slate-950"
              : "border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20"
          }`}
        >
          BUY P ({codePCount})
        </button>

        <button
          type="button"
          title="Filter to stocks with active SEC Schedule 13D activist / >5% controlling filings"
          onClick={() => setOnly13d((v) => !v)}
          className={`h-6 rounded border px-2 font-mono text-[10px] font-semibold transition-colors ${
            only13d
              ? "border-rose-500/60 bg-rose-500 text-slate-950"
              : "border-rose-500/35 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
          }`}
        >
          13D ({count13d})
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleExportCsv}
            title={`Export ${filtered.length} filtered rows (${tab} tab) to CSV`}
            className="inline-flex h-6 items-center gap-1 rounded border border-[#263040] bg-[#07090C] px-2 font-mono text-[10px] font-semibold text-slate-300 hover:border-amber-500/60 hover:text-amber-300"
          >
            <Download className="h-3 w-3" />
            CSV
          </button>
          <span className="font-mono text-[10px] text-slate-400 tabular-nums">
            {filtered.length}/{rows.length}
          </span>
        </div>
      </div>

      {tab === "QUANT" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2530] bg-[#0D1118] px-2.5 py-1 font-mono text-[10px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[9px] text-slate-500">SCOPE:</span>
            <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
              {(
                [
                  { id: "UNIVERSE", label: "S&P 100" },
                  { id: "SECTOR", label: "SECTOR-NEUTRAL" },
                ] as { id: QuantScope; label: string }[]
              ).map((sOpt) => (
                <button
                  key={sOpt.id}
                  type="button"
                  onClick={() => setQuantScope(sOpt.id)}
                  className={`rounded px-1.5 py-0.5 ${
                    quantScope === sOpt.id
                      ? "bg-sky-600/80 font-semibold text-white"
                      : "text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {sOpt.label}
                </button>
              ))}
            </div>

            <span className="ml-1 text-[9px] text-slate-500">WEIGHTS:</span>
            <div className="flex flex-wrap items-center gap-1">
              {QUANT_PRESETS.map((pr) => (
                <button
                  key={pr.id}
                  type="button"
                  title={pr.shortWeights}
                  onClick={() => setQuantPreset(pr.id)}
                  className={`rounded border px-1.5 py-0.5 ${
                    quantPreset === pr.id
                      ? "border-amber-500/60 bg-amber-500/20 font-semibold text-amber-200"
                      : "border-[#232A34] bg-[#07090C] text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {pr.label}{" "}
                  <span className="text-[8.5px] opacity-75">({pr.shortWeights})</span>
                </button>
              ))}
            </div>
          </div>
          <span className="text-[9px] text-slate-500">
            0–100 percentile ranks; Financials scored on bank-valid P/E, P/B, ROE, ROA &amp; Equity Ratio
          </span>
        </div>
      )}

      {/* Dense Data Grid */}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-collapse text-left font-mono text-[11px] tabular-nums">
          <thead className="sticky top-0 z-10 border-b border-[#232A34] bg-[#0D1117] text-[10px] uppercase tracking-wider text-slate-400">
            <tr>
              <th className="cursor-pointer px-2 py-1.5 hover:text-amber-300" onClick={() => toggleSort("symbol")}>
                SYM {arrow("symbol")}
              </th>
              <th className="px-2 py-1.5">SECTOR</th>
              <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("price")}>
                PX {arrow("price")}
              </th>
              <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("marketCap")}>
                MCAP {arrow("marketCap")}
              </th>

              {tab === "VAL" && (
                <>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("peRatio")}>P/E {arrow("peRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("pbRatio")}>P/B {arrow("pbRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("evEbitda")}>EV/EBITDA {arrow("evEbitda")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("evEbit")}>EV/EBIT {arrow("evEbit")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("evRevenue")}>EV/REV {arrow("evRevenue")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("pFcf")}>P/FCF {arrow("pFcf")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("fcfYield")}>FCF YLD {arrow("fcfYield")}</th>
                  <th title="Trailing 90-day Form 4 open-market insider net flow & Code P buy badge" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderNet90d")}>INS 90D {arrow("insiderNet90d")}</th>
                </>
              )}

              {tab === "PROF" && (
                <>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("grossMargin")}>GM% {arrow("grossMargin")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("operatingMargin")}>OM% {arrow("operatingMargin")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("netProfitMargin")}>NPM% {arrow("netProfitMargin")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roa")}>ROA {arrow("roa")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roeAvg")}>ROE {arrow("roeAvg")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roic")}>ROIC {arrow("roic")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roce")}>ROCE {arrow("roce")}</th>
                </>
              )}

              {tab === "LIQ" && (
                <>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("currentRatio")}>CURR {arrow("currentRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("quickRatio")}>QUICK {arrow("quickRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("cashRatio")}>CASH {arrow("cashRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("ocfRatio")}>OCF/CL {arrow("ocfRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("interestCoverage")}>INT COV {arrow("interestCoverage")}</th>
                </>
              )}

              {tab === "EFF" && (
                <>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("assetTurnover")}>ATURN {arrow("assetTurnover")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("dso")}>DSO {arrow("dso")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("doh")}>DOH {arrow("doh")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("fixedAssetTurnover")}>FAT {arrow("fixedAssetTurnover")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("capexToOcf")}>CAPEX/OCF {arrow("capexToOcf")}</th>
                </>
              )}

              {tab === "LEV" && (
                <>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("debtToEquity")}>D/E {arrow("debtToEquity")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("debtToAssets")}>D/A {arrow("debtToAssets")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("debtToCapital")}>D/CAP {arrow("debtToCapital")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("financialLeverage")}>FIN LEV {arrow("financialLeverage")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("dividendPayoutRatio")}>PAYOUT {arrow("dividendPayoutRatio")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("sustainableGrowthRate")}>SGR {arrow("sustainableGrowthRate")}</th>
                </>
              )}

              {tab === "QUAL" && (
                <>
                  <th title="Piotroski F-Score (0-9 fundamental strength)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("piotroskiFScore")}>F-SCORE {arrow("piotroskiFScore")}</th>
                  <th title="Altman Z-Score (PIT solvency; >2.99 Safe, <1.81 Distress)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("altmanZScore")}>Z-SCORE {arrow("altmanZScore")}</th>
                  <th className="px-2 py-1.5 text-center">Z-ZONE</th>
                  <th title="Beneish M-Score (<-1.78 Clean, >=-1.78 Flag)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("beneishMScore")}>M-SCORE {arrow("beneishMScore")}</th>
                  <th className="px-2 py-1.5 text-center">M-STATUS</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roic")}>ROIC {arrow("roic")}</th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("fcfYield")}>FCF YLD {arrow("fcfYield")}</th>
                </>
              )}

              {tab === "INS" && (
                <>
                  <th className="px-2 py-1.5 text-center">SIGNAL</th>
                  <th title="Distinct insiders buying on the open market (Code P) in trailing 90 days" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderBuyers90d")}>P BUYERS {arrow("insiderBuyers90d")}</th>
                  <th title="Open-market cash buys (Code P) in trailing 90 days" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderBuy90d")}>BUY 90D {arrow("insiderBuy90d")}</th>
                  <th title="Discretionary open-market sales (Code S, non-10b5-1) in trailing 90 days" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderDiscSell90d")}>DISC SELL {arrow("insiderDiscSell90d")}</th>
                  <th title="Pre-scheduled Rule 10b5-1 open-market sales in trailing 90 days" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderPlanSell90d")}>10b5 SELL {arrow("insiderPlanSell90d")}</th>
                  <th title="Total net open-market insider flow (Code P minus all Code S)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderNet90d")}>NET 90D {arrow("insiderNet90d")}</th>
                  <th title="Discretionary net insider flow (non-10b5-1 Code P minus non-10b5-1 Code S)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("insiderNetEx10b590d")}>EX-10b5 NET {arrow("insiderNetEx10b590d")}</th>
                  <th title="Total reported stake across active >=5% Schedule 13D/13G holders (co-filers deduplicated)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("owners5PctTotalPct")}>5%+ OWN {arrow("owners5PctTotalPct")}</th>
                  <th title="Active SEC Schedule 13D filings (activist / controlling 5%+ holders)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("active13dCount")}>13D {arrow("active13dCount")}</th>
                </>
              )}

              {tab === "QUANT" && (
                <>
                  <th title="Composite Multi-Factor Percentile Score (0-100)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("quantComposite")}>SCORE {arrow("quantComposite")}</th>
                  <th title="Value Pillar (P/E, P/B; plus EV/EBITDA & FCF Yield for Non-Financials)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("quantValue")}>VAL {arrow("quantValue")}</th>
                  <th title="Quality Pillar (ROIC, ROE, Margins, F-Score, Leverage; bank-valid metrics for Financials)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("quantQuality")}>QUAL {arrow("quantQuality")}</th>
                  <th title="Momentum Pillar (65% 12M-1M + 35% 3M total-return adj_close)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("quantMomentum")}>MOM {arrow("quantMomentum")}</th>
                  <th title="Smart Money Pillar (Form 4 discretionary buys/flows + active 13D)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("quantOwnership")}>OWN {arrow("quantOwnership")}</th>
                  <th title="Academic 12M-1M Momentum Return (adj_close, skipping most recent month)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("ret12m1m")}>12M-1M {arrow("ret12m1m")}</th>
                  <th title="Trailing 3-Month Total Return (adj_close)" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("ret3m")}>3M {arrow("ret3m")}</th>
                  <th title="Current Price Position inside Trailing 52-Week Low-High Range" className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("pos52w")}>52W POS {arrow("pos52w")}</th>
                </>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1A2029]">
            {filtered.map((r) => {
              const selected = r.symbol === activeSymbol;
              return (
                <tr
                  key={r.symbol}
                  onClick={() => onSelectSymbol(r.symbol)}
                  className={`cursor-pointer transition-colors ${
                    selected
                      ? "bg-amber-500/15 text-amber-100"
                      : "hover:bg-[#171E28]"
                  }`}
                >
                  <td className="whitespace-nowrap px-2 py-1">
                    <span className={`font-semibold ${selected ? "text-amber-300" : "text-sky-400"}`}>
                      {r.symbol}
                    </span>
                    {r.hasPatchedFields && (
                      <span
                        title="Includes verified supplemental patch"
                        className="ml-1 rounded bg-amber-500/20 px-1 text-[9px] text-amber-300"
                      >
                        P
                      </span>
                    )}
                  </td>
                  <td className="max-w-[130px] truncate px-2 py-1 font-sans text-[11px] text-slate-400" title={`${r.companyName} — ${r.sector}`}>
                    {r.sector}
                  </td>
                  <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPrice(r.price)}</td>
                  <td className="whitespace-nowrap px-2 py-1 text-right text-slate-100">{fmtCap(r.marketCap)}</td>

                  {tab === "VAL" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.peRatio, "x", 1)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.pbRatio, "x", 1)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-300">{finCell(r.isFinancial, fmtNum(r.evEbitda, "x", 1))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-300">{finCell(r.isFinancial, fmtNum(r.evEbit, "x", 1))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-300">{finCell(r.isFinancial, fmtNum(r.evRevenue, "x", 1))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-300">{finCell(r.isFinancial, fmtNum(r.pFcf, "x", 1))}</td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.fcfYield !== null && r.fcfYield < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                        {finCell(r.isFinancial, fmtPct(r.fcfYield))}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">
                        {renderCompactIns90Cell(r)}
                      </td>
                    </>
                  )}

                  {tab === "PROF" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.grossMargin))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.operatingMargin))}</td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.netProfitMargin !== null && r.netProfitMargin < 0 ? "text-rose-400" : "text-slate-200"}`}>
                        {fmtPct(r.netProfitMargin)}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.roa !== null && r.roa < 0 ? "text-rose-400" : "text-emerald-400"}`}>{fmtPct(r.roa)}</td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.roeAvg !== null && r.roeAvg < 0 ? "text-rose-400" : "text-emerald-400"}`}>{fmtPct(r.roeAvg)}</td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.roic !== null && r.roic < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                        {finCell(r.isFinancial, fmtPct(r.roic))}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.roce))}</td>
                    </>
                  )}

                  {tab === "LIQ" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.currentRatio, "x"))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.quickRatio, "x"))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.cashRatio, "x"))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.ocfRatio, "x"))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.interestCoverage, "x", 1))}</td>
                    </>
                  )}

                  {tab === "EFF" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.assetTurnover, "x")}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtDays(r.dso))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtDays(r.doh))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.fixedAssetTurnover, "x"))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.capexToOcf))}</td>
                    </>
                  )}

                  {tab === "LEV" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtNum(r.debtToEquity, "x"))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.debtToAssets))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.debtToCapital))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.financialLeverage, "x")}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPct(r.dividendPayoutRatio)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-emerald-400">{fmtPct(r.sustainableGrowthRate)}</td>
                    </>
                  )}

                  {tab === "QUAL" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{renderFScore(r.isFinancial, r.piotroskiFScore)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{renderZScore(r.isFinancial, r.altmanZScore)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-center">{renderZZone(r.isFinancial, r.altmanZScore)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{renderMScore(r.isFinancial, r.beneishMScore)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-center">{renderMFlag(r.isFinancial, r.beneishMScore)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-sky-300">{finCell(r.isFinancial, fmtPct(r.roic))}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{finCell(r.isFinancial, fmtPct(r.fcfYield))}</td>
                    </>
                  )}

                  {tab === "INS" && (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-center">
                        {renderInsiderSignal(r)}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.insiderBuyers90d > 0 ? "font-bold text-emerald-300" : "text-slate-600"}`}>
                        {r.insiderBuyers90d > 0 ? r.insiderBuyers90d : "—"}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.insiderBuy90d !== null && r.insiderBuy90d > 0 ? "font-semibold text-emerald-400" : "text-slate-600"}`}>
                        {fmtCompactUsd(r.insiderBuy90d)}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.insiderDiscSell90d !== null && r.insiderDiscSell90d > 0 ? "text-rose-400" : "text-slate-600"}`}>
                        {fmtCompactUsd(r.insiderDiscSell90d)}
                      </td>
                      <td className={`whitespace-nowrap px-2 py-1 text-right ${r.insiderPlanSell90d !== null && r.insiderPlanSell90d > 0 ? "text-amber-300" : "text-slate-600"}`}>
                        {fmtCompactUsd(r.insiderPlanSell90d)}
                      </td>
                      <td
                        title={insiderTooltip(r)}
                        className={`whitespace-nowrap px-2 py-1 text-right font-semibold ${
                          r.insiderNet90d === null
                            ? "text-slate-600"
                            : r.insiderNet90d > 0
                              ? "text-emerald-400"
                              : r.insiderNet90d < 0
                                ? "text-rose-400"
                                : "text-slate-400"
                        }`}
                      >
                        {fmtCompactUsd(r.insiderNet90d, true)}
                      </td>
                      <td
                        className={`whitespace-nowrap px-2 py-1 text-right font-semibold ${
                          r.insiderNetEx10b590d === null
                            ? "text-slate-600"
                            : r.insiderNetEx10b590d > 0
                              ? "text-emerald-400"
                              : r.insiderNetEx10b590d < 0
                                ? "text-rose-400"
                                : "text-slate-400"
                        }`}
                      >
                        {fmtCompactUsd(r.insiderNetEx10b590d, true)}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-sky-300">
                        {r.owners5PctTotalPct !== null
                          ? `${r.owners5PctTotalPct.toFixed(1)}% (${r.owners5PctCount})`
                          : "—"}
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">
                        {r.hasActive13d ? (
                          <span className="rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 text-[9px] font-bold text-rose-300">
                            13D ×{r.active13dCount}
                          </span>
                        ) : (
                          <span className="text-slate-600">—</span>
                        )}
                      </td>
                    </>
                  )}

                  {tab === "QUANT" && (() => {
                    const q = quantMap.get(r.symbol);
                    return (
                      <>
                        <td className="whitespace-nowrap px-2 py-1 text-right">
                          {q?.composite !== null && q?.composite !== undefined ? (
                            <span className="inline-flex items-center gap-1.5">
                              {q.grade && (
                                <span className={`rounded border px-1 py-0 text-[9px] font-bold ${gradeBadgeCls(q.grade)}`}>
                                  {q.grade}
                                </span>
                              )}
                              <span className="font-bold text-slate-100">{q.composite.toFixed(1)}</span>
                            </span>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right ${scoreTone(q?.value)}`}>
                          {q?.value !== null && q?.value !== undefined ? q.value.toFixed(0) : "—"}
                        </td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right ${scoreTone(q?.quality)}`}>
                          {q?.quality !== null && q?.quality !== undefined ? q.quality.toFixed(0) : "—"}
                        </td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right ${scoreTone(q?.momentum)}`}>
                          {q?.momentum !== null && q?.momentum !== undefined ? q.momentum.toFixed(0) : "—"}
                        </td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right ${scoreTone(q?.ownership)}`}>
                          {q?.ownership !== null && q?.ownership !== undefined ? q.ownership.toFixed(0) : "—"}
                        </td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right ${r.ret12m1m === null ? "text-slate-600" : r.ret12m1m >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                          {fmtSignedPct1(r.ret12m1m)}
                        </td>
                        <td className={`whitespace-nowrap px-2 py-1 text-right ${r.ret3m === null ? "text-slate-600" : r.ret3m >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                          {fmtSignedPct1(r.ret3m)}
                        </td>
                        <td className="whitespace-nowrap px-2 py-1 text-right text-slate-300">
                          {q?.pos52w !== null && q?.pos52w !== undefined ? `${(q.pos52w * 100).toFixed(0)}%` : "—"}
                        </td>
                      </>
                    );
                  })()}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}