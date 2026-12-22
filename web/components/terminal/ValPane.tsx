"use client";

import { useMemo, useState } from "react";
import { fmtCap, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import FootballFieldView, { type LiveModelBar } from "@/components/terminal/FootballFieldView";
import type { FundamentalStatementRow, MacroSnapshot, SymbolBundle, ScreenerRow } from "@/lib/types";

type CfBasis = "FCFF_TTM" | "FCF_TTM" | "FCF_3Y_AVG";
type TerminalMethod = "GORDON" | "MULTIPLE";
type HorizonYears = 5 | 10;

interface ValUserOverrides {
  cfBasis?: CfBasis;
  horizon?: HorizonYears;
  waccPct?: string;
  growthPct?: string;
  fadeGrowth?: boolean;
  terminalMethod?: TerminalMethod;
  terminalGrowthPct?: string;
  exitMultiple?: string;
  // WACC helper explicit user assumptions
  rfPct?: string;
  erpPct?: string;
  beta?: string;
  // Financials Justified P/B assumptions
  finKePct?: string;
  finGrowthPct?: string;
}

interface ProjectionYear {
  year: number;
  growth: number;
  cf: number;
  discountFactor: number;
  pv: number;
}

interface DcfResult {
  valid: boolean;
  reason?: string;
  projections: ProjectionYear[];
  pvExplicit: number;
  terminalValue: number;
  pvTerminal: number;
  tvShareOfEv: number;
  impliedEv: number;
  impliedEquity: number;
  impliedPrice: number;
  upsidePct: number | null;
}

interface ReverseDcfResult {
  status: "OK" | "BELOW_MIN" | "ABOVE_MAX" | "INVALID";
  impliedGrowth: number | null;
  reason?: string;
}

interface Props {
  bundle: SymbolBundle;
  macroSnapshot?: MacroSnapshot;
  rows?: ScreenerRow[];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function parseFinite(raw: string, fallback: number): number {
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

function fmtSignedPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const p = v * 100;
  return `${p >= 0 ? "+" : ""}${p.toFixed(digits)}%`;
}

function calcAnnualCagr(
  rowsAsc: FundamentalStatementRow[],
  lookbackSteps: number,
  getter: (r: FundamentalStatementRow) => number | null
): number | null {
  if (rowsAsc.length <= lookbackSteps) return null;
  const endRow = rowsAsc[rowsAsc.length - 1];
  const startRow = rowsAsc[rowsAsc.length - 1 - lookbackSteps];
  const v0 = getter(startRow);
  const v1 = getter(endRow);
  if (v0 === null || v1 === null || v0 <= 0 || v1 <= 0) return null;
  const d0 = Date.parse(startRow.reportDate);
  const d1 = Date.parse(endRow.reportDate);
  const yrs = (d1 - d0) / (365.25 * 24 * 3600 * 1000);
  if (!Number.isFinite(yrs) || yrs < 0.75) return null;
  return Math.pow(v1 / v0, 1 / yrs) - 1;
}

function runDcfModel(params: {
  baseCf: number | null;
  horizon: HorizonYears;
  wacc: number;
  stage1Growth: number;
  fadeGrowth: boolean;
  terminalMethod: TerminalMethod;
  terminalGrowth: number;
  exitMultiple: number;
  netDebt: number;
  shares: number | null;
  livePrice: number | null;
}): DcfResult {
  const {
    baseCf,
    horizon,
    wacc,
    stage1Growth,
    fadeGrowth,
    terminalMethod,
    terminalGrowth,
    exitMultiple,
    netDebt,
    shares,
    livePrice,
  } = params;

  const empty = (reason: string): DcfResult => ({
    valid: false,
    reason,
    projections: [],
    pvExplicit: 0,
    terminalValue: 0,
    pvTerminal: 0,
    tvShareOfEv: 0,
    impliedEv: 0,
    impliedEquity: 0,
    impliedPrice: 0,
    upsidePct: null,
  });

  if (baseCf === null || !Number.isFinite(baseCf) || baseCf <= 0) {
    return empty("Selected cash flow base is negative or unavailable.");
  }
  if (shares === null || !Number.isFinite(shares) || shares <= 0) {
    return empty("Diluted/implied share count unavailable.");
  }
  if (!Number.isFinite(wacc) || wacc <= 0.005 || wacc >= 0.5) {
    return empty("Discount rate (WACC) must be between 0.5% and 50%.");
  }
  if (terminalMethod === "GORDON" && wacc <= terminalGrowth + 0.0025) {
    return empty("WACC must exceed terminal growth rate by at least 0.25%.");
  }
  if (terminalMethod === "MULTIPLE" && (!Number.isFinite(exitMultiple) || exitMultiple <= 0)) {
    return empty("Exit multiple must be positive.");
  }

  const projections: ProjectionYear[] = [];
  let prevCf = baseCf;
  let pvExplicit = 0;

  const fadeTargetGrowth =
    terminalMethod === "GORDON" ? terminalGrowth : Math.min(stage1Growth, 0.03);

  for (let t = 1; t <= horizon; t++) {
    const g =
      fadeGrowth && horizon > 1
        ? stage1Growth + ((fadeTargetGrowth - stage1Growth) * (t - 1)) / (horizon - 1)
        : stage1Growth;
    const cf = prevCf * (1 + g);
    const df = Math.pow(1 + wacc, t);
    const pv = cf / df;
    projections.push({ year: t, growth: g, cf, discountFactor: df, pv });
    pvExplicit += pv;
    prevCf = cf;
  }

  const cfN = projections[projections.length - 1].cf;
  const terminalValue =
    terminalMethod === "GORDON"
      ? (cfN * (1 + terminalGrowth)) / (wacc - terminalGrowth)
      : cfN * exitMultiple;
  const pvTerminal = terminalValue / Math.pow(1 + wacc, horizon);
  const impliedEv = pvExplicit + pvTerminal;
  const impliedEquity = impliedEv - netDebt;
  const impliedPrice = impliedEquity / shares;
  const tvShareOfEv = impliedEv > 0 ? pvTerminal / impliedEv : 0;
  const upsidePct =
    livePrice !== null && livePrice > 0 ? impliedPrice / livePrice - 1 : null;

  return {
    valid: Number.isFinite(impliedPrice),
    projections,
    pvExplicit,
    terminalValue,
    pvTerminal,
    tvShareOfEv,
    impliedEv,
    impliedEquity,
    impliedPrice,
    upsidePct,
  };
}

function solveReverseDcf(params: {
  baseCf: number | null;
  targetEv: number | null;
  horizon: HorizonYears;
  wacc: number;
  fadeGrowth: boolean;
  terminalMethod: TerminalMethod;
  terminalGrowth: number;
  exitMultiple: number;
  netDebt: number;
  shares: number | null;
  livePrice: number | null;
}): ReverseDcfResult {
  const { baseCf, targetEv, wacc, terminalMethod, terminalGrowth } = params;
  if (baseCf === null || baseCf <= 0) {
    return { status: "INVALID", impliedGrowth: null, reason: "Positive cash flow base required." };
  }
  if (targetEv === null || targetEv <= 0) {
    return { status: "INVALID", impliedGrowth: null, reason: "Positive live EV required." };
  }
  if (terminalMethod === "GORDON" && wacc <= terminalGrowth + 0.0025) {
    return { status: "INVALID", impliedGrowth: null, reason: "WACC must exceed terminal growth." };
  }

  const evalEv = (g1: number): number => {
    const res = runDcfModel({ ...params, stage1Growth: g1 });
    return res.valid ? res.impliedEv : Number.NaN;
  };

  let lo = -0.5;
  let hi = 1.5;
  const evLo = evalEv(lo);
  const evHi = evalEv(hi);
  if (!Number.isFinite(evLo) || !Number.isFinite(evHi)) {
    return { status: "INVALID", impliedGrowth: null, reason: "Unable to bracket EV." };
  }
  if (targetEv < evLo) {
    return { status: "BELOW_MIN", impliedGrowth: lo };
  }
  if (targetEv > evHi) {
    return { status: "ABOVE_MAX", impliedGrowth: hi };
  }

  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const evMid = evalEv(mid);
    if (evMid < targetEv) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  return { status: "OK", impliedGrowth: (lo + hi) / 2 };
}

export default function ValPane({ bundle, macroSnapshot, rows = [] }: Props) {
  const live10y = macroSnapshot?.latest?.DGS10 ?? null;
  const sym = bundle.company.symbol;
  const [overridesBySym, setOverridesBySym] = useState<Record<string, ValUserOverrides>>({});
  const [showWaccHelper, setShowWaccHelper] = useState(false);

  const overrides = overridesBySym[sym] ?? {};

  function patchOverrides(patch: Partial<ValUserOverrides>) {
    setOverridesBySym((prev) => ({
      ...prev,
      [sym]: { ...(prev[sym] ?? {}), ...patch },
    }));
  }

  function resetSymbolInputs() {
    setOverridesBySym((prev) => {
      const next = { ...prev };
      delete next[sym];
      return next;
    });
  }

  // Extract strictly real SEC + market anchors from Neon bundle
  const anchors = useMemo(() => {
    const latestDaily =
      bundle.dailySeries.length > 0
        ? bundle.dailySeries[bundle.dailySeries.length - 1]
        : null;
    const latestMet = bundle.metrics.length > 0 ? bundle.metrics[0] : null;

    const livePrice = latestDaily?.close ?? null;
    const liveDate = latestDaily?.date ?? null;
    const liveMarketCap = latestDaily?.marketCap ?? null;

    // Deduplicated annual FY rows sorted ascending
    const fyByDate = new Map<string, FundamentalStatementRow>();
    for (const r of bundle.fundamentals) {
      if (r.period === "FY") {
        fyByDate.set(r.reportDate, r);
      }
    }
    const fyAsc = Array.from(fyByDate.values()).sort((a, b) =>
      a.reportDate.localeCompare(b.reportDate)
    );
    const latestFy = fyAsc.length > 0 ? fyAsc[fyAsc.length - 1] : null;

    // Balance sheet bridge from latest SEC filing (bundle.fundamentals is report_date DESC)
    const latestBsRow =
      bundle.fundamentals.find(
        (r) => r.cashAndEquivalents !== null || r.totalDebt !== null
      ) ?? null;
    const bsDate = latestBsRow?.reportDate ?? null;

    const cashRow = bundle.fundamentals.find((r) => r.cashAndEquivalents !== null) ?? null;
    const cashVal = cashRow?.cashAndEquivalents ?? null;
    const stInvVal = cashRow?.shortTermInvestments ?? null;
    const totalCash =
      cashVal !== null ? cashVal + Math.max(stInvVal ?? 0, 0) : null;

    // Carry forward totalDebt within 400 days if latest quarterly row omitted debt
    let totalDebt: number | null = null;
    let debtDate: string | null = null;
    const bsMs = bsDate ? Date.parse(bsDate) : null;
    for (const r of bundle.fundamentals) {
      if (r.totalDebt !== null) {
        if (bsMs !== null) {
          const gapDays = Math.abs(bsMs - Date.parse(r.reportDate)) / 86400000;
          if (gapDays > 400) break;
        }
        totalDebt = r.totalDebt;
        debtDate = r.reportDate;
        break;
      }
    }

    const debtMissing = totalDebt === null;
    const cashMissing = totalCash === null;
    const netDebt = (totalDebt ?? 0) - (totalCash ?? 0);

    // Implied shares from live Market Cap / Price ensures exact EV <-> Price consistency
    const fallbackShares =
      bundle.fundamentals.find((r) => r.weightedAvgShares !== null && r.weightedAvgShares > 0)
        ?.weightedAvgShares ?? null;
    const shares =
      liveMarketCap !== null && livePrice !== null && livePrice > 0
        ? liveMarketCap / livePrice
        : fallbackShares;
    const effectiveMarketCap =
      liveMarketCap !== null
        ? liveMarketCap
        : livePrice !== null && shares !== null
          ? livePrice * shares
          : null;
    const liveEv = effectiveMarketCap !== null ? effectiveMarketCap + netDebt : null;

    // Cash flow bases (all real SEC numbers)
    const fcffTtm = latestMet?.fcffTtm ?? null;
    const fcfTtm = latestMet?.fcfTtm ?? null;

    const getFyFcf = (r: FundamentalStatementRow): number | null => {
      if (r.operatingCashFlow === null || r.capitalExpenditure === null) return null;
      return r.operatingCashFlow - Math.abs(r.capitalExpenditure);
    };

    let fcf3yAvg: number | null = null;
    if (fyAsc.length >= 3) {
      const last3 = fyAsc.slice(-3).map(getFyFcf);
      if (last3.every((v): v is number => v !== null)) {
        fcf3yAvg = (last3[0] + last3[1] + last3[2]) / 3;
      }
    }

    // Real historical CAGRs
    const rev3yCagr = calcAnnualCagr(fyAsc, 3, (r) => r.revenue);
    const rev5yCagr = calcAnnualCagr(fyAsc, 5, (r) => r.revenue);
    const fcf3yCagr = calcAnnualCagr(fyAsc, 3, getFyFcf);
    const fcf5yCagr = calcAnnualCagr(fyAsc, 5, getFyFcf);
    const sgr = latestMet?.sustainableGrowthRate ?? null;

    // Real observed WACC inputs from SEC
    let observedEtr: number | null = null;
    if (
      latestFy &&
      latestFy.pretaxIncome !== null &&
      latestFy.pretaxIncome > 0 &&
      latestFy.incomeTaxExpense !== null
    ) {
      observedEtr = clamp(latestFy.incomeTaxExpense / latestFy.pretaxIncome, 0, 0.5);
    }

    let observedKd: number | null = null;
    if (
      latestFy &&
      latestFy.interestExpense !== null &&
      latestFy.interestExpense > 0 &&
      totalDebt !== null &&
      totalDebt > 0
    ) {
      observedKd = latestFy.interestExpense / totalDebt;
    }

    const totalCap =
      effectiveMarketCap !== null && effectiveMarketCap > 0
        ? effectiveMarketCap + Math.max(totalDebt ?? 0, 0)
        : null;
    const weightEquity =
      totalCap !== null && effectiveMarketCap !== null ? effectiveMarketCap / totalCap : null;
    const weightDebt =
      totalCap !== null && totalDebt !== null && totalDebt > 0 ? totalDebt / totalCap : 0;

    return {
      latestDaily,
      latestMet,
      livePrice,
      liveDate,
      effectiveMarketCap,
      shares,
      bsDate,
      debtDate,
      totalCash,
      totalDebt,
      debtMissing,
      cashMissing,
      netDebt,
      liveEv,
      fcffTtm,
      fcfTtm,
      fcf3yAvg,
      rev3yCagr,
      rev5yCagr,
      fcf3yCagr,
      fcf5yCagr,
      sgr,
      observedEtr,
      observedKd,
      weightEquity,
      weightDebt,
    };
  }, [bundle]);

  // Financials Mode: Justified P/B (Gordon Growth for Banks & Insurers)
  if (bundle.company.isFinancial) {
    const bvps = anchors.latestMet?.bvps ?? null;
    const roe = anchors.latestMet?.roeAvg ?? anchors.latestDaily?.roe ?? null;
    const livePb = anchors.latestDaily?.pbRatio ?? null;
    const livePe = anchors.latestDaily?.peRatio ?? null;
    const sgr = anchors.sgr;

    const kePct = parseFinite(overrides.finKePct ?? "10.0", 10.0);
    const defaultFinG =
      sgr !== null
        ? clamp(sgr * 100, 1.0, Math.min(4.0, Math.max(1.0, kePct - 1.5))).toFixed(1)
        : "3.5";
    const gPct = parseFinite(overrides.finGrowthPct ?? defaultFinG, 4.0);

    const ke = kePct / 100;
    const g = gPct / 100;
    const validPb = roe !== null && bvps !== null && bvps > 0 && ke > g + 0.0025;
    const justifiedPb = validPb ? (roe - g) / (ke - g) : null;
    const fairPrice = justifiedPb !== null && bvps !== null ? justifiedPb * bvps : null;
    const upside =
      fairPrice !== null && anchors.livePrice && anchors.livePrice > 0
        ? fairPrice / anchors.livePrice - 1
        : null;

    // Reverse Justified P/B: implied Cost of Equity (Ke) at live P/B given real ROE & user g
    const impliedKe =
      livePb !== null && livePb > 0 && roe !== null ? g + (roe - g) / livePb : null;

    const finLoPx =
      roe !== null && bvps !== null && bvps > 0 && ke + 0.01 > g + 0.0025
        ? ((roe - g) / (ke + 0.01 - g)) * bvps
        : null;
    const finHiPx =
      roe !== null && bvps !== null && bvps > 0 && ke - 0.01 > g + 0.0025
        ? ((roe - g) / (ke - 0.01 - g)) * bvps
        : null;
    const finModelBar: LiveModelBar | null =
      fairPrice !== null && finLoPx !== null && finHiPx !== null && finHiPx > 0
        ? {
            label: "Justified P/B (Live)",
            sublabel: `Ke ${(kePct - 1).toFixed(1)}%–${(kePct + 1).toFixed(1)}%, g ${gPct.toFixed(1)}%`,
            low: finLoPx,
            mid: fairPrice,
            high: finHiPx,
          }
        : null;

    return (
      <div className="flex h-full flex-col overflow-auto bg-[#0B0E13] p-3">
        <div className="mb-3 rounded border border-amber-500/40 bg-amber-500/10 p-2.5 font-mono text-[11px] text-amber-200">
          <div className="font-bold">
            ENTERPRISE DCF EXEMPT — FINANCIALS SECTOR ({bundle.company.symbol})
          </div>
          <div className="mt-1 font-sans text-[11px] text-slate-300">
            Free cash flow and net-debt bridges are structurally invalid for banks and insurers
            where debt is an operating input. Below is the standard{" "}
            <strong className="text-amber-300">Justified P/B Excess-Return Model</strong> anchored
            to live Neon BVPS, ROE, and Market P/B.
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono">
            <div className="text-[9px] text-slate-400">LIVE PRICE ({anchors.liveDate ?? "—"})</div>
            <div className="mt-0.5 text-base font-bold text-slate-100">
              {fmtPrice(anchors.livePrice)}
            </div>
            <div className="text-[10px] text-slate-500">
              MCAP {fmtCap(anchors.effectiveMarketCap)}
            </div>
          </div>
          <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono">
            <div className="text-[9px] text-slate-400">BOOK VALUE / SH (BVPS)</div>
            <div className="mt-0.5 text-base font-bold text-sky-300">{fmtPrice(bvps)}</div>
            <div className="text-[10px] text-slate-500">LIVE P/B {fmtNum(livePb, "x", 2)}</div>
          </div>
          <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono">
            <div className="text-[9px] text-slate-400">ROE (AVG EQUITY)</div>
            <div className="mt-0.5 text-base font-bold text-emerald-400">{fmtPct(roe)}</div>
            <div className="text-[10px] text-slate-500">LIVE P/E {fmtNum(livePe, "x", 1)}</div>
          </div>
          <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono">
            <div className="text-[9px] text-slate-400">SUSTAINABLE GROWTH (SGR)</div>
            <div className="mt-0.5 text-base font-bold text-amber-300">{fmtPct(sgr)}</div>
            <div className="text-[10px] text-slate-500">
              PAYOUT {fmtPct(anchors.latestMet?.dividendPayoutRatio)}
            </div>
          </div>
        </div>

        <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
          <div className="rounded border border-[#232A34] bg-[#0F1318] p-3 font-mono text-[11px]">
            <div className="mb-2 text-[10px] font-bold text-amber-300">
              USER ASSUMPTIONS — JUSTIFIED P/B = (ROE − g) / (Ke − g)
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[10px] text-slate-400">Cost of Equity Ke (%)</span>
                <input
                  type="number"
                  step="0.25"
                  min="4"
                  max="25"
                  value={overrides.finKePct ?? "10.0"}
                  onChange={(e) => patchOverrides({ finKePct: e.target.value })}
                  className="w-full rounded border border-[#283140] bg-[#07090C] px-2 py-1 text-right text-amber-200 focus:border-amber-500 focus:outline-none"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-slate-400">Long-Run Growth g (%)</span>
                <input
                  type="number"
                  step="0.25"
                  min="0"
                  max="15"
                  value={overrides.finGrowthPct ?? defaultFinG}
                  onChange={(e) => patchOverrides({ finGrowthPct: e.target.value })}
                  className="w-full rounded border border-[#283140] bg-[#07090C] px-2 py-1 text-right text-amber-200 focus:border-amber-500 focus:outline-none"
                />
              </label>
            </div>
          </div>

          <div className="rounded border border-[#232A34] bg-[#0F1318] p-3 font-mono text-[11px]">
            <div className="mb-2 text-[10px] font-bold text-sky-300">
              MODEL OUTPUT &amp; MARKET-IMPLIED Ke
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <div className="text-[9px] text-slate-400">JUSTIFIED P/B</div>
                <div className="text-sm font-bold text-slate-100">
                  {justifiedPb !== null ? `${justifiedPb.toFixed(2)}x` : "—"}
                </div>
              </div>
              <div>
                <div className="text-[9px] text-slate-400">IMPLIED PRICE</div>
                <div className="text-sm font-bold text-amber-300">{fmtPrice(fairPrice)}</div>
                <div
                  className={`text-[10px] ${
                    upside === null
                      ? "text-slate-500"
                      : upside >= 0
                        ? "text-emerald-400"
                        : "text-rose-400"
                  }`}
                >
                  {fmtSignedPct(upside)}
                </div>
              </div>
              <div>
                <div className="text-[9px] text-slate-400">IMPLIED Ke AT LIVE P/B</div>
                <div className="text-sm font-bold text-sky-300">{fmtPct(impliedKe)}</div>
                <div className="text-[10px] text-slate-500">at g={gPct.toFixed(1)}%</div>
              </div>
            </div>
          </div>
        </div>
        <FootballFieldView
          bundle={bundle}
          rows={rows}
          livePrice={anchors.livePrice}
          netDebt={0}
          shares={anchors.shares}
          liveModelBar={finModelBar}
        />
      </div>
    );
  }

  // Non-Financials: resolve cash flow basis & transparent defaults
  const defaultBasis: CfBasis =
    anchors.fcffTtm !== null && anchors.fcffTtm > 0
      ? "FCFF_TTM"
      : anchors.fcfTtm !== null && anchors.fcfTtm > 0
        ? "FCF_TTM"
        : anchors.fcf3yAvg !== null && anchors.fcf3yAvg > 0
          ? "FCF_3Y_AVG"
          : "FCF_TTM";

  const cfBasis: CfBasis = overrides.cfBasis ?? defaultBasis;
  const baseCf =
    cfBasis === "FCFF_TTM"
      ? anchors.fcffTtm
      : cfBasis === "FCF_3Y_AVG"
        ? anchors.fcf3yAvg
        : anchors.fcfTtm;

  const horizon: HorizonYears = overrides.horizon ?? 5;
  const fadeGrowth = overrides.fadeGrowth ?? true;
  const terminalMethod: TerminalMethod = overrides.terminalMethod ?? "GORDON";

  const defaultGrowthNum =
    anchors.rev3yCagr !== null ? clamp(anchors.rev3yCagr * 100, -5, 25) : 8.0;
  const growthOrigin =
    overrides.growthPct !== undefined
      ? "USER"
      : anchors.rev3yCagr !== null
        ? "REV 3Y CAGR"
        : "DEFAULT 8%";

  const defaultExitMult =
    anchors.liveEv !== null && baseCf !== null && baseCf > 0
      ? clamp(anchors.liveEv / baseCf, 8, 30)
      : 15.0;

  const waccStr = overrides.waccPct ?? "9.0";
  const growthStr = overrides.growthPct ?? defaultGrowthNum.toFixed(1);
  const termGStr = overrides.terminalGrowthPct ?? "2.5";
  const exitMultStr = overrides.exitMultiple ?? defaultExitMult.toFixed(1);

  const wacc = parseFinite(waccStr, 9.0) / 100;
  const stage1Growth = parseFinite(growthStr, defaultGrowthNum) / 100;
  const terminalGrowth = parseFinite(termGStr, 2.5) / 100;
  const exitMultiple = parseFinite(exitMultStr, defaultExitMult);

  // Bottom-Up WACC calculation (explicit CAPM assumptions + real SEC debt/tax weights)
  const defaultRfNum = live10y && Number.isFinite(live10y.value) ? live10y.value : 4.25;
  const rfStr = overrides.rfPct ?? defaultRfNum.toFixed(2);
  const erpStr = overrides.erpPct ?? "5.00";
  const betaStr = overrides.beta ?? "1.00";
  const rf = parseFinite(rfStr, defaultRfNum) / 100;
  const erp = parseFinite(erpStr, 5.0) / 100;
  const beta = parseFinite(betaStr, 1.0);
  const keCalc = rf + beta * erp;
  const etrUsed = anchors.observedEtr ?? 0.21;
  const kdPreTax = anchors.observedKd ?? rf + 0.015;
  const kdAfterTax = kdPreTax * (1 - etrUsed);
  const wE = anchors.weightEquity ?? 1;
  const wD = anchors.weightDebt;
  const computedWacc = wE * keCalc + wD * kdAfterTax;

  // Primary DCF evaluation
  const dcf = runDcfModel({
    baseCf,
    horizon,
    wacc,
    stage1Growth,
    fadeGrowth,
    terminalMethod,
    terminalGrowth,
    exitMultiple,
    netDebt: anchors.netDebt,
    shares: anchors.shares,
    livePrice: anchors.livePrice,
  });

  // Reverse DCF evaluation (solving implied Stage-1 growth for Live EV)
  const revDcf = solveReverseDcf({
    baseCf,
    targetEv: anchors.liveEv,
    horizon,
    wacc,
    fadeGrowth,
    terminalMethod,
    terminalGrowth,
    exitMultiple,
    netDebt: anchors.netDebt,
    shares: anchors.shares,
    livePrice: anchors.livePrice,
  });

  // 5x5 Sensitivity Matrix (WACC rows x Terminal Growth or Exit Multiple cols)
  const waccSteps = [-0.01, -0.005, 0, 0.005, 0.01].map((d) => wacc + d);
  const colSteps =
    terminalMethod === "GORDON"
      ? [-0.01, -0.005, 0, 0.005, 0.01].map((d) => terminalGrowth + d)
      : [-4, -2, 0, 2, 4].map((d) => Math.max(2, exitMultiple + d));

  const liveEvToCf =
    anchors.liveEv !== null && baseCf !== null && baseCf > 0
      ? anchors.liveEv / baseCf
      : null;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E13]">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Cash Flow Basis */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(
              [
                { id: "FCFF_TTM", label: "FCFF TTM", val: anchors.fcffTtm },
                { id: "FCF_TTM", label: "FCF TTM", val: anchors.fcfTtm },
                { id: "FCF_3Y_AVG", label: "3Y AVG FCF", val: anchors.fcf3yAvg },
              ] as { id: CfBasis; label: string; val: number | null }[]
            ).map((opt) => {
              const disabled = opt.val === null;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={disabled}
                  onClick={() => patchOverrides({ cfBasis: opt.id })}
                  className={`rounded px-1.5 py-0.5 font-semibold ${
                    cfBasis === opt.id
                      ? "bg-amber-500 text-slate-950"
                      : disabled
                        ? "cursor-not-allowed text-slate-600"
                        : "text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Forecast Horizon */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {([5, 10] as HorizonYears[]).map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => patchOverrides({ horizon: h })}
                className={`rounded px-1.5 py-0.5 ${
                  horizon === h ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {h}Y
              </button>
            ))}
          </div>

          {/* Terminal Value Method */}
          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(
              [
                { id: "GORDON", label: "GORDON g" },
                { id: "MULTIPLE", label: "EXIT EV/CF" },
              ] as { id: TerminalMethod; label: string }[]
            ).map((tm) => (
              <button
                key={tm.id}
                type="button"
                onClick={() => patchOverrides({ terminalMethod: tm.id })}
                className={`rounded px-1.5 py-0.5 ${
                  terminalMethod === tm.id
                    ? "bg-sky-500/20 text-sky-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {tm.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            title="Linearly fade Stage-1 growth toward terminal growth rate over the forecast horizon"
            onClick={() => patchOverrides({ fadeGrowth: !fadeGrowth })}
            className={`rounded border px-1.5 py-0.5 ${
              fadeGrowth
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-[#232A34] bg-[#07090C] text-slate-400"
            }`}
          >
            FADE {fadeGrowth ? "ON" : "OFF"}
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          {live10y && (
            <button
              type="button"
              title={`Live US 10Y Treasury DGS10 (${live10y.value.toFixed(2)}% on ${live10y.date}) → click to apply bottom-up WACC ${(computedWacc * 100).toFixed(2)}%`}
              onClick={() => patchOverrides({ waccPct: (computedWacc * 100).toFixed(2) })}
              className="rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-200 hover:bg-amber-500/20"
            >
              10Y {live10y.value.toFixed(2)}% → WACC {(computedWacc * 100).toFixed(1)}%
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowWaccHelper((v) => !v)}
            className={`rounded border px-2 py-0.5 ${
              showWaccHelper
                ? "border-sky-500/50 bg-sky-500/15 text-sky-200"
                : "border-[#283140] bg-[#11161E] text-slate-300 hover:border-amber-500/50"
            }`}
          >
            WACC HELPER
          </button>
          <button
            type="button"
            onClick={resetSymbolInputs}
            className="rounded border border-[#283140] bg-[#11161E] px-2 py-0.5 text-slate-400 hover:text-amber-300"
          >
            RESET
          </button>
        </div>
      </div>

      {/* Main Scrollable Content */}
      <div className="min-h-0 flex-1 overflow-auto p-2.5">
        <div className="space-y-3">
          {/* Top KPI Strip: Intrinsic Value, Live Price, Reverse DCF, EV Bridge */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">DCF INTRINSIC / SH</div>
              <div className="mt-0.5 text-base font-bold text-amber-300">
                {dcf.valid ? fmtPrice(dcf.impliedPrice) : "—"}
              </div>
              <div
                className={`text-[10px] font-semibold ${
                  !dcf.valid || dcf.upsidePct === null
                    ? "text-slate-500"
                    : dcf.upsidePct >= 0
                      ? "text-emerald-400"
                      : "text-rose-400"
                }`}
              >
                {dcf.valid ? `${fmtSignedPct(dcf.upsidePct)} vs LIVE` : "INVALID INPUTS"}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">LIVE PRICE ({anchors.liveDate ?? "—"})</div>
              <div className="mt-0.5 text-base font-bold text-slate-100">
                {fmtPrice(anchors.livePrice)}
              </div>
              <div className="text-[10px] text-slate-500">
                MCAP {fmtCap(anchors.effectiveMarketCap)}
              </div>
            </div>

            <div
              title="Annual Stage-1 cash flow growth rate required to justify today's live Enterprise Value under your WACC and terminal assumptions"
              className="rounded border border-sky-500/30 bg-[#0E141D] p-2 font-mono"
            >
              <div className="text-[9px] text-sky-300">REVERSE DCF IMPLIED g</div>
              <div className="mt-0.5 text-base font-bold text-sky-200">
                {revDcf.status === "OK" && revDcf.impliedGrowth !== null
                  ? fmtSignedPct(revDcf.impliedGrowth)
                  : revDcf.status === "BELOW_MIN"
                    ? "<-50%"
                    : revDcf.status === "ABOVE_MAX"
                      ? ">+150%"
                      : "—"}
              </div>
              <div className="text-[10px] text-slate-400">
                {revDcf.status === "OK" &&
                revDcf.impliedGrowth !== null &&
                anchors.rev3yCagr !== null
                  ? `${fmtSignedPct(revDcf.impliedGrowth - anchors.rev3yCagr)} vs REV 3Y`
                  : `${horizon}Y ${fadeGrowth ? "FADE" : "CONST"}`}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">BASE CF ({cfBasis.replaceAll("_", " ")})</div>
              <div
                className={`mt-0.5 text-base font-bold ${
                  baseCf !== null && baseCf < 0 ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {fmtCap(baseCf)}
              </div>
              <div className="text-[10px] text-slate-500">
                LIVE EV/CF {liveEvToCf !== null ? `${liveEvToCf.toFixed(1)}x` : "—"}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">NET DEBT ({anchors.bsDate ?? "—"})</div>
              <div className="mt-0.5 text-base font-bold text-slate-200">
                {fmtCap(anchors.netDebt)}
              </div>
              <div className="truncate text-[10px] text-slate-500">
                D {fmtCap(anchors.totalDebt)} / C {fmtCap(anchors.totalCash)}
              </div>
            </div>

            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2 font-mono">
              <div className="text-[9px] text-slate-400">IMPLIED EV / TV SHARE</div>
              <div className="mt-0.5 text-base font-bold text-slate-200">
                {dcf.valid ? fmtCap(dcf.impliedEv) : "—"}
              </div>
              <div className="text-[10px] text-slate-500">
                TV {dcf.valid ? `${(dcf.tvShareOfEv * 100).toFixed(0)}% of EV` : "—"}
              </div>
            </div>
          </div>

          {/* Warnings for missing debt or proxy FCF */}
          {(anchors.debtMissing || cfBasis !== "FCFF_TTM") && (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
              {cfBasis !== "FCFF_TTM" && (
                <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-amber-200">
                  NOTE: Using levered FCF as unlevered CF proxy (FCFF TTM unavailable or unselected).
                </span>
              )}
              {anchors.debtMissing && (
                <span className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-rose-300">
                  DEBT N/A IN LATEST 400D — Net Debt reflects cash only.
                </span>
              )}
            </div>
          )}

          {/* Optional Bottom-Up WACC Helper */}
          {showWaccHelper && (
            <div className="rounded border border-sky-500/30 bg-[#0D131C] p-2.5 font-mono text-[10px]">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-sky-300">
                  BOTTOM-UP WACC HELPER (REAL SEC WEIGHTS + USER CAPM ASSUMPTIONS)
                </span>
                <button
                  type="button"
                  onClick={() => patchOverrides({ waccPct: (computedWacc * 100).toFixed(2) })}
                  className="rounded bg-sky-500 px-2 py-0.5 font-bold text-slate-950 hover:bg-sky-400"
                >
                  APPLY {(computedWacc * 100).toFixed(2)}% TO DCF
                </button>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-6">
                <label className="space-y-0.5">
                  <span className="text-slate-400">
                    {overrides.rfPct !== undefined
                      ? "Rf % (User)"
                      : live10y
                        ? `Rf % (10Y ${live10y.date.slice(5)})`
                        : "Rf % (Default)"}
                  </span>
                  <input
                    type="number"
                    step="0.1"
                    value={rfStr}
                    onChange={(e) => patchOverrides({ rfPct: e.target.value })}
                    className="w-full rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-slate-400">ERP % (User)</span>
                  <input
                    type="number"
                    step="0.25"
                    value={erpStr}
                    onChange={(e) => patchOverrides({ erpPct: e.target.value })}
                    className="w-full rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <label className="space-y-0.5">
                  <span className="text-slate-400">Beta (User)</span>
                  <input
                    type="number"
                    step="0.05"
                    value={betaStr}
                    onChange={(e) => patchOverrides({ beta: e.target.value })}
                    className="w-full rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-sky-400 focus:outline-none"
                  />
                </label>
                <div className="rounded border border-[#1E2633] bg-[#0A0E14] px-2 py-1">
                  <div className="text-[9px] text-slate-400">Ke / wE (REAL)</div>
                  <div className="text-slate-200">
                    {(keCalc * 100).toFixed(2)}% / {(wE * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded border border-[#1E2633] bg-[#0A0E14] px-2 py-1">
                  <div className="text-[9px] text-slate-400">
                    Kd(AT) / wD ({anchors.observedKd !== null ? "SEC" : "Rf+1.5%"})
                  </div>
                  <div className="text-slate-200">
                    {(kdAfterTax * 100).toFixed(2)}% / {(wD * 100).toFixed(1)}%
                  </div>
                </div>
                <div className="rounded border border-[#1E2633] bg-[#0A0E14] px-2 py-1">
                  <div className="text-[9px] text-slate-400">
                    ETR ({anchors.observedEtr !== null ? "SEC FY" : "21% FALLBACK"})
                  </div>
                  <div className="text-sky-300">
                    {(etrUsed * 100).toFixed(1)}% → WACC {(computedWacc * 100).toFixed(2)}%
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Assumptions Controls + Reverse DCF vs Real History */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* Left: Explicit User Assumptions */}
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono text-[11px] lg:col-span-5">
              <div className="mb-2 flex items-center justify-between text-[10px]">
                <span className="font-bold text-amber-300">EXPLICIT DCF ASSUMPTIONS</span>
                <span className="text-slate-500">GROWTH INIT: {growthOrigin}</span>
              </div>

              <div className="space-y-2.5">
                {/* WACC */}
                <div>
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-slate-300">Discount Rate (WACC %)</span>
                    <input
                      type="number"
                      step="0.25"
                      min="2"
                      max="25"
                      value={waccStr}
                      onChange={(e) => patchOverrides({ waccPct: e.target.value })}
                      className="w-16 rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <input
                    type="range"
                    min="4"
                    max="18"
                    step="0.25"
                    value={clamp(wacc * 100, 4, 18)}
                    onChange={(e) => patchOverrides({ waccPct: e.target.value })}
                    className="mt-1 h-1 w-full cursor-pointer accent-amber-500"
                  />
                </div>

                {/* Stage 1 Growth */}
                <div>
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="text-slate-300">
                      Stage-1 Annual Growth ({fadeGrowth ? "Yr 1 Start" : `Yr 1-${horizon}`} %)
                    </span>
                    <input
                      type="number"
                      step="0.5"
                      min="-30"
                      max="60"
                      value={growthStr}
                      onChange={(e) => patchOverrides({ growthPct: e.target.value })}
                      className="w-16 rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-amber-500 focus:outline-none"
                    />
                  </div>
                  <input
                    type="range"
                    min="-10"
                    max="35"
                    step="0.5"
                    value={clamp(stage1Growth * 100, -10, 35)}
                    onChange={(e) => patchOverrides({ growthPct: e.target.value })}
                    className="mt-1 h-1 w-full cursor-pointer accent-amber-500"
                  />
                  {/* Real SEC Growth Anchors */}
                  <div className="mt-1.5 flex flex-wrap gap-1 text-[9px]">
                    {anchors.rev3yCagr !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          patchOverrides({ growthPct: (anchors.rev3yCagr! * 100).toFixed(1) })
                        }
                        className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/60 hover:text-amber-300"
                      >
                        Rev 3Y {fmtSignedPct(anchors.rev3yCagr)}
                      </button>
                    )}
                    {anchors.rev5yCagr !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          patchOverrides({ growthPct: (anchors.rev5yCagr! * 100).toFixed(1) })
                        }
                        className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/60 hover:text-amber-300"
                      >
                        Rev 5Y {fmtSignedPct(anchors.rev5yCagr)}
                      </button>
                    )}
                    {anchors.fcf3yCagr !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          patchOverrides({ growthPct: (anchors.fcf3yCagr! * 100).toFixed(1) })
                        }
                        className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/60 hover:text-amber-300"
                      >
                        FCF 3Y {fmtSignedPct(anchors.fcf3yCagr)}
                      </button>
                    )}
                    {anchors.sgr !== null && (
                      <button
                        type="button"
                        onClick={() =>
                          patchOverrides({ growthPct: (anchors.sgr! * 100).toFixed(1) })
                        }
                        className="rounded border border-[#283140] bg-[#0A0E14] px-1.5 py-0.5 text-slate-300 hover:border-amber-500/60 hover:text-amber-300"
                      >
                        SGR {fmtSignedPct(anchors.sgr)}
                      </button>
                    )}
                  </div>
                </div>

                {/* Terminal Parameter */}
                {terminalMethod === "GORDON" ? (
                  <div>
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-slate-300">Terminal Perpetuity Growth (g %)</span>
                      <input
                        type="number"
                        step="0.25"
                        min="0"
                        max="6"
                        value={termGStr}
                        onChange={(e) => patchOverrides({ terminalGrowthPct: e.target.value })}
                        className="w-16 rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="5"
                      step="0.25"
                      value={clamp(terminalGrowth * 100, 0, 5)}
                      onChange={(e) => patchOverrides({ terminalGrowthPct: e.target.value })}
                      className="mt-1 h-1 w-full cursor-pointer accent-sky-400"
                    />
                  </div>
                ) : (
                  <div>
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-slate-300">Terminal Exit Multiple (EV / CF x)</span>
                      <input
                        type="number"
                        step="0.5"
                        min="4"
                        max="60"
                        value={exitMultStr}
                        onChange={(e) => patchOverrides({ exitMultiple: e.target.value })}
                        className="w-16 rounded border border-[#283140] bg-[#07090C] px-1.5 py-0.5 text-right text-amber-200 focus:border-amber-500 focus:outline-none"
                      />
                    </div>
                    <input
                      type="range"
                      min="6"
                      max="40"
                      step="0.5"
                      value={clamp(exitMultiple, 6, 40)}
                      onChange={(e) => patchOverrides({ exitMultiple: e.target.value })}
                      className="mt-1 h-1 w-full cursor-pointer accent-sky-400"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Right: 5x5 Sensitivity Matrix */}
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono lg:col-span-7">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[10px]">
                <span className="font-bold text-slate-200">
                  SENSITIVITY MATRIX: WACC vs{" "}
                  {terminalMethod === "GORDON" ? "TERMINAL GROWTH (g)" : "EXIT MULTIPLE (EV/CF)"}
                </span>
                <span className="text-slate-500">
                  LIVE {fmtPrice(anchors.livePrice)} (GREEN = UPSIDE)
                </span>
              </div>

              {!dcf.valid ? (
                <div className="flex h-36 items-center justify-center text-xs text-rose-300">
                  {dcf.reason}
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[10px] tabular-nums">
                    <thead>
                      <tr className="border-b border-[#232A34] text-slate-400">
                        <th className="px-1.5 py-1 text-left">WACC \ {terminalMethod === "GORDON" ? "g" : "EXIT"}</th>
                        {colSteps.map((cVal, ci) => (
                          <th
                            key={ci}
                            className={`px-1.5 py-1 text-center ${
                              ci === 2 ? "text-amber-300" : "text-slate-300"
                            }`}
                          >
                            {terminalMethod === "GORDON"
                              ? `${(cVal * 100).toFixed(1)}%`
                              : `${cVal.toFixed(1)}x`}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#181E27]">
                      {waccSteps.map((wVal, ri) => (
                        <tr key={ri}>
                          <td
                            className={`px-1.5 py-1.5 font-semibold ${
                              ri === 2 ? "text-amber-300" : "text-slate-300"
                            }`}
                          >
                            {(wVal * 100).toFixed(1)}%
                          </td>
                          {colSteps.map((cVal, ci) => {
                            const cellDcf = runDcfModel({
                              baseCf,
                              horizon,
                              wacc: wVal,
                              stage1Growth,
                              fadeGrowth,
                              terminalMethod,
                              terminalGrowth:
                                terminalMethod === "GORDON" ? cVal : terminalGrowth,
                              exitMultiple:
                                terminalMethod === "MULTIPLE" ? cVal : exitMultiple,
                              netDebt: anchors.netDebt,
                              shares: anchors.shares,
                              livePrice: anchors.livePrice,
                            });
                            const isCenter = ri === 2 && ci === 2;
                            if (!cellDcf.valid || cellDcf.impliedPrice <= 0) {
                              return (
                                <td
                                  key={ci}
                                  className="border border-[#0B0E13] bg-[#0A0D12] px-1.5 py-1.5 text-center text-slate-600"
                                >
                                  N/A
                                </td>
                              );
                            }
                            const up = cellDcf.upsidePct ?? 0;
                            const bg =
                              up >= 0.15
                                ? "bg-emerald-500/20 text-emerald-200"
                                : up >= 0
                                  ? "bg-emerald-500/10 text-emerald-300"
                                  : up > -0.15
                                    ? "bg-amber-500/10 text-amber-200"
                                    : "bg-rose-500/15 text-rose-300";
                            return (
                              <td
                                key={ci}
                                className={`border px-1.5 py-1 text-center ${bg} ${
                                  isCenter
                                    ? "border-amber-400 ring-1 ring-amber-400/60"
                                    : "border-[#0B0E13]"
                                }`}
                              >
                                <div className="font-semibold">
                                  {fmtPrice(cellDcf.impliedPrice)}
                                </div>
                                <div className="text-[9px] opacity-80">
                                  {fmtSignedPct(cellDcf.upsidePct, 0)}
                                </div>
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

          {(() => {
            const dcfBear = runDcfModel({
                              baseCf,
                              horizon,
                              
              wacc: wacc + 0.01,
              stage1Growth: stage1Growth - 0.01,
              fadeGrowth,
              terminalMethod,
              terminalGrowth,
              exitMultiple: Math.max(1, exitMultiple - 2),
              netDebt: anchors.netDebt,
              shares: anchors.shares,
              livePrice: anchors.livePrice,
            });
            const dcfBase = runDcfModel({
                              baseCf,
                              horizon,
                              
              wacc,
              stage1Growth,
              fadeGrowth,
              terminalMethod,
              terminalGrowth,
              exitMultiple,
              netDebt: anchors.netDebt,
              shares: anchors.shares,
              livePrice: anchors.livePrice,
            });
            const dcfBull = runDcfModel({
                              baseCf,
                              horizon,
                              
              wacc: Math.max(0.02, wacc - 0.01),
              stage1Growth: stage1Growth + 0.01,
              fadeGrowth,
              terminalMethod,
              terminalGrowth,
              exitMultiple: exitMultiple + 2,
              netDebt: anchors.netDebt,
              shares: anchors.shares,
              livePrice: anchors.livePrice,
            });
            const liveModelBar: LiveModelBar | null =
              dcfBase.valid && dcfBase.impliedPrice > 0
                ? {
                    label: "Live DCF Model",
                    sublabel: `WACC ${(wacc * 100).toFixed(1)}% ±1%, g ${(stage1Growth * 100).toFixed(1)}% ±1%`,
                    low:
                      dcfBear.valid && dcfBear.impliedPrice > 0
                        ? dcfBear.impliedPrice
                        : dcfBase.impliedPrice * 0.85,
                    mid: dcfBase.impliedPrice,
                    high:
                      dcfBull.valid && dcfBull.impliedPrice > 0
                        ? dcfBull.impliedPrice
                        : dcfBase.impliedPrice * 1.15,
                  }
                : null;
            return (
              <div className="mb-3">
                <FootballFieldView
                  bundle={bundle}
                  rows={rows}
                  livePrice={anchors.livePrice}
                  netDebt={anchors.netDebt}
                  shares={anchors.shares}
                  liveModelBar={liveModelBar}
                />
              </div>
            );
          })()}

          {/* Bottom Row: Projection Schedule + Reverse DCF Benchmark Comparison */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
            {/* Explicit Forecast Schedule & EV -> Equity Bridge */}
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono lg:col-span-7">
              <div className="mb-1.5 flex items-center justify-between text-[10px]">
                <span className="font-bold text-slate-200">
                  EXPLICIT {horizon}-YEAR CASH FLOW PROJECTION &amp; EV BRIDGE
                </span>
                <span className="text-slate-500">
                  SHARES {anchors.shares ? `${(anchors.shares / 1e6).toFixed(1)}M` : "—"}
                </span>
              </div>

              {dcf.valid ? (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-[10px] tabular-nums">
                    <thead>
                      <tr className="border-b border-[#232A34] bg-[#131820] text-slate-400">
                        <th className="px-2 py-1 text-left">YEAR</th>
                        <th className="px-2 py-1 text-right">GROWTH</th>
                        <th className="px-2 py-1 text-right">PROJECTED CF</th>
                        <th className="px-2 py-1 text-right">DISC. FACTOR</th>
                        <th className="px-2 py-1 text-right">PV OF CF</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#181E27]">
                      {dcf.projections.map((p) => (
                        <tr key={p.year} className="hover:bg-[#141A24]">
                          <td className="px-2 py-1 text-slate-300">Year {p.year}</td>
                          <td className="px-2 py-1 text-right text-sky-300">
                            {fmtSignedPct(p.growth)}
                          </td>
                          <td className="px-2 py-1 text-right text-slate-100">{fmtCap(p.cf)}</td>
                          <td className="px-2 py-1 text-right text-slate-400">
                            {p.discountFactor.toFixed(3)}x
                          </td>
                          <td className="px-2 py-1 text-right text-emerald-300">{fmtCap(p.pv)}</td>
                        </tr>
                      ))}
                      <tr className="bg-[#11161F] text-slate-200">
                        <td className="px-2 py-1 font-semibold">Terminal Value</td>
                        <td className="px-2 py-1 text-right text-slate-400">
                          {terminalMethod === "GORDON"
                            ? `g=${(terminalGrowth * 100).toFixed(1)}%`
                            : `${exitMultiple.toFixed(1)}x`}
                        </td>
                        <td className="px-2 py-1 text-right">{fmtCap(dcf.terminalValue)}</td>
                        <td className="px-2 py-1 text-right text-slate-400">
                          {Math.pow(1 + wacc, horizon).toFixed(3)}x
                        </td>
                        <td className="px-2 py-1 text-right font-semibold text-amber-300">
                          {fmtCap(dcf.pvTerminal)}
                        </td>
                      </tr>
                      <tr className="border-t border-[#2D3748] bg-[#131820] font-semibold">
                        <td className="px-2 py-1 text-slate-300" colSpan={4}>
                          IMPLIED EV ({fmtCap(dcf.pvExplicit)} + {fmtCap(dcf.pvTerminal)}) − NET DEBT (
                          {fmtCap(anchors.netDebt)}) = IMPLIED EQUITY
                        </td>
                        <td className="px-2 py-1 text-right text-amber-300">
                          {fmtCap(dcf.impliedEquity)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-6 text-center text-xs text-slate-500">{dcf.reason}</div>
              )}
            </div>

            {/* Reverse DCF vs Real SEC Historical Growth */}
            <div className="rounded border border-[#232A34] bg-[#0F1318] p-2.5 font-mono lg:col-span-5">
              <div className="mb-1.5 text-[10px] font-bold text-sky-300">
                REVERSE DCF vs REAL SEC GROWTH HISTORY
              </div>
              <div className="mb-2 font-sans text-[11px] text-slate-400">
                What annual cash-flow growth rate is today{"'"}s{" "}
                <strong className="text-slate-200">{fmtCap(anchors.liveEv)}</strong> live EV pricing
                in at <strong className="text-slate-200">{(wacc * 100).toFixed(1)}%</strong> WACC?
              </div>

              <div className="space-y-1.5 text-[11px] tabular-nums">
                {[
                  {
                    label: "Market-Implied (Reverse DCF)",
                    val: revDcf.status === "OK" ? revDcf.impliedGrowth : null,
                    tone: "text-sky-300 font-bold",
                    highlight: true,
                  },
                  {
                    label: "User DCF Stage-1 Growth",
                    val: stage1Growth,
                    tone: "text-amber-300",
                    highlight: false,
                  },
                  {
                    label: "Observed Revenue 3Y CAGR",
                    val: anchors.rev3yCagr,
                    tone: "text-slate-200",
                    highlight: false,
                  },
                  {
                    label: "Observed Revenue 5Y CAGR",
                    val: anchors.rev5yCagr,
                    tone: "text-slate-200",
                    highlight: false,
                  },
                  {
                    label: "Observed FCF 3Y CAGR",
                    val: anchors.fcf3yCagr,
                    tone: "text-emerald-300",
                    highlight: false,
                  },
                  {
                    label: "Observed FCF 5Y CAGR",
                    val: anchors.fcf5yCagr,
                    tone: "text-emerald-300",
                    highlight: false,
                  },
                  {
                    label: "Sustainable Growth (SGR)",
                    val: anchors.sgr,
                    tone: "text-slate-300",
                    highlight: false,
                  },
                ].map((item) => (
                  <div
                    key={item.label}
                    className={`flex items-center justify-between rounded px-2 py-1 ${
                      item.highlight
                        ? "border border-sky-500/30 bg-sky-500/10"
                        : "bg-[#0B0F15]"
                    }`}
                  >
                    <span className="font-sans text-[11px] text-slate-300">{item.label}</span>
                    <span className={item.tone}>{fmtSignedPct(item.val)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}