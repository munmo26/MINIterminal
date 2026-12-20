"use client";

import { useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import EventStudyView from "@/components/terminal/EventStudyView";
import type { BenchmarkPayload, FilingRow, SymbolBundle } from "@/lib/types";

type FormFilter = "ALL" | "8-K" | "10-K" | "10-Q" | "DEF 14A";
type EventCategory =
  | "ALL"
  | "EARNINGS"
  | "CORP_GOV"
  | "MA_MAT"
  | "DEBT_CAP"
  | "ACCT_RISK"
  | "OTHER";

interface ItemMeta {
  short: string;
  title: string;
  category: Exclude<EventCategory, "ALL">;
  tone: "emerald" | "amber" | "sky" | "rose" | "purple" | "slate";
  highAlert?: boolean;
}

const ITEM_8K_MAP: Record<string, ItemMeta> = {
  "1.01": {
    short: "Material Agreement",
    title: "Entry into a Material Definitive Agreement",
    category: "MA_MAT",
    tone: "sky",
  },
  "1.02": {
    short: "Agreement Terminated",
    title: "Termination of a Material Definitive Agreement",
    category: "MA_MAT",
    tone: "amber",
  },
  "1.03": {
    short: "Bankruptcy / Receivership",
    title: "Bankruptcy or Receivership",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "1.04": {
    short: "Mine Safety",
    title: "Mine Safety — Reporting of Shutdowns and Patterns of Violations",
    category: "OTHER",
    tone: "slate",
  },
  "1.05": {
    short: "Cybersecurity Incident",
    title: "Material Cybersecurity Incidents",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "2.01": {
    short: "M&A / Asset Disposition",
    title: "Completion of Acquisition or Disposition of Assets",
    category: "MA_MAT",
    tone: "sky",
  },
  "2.02": {
    short: "Earnings Release",
    title: "Results of Operations and Financial Condition",
    category: "EARNINGS",
    tone: "emerald",
  },
  "2.03": {
    short: "Direct Debt Obligation",
    title: "Creation of a Direct Financial Obligation or Off-Balance Sheet Arrangement",
    category: "DEBT_CAP",
    tone: "purple",
  },
  "2.04": {
    short: "Debt Acceleration",
    title: "Triggering Events That Accelerate or Increase a Direct Financial Obligation",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "2.05": {
    short: "Restructuring / Exit",
    title: "Costs Associated with Exit or Disposal Activities",
    category: "MA_MAT",
    tone: "amber",
  },
  "2.06": {
    short: "Material Impairment",
    title: "Material Impairments",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "3.01": {
    short: "Delisting Notice",
    title: "Notice of Delisting or Failure to Satisfy a Continued Listing Rule",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "3.02": {
    short: "Unregistered Equity",
    title: "Unregistered Sales of Equity Securities",
    category: "DEBT_CAP",
    tone: "purple",
  },
  "3.03": {
    short: "Security Holder Rights",
    title: "Material Modification to Rights of Security Holders",
    category: "DEBT_CAP",
    tone: "amber",
  },
  "4.01": {
    short: "Auditor Change",
    title: "Changes in Registrant's Certifying Accountant",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "4.02": {
    short: "Non-Reliance / Restatement",
    title: "Non-Reliance on Previously Issued Financial Statements or Audit Report",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "5.01": {
    short: "Change in Control",
    title: "Changes in Control of Registrant",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "5.02": {
    short: "Exec / Board Change",
    title: "Departure/Election of Directors or Principal Officers; Executive Compensation",
    category: "CORP_GOV",
    tone: "amber",
  },
  "5.03": {
    short: "Charter / Bylaws",
    title: "Amendments to Articles of Incorporation or Bylaws; Change in Fiscal Year",
    category: "CORP_GOV",
    tone: "slate",
  },
  "5.04": {
    short: "Benefit Plan Blackout",
    title: "Temporary Suspension of Trading Under Registrant's Employee Benefit Plans",
    category: "CORP_GOV",
    tone: "slate",
  },
  "5.05": {
    short: "Code of Ethics",
    title: "Amendments to Code of Ethics or Waiver of a Provision",
    category: "CORP_GOV",
    tone: "slate",
  },
  "5.06": {
    short: "Shell Company Status",
    title: "Change in Shell Company Status",
    category: "CORP_GOV",
    tone: "slate",
  },
  "5.07": {
    short: "Shareholder Vote",
    title: "Submission of Matters to a Vote of Security Holders",
    category: "CORP_GOV",
    tone: "sky",
  },
  "5.08": {
    short: "Director Nominations",
    title: "Shareholder Director Nominations",
    category: "CORP_GOV",
    tone: "slate",
  },
  "6.01": {
    short: "ABS Info",
    title: "ABS Informational and Computational Material",
    category: "OTHER",
    tone: "slate",
  },
  "6.02": {
    short: "ABS Servicer/Trustee",
    title: "Change of Servicer or Trustee",
    category: "OTHER",
    tone: "slate",
  },
  "6.03": {
    short: "ABS Credit Enhancement",
    title: "Change in Credit Enhancement or Other External Support",
    category: "OTHER",
    tone: "slate",
  },
  "6.04": {
    short: "ABS Distribution Failure",
    title: "Failure to Make a Required Distribution",
    category: "ACCT_RISK",
    tone: "rose",
    highAlert: true,
  },
  "6.05": {
    short: "ABS Securities Act",
    title: "Securities Act Updating Disclosure",
    category: "OTHER",
    tone: "slate",
  },
  "7.01": {
    short: "Reg FD Disclosure",
    title: "Regulation FD Disclosure (Guidance / Presentations)",
    category: "OTHER",
    tone: "sky",
  },
  "8.01": {
    short: "Other Events",
    title: "Other Events (Dividends, Buybacks, Debt Offerings, Updates)",
    category: "OTHER",
    tone: "slate",
  },
  "9.01": {
    short: "Exhibits",
    title: "Financial Statements and Exhibits",
    category: "OTHER",
    tone: "slate",
  },
};

function getItemMeta(code: string): ItemMeta {
  const clean = code.trim();
  return (
    ITEM_8K_MAP[clean] ?? {
      short: `Item ${clean}`,
      title: `SEC Form 8-K Item ${clean}`,
      category: "OTHER",
      tone: "slate",
    }
  );
}

function toneClasses(tone: ItemMeta["tone"]): string {
  if (tone === "emerald") return "border-emerald-500/40 bg-emerald-500/15 text-emerald-300";
  if (tone === "amber") return "border-amber-500/40 bg-amber-500/15 text-amber-200";
  if (tone === "sky") return "border-sky-500/40 bg-sky-500/15 text-sky-300";
  if (tone === "rose") return "border-rose-500/50 bg-rose-500/15 text-rose-300";
  if (tone === "purple") return "border-purple-500/40 bg-purple-500/15 text-purple-300";
  return "border-[#2B3544] bg-[#131922] text-slate-300";
}

function formBadgeClasses(form: string): string {
  if (form.startsWith("10-K")) return "border-amber-500/50 bg-amber-500/15 text-amber-300";
  if (form.startsWith("10-Q")) return "border-sky-500/50 bg-sky-500/15 text-sky-300";
  if (form.startsWith("8-K")) return "border-emerald-500/40 bg-emerald-500/10 text-emerald-300";
  if (form === "DEF 14A") return "border-purple-500/40 bg-purple-500/15 text-purple-300";
  return "border-[#2B3544] bg-[#131922] text-slate-300";
}

function buildSecUrls(f: FilingRow): { docUrl: string | null; indexUrl: string } {
  const cikNum = String(Number.parseInt(f.cik, 10) || f.cik);
  const accNoDash = f.accessionNumber.replaceAll("-", "");
  const base = `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accNoDash}`;
  const indexUrl = `${base}/${f.accessionNumber}-index.htm`;
  const cleanDoc = f.primaryDocument?.trim().replace(/^\/+/, "") || null;
  const docUrl = cleanDoc ? `${base}/${cleanDoc}` : null;
  return { docUrl, indexUrl };
}

function matchesFormFilter(form: string, filter: FormFilter): boolean {
  if (filter === "ALL") return true;
  if (filter === "8-K") return form === "8-K" || form === "8-K/A";
  if (filter === "10-K") return form === "10-K" || form === "10-K/A";
  if (filter === "10-Q") return form === "10-Q" || form === "10-Q/A";
  return form === filter;
}

function hasHighAlertItem(f: FilingRow): boolean {
  return f.items.some((code) => Boolean(ITEM_8K_MAP[code.trim()]?.highAlert));
}

interface Props {
  bundle: SymbolBundle;
  benchmark?: BenchmarkPayload | null;
}

export default function CfPane({ bundle, benchmark = null }: Props) {
  const [viewMode, setViewMode] = useState<"FILINGS" | "EVENT_STUDY">("FILINGS");
  const [formFilter, setFormFilter] = useState<FormFilter>("ALL");
  const [eventCat, setEventCat] = useState<EventCategory>("ALL");
  const [searchText, setSearchText] = useState("");

  const filings = useMemo(() => bundle.filings ?? [], [bundle.filings]);

  const stats = useMemo(() => {
    let k10 = 0;
    let q10 = 0;
    let k8 = 0;
    let def14a = 0;
    let earnings8k = 0;
    let exec502 = 0;
    let highAlerts = 0;
    let latest10k: string | null = null;
    let latest10q: string | null = null;

    for (const f of filings) {
      if (f.form === "10-K" || f.form === "10-K/A") {
        k10 += 1;
        if (!latest10k) latest10k = f.filingDate;
      } else if (f.form === "10-Q" || f.form === "10-Q/A") {
        q10 += 1;
        if (!latest10q) latest10q = f.filingDate;
      } else if (f.form === "8-K" || f.form === "8-K/A") {
        k8 += 1;
        if (f.items.includes("2.02")) earnings8k += 1;
        if (f.items.includes("5.02")) exec502 += 1;
        if (hasHighAlertItem(f)) highAlerts += 1;
      } else if (f.form === "DEF 14A") {
        def14a += 1;
      }
    }

    const latest = filings[0] ?? null;
    const earliestDate = filings.length > 0 ? filings[filings.length - 1].filingDate : null;

    return {
      total: filings.length,
      k10,
      q10,
      k8,
      def14a,
      earnings8k,
      exec502,
      highAlerts,
      latest,
      latest10k,
      latest10q,
      earliestDate,
    };
  }, [filings]);

  const filtered = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return filings.filter((f) => {
      if (!matchesFormFilter(f.form, formFilter)) return false;

      if (eventCat !== "ALL") {
        if (!f.form.startsWith("8-K")) return false;
        const substantive = f.items.filter((c) => c.trim() !== "9.01");
        const pool = substantive.length > 0 ? substantive : f.items;
        const matchedCat = pool.some((c) => getItemMeta(c).category === eventCat);
        if (!matchedCat) return false;
      }

      if (q) {
        const translated = f.items
          .map((c) => {
            const m = getItemMeta(c);
            return `${c} ${m.short} ${m.title}`;
          })
          .join(" ");
        const hay =
          `${f.form} ${f.filingDate} ${f.reportDate ?? ""} ${f.accessionNumber} ${f.primaryDocument ?? ""} ${f.primaryDocDescription ?? ""} ${translated}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });
  }, [filings, formFilter, eventCat, searchText]);

  const formTabs: { id: FormFilter; label: string; count: number }[] = [
    { id: "ALL", label: "ALL", count: stats.total },
    { id: "8-K", label: "8-K EVENTS", count: stats.k8 },
    { id: "10-K", label: "10-K", count: stats.k10 },
    { id: "10-Q", label: "10-Q", count: stats.q10 },
    { id: "DEF 14A", label: "PROXY", count: stats.def14a },
  ];

  const eventTabs: { id: EventCategory; label: string }[] = [
    { id: "ALL", label: "ALL 8-K" },
    { id: "EARNINGS", label: "EARNINGS 2.02" },
    { id: "CORP_GOV", label: "EXEC/GOV 5.xx" },
    { id: "MA_MAT", label: "M&A/MAT 1.xx" },
    { id: "DEBT_CAP", label: "DEBT/CAP" },
    { id: "ACCT_RISK", label: "ALERTS 4.xx/1.05" },
    { id: "OTHER", label: "REG FD/8.01" },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      <div className="flex items-center justify-between border-b border-[#1D2430] bg-[#0D1118] px-2.5 py-1 font-mono text-[10px]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setViewMode("FILINGS")}
            className={`rounded px-2 py-0.5 font-semibold ${
              viewMode === "FILINGS"
                ? "bg-amber-500 text-slate-950"
                : "text-slate-400 hover:bg-[#161D29] hover:text-slate-100"
            }`}
          >
            FILINGS &amp; 8-K TIMELINE ({stats.total})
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
            ? "PIT Abnormal Returns & PEAD"
            : `8-K 2.02: ${stats.earnings8k} | 5.02: ${stats.exec502}`}
        </span>
      </div>
      {viewMode === "EVENT_STUDY" ? (
        <EventStudyView mode="CF" bundle={bundle} benchmark={benchmark} />
      ) : (
        <>
{/* Primary Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          {formTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setFormFilter(t.id);
                if (t.id !== "ALL" && t.id !== "8-K") setEventCat("ALL");
              }}
              className={`rounded px-1.5 py-0.5 font-semibold ${
                formFilter === t.id
                  ? "bg-amber-500 text-slate-950"
                  : "border border-[#232A34] bg-[#07090C] text-slate-400 hover:text-slate-100"
              }`}
            >
              {t.label} <span className="opacity-75">({t.count})</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="Filter item, 2.02, 5.02, date..."
              className="h-6 w-44 rounded border border-[#263040] bg-[#07090C] pl-6 pr-2 text-[10px] text-slate-100 placeholder-slate-500 focus:border-amber-500 focus:outline-none"
            />
          </div>
          <span className="text-slate-400 tabular-nums">
            {filtered.length}/{filings.length}
          </span>
        </div>
      </div>

      {/* Secondary 8-K Event Category Bar */}
      {(formFilter === "ALL" || formFilter === "8-K") && (
        <div className="flex flex-wrap items-center gap-1 border-b border-[#1A212C] bg-[#0D1117] px-2.5 py-1 font-mono text-[9.5px]">
          <span className="mr-1 text-slate-500">8-K FILTER:</span>
          {eventTabs.map((et) => (
            <button
              key={et.id}
              type="button"
              onClick={() => {
                setEventCat(et.id);
                if (et.id !== "ALL") setFormFilter("8-K");
              }}
              className={`rounded px-1.5 py-0.5 ${
                eventCat === et.id
                  ? et.id === "ACCT_RISK"
                    ? "bg-rose-500/20 font-semibold text-rose-300"
                    : "bg-sky-500/20 font-semibold text-sky-300"
                  : "text-slate-400 hover:bg-[#151C26] hover:text-slate-200"
              }`}
            >
              {et.label}
            </button>
          ))}
        </div>
      )}

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-1.5 border-b border-[#1D2430] bg-[#0C1016] px-2.5 py-2 font-mono sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">LATEST FILING</div>
          <div className="mt-0.5 text-xs font-bold text-amber-300">
            {stats.latest ? `${stats.latest.form} · ${stats.latest.filingDate}` : "—"}
          </div>
          <div className="text-[9px] text-slate-500">
            CIK {bundle.company.cik ?? "—"}
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">PERIODIC REPORTS</div>
          <div className="mt-0.5 text-xs font-bold text-slate-100">
            {stats.k10} 10-K / {stats.q10} 10-Q
          </div>
          <div className="text-[9px] text-slate-500">
            Last 10-K: {stats.latest10k ?? "—"}
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">8-K MATERIAL EVENTS</div>
          <div className="mt-0.5 text-xs font-bold text-emerald-300">{stats.k8} filings</div>
          <div className="text-[9px] text-slate-500">
            Since {stats.earliestDate ?? "—"}
          </div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">EARNINGS 8-K (2.02)</div>
          <div className="mt-0.5 text-xs font-bold text-sky-300">{stats.earnings8k} releases</div>
          <div className="text-[9px] text-slate-500">Ex-99.1 via INDEX link</div>
        </div>

        <div className="rounded border border-[#232A34] bg-[#0F1318] px-2 py-1.5">
          <div className="text-[9px] text-slate-400">EXEC / GOV (5.02)</div>
          <div className="mt-0.5 text-xs font-bold text-amber-200">{stats.exec502} filings</div>
          <div className="text-[9px] text-slate-500">Proxy DEF 14A: {stats.def14a}</div>
        </div>

        <div
          title="Count of high-alert 8-K items: 4.01 (Auditor Change), 4.02 (Restatement), 1.05 (Cybersecurity), 2.06 (Impairment), 2.04 (Debt Acceleration), 1.03/3.01/5.01"
          className={`rounded border px-2 py-1.5 ${
            stats.highAlerts > 0
              ? "border-rose-500/40 bg-rose-500/10"
              : "border-[#232A34] bg-[#0F1318]"
          }`}
        >
          <div className="text-[9px] text-slate-400">HIGH-ALERT 8-K FLAGS</div>
          <div
            className={`mt-0.5 text-xs font-bold ${
              stats.highAlerts > 0 ? "text-rose-300" : "text-emerald-400"
            }`}
          >
            {stats.highAlerts > 0 ? `${stats.highAlerts} FLAGGED` : "0 CLEAN"}
          </div>
          <div className="text-[9px] text-slate-500">4.01/4.02/1.05/2.06</div>
        </div>
      </div>

      {/* Filings Table */}
      <div className="min-h-0 flex-1 overflow-auto">
        {filtered.length === 0 ? (
          <div className="flex h-full items-center justify-center p-6 font-mono text-xs text-slate-400">
            {filings.length === 0
              ? `No SEC filings stored yet for ${bundle.company.symbol}.`
              : "No filings match the active filter or search term."}
          </div>
        ) : (
          <table className="min-w-full border-collapse text-left font-mono text-[11px] tabular-nums">
            <thead className="sticky top-0 z-10 border-b border-[#232A34] bg-[#0D1117] text-[10px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="whitespace-nowrap px-2.5 py-1.5">FILED</th>
                <th className="whitespace-nowrap px-2 py-1.5">FORM</th>
                <th className="whitespace-nowrap px-2 py-1.5">PERIOD / EVT</th>
                <th className="px-2.5 py-1.5">TRANSLATED 8-K ITEMS &amp; DOCUMENT DESCRIPTION</th>
                <th className="whitespace-nowrap px-2 py-1.5 text-center">XBRL</th>
                <th className="whitespace-nowrap px-2.5 py-1.5 text-right">SEC EDGAR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#181E27]">
              {filtered.map((f) => {
                const { docUrl, indexUrl } = buildSecUrls(f);
                const substantiveItems = f.items.filter((c) => c.trim() !== "9.01");
                const hasExhibitsOnly = f.items.length > 0 && substantiveItems.length === 0;
                const has901 = f.items.some((c) => c.trim() === "9.01");
                const isAlert = hasHighAlertItem(f);

                return (
                  <tr
                    key={f.accessionNumber}
                    className={`align-top hover:bg-[#131922] ${
                      isAlert ? "bg-rose-500/[0.04]" : ""
                    }`}
                  >
                    <td
                      title={
                        f.acceptanceDatetime
                          ? `SEC Acceptance UTC: ${f.acceptanceDatetime} | Accession: ${f.accessionNumber}`
                          : `Accession: ${f.accessionNumber}`
                      }
                      className="whitespace-nowrap px-2.5 py-1.5 text-slate-200"
                    >
                      {f.filingDate}
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${formBadgeClasses(
                          f.form
                        )}`}
                      >
                        {f.form}
                      </span>
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5 text-slate-400">
                      {f.reportDate ?? "—"}
                    </td>

                    <td className="px-2.5 py-1.5">
                      {f.items.length > 0 ? (
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            {(hasExhibitsOnly ? f.items : substantiveItems).map((code) => {
                              const meta = getItemMeta(code);
                              return (
                                <span
                                  key={code}
                                  title={`Item ${code}: ${meta.title}`}
                                  className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${toneClasses(
                                    meta.tone
                                  )}`}
                                >
                                  <span className="font-bold">{code}</span>
                                  <span className="font-sans">{meta.short}</span>
                                </span>
                              );
                            })}
                            {has901 && !hasExhibitsOnly && (
                              <span
                                title="Item 9.01: Financial Statements and Exhibits (check INDEX link for Exhibit 99.1)"
                                className="rounded border border-[#232A34] bg-[#0E131B] px-1 py-0.5 text-[9px] text-slate-500"
                              >
                                +9.01 Ex
                              </span>
                            )}
                          </div>
                          {substantiveItems.length > 0 && (
                            <div className="font-sans text-[10.5px] text-slate-400">
                              {substantiveItems
                                .map((c) => getItemMeta(c).title)
                                .join(" • ")}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="font-sans text-[11px] text-slate-300">
                          {f.form === "10-K"
                            ? "Annual Report (Audited Financial Statements & MD&A)"
                            : f.form === "10-K/A"
                              ? "Amended Annual Report (10-K/A)"
                              : f.form === "10-Q"
                                ? "Quarterly Report (Unaudited Financial Statements)"
                                : f.form === "10-Q/A"
                                  ? "Amended Quarterly Report (10-Q/A)"
                                  : f.form === "DEF 14A"
                                    ? "Definitive Proxy Statement (Board, Executive Comp & Proposals)"
                                    : f.primaryDocDescription || f.primaryDocument || "SEC Filing"}
                        </div>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-2 py-1.5 text-center">
                      {f.isXbrl ? (
                        <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1 py-0.5 text-[9px] text-sky-300">
                          iXBRL
                        </span>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>

                    <td className="whitespace-nowrap px-2.5 py-1.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {docUrl && (
                          <a
                            href={docUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`Open primary SEC document (${f.primaryDocument})`}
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
                          title="Open SEC filing index & exhibits (e.g. Exhibit 99.1 earnings release)"
                          className="inline-flex items-center gap-0.5 rounded border border-[#283140] bg-[#11161E] px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-sky-500/50 hover:text-sky-300"
                        >
                          <span>INDEX</span>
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