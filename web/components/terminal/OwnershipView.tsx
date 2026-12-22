"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import type { BeneficialOwnershipRow, SymbolBundle } from "@/lib/types";

type SubView = "HOLDERS" | "HISTORY";
type TypeFilter = "ALL" | "ACTIVE_5" | "13D" | "13G";

interface Props {
  bundle: SymbolBundle;
}

interface GroupedFiling {
  accessionNumber: string;
  lead: BeneficialOwnershipRow;
  coFilers: BeneficialOwnershipRow[];
  entityKey: string;
}

interface HolderSummary {
  entityKey: string;
  latest: GroupedFiling;
  prev: GroupedFiling | null;
  filingCount: number;
  deltaPct: number | null;
  deltaShares: number | null;
  isActive13d: boolean;
  isActive5Pct: boolean;
  isExited: boolean;
}

function fmtSharesCompact(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1e9) return `${sign}${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(1)}K`;
  return `${sign}${Math.round(abs).toLocaleString("en-US")}`;
}

function fmtPctClass(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "—";
  return `${v.toFixed(2)}%`;
}

function fmtDeltaPct(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  if (Math.abs(v) < 0.005) return "0.00 pp";
  return `${v > 0 ? "+" : ""}${v.toFixed(2)} pp`;
}

function buildSecOwnershipUrl(r: BeneficialOwnershipRow): { docUrl: string; indexUrl: string } {
  const cikNum = String(Number.parseInt(r.cik, 10) || r.cik);
  const accNoDash = r.accessionNumber.replaceAll("-", "");
  const base = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}`;
  const indexUrl = `${base}/${r.accessionNumber}-index.htm`;
  const cleanDoc = r.primaryDocument?.trim().replace(/^\/+/, "") || null;
  const docUrl = cleanDoc ? `${base}/${cleanDoc}` : indexUrl;
  return { docUrl, indexUrl };
}

function votingSharePct(r: BeneficialOwnershipRow): number | null {
  if (r.sharesOwned === null || r.sharesOwned <= 0) return null;
  const sole = r.soleVotingPower ?? 0;
  const shared = r.sharedVotingPower ?? 0;
  if (r.soleVotingPower === null && r.sharedVotingPower === null) return null;
  return Math.min(100, Math.max(0, ((sole + shared) / r.sharesOwned) * 100));
}

export default function OwnershipView({ bundle }: Props) {
  const [subView, setSubView] = useState<SubView>("HOLDERS");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("ALL");
  const [searchText, setSearchText] = useState("");
  const [expandedAcc, setExpandedAcc] = useState<string | null>(null);

  const rawRows = useMemo(() => bundle.ownership ?? [], [bundle.ownership]);

  const { filings, holders, stats } = useMemo(() => {
    const byAcc = new Map<string, BeneficialOwnershipRow[]>();
    for (const r of rawRows) {
      const list = byAcc.get(r.accessionNumber);
      if (list) list.push(r);
      else byAcc.set(r.accessionNumber, [r]);
    }

    const groupedFilings: GroupedFiling[] = [];
    for (const [acc, rows] of byAcc.entries()) {
      const sorted = [...rows].sort((a, b) => {
        const pa = a.percentOfClass ?? -1;
        const pb = b.percentOfClass ?? -1;
        if (pb !== pa) return pb - pa;
        const sa = a.sharesOwned ?? -1;
        const sb = b.sharesOwned ?? -1;
        if (sb !== sa) return sb - sa;
        return a.reportingPersonIndex - b.reportingPersonIndex;
      });
      const lead = sorted[0];
      const entityKey = lead.reportingPersonCik || lead.reportingPersonName.trim().toUpperCase();
      groupedFilings.push({
        accessionNumber: acc,
        lead,
        coFilers: sorted.slice(1),
        entityKey,
      });
    }

    groupedFilings.sort((a, b) => {
      const d = b.lead.filingDate.localeCompare(a.lead.filingDate);
      if (d !== 0) return d;
      const ea = a.lead.eventDate ?? a.lead.filingDate;
      const eb = b.lead.eventDate ?? b.lead.filingDate;
      return eb.localeCompare(ea);
    });

    const byEntity = new Map<string, GroupedFiling[]>();
    for (const gf of groupedFilings) {
      const list = byEntity.get(gf.entityKey);
      if (list) list.push(gf);
      else byEntity.set(gf.entityKey, [gf]);
    }

    const holderList: HolderSummary[] = [];
    for (const [entityKey, list] of byEntity.entries()) {
      const latest = list[0];
      const prev = list.length > 1 ? list[1] : null;
      const pct = latest.lead.percentOfClass;
      const prevPct = prev?.lead.percentOfClass ?? null;
      const sh = latest.lead.sharesOwned;
      const prevSh = prev?.lead.sharesOwned ?? null;

      const isActive13d = latest.lead.scheduleType === "13D" && (pct ?? 0) > 0;
      const isActive5Pct = (pct ?? 0) >= 5.0;
      const isExited = pct !== null && pct <= 0.001;

      holderList.push({
        entityKey,
        latest,
        prev,
        filingCount: list.length,
        deltaPct: pct !== null && prevPct !== null ? pct - prevPct : null,
        deltaShares: sh !== null && prevSh !== null ? sh - prevSh : null,
        isActive13d,
        isActive5Pct,
        isExited,
      });
    }

    holderList.sort((a, b) => {
      if (a.isActive13d !== b.isActive13d) return a.isActive13d ? -1 : 1;
      if (a.isActive5Pct !== b.isActive5Pct) return a.isActive5Pct ? -1 : 1;
      const pa = a.latest.lead.percentOfClass ?? -1;
      const pb = b.latest.lead.percentOfClass ?? -1;
      if (pb !== pa) return pb - pa;
      return b.latest.lead.filingDate.localeCompare(a.latest.lead.filingDate);
    });

    const active5 = holderList.filter((h) => h.isActive5Pct);
    const active13d = holderList.filter((h) => h.isActive13d);
    const total5Pct =
      active5.length > 0
        ? active5.reduce((s, h) => s + (h.latest.lead.percentOfClass ?? 0), 0)
        : null;
    const largest = active5[0] ?? holderList[0] ?? null;
    const filings13d = groupedFilings.filter((f) => f.lead.scheduleType === "13D").length;
    const filings13g = groupedFilings.filter((f) => f.lead.scheduleType === "13G").length;

    return {
      filings: groupedFilings,
      holders: holderList,
      stats: {
        active5Count: active5.length,
        active13dCount: active13d.length,
        total5Pct,
        largest,
        totalFilings: groupedFilings.length,
        filings13d,
        filings13g,
        latestFilingDate: groupedFilings[0]?.lead.filingDate ?? null,
      },
    };
  }, [rawRows]);

  const filteredHolders = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return holders.filter((h) => {
      if (typeFilter === "ACTIVE_5" && !h.isActive5Pct) return false;
      if (typeFilter === "13D" && h.latest.lead.scheduleType !== "13D") return false;
      if (typeFilter === "13G" && h.latest.lead.scheduleType !== "13G") return false;
      if (q) {
        const coNames = h.latest.coFilers.map((c) => c.reportingPersonName).join(" ");
        const hay = `${h.latest.lead.reportingPersonName} ${coNames} ${h.latest.lead.form} ${h.latest.lead.reportingPersonTypes ?? ""} ${h.latest.lead.purposeSummary ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [holders, typeFilter, searchText]);

  const filteredFilings = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return filings.filter((f) => {
      if (typeFilter === "ACTIVE_5" && (f.lead.percentOfClass ?? 0) < 5.0) return false;
      if (typeFilter === "13D" && f.lead.scheduleType !== "13D") return false;
      if (typeFilter === "13G" && f.lead.scheduleType !== "13G") return false;
      if (q) {
        const coNames = f.coFilers.map((c) => c.reportingPersonName).join(" ");
        const hay = `${f.lead.reportingPersonName} ${coNames} ${f.lead.form} ${f.lead.filingDate} ${f.lead.purposeSummary ?? ""} ${f.accessionNumber}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [filings, typeFilter, searchText]);

  if (rawRows.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-1.5 bg-[#0B0E13] p-6 text-center font-mono text-xs text-slate-400">
        <div>
          No SEC Schedule 13D / 13G structured XML filings recorded for{" "}
          <span className="font-semibold text-amber-300">{bundle.company.symbol}</span> since Dec 2024.
        </div>
        <div className="text-[10px] text-slate-500">
          Schedule 13D (activist) and 13G (passive 5%+ holders) are synced automatically from SEC EDGAR XMLs.
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-[#0B0E13]">
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(
              [
                { id: "HOLDERS", label: `CURRENT HOLDERS (${holders.length})` },
                { id: "HISTORY", label: `FILING HISTORY (${filings.length})` },
              ] as { id: SubView; label: string }[]
            ).map((sv) => (
              <button
                key={sv.id}
                type="button"
                onClick={() => setSubView(sv.id)}
                className={`rounded px-1.5 py-0.5 font-semibold ${
                  subView === sv.id
                    ? "bg-amber-500 text-slate-950"
                    : "text-slate-400 hover:text-slate-100"
                }`}
              >
                {sv.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            {(
              [
                { id: "ALL", label: "ALL" },
                { id: "ACTIVE_5", label: "≥5% ACTIVE" },
                { id: "13D", label: `13D (${stats.filings13d})` },
                { id: "13G", label: `13G (${stats.filings13g})` },
              ] as { id: TypeFilter; label: string }[]
            ).map((tf) => (
              <button
                key={tf.id}
                type="button"
                onClick={() => setTypeFilter(tf.id)}
                className={`rounded px-1.5 py-0.5 font-semibold ${
                  typeFilter === tf.id
                    ? tf.id === "13D"
                      ? "bg-rose-500 text-slate-950"
                      : "bg-sky-500/80 text-slate-950"
                    : "border border-[#232A34] bg-[#07090C] text-slate-400 hover:text-slate-100"
                }`}
              >
                {tf.label}
              </button>
            ))}
          </div>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Vanguard, Buffett, 13D..."
            className="h-6 w-40 rounded border border-[#263040] bg-[#07090C] pl-6 pr-2 text-[10px] text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
          />
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 gap-1.5 border-b border-[#1D2430] bg-[#0C1016] px-2.5 py-2 font-mono sm:grid-cols-3 lg:grid-cols-6">
        <div
          className={`rounded border px-2 py-1.5 ${
            stats.active13dCount > 0
              ? "border-rose-500/45 bg-[#190F14]"
              : "border-[#232A34] bg-[#0E131B]"
          }`}
        >
          <div
            className={`text-[9px] ${
              stats.active13dCount > 0 ? "text-rose-300" : "text-slate-400"
            }`}
          >
            ACTIVIST / 13D
          </div>
          <div
            className={`mt-0.5 text-xs font-bold tabular-nums ${
              stats.active13dCount > 0 ? "text-rose-300" : "text-slate-300"
            }`}
          >
            {stats.active13dCount > 0 ? `${stats.active13dCount} ACTIVE 13D` : "NONE (13G)"}
          </div>
          <div className="text-[9px] text-slate-500">
            {stats.filings13d} 13D / {stats.filings13g} 13G filings
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
          <div className="text-[9px] text-sky-300">ACTIVE ≥5% HOLDERS</div>
          <div className="mt-0.5 text-xs font-bold tabular-nums text-sky-200">
            {stats.active5Count}
          </div>
          <div className="text-[9px] text-slate-500">
            {holders.length} total tracked entities
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
          <div className="text-[9px] text-amber-300">REPORTED ≥5% STAKE</div>
          <div className="mt-0.5 text-xs font-bold tabular-nums text-amber-200">
            {stats.total5Pct !== null ? `${stats.total5Pct.toFixed(1)}%` : "—"}
          </div>
          <div className="text-[9px] text-slate-500">Co-filers deduplicated</div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5 lg:col-span-2">
          <div className="text-[9px] text-slate-400">LARGEST DISCLOSED HOLDER</div>
          <div
            className="mt-0.5 truncate text-xs font-bold text-slate-100"
            title={stats.largest?.latest.lead.reportingPersonName ?? ""}
          >
            {stats.largest
              ? `${stats.largest.latest.lead.reportingPersonName} (${fmtPctClass(stats.largest.latest.lead.percentOfClass)})`
              : "—"}
          </div>
          <div className="text-[9px] text-slate-500">
            {stats.largest
              ? `${stats.largest.latest.lead.form} · ${fmtSharesCompact(stats.largest.latest.lead.sharesOwned)} sh`
              : "No active position"}
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0E131B] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">LATEST 13D/13G</div>
          <div className="mt-0.5 text-xs font-bold tabular-nums text-slate-200">
            {stats.latestFilingDate ?? "—"}
          </div>
          <div className="text-[9px] text-slate-500">SEC XML (Dec 2024+)</div>
        </div>
      </div>

      {/* Main Scrollable Table */}
      <div className="min-h-0 flex-1 overflow-auto">
        {subView === "HOLDERS" ? (
          <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
            <thead className="sticky top-0 z-10 bg-[#10151E] text-[9px] text-slate-400">
              <tr className="border-b border-[#232A34]">
                <th className="px-2 py-1.5 text-left">REPORTING PERSON / ENTITY</th>
                <th className="px-2 py-1.5 text-left">STATUS</th>
                <th className="px-2 py-1.5 text-right">% CLASS</th>
                <th className="px-2 py-1.5 text-right">Δ vs PRIOR</th>
                <th className="px-2 py-1.5 text-right">SHARES</th>
                <th className="px-2 py-1.5 text-right" title="Total Voting Power (Sole + Shared) as % of owned shares">
                  VOTING %
                </th>
                <th className="px-2 py-1.5 text-left">TYPE</th>
                <th className="px-2 py-1.5 text-right">FILED / EVENT</th>
                <th className="px-2 py-1.5 text-right">SEC</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181F2B]">
              {filteredHolders.map((h) => {
                const r = h.latest.lead;
                const { docUrl } = buildSecOwnershipUrl(r);
                const votePct = votingSharePct(r);
                const coCount = h.latest.coFilers.length;
                const isExpanded = expandedAcc === h.latest.accessionNumber;

                return (
                  <tr
                    key={h.entityKey}
                    className={`hover:bg-[#131924] ${h.isExited ? "opacity-60" : ""}`}
                  >
                    <td className="max-w-[260px] px-2 py-1.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-semibold text-slate-100" title={r.reportingPersonName}>
                          {r.reportingPersonName}
                        </span>
                        {coCount > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAcc(isExpanded ? null : h.latest.accessionNumber)
                            }
                            title={`Joint filing with ${coCount} co-filer(s): ${h.latest.coFilers.map((c) => c.reportingPersonName).join(", ")}`}
                            className="shrink-0 rounded border border-[#2B3544] bg-[#131922] px-1 text-[8.5px] text-slate-400 hover:text-amber-300"
                          >
                            +{coCount} co
                          </button>
                        )}
                      </div>
                      {r.purposeSummary && (
                        <div className="mt-0.5 line-clamp-2 font-sans text-[10px] text-amber-200/80">
                          Item 4: {r.purposeSummary}
                        </div>
                      )}
                      {isExpanded && coCount > 0 && (
                        <div className="mt-1 rounded border border-[#232A34] bg-[#0A0E14] px-1.5 py-1 text-[9px] text-slate-400">
                          Co-filers: {h.latest.coFilers.map((c) => `${c.reportingPersonName} (${fmtPctClass(c.percentOfClass)})`).join(" · ")}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      {h.isActive13d ? (
                        <span className="rounded border border-rose-500/50 bg-rose-500/15 px-1.5 py-0.5 text-[9px] font-bold text-rose-300">
                          13D ACTIVIST
                        </span>
                      ) : h.isExited ? (
                        <span className="rounded border border-[#2B3544] bg-[#131922] px-1.5 py-0.5 text-[9px] text-slate-400">
                          EXITED ({r.scheduleType})
                        </span>
                      ) : h.isActive5Pct ? (
                        <span className="rounded border border-sky-500/40 bg-sky-500/10 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
                          13G PASSIVE
                        </span>
                      ) : (
                        <span className="rounded border border-amber-500/35 bg-amber-500/10 px-1.5 py-0.5 text-[9px] text-amber-300">
                          &lt;5% ({r.scheduleType})
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-bold text-slate-100">
                      {fmtPctClass(r.percentOfClass)}
                    </td>
                    <td
                      className={`whitespace-nowrap px-2 py-1.5 text-right ${
                        h.deltaPct === null
                          ? "text-slate-600"
                          : h.deltaPct > 0.01
                            ? "text-emerald-400"
                            : h.deltaPct < -0.01
                              ? "text-rose-400"
                              : "text-slate-400"
                      }`}
                      title={
                        h.prev
                          ? `Prior ${h.prev.lead.form} (${h.prev.lead.filingDate}): ${fmtPctClass(h.prev.lead.percentOfClass)}`
                          : "No earlier XML filing in window"
                      }
                    >
                      {fmtDeltaPct(h.deltaPct)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-300">
                      {fmtSharesCompact(r.sharesOwned)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-400">
                      {votePct !== null ? `${votePct.toFixed(0)}%` : "—"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-slate-400">
                      {r.reportingPersonTypes ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-300">
                      <div>{r.filingDate}</div>
                      {r.eventDate && r.eventDate !== r.filingDate && (
                        <div className="text-[8.5px] text-slate-500">ev {r.eventDate}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      <a
                        href={docUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-sky-400 hover:text-sky-300 hover:underline"
                      >
                        DOC <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="w-full border-collapse font-mono text-[10px] tabular-nums">
            <thead className="sticky top-0 z-10 bg-[#10151E] text-[9px] text-slate-400">
              <tr className="border-b border-[#232A34]">
                <th className="px-2 py-1.5 text-left">FILED</th>
                <th className="px-2 py-1.5 text-left">EVENT</th>
                <th className="px-2 py-1.5 text-left">FORM</th>
                <th className="px-2 py-1.5 text-left">LEAD FILER / PURPOSE</th>
                <th className="px-2 py-1.5 text-right">% CLASS</th>
                <th className="px-2 py-1.5 text-right">SHARES</th>
                <th className="px-2 py-1.5 text-right">SOLE VOTE</th>
                <th className="px-2 py-1.5 text-right">SEC</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181F2B]">
              {filteredFilings.map((f) => {
                const r = f.lead;
                const { docUrl } = buildSecOwnershipUrl(r);
                return (
                  <tr key={f.accessionNumber} className="hover:bg-[#131924]">
                    <td className="whitespace-nowrap px-2 py-1.5 text-slate-200">{r.filingDate}</td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-slate-400">
                      {r.eventDate ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5">
                      <span
                        className={`rounded border px-1 py-0.5 text-[9px] font-semibold ${
                          r.scheduleType === "13D"
                            ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                            : "border-sky-500/40 bg-sky-500/10 text-sky-300"
                        }`}
                      >
                        {r.form.replace("SCHEDULE ", "")}
                      </span>
                    </td>
                    <td className="max-w-[280px] px-2 py-1.5">
                      <div className="truncate font-semibold text-slate-100" title={r.reportingPersonName}>
                        {r.reportingPersonName}
                        {f.coFilers.length > 0 && (
                          <span className="ml-1.5 font-normal text-slate-500">
                            (+{f.coFilers.length} co-filers)
                          </span>
                        )}
                      </div>
                      {r.purposeSummary && (
                        <div className="mt-0.5 line-clamp-2 font-sans text-[10px] text-amber-200/80">
                          {r.purposeSummary}
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold text-slate-100">
                      {fmtPctClass(r.percentOfClass)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-300">
                      {fmtSharesCompact(r.sharesOwned)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right text-slate-400">
                      {fmtSharesCompact(r.soleVotingPower)}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1.5 text-right">
                      <a
                        href={docUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 text-sky-400 hover:text-sky-300 hover:underline"
                      >
                        DOC <ExternalLink className="h-2.5 w-2.5" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
