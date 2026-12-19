"use client";

import { useMemo, useState } from "react";
import { fmtCap, fmtDays, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import type { ScreenerRow } from "@/lib/types";

type ScreenerTab = "VAL" | "PROF" | "LIQ" | "EFF" | "LEV" | "QUAL";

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
  | "beneishMScore";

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

function renderFScore(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">?</span>;
  const n = Math.round(v);
  const cls = n >= 7 ? "text-emerald-400" : n <= 3 ? "text-rose-400" : "text-amber-300";
  return <span className={`font-semibold ${cls}`}>{n}/9</span>;
}

function renderZScore(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">?</span>;
  const cls = v > 2.99 ? "text-emerald-400" : v < 1.81 ? "text-rose-400" : "text-amber-300";
  return <span className={`font-semibold ${cls}`}>{v.toFixed(2)}</span>;
}

function renderZZone(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">?</span>;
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
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">?</span>;
  const cls = v < -1.78 ? "text-emerald-400" : "text-rose-400";
  return <span className={`font-semibold ${cls}`}>{v.toFixed(2)}</span>;
}

function renderMFlag(isFinancial: boolean, v: number | null) {
  if (isFinancial) return <span className="text-[10px] text-slate-600">FIN</span>;
  if (typeof v !== "number" || !Number.isFinite(v)) return <span className="text-slate-500">?</span>;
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
  const [sortKey, setSortKey] = useState<SortKey>("marketCap");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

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
      const av = a[sortKey];
      const bv = b[sortKey];
      if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortDir === "asc" ? av - bv : bv - av;
    });
  }, [rows, query, sector, maxPe, minRoic, sortKey, sortDir]);

  const arrow = (key: SortKey) =>
    sortKey === key ? (sortDir === "desc" ? "▼" : "▲") : "";

  const tabs: { id: ScreenerTab; label: string }[] = [
    { id: "VAL", label: "VALUATION" },
    { id: "PROF", label: "PROFITABILITY" },
    { id: "LIQ", label: "LIQUIDITY" },
    { id: "EFF", label: "EFFICIENCY" },
    { id: "LEV", label: "LEVERAGE & DIV" },
    { id: "QUAL", label: "QUALITY" },
  ];

  return (
    <div className="flex h-full flex-col">
      {/* Compact Toolbar */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2 py-1.5 text-[11px]">
        <div className="flex items-center gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                tab === t.id
                  ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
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

        <span className="ml-auto font-mono text-[10px] text-slate-400">
          {filtered.length}/{rows.length}
        </span>
      </div>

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
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}