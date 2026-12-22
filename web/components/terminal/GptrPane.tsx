"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import { fmtPrice } from "@/lib/format";
import EventStudyView from "@/components/terminal/EventStudyView";
import OwnershipView from "@/components/terminal/OwnershipView";
import type { BenchmarkPayload, InsiderTransactionRow, SymbolBundle } from "@/lib/types";

type TradeFilter = "OPEN_MKT" | "BUY_P" | "SELL_DISC" | "SELL_10B5" | "ALL";
type WindowFilter = "90D" | "180D" | "1Y" | "ALL";

const CODE_DESC: Record<string, string> = {
  P: "Open-Market Purchase",
  S: "Open-Market Sale",
  M: "Option / Derivative Exercise",
  F: "Tax Withholding Disposition",
  A: "Grant / Award Acquisition",
  G: "Bona Fide Gift",
  C: "Derivative Conversion",
  D: "Disposition to Issuer",
  J: "Other Acquisition / Disposition",
  W: "Will or Laws of Descent",
};

function fmtUsd(v: number | null | undefined, signed = false): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const sign = v < 0 ? "-" : signed && v > 0 ? "+" : "";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${Math.round(abs).toLocaleString("en-US")}`;
}

function fmtShares(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return Math.round(v).toLocaleString("en-US");
}

function subtractDaysIso(isoDate: string, days: number): string {
  const ms = Date.parse(isoDate);
  if (!Number.isFinite(ms)) return isoDate;
  return new Date(ms - days * 86400000).toISOString().slice(0, 10);
}

function effDate(t: InsiderTransactionRow): string {
  return t.transactionDate ?? t.filingDate;
}

function buildSecForm4Urls(t: InsiderTransactionRow): { docUrl: string | null; indexUrl: string } {
  const cikNum = String(Number.parseInt(t.cik, 10) || t.cik);
  const accNoDash = t.accessionNumber.replaceAll("-", "");
  const base = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}`;
  const indexUrl = `${base}/${t.accessionNumber}-index.htm`;
  const cleanDoc = t.primaryDocument?.trim().replace(/^\/+/, "") || null;
  const docUrl = cleanDoc ? `${base}/${cleanDoc}` : null;
  return { docUrl, indexUrl };
}

function txBadge(t: InsiderTransactionRow): { label: string; cls: string; tip: string } {
  const code = t.transactionCode.toUpperCase();
  if (code === "P") {
    return {
      label: t.is10b51 ? "BUY P · 10b5" : "BUY P",
      cls: "border-emerald-500/50 bg-emerald-500/15 text-emerald-300",
      tip: t.is10b51
        ? `Open-Market Purchase under Rule 10b5-1 (${t.is10b51Source ?? "SEC"})`
        : "Discretionary Open-Market Purchase (Code P)",
    };
  }
  if (code === "S") {
    if (t.is10b51) {
      return {
        label: "SELL 10b5-1",
        cls: "border-amber-500/40 bg-amber-500/15 text-amber-200",
        tip: `Planned Rule 10b5-1 Sale (${t.is10b51Source ?? "SEC"})`,
      };
    }
    return {
      label: "SELL DISC",
      cls: "border-rose-500/50 bg-rose-500/15 text-rose-300",
      tip: "Discretionary Open-Market Sale (Code S, no Rule 10b5-1 flag)",
    };
  }
  if (code === "M" || code === "C") {
    return {
      label: `EXER ${code}`,
      cls: "border-sky-500/40 bg-sky-500/10 text-sky-300",
      tip: CODE_DESC[code] ?? `Transaction Code ${code}`,
    };
  }
  if (code === "A") {
    return {
      label: "GRANT A",
      cls: "border-purple-500/40 bg-purple-500/10 text-purple-300",
      tip: CODE_DESC.A,
    };
  }
  if (code === "F") {
    return {
      label: "TAX F",
      cls: "border-[#2B3544] bg-[#131922] text-slate-400",
      tip: CODE_DESC.F,
    };
  }
  return {
    label: `CODE ${code}`,
    cls: "border-[#2B3544] bg-[#131922] text-slate-400",
    tip: CODE_DESC[code] ?? `SEC Form 4 Code ${code}`,
  };
}

interface InsiderAgg {
  name: string;
  title: string | null;
  isOfficer: boolean;
  isDirector: boolean;
  isTenPct: boolean;
  buyUsd: number;
  discSellUsd: number;
  plannedSellUsd: number;
  buyCount: number;
  sellCount: number;
  lastDate: string;
}

interface Props {
  bundle: SymbolBundle;
  benchmark?: BenchmarkPayload | null;
}

export default function GptrPane({ bundle, benchmark = null }: Props) {
  const [viewMode, setViewMode] = useState<"TRANSACTIONS" | "OWNERSHIP" | "EVENT_STUDY">("TRANSACTIONS");
  const ownershipSummary = useMemo(() => {
    const rows = bundle.ownership ?? [];
    const accs = new Set<string>();
    let has13d = false;
    for (const r of rows) {
      accs.add(r.accessionNumber);
      if (r.scheduleType === "13D" && (r.percentOfClass ?? 0) > 0) has13d = true;
    }
    return { filingCount: accs.size, has13d };
  }, [bundle.ownership]);
  const [tradeFilter, setTradeFilter] = useState<TradeFilter>("OPEN_MKT");
  const [windowFilter, setWindowFilter] = useState<WindowFilter>("1Y");
  const [searchText, setSearchText] = useState("");
  const [showSummary, setShowSummary] = useState(true);

  const insiders = useMemo(() => bundle.insiders ?? [], [bundle.insiders]);

  const liveMcap = useMemo(() => {
    const ds = bundle.dailySeries;
    return ds.length > 0 ? ds[ds.length - 1].marketCap : null;
  }, [bundle.dailySeries]);

  const anchorDate = useMemo(() => {
    const latestPx =
      bundle.dailySeries.length > 0
        ? bundle.dailySeries[bundle.dailySeries.length - 1].date
        : "";
    const latestFil = insiders.length > 0 ? insiders[0].filingDate : "";
    if (latestPx && latestFil) return latestPx >= latestFil ? latestPx : latestFil;
    return latestPx || latestFil || null;
  }, [bundle.dailySeries, insiders]);

  const windowTxs = useMemo(() => {
    if (windowFilter === "ALL" || !anchorDate) return insiders;
    const days = windowFilter === "90D" ? 90 : windowFilter === "180D" ? 180 : 365;
    const cutoff = subtractDaysIso(anchorDate, days);
    return insiders.filter((t) => effDate(t) >= cutoff);
  }, [insiders, windowFilter, anchorDate]);

  const analytics = useMemo(() => {
    let buyUsd = 0;
    let discBuyUsd = 0;
    let buyCount = 0;
    const buyInsiders = new Set<string>();

    let discSellUsd = 0;
    let discSellCount = 0;
    const discSellInsiders = new Set<string>();

    let plannedSellUsd = 0;
    let plannedSellCount = 0;

    let otherCount = 0;
    const allNames = new Set<string>();
    const aggMap = new Map<string, InsiderAgg>();

    const buyEvents: { ms: number; key: string }[] = [];

    for (const t of windowTxs) {
      const key = t.insiderName.trim().toUpperCase();
      allNames.add(key);
      const code = t.transactionCode.toUpperCase();
      const val =
        typeof t.transactionValue === "number" && Number.isFinite(t.transactionValue)
          ? t.transactionValue
          : 0;

      if (code === "P" || code === "S") {
        const cur = aggMap.get(key) ?? {
          name: t.insiderName,
          title: t.insiderTitle,
          isOfficer: t.isOfficer,
          isDirector: t.isDirector,
          isTenPct: t.isTenPercentOwner,
          buyUsd: 0,
          discSellUsd: 0,
          plannedSellUsd: 0,
          buyCount: 0,
          sellCount: 0,
          lastDate: effDate(t),
        };
        if (effDate(t) > cur.lastDate) cur.lastDate = effDate(t);
        if (!cur.title && t.insiderTitle) cur.title = t.insiderTitle;
        cur.isOfficer = cur.isOfficer || t.isOfficer;
        cur.isDirector = cur.isDirector || t.isDirector;
        cur.isTenPct = cur.isTenPct || t.isTenPercentOwner;

        if (code === "P") {
          buyUsd += val;
          if (!t.is10b51) discBuyUsd += val;
          buyCount += 1;
          buyInsiders.add(key);
          cur.buyUsd += val;
          cur.buyCount += 1;
          const ms = Date.parse(effDate(t));
          if (Number.isFinite(ms)) buyEvents.push({ ms, key });
        } else {
          cur.sellCount += 1;
          if (t.is10b51) {
            plannedSellUsd += val;
            plannedSellCount += 1;
            cur.plannedSellUsd += val;
          } else {
            discSellUsd += val;
            discSellCount += 1;
            discSellInsiders.add(key);
            cur.discSellUsd += val;
          }
        }
        aggMap.set(key, cur);
      } else {
        otherCount += 1;
      }
    }

    buyEvents.sort((a, b) => a.ms - b.ms);
    let maxClusterBuyers = 0;
    const WINDOW_MS = 30 * 86400000;
    for (let i = 0; i < buyEvents.length; i++) {
      const startMs = buyEvents[i].ms;
      const clusterSet = new Set<string>();
      for (let j = i; j < buyEvents.length && buyEvents[j].ms - startMs <= WINDOW_MS; j++) {
        clusterSet.add(buyEvents[j].key);
      }
      if (clusterSet.size > maxClusterBuyers) maxClusterBuyers = clusterSet.size;
    }

    const totalSellUsd = discSellUsd + plannedSellUsd;
    const totalSellCount = discSellCount + plannedSellCount;
    const plannedShare = totalSellUsd > 0 ? plannedSellUsd / totalSellUsd : null;
    const netAllUsd = buyUsd - totalSellUsd;
    const netDiscUsd = discBuyUsd - discSellUsd;
    const netPctMcap =
      liveMcap !== null && liveMcap > 0 ? (netAllUsd / liveMcap) * 100 : null;

    const topInsiders = Array.from(aggMap.values())
      .sort(
        (a, b) =>
          b.buyUsd + b.discSellUsd + b.plannedSellUsd - (a.buyUsd + a.discSellUsd + a.plannedSellUsd)
      )
      .slice(0, 6);

    return {
      totalWindow: windowTxs.length,
      openMktCount: buyCount + totalSellCount,
      buyUsd,
      buyCount,
      buyInsidersCount: buyInsiders.size,
      discSellUsd,
      discSellCount,
      discSellInsidersCount: discSellInsiders.size,
      plannedSellUsd,
      plannedSellCount,
      totalSellUsd,
      totalSellCount,
      plannedShare,
      otherCount,
      netAllUsd,
      netDiscUsd,
      netPctMcap,
      maxClusterBuyers,
      uniqueInsiders: allNames.size,
      latestFilingDate: windowTxs[0]?.filingDate ?? insiders[0]?.filingDate ?? null,
      topInsiders,
    };
  }, [windowTxs, insiders, liveMcap]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return windowTxs.filter((t) => {
      const code = t.transactionCode.toUpperCase();
      if (tradeFilter === "OPEN_MKT" && code !== "P" && code !== "S") return false;
      if (tradeFilter === "BUY_P" && code !== "P") return false;
      if (tradeFilter === "SELL_DISC" && !(code === "S" && !t.is10b51)) return false;
      if (tradeFilter === "SELL_10B5" && !(code === "S" && t.is10b51)) return false;

      if (q) {
        const hay =
          `${t.insiderName} ${t.insiderTitle ?? ""} ${code} ${t.is10b51 ? "10b5-1 planned" : "discretionary"} ${t.filingDate} ${t.transactionDate ?? ""} ${t.accessionNumber}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [windowTxs, tradeFilter, searchText]);

  const filterTabs: { id: TradeFilter; label: string; count: number }[] = [
    { id: "OPEN_MKT", label: "OPEN MKT (P/S)", count: analytics.openMktCount },
    { id: "BUY_P", label: "BUYS (P)", count: analytics.buyCount },
    { id: "SELL_DISC", label: "DISC SELL", count: analytics.discSellCount },
    { id: "SELL_10B5", label: "10b5-1 SELL", count: analytics.plannedSellCount },
    { id: "ALL", label: "ALL CODES", count: analytics.totalWindow },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      <div className="flex items-center justify-between border-b border-[#1D2430] bg-[#0D1118] px-2.5 py-1 font-mono text-[10px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewMode("TRANSACTIONS")}
            className={`rounded px-2 py-0.5 font-semibold ${
              viewMode === "TRANSACTIONS"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#161D29] hover:text-slate-100"
            }`}
          >
            FORM 4 TRANSACTIONS ({bundle.insiders.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode("OWNERSHIP")}
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${
              viewMode === "OWNERSHIP"
                ? "bg-rose-500 text-slate-950"
                : "text-slate-400 hover:bg-[#161D29] hover:text-slate-100"
            }`}
          >
            <span>5%+ OWNERS ({ownershipSummary.filingCount})</span>
            {ownershipSummary.has13d && (
              <span
                className={`rounded px-1 text-[8.5px] font-bold ${
                  viewMode === "OWNERSHIP"
                    ? "bg-slate-950/30 text-slate-950"
                    : "bg-rose-500/20 text-rose-300"
                }`}
              >
                13D
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setViewMode("EVENT_STUDY")}
            className={`rounded px-2 py-0.5 font-semibold ${
              viewMode === "EVENT_STUDY"
                ? "bg-sky-500 text-slate-950"
                : "text-slate-400 hover:bg-[#161D29] hover:text-slate-100"
            }`}
          >
            EVENT STUDY (vs SPY)
          </button>
        </div>
        <span className="text-[9px] text-slate-500">
          {viewMode === "EVENT_STUDY"
            ? "PIT Insider Abnormal Drift (filing_date)"
            : viewMode === "OWNERSHIP"
              ? "SEC Schedule 13D (Activist) & 13G (5%+ Holders)"
              : "Rule 10b5-1 & Cluster Buy Analysis"}
        </span>
      </div>
      {viewMode === "EVENT_STUDY" ? (
        <EventStudyView mode="GPTR" bundle={bundle} benchmark={benchmark} />
      ) : viewMode === "OWNERSHIP" ? (
        <OwnershipView bundle={bundle} />
      ) : (
        <>
<div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          {filterTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTradeFilter(t.id)}
              className={`rounded px-1.5 py-0.5 font-semibold ${
                tradeFilter === t.id
                  ? t.id === "BUY_P"
                    ? "bg-emerald-500 text-slate-950"
                    : t.id === "SELL_DISC"
                      ? "bg-rose-500 text-slate-950"
                      : "bg-amber-500 text-slate-950"
                  : "border border-[#232A34] bg-[#07090C] text-slate-400 hover:text-slate-100"
              }`}
            >
              {t.label} <span className="opacity-75">({t.count})</span>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["90D", "180D", "1Y", "ALL"] as WindowFilter[]).map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setWindowFilter(w)}
                className={`rounded px-1.5 py-0.5 ${
                  windowFilter === w
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {w}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Insider, CFO, CEO..."
              className="h-6 w-36 rounded border border-[#263040] bg-[#07090C] pl-6 pr-2 text-[10px] text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowSummary((v) => !v)}
            className={`rounded border px-1.5 py-0.5 ${
              showSummary
                ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                : "border-[#232A34] bg-[#07090C] text-slate-400"
            }`}
          >
            TOP INSIDERS
          </button>

          <span className="text-slate-400 tabular-nums">
            {filtered.length}/{windowTxs.length}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5 border-b border-[#1D2430] bg-[#0C1016] px-2.5 py-2 font-mono sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded border border-emerald-500/30 bg-[#0E1514] px-2 py-1.5">
          <div className="text-[9px] text-emerald-300">OPEN-MKT BUYS (P)</div>
          <div className="mt-0.5 text-xs font-bold text-emerald-300">
            {analytics.buyCount > 0 ? fmtUsd(analytics.buyUsd) : "$0"}
          </div>
          <div className="text-[9px] text-slate-400">
            {analytics.buyCount} tx · {analytics.buyInsidersCount} buyer(s)
          </div>
        </div>

        <div className="rounded border border-rose-500/30 bg-[#170F12] px-2 py-1.5">
          <div className="text-[9px] text-rose-300">DISCRETIONARY SELLS</div>
          <div className="mt-0.5 text-xs font-bold text-rose-300">
            {analytics.discSellCount > 0 ? fmtUsd(analytics.discSellUsd) : "$0"}
          </div>
          <div className="text-[9px] text-slate-400">
            {analytics.discSellCount} tx · {analytics.discSellInsidersCount} seller(s)
          </div>
        </div>

        <div className="rounded border border-amber-500/30 bg-[#15120D] px-2 py-1.5">
          <div className="text-[9px] text-amber-300">10b5-1 PLANNED SELLS</div>
          <div className="mt-0.5 text-xs font-bold text-amber-200">
            {analytics.plannedSellCount > 0 ? fmtUsd(analytics.plannedSellUsd) : "$0"}
          </div>
          <div className="text-[9px] text-slate-400">
            {analytics.plannedSellCount} tx
            {analytics.plannedShare !== null
              ? ` (${(analytics.plannedShare * 100).toFixed(0)}% of S)`
              : ""}
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">NET OPEN-MKT FLOW</div>
          <div
            className={`mt-0.5 text-xs font-bold ${
              analytics.netAllUsd > 0
                ? "text-emerald-400"
                : analytics.netAllUsd < 0
                  ? "text-rose-400"
                  : "text-slate-200"
            }`}
          >
            {fmtUsd(analytics.netAllUsd, true)}
          </div>
          <div className="truncate text-[9px] text-slate-500">
            Ex-10b5: {fmtUsd(analytics.netDiscUsd, true)}
          </div>
        </div>

        <div
          title="Cluster Buy = 2+ distinct insiders buying on the open market (Code P) within any rolling 30-day window"
          className={`rounded border px-2 py-1.5 ${
            analytics.maxClusterBuyers >= 2
              ? "border-emerald-500/50 bg-emerald-500/15"
              : "border-[#232A34] bg-[#0F1318]"
          }`}
        >
          <div className="text-[9px] text-slate-400">CLUSTER BUY SIGNAL</div>
          <div
            className={`mt-0.5 text-xs font-bold ${
              analytics.maxClusterBuyers >= 2
                ? "text-emerald-300"
                : analytics.maxClusterBuyers === 1
                  ? "text-sky-300"
                  : "text-slate-400"
            }`}
          >
            {analytics.maxClusterBuyers >= 2
              ? `CLUSTER (${analytics.maxClusterBuyers} INSIDERS)`
              : analytics.maxClusterBuyers === 1
                ? "SINGLE BUYER"
                : "NO OPEN BUYS"}
          </div>
          <div className="text-[9px] text-slate-500">
            {analytics.netPctMcap !== null
              ? `Net ${analytics.netPctMcap >= 0 ? "+" : ""}${analytics.netPctMcap.toFixed(3)}% MCap`
              : "30D rolling window"}
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">FORM 4 COVERAGE</div>
          <div className="mt-0.5 text-xs font-bold text-slate-100">
            {analytics.uniqueInsiders} insiders · {analytics.totalWindow} tx
          </div>
          <div className="text-[9px] text-slate-500">
            Latest: {analytics.latestFilingDate ?? "—"}
          </div>
        </div>
      </div>

      {showSummary && analytics.topInsiders.length > 0 && (
        <div className="border-b border-[#1D2430] bg-[#0D1117] px-2.5 py-1.5 font-mono text-[10px]">
          <div className="mb-1 flex items-center justify-between text-[9px] text-slate-400">
            <span>TOP OPEN-MARKET INSIDERS ({windowFilter}) — CLICK NAME TO FILTER</span>
            <span>DISCRETIONARY vs RULE 10b5-1</span>
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {analytics.topInsiders.map((ins) => (
              <button
                key={ins.name}
                type="button"
                onClick={() =>
                  setSearchText((cur) =>
                    cur.toLowerCase() === ins.name.toLowerCase() ? "" : ins.name
                  )
                }
                className="flex items-center justify-between gap-2 rounded border border-[#222936] bg-[#0B0F15] px-2 py-1 text-left hover:border-amber-500/50"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-200">{ins.name}</div>
                  <div className="truncate font-sans text-[9.5px] text-slate-400">
                    {ins.title ?? "Insider"}
                  </div>
                </div>
                <div className="shrink-0 text-right tabular-nums">
                  {ins.buyUsd > 0 && (
                    <div className="font-semibold text-emerald-400">
                      +{fmtUsd(ins.buyUsd)} ({ins.buyCount}P)
                    </div>
                  )}
                  {ins.discSellUsd > 0 && (
                    <div className="font-semibold text-rose-400">
                      -{fmtUsd(ins.discSellUsd)} DISC
                    </div>
                  )}
                  {ins.plannedSellUsd > 0 && (
                    <div className="text-amber-300/90">
                      -{fmtUsd(ins.plannedSellUsd)} 10b5
                    </div>
                  )}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 font-mono text-xs text-slate-400">
            {insiders.length === 0
              ? `No SEC Form 4 insider transactions stored yet for ${bundle.company.symbol}.`
              : "No insider transactions match the active filter or window."}
          </div>
        ) : (
          <table className="min-w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead className="sticky top-0 z-10 border-b border-[#232A34] bg-[#0D1117] text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="whitespace-nowrap px-2.5 py-1.5">TX DATE</th>
                <th className="px-2.5 py-1.5">INSIDER &amp; ROLE</th>
                <th className="whitespace-nowrap px-2 py-1.5">SIGNAL / TYPE</th>
                <th className="whitespace-nowrap px-2 py-1.5 text-right">SHARES</th>
                <th className="whitespace-nowrap px-2 py-1.5 text-right">PRICE</th>
                <th className="whitespace-nowrap px-2 py-1.5 text-right">VALUE ($)</th>
                <th className="whitespace-nowrap px-2 py-1.5 text-right">POST-TX SH</th>
                <th className="whitespace-nowrap px-2.5 py-1.5 text-right">FORM 4</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181E27]">
              {filtered.map((t) => {
                const badge = txBadge(t);
                const { docUrl, indexUrl } = buildSecForm4Urls(t);
                const code = t.transactionCode.toUpperCase();
                const isBuy = code === "P";
                const isDiscSell = code === "S" && !t.is10b51;

                return (
                  <tr
                    key={`${t.accessionNumber}-${t.transactionIndex}`}
                    className={`align-middle hover:bg-[#131922] ${
                      isBuy ? "bg-emerald-500/[0.04]" : isDiscSell ? "bg-rose-500/[0.03]" : ""
                    }`}
                  >
                    <td
                      title={`Filed: ${t.filingDate} | Accession: ${t.accessionNumber}`}
                      className="whitespace-nowrap px-2.5 py-1.5 text-slate-200"
                    >
                      <div>{effDate(t)}</div>
                      {t.transactionDate && t.transactionDate !== t.filingDate && (
                        <div className="text-[9px] text-slate-500">F {t.filingDate}</div>
                      )}
                    </td>

                    <td className="max-w-[260px] px-2.5 py-1.5">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="truncate font-semibold text-slate-100">
                          {t.insiderName}
                        </span>
                        {t.isOfficer && (
                          <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1 text-[8.5px] text-sky-300">
                            OFF
                          </span>
                        )}
                        {t.isDirector && (
                          <span className="rounded border border-purple-500/30 bg-purple-500/10 px-1 text-[8.5px] text-purple-300">
                            DIR
                          </span>
                        )}
                        {t.isTenPercentOwner && (
                          <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1 text-[8.5px] text-amber-300">
                            10%
                          </span>
                        )}
                      </div>
                      <div className="truncate font-sans text-[10px] text-slate-400">
                        {t.insiderTitle ?? "Insider"}
                      </div>
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5">
                      <span
                        title={badge.tip}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-bold ${badge.cls}`}
                      >
                        {badge.label}
                        {t.is10b51 && t.is10b51Source && (
                          <span className="text-[8.5px] font-normal opacity-80">
                            {t.is10b51Source === "XML_FLAG" ? "XML" : "FN"}
                          </span>
                        )}
                      </span>
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-200">
                      {fmtShares(t.shares)}
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-300">
                      {t.pricePerShare !== null ? fmtPrice(t.pricePerShare) : "—"}
                    </td>

                    <td
                      className={`whitespace-nowrap px-2 py-1.5 text-right font-semibold ${
                        isBuy
                          ? "text-emerald-400"
                          : isDiscSell
                            ? "text-rose-400"
                            : code === "S"
                              ? "text-amber-300"
                              : "text-slate-400"
                      }`}
                    >
                      {fmtUsd(t.transactionValue)}
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-400">
                      <span>{fmtShares(t.sharesAfter)}</span>
                      {t.ownershipType && (
                        <span
                          title={t.ownershipType === "D" ? "Direct Ownership" : "Indirect Ownership"}
                          className="ml-1 text-[9px] text-slate-500"
                        >
                          {t.ownershipType}
                        </span>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        {docUrl && (
                          <a
                            href={docUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Open formatted SEC Form 4 filing"
                            className="inline-flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300 hover:bg-amber-500 hover:text-slate-950"
                          >
                            <span>DOC</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                        <a
                          href={indexUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open SEC Form 4 filing index"
                          className="inline-flex items-center gap-0.5 rounded border border-[#283140] bg-[#11161E] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                        >
                          <span>IDX</span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
        </>
      )}
    </div>
  );
}