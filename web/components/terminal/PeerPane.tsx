"use client";

import { useMemo, useState } from "react";
import { fmtCap, fmtNum, fmtPct } from "@/lib/format";
import type { ScreenerRow } from "@/lib/types";

type PeerView = "SPLIT" | "SCATTER" | "TABLE";
type PresetId = "ROIC_EVEBIT" | "OM_EVREV" | "FCFY_PE" | "ROE_PB" | "ROA_PE";

interface AxisSpec {
  key: keyof ScreenerRow;
  label: string;
  kind: "pct" | "x";
  decimals: number;
}

interface ScatterPreset {
  id: PresetId;
  label: string;
  x: AxisSpec;
  y: AxisSpec;
  finAllowed: boolean;
}

const PRESETS: ScatterPreset[] = [
  {
    id: "ROIC_EVEBIT",
    label: "ROIC vs EV/EBIT",
    x: { key: "roic", label: "ROIC %", kind: "pct", decimals: 1 },
    y: { key: "evEbit", label: "EV/EBIT", kind: "x", decimals: 1 },
    finAllowed: false,
  },
  {
    id: "OM_EVREV",
    label: "OM% vs EV/REV",
    x: { key: "operatingMargin", label: "OP MARGIN %", kind: "pct", decimals: 1 },
    y: { key: "evRevenue", label: "EV/REV", kind: "x", decimals: 1 },
    finAllowed: false,
  },
  {
    id: "FCFY_PE",
    label: "FCF YLD vs P/E",
    x: { key: "fcfYield", label: "FCF YIELD %", kind: "pct", decimals: 1 },
    y: { key: "peRatio", label: "P/E", kind: "x", decimals: 1 },
    finAllowed: false,
  },
  {
    id: "ROE_PB",
    label: "ROE vs P/B",
    x: { key: "roeAvg", label: "ROE (AVG) %", kind: "pct", decimals: 1 },
    y: { key: "pbRatio", label: "P/B", kind: "x", decimals: 1 },
    finAllowed: true,
  },
  {
    id: "ROA_PE",
    label: "ROA vs P/E",
    x: { key: "roa", label: "ROA %", kind: "pct", decimals: 1 },
    y: { key: "peRatio", label: "P/E", kind: "x", decimals: 1 },
    finAllowed: true,
  },
];

type PeerSortKey =
  | "symbol"
  | "marketCap"
  | "peRatio"
  | "pbRatio"
  | "evEbit"
  | "evEbitda"
  | "evRevenue"
  | "roic"
  | "operatingMargin"
  | "fcfYield"
  | "roeAvg"
  | "roa"
  | "netProfitMargin"
  | "equityRatio"
  | "dividendPayoutRatio";

interface Props {
  rows: ScreenerRow[];
  activeSymbol: string;
  onSelectSymbol: (symbol: string) => void;
}

function getNum(row: ScreenerRow, key: keyof ScreenerRow): number | null {
  const v = row[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function calcQuantile(nums: number[], q: number): number | null {
  if (nums.length === 0) return null;
  const s = [...nums].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  return s[base + 1] !== undefined ? s[base] + rest * (s[base + 1] - s[base]) : s[base];
}

function calcMedian(rows: ScreenerRow[], key: keyof ScreenerRow): number | null {
  const vals: number[] = [];
  for (const r of rows) {
    const v = getNum(r, key);
    if (v !== null) vals.push(v);
  }
  return calcQuantile(vals, 0.5);
}

function fmtAxis(v: number | null, spec: AxisSpec): string {
  if (v === null || !Number.isFinite(v)) return "—";
  return spec.kind === "pct" ? fmtPct(v, spec.decimals) : fmtNum(v, "x", spec.decimals);
}

export default function PeerPane({ rows, activeSymbol, onSelectSymbol }: Props) {
  const [view, setView] = useState<PeerView>("SPLIT");
  const [presetId, setPresetId] = useState<PresetId>("ROIC_EVEBIT");
  const [trimOutliers, setTrimOutliers] = useState(true);
  const [hoveredSym, setHoveredSym] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<PeerSortKey>("marketCap");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");

  const target = useMemo(
    () => rows.find((r) => r.symbol === activeSymbol) ?? null,
    [rows, activeSymbol]
  );

  const isFin = target?.isFinancial ?? false;

  const peers = useMemo(() => {
    if (!target) return [];
    return rows.filter((r) => r.sector === target.sector);
  }, [rows, target]);

  const availablePresets = useMemo(
    () => PRESETS.filter((p) => (isFin ? p.finAllowed : true)),
    [isFin]
  );

  const preset = useMemo(() => {
    return (
      availablePresets.find((p) => p.id === presetId) ??
      availablePresets[0] ??
      PRESETS[0]
    );
  }, [availablePresets, presetId]);

  const scatterModel = useMemo(() => {
    const rawPts: { row: ScreenerRow; x: number; y: number }[] = [];
    for (const r of peers) {
      const x = getNum(r, preset.x.key);
      const y = getNum(r, preset.y.key);
      if (x !== null && y !== null) {
        rawPts.push({ row: r, x, y });
      }
    }

    const xsAll = rawPts.map((p) => p.x);
    const ysAll = rawPts.map((p) => p.y);
    const medX = calcQuantile(xsAll, 0.5);
    const medY = calcQuantile(ysAll, 0.5);

    let pts = rawPts;
    let clippedCount = 0;

    if (trimOutliers && rawPts.length >= 6) {
      const xq1 = calcQuantile(xsAll, 0.25) ?? 0;
      const xq3 = calcQuantile(xsAll, 0.75) ?? 0;
      const yq1 = calcQuantile(ysAll, 0.25) ?? 0;
      const yq3 = calcQuantile(ysAll, 0.75) ?? 0;
      const xIqr = Math.max(xq3 - xq1, 1e-6);
      const yIqr = Math.max(yq3 - yq1, 1e-6);
      const xLo = xq1 - 2.5 * xIqr;
      const xHi = xq3 + 2.5 * xIqr;
      const yLo = yq1 - 2.5 * yIqr;
      const yHi = yq3 + 2.5 * yIqr;

      const filtered = rawPts.filter(
        (p) => p.x >= xLo && p.x <= xHi && p.y >= yLo && p.y <= yHi
      );
      if (filtered.length >= 2) {
        clippedCount = rawPts.length - filtered.length;
        pts = filtered;
      }
    }

    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const rawMinX = xs.length ? Math.min(...xs) : 0;
    const rawMaxX = xs.length ? Math.max(...xs) : 1;
    const rawMinY = ys.length ? Math.min(...ys) : 0;
    const rawMaxY = ys.length ? Math.max(...ys) : 1;

    const spanX = Math.max(rawMaxX - rawMinX, Math.abs(rawMaxX) * 0.1, 0.01);
    const spanY = Math.max(rawMaxY - rawMinY, Math.abs(rawMaxY) * 0.1, 0.1);

    return {
      pts,
      totalEligible: rawPts.length,
      clippedCount,
      medX,
      medY,
      minX: rawMinX - spanX * 0.1,
      maxX: rawMaxX + spanX * 0.1,
      minY: rawMinY - spanY * 0.1,
      maxY: rawMaxY + spanY * 0.1,
    };
  }, [peers, preset, trimOutliers]);

  const sortedPeers = useMemo(() => {
    return [...peers].sort((a, b) => {
      if (sortKey === "symbol") {
        return sortDir === "asc"
          ? a.symbol.localeCompare(b.symbol)
          : b.symbol.localeCompare(a.symbol);
      }
      const av = getNum(a, sortKey);
      const bv = getNum(b, sortKey);
      if (av === null && bv === null) return a.symbol.localeCompare(b.symbol);
      if (av === null) return 1;
      if (bv === null) return -1;
      return sortDir === "asc" ? av - bv : bv - av;
    });
  }, [peers, sortKey, sortDir]);

  const medians = useMemo(() => {
    return {
      marketCap: calcMedian(peers, "marketCap"),
      peRatio: calcMedian(peers, "peRatio"),
      pbRatio: calcMedian(peers, "pbRatio"),
      evEbit: calcMedian(peers, "evEbit"),
      evEbitda: calcMedian(peers, "evEbitda"),
      evRevenue: calcMedian(peers, "evRevenue"),
      roic: calcMedian(peers, "roic"),
      operatingMargin: calcMedian(peers, "operatingMargin"),
      fcfYield: calcMedian(peers, "fcfYield"),
      roeAvg: calcMedian(peers, "roeAvg"),
      roa: calcMedian(peers, "roa"),
      netProfitMargin: calcMedian(peers, "netProfitMargin"),
      equityRatio: calcMedian(peers, "equityRatio"),
      dividendPayoutRatio: calcMedian(peers, "dividendPayoutRatio"),
    };
  }, [peers]);

  function toggleSort(key: PeerSortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir(key === "symbol" ? "asc" : "desc");
    }
  }

  const arrow = (key: PeerSortKey) =>
    sortKey === key ? (sortDir === "desc" ? "▼" : "▲") : "";

  if (!target) {
    return (
      <div className="flex h-full items-center justify-center p-4 font-mono text-xs text-slate-400">
        No sector peer data found for {activeSymbol}.
      </div>
    );
  }

  const hoveredRow =
    (hoveredSym ? peers.find((p) => p.symbol === hoveredSym) : null) ?? target;

  // SVG Coordinate mapping
  const W = 640;
  const H = 250;
  const padL = 52;
  const padR = 18;
  const padT = 16;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const toSvgX = (x: number) =>
    padL + ((x - scatterModel.minX) / (scatterModel.maxX - scatterModel.minX)) * plotW;
  const toSvgY = (y: number) =>
    padT + (1 - (y - scatterModel.minY) / (scatterModel.maxY - scatterModel.minY)) * plotH;

  const xTicks = [0, 0.25, 0.5, 0.75, 1].map(
    (f) => scatterModel.minX + f * (scatterModel.maxX - scatterModel.minX)
  );
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map(
    (f) => scatterModel.minY + f * (scatterModel.maxY - scatterModel.minY)
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 font-mono text-[10px]">
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-1 font-semibold text-amber-400">
            {target.sector.toUpperCase()} ({peers.length})
          </span>
          {availablePresets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setPresetId(p.id)}
              className={`rounded px-1.5 py-0.5 font-semibold transition-colors ${
                preset.id === p.id
                  ? "bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40"
                  : "text-slate-400 hover:bg-[#171D26] hover:text-slate-100"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            title="Trim extreme IQR outliers from scatter scale"
            onClick={() => setTrimOutliers((v) => !v)}
            className={`rounded border px-1.5 py-0.5 ${
              trimOutliers
                ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                : "border-[#263040] text-slate-400 hover:text-slate-200"
            }`}
          >
            TRIM{scatterModel.clippedCount > 0 ? ` (-${scatterModel.clippedCount})` : ""}
          </button>

          <div className="flex items-center rounded border border-[#232A34] bg-[#07090C] p-0.5">
            {(["SPLIT", "SCATTER", "TABLE"] as PeerView[]).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setView(v)}
                className={`rounded px-1.5 py-0.5 ${
                  view === v
                    ? "bg-slate-700 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {v}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Body */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {view !== "TABLE" && (
          <div
            className={`flex flex-col border-b border-[#232A34] bg-[#0B0E13] px-2.5 py-1.5 ${
              view === "SCATTER" ? "min-h-0 flex-1" : "shrink-0"
            }`}
          >
            {/* Hover Readout Strip */}
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
              <div className="flex items-center gap-2.5">
                <span className="font-bold text-amber-300">{hoveredRow.symbol}</span>
                <span className="hidden max-w-[160px] truncate font-sans text-slate-400 sm:inline">
                  {hoveredRow.companyName}
                </span>
                <span className="text-slate-400">
                  {preset.x.label}{" "}
                  <strong className="text-emerald-400">
                    {fmtAxis(getNum(hoveredRow, preset.x.key), preset.x)}
                  </strong>
                </span>
                <span className="text-slate-400">
                  {preset.y.label}{" "}
                  <strong className="text-sky-300">
                    {fmtAxis(getNum(hoveredRow, preset.y.key), preset.y)}
                  </strong>
                </span>
              </div>
              <div className="text-slate-500">
                MED: {fmtAxis(scatterModel.medX, preset.x)} / {fmtAxis(scatterModel.medY, preset.y)} ·{" "}
                {scatterModel.pts.length}/{peers.length} PLOTTED
              </div>
            </div>

            {scatterModel.pts.length < 2 ? (
              <div className="flex h-36 items-center justify-center font-mono text-xs text-slate-500">
                Not enough sector peers with both {preset.x.label} and {preset.y.label}.
              </div>
            ) : (
              <svg
                viewBox={`0 0 ${W} ${H}`}
                className={view === "SCATTER" ? "h-full w-full" : "h-[195px] w-full"}
                preserveAspectRatio="xMidYMid meet"
              >
                {/* Plot Background */}
                <rect
                  x={padL}
                  y={padT}
                  width={plotW}
                  height={plotH}
                  fill="#0E1218"
                  stroke="#1E2633"
                  strokeWidth={1}
                />

                {/* Grid + Axis Ticks */}
                {xTicks.map((val, i) => {
                  const x = toSvgX(val);
                  return (
                    <g key={`xt-${i}`}>
                      <line x1={x} y1={padT} x2={x} y2={padT + plotH} stroke="#161D27" strokeWidth={1} />
                      <text
                        x={x}
                        y={H - 10}
                        textAnchor="middle"
                        fill="#64748B"
                        fontSize={9}
                        fontFamily="monospace"
                      >
                        {fmtAxis(val, preset.x)}
                      </text>
                    </g>
                  );
                })}
                {yTicks.map((val, i) => {
                  const y = toSvgY(val);
                  return (
                    <g key={`yt-${i}`}>
                      <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#161D27" strokeWidth={1} />
                      <text
                        x={padL - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize={9}
                        fontFamily="monospace"
                      >
                        {fmtAxis(val, preset.y)}
                      </text>
                    </g>
                  );
                })}

                {/* Sector Median Crosshairs */}
                {scatterModel.medX !== null &&
                  scatterModel.medX >= scatterModel.minX &&
                  scatterModel.medX <= scatterModel.maxX && (
                    <line
                      x1={toSvgX(scatterModel.medX)}
                      y1={padT}
                      x2={toSvgX(scatterModel.medX)}
                      y2={padT + plotH}
                      stroke="#F59E0B"
                      strokeOpacity={0.45}
                      strokeDasharray="4 3"
                      strokeWidth={1}
                    />
                  )}
                {scatterModel.medY !== null &&
                  scatterModel.medY >= scatterModel.minY &&
                  scatterModel.medY <= scatterModel.maxY && (
                    <line
                      x1={padL}
                      y1={toSvgY(scatterModel.medY)}
                      x2={padL + plotW}
                      y2={toSvgY(scatterModel.medY)}
                      stroke="#F59E0B"
                      strokeOpacity={0.45}
                      strokeDasharray="4 3"
                      strokeWidth={1}
                    />
                  )}

                {/* Peer Dots */}
                {scatterModel.pts.map(({ row, x, y }) => {
                  const cx = toSvgX(x);
                  const cy = toSvgY(y);
                  const isTarget = row.symbol === activeSymbol;
                  const isHov = row.symbol === hoveredSym;
                  return (
                    <g
                      key={row.symbol}
                      className="cursor-pointer"
                      onMouseEnter={() => setHoveredSym(row.symbol)}
                      onMouseLeave={() => setHoveredSym(null)}
                      onClick={() => onSelectSymbol(row.symbol)}
                    >
                      {isTarget && (
                        <circle
                          cx={cx}
                          cy={cy}
                          r={8}
                          fill="#F59E0B"
                          fillOpacity={0.22}
                        />
                      )}
                      <circle
                        cx={cx}
                        cy={cy}
                        r={isTarget ? 4.5 : isHov ? 4.5 : 3.2}
                        fill={isTarget ? "#F59E0B" : isHov ? "#E0F2FE" : "#38BDF8"}
                        stroke={isTarget ? "#FEF3C7" : "#090B0E"}
                        strokeWidth={1}
                      />
                      <text
                        x={cx + 6}
                        y={cy + 3}
                        fill={isTarget ? "#FCD34D" : isHov ? "#F8FAFC" : "#94A3B8"}
                        fontSize={isTarget || isHov ? 10 : 8.5}
                        fontWeight={isTarget ? 700 : 400}
                        fontFamily="monospace"
                      >
                        {row.symbol}
                      </text>
                    </g>
                  );
                })}

                {/* Axis Titles */}
                <text
                  x={padL + plotW / 2}
                  y={H - 1}
                  textAnchor="middle"
                  fill="#94A3B8"
                  fontSize={8.5}
                  fontFamily="monospace"
                >
                  {preset.x.label}
                </text>
              </svg>
            )}
          </div>
        )}

        {view !== "SCATTER" && (
          <div className="min-h-0 flex-1 overflow-auto">
            <table className="min-w-full border-collapse text-left font-mono text-[11px] tabular-nums">
              <thead className="sticky top-0 z-10 border-b border-[#232A34] bg-[#0D1117] text-[10px] uppercase text-slate-400">
                <tr>
                  <th className="cursor-pointer px-2 py-1.5 hover:text-amber-300" onClick={() => toggleSort("symbol")}>
                    SYM {arrow("symbol")}
                  </th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("marketCap")}>
                    MCAP {arrow("marketCap")}
                  </th>
                  <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("peRatio")}>
                    P/E {arrow("peRatio")}
                  </th>
                  {!isFin ? (
                    <>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("evEbit")}>EV/EBIT {arrow("evEbit")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("evEbitda")}>EV/EBITDA {arrow("evEbitda")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("evRevenue")}>EV/REV {arrow("evRevenue")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roic")}>ROIC {arrow("roic")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("operatingMargin")}>OM% {arrow("operatingMargin")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("fcfYield")}>FCF YLD {arrow("fcfYield")}</th>
                    </>
                  ) : (
                    <>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("pbRatio")}>P/B {arrow("pbRatio")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roeAvg")}>ROE {arrow("roeAvg")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("roa")}>ROA {arrow("roa")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("netProfitMargin")}>NPM% {arrow("netProfitMargin")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("equityRatio")}>EQ RAT {arrow("equityRatio")}</th>
                      <th className="cursor-pointer px-2 py-1.5 text-right hover:text-amber-300" onClick={() => toggleSort("dividendPayoutRatio")}>PAYOUT {arrow("dividendPayoutRatio")}</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1A2029]">
                {/* Sector Median Reference Row */}
                <tr className="border-b border-amber-500/30 bg-[#141922] text-amber-300">
                  <td className="whitespace-nowrap px-2 py-1 font-semibold">MEDIAN</td>
                  <td className="whitespace-nowrap px-2 py-1 text-right">{fmtCap(medians.marketCap)}</td>
                  <td className="whitespace-nowrap px-2 py-1 text-right">{fmtNum(medians.peRatio, "x", 1)}</td>
                  {!isFin ? (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtNum(medians.evEbit, "x", 1)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtNum(medians.evEbitda, "x", 1)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtNum(medians.evRevenue, "x", 1)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.roic)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.operatingMargin)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.fcfYield)}</td>
                    </>
                  ) : (
                    <>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtNum(medians.pbRatio, "x", 2)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.roeAvg)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.roa)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.netProfitMargin)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.equityRatio)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right">{fmtPct(medians.dividendPayoutRatio)}</td>
                    </>
                  )}
                </tr>

                {sortedPeers.map((r) => {
                  const selected = r.symbol === activeSymbol;
                  return (
                    <tr
                      key={r.symbol}
                      onMouseEnter={() => setHoveredSym(r.symbol)}
                      onMouseLeave={() => setHoveredSym(null)}
                      onClick={() => onSelectSymbol(r.symbol)}
                      className={`cursor-pointer transition-colors ${
                        selected ? "bg-amber-500/15 text-amber-100" : "hover:bg-[#171E28]"
                      }`}
                    >
                      <td className="whitespace-nowrap px-2 py-1">
                        <span className={`font-semibold ${selected ? "text-amber-300" : "text-sky-400"}`}>
                          {r.symbol}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtCap(r.marketCap)}</td>
                      <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.peRatio, "x", 1)}</td>
                      {!isFin ? (
                        <>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.evEbit, "x", 1)}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.evEbitda, "x", 1)}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.evRevenue, "x", 1)}</td>
                          <td className={`whitespace-nowrap px-2 py-1 text-right ${r.roic !== null && r.roic < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                            {fmtPct(r.roic)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPct(r.operatingMargin)}</td>
                          <td className={`whitespace-nowrap px-2 py-1 text-right ${r.fcfYield !== null && r.fcfYield < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                            {fmtPct(r.fcfYield)}
                          </td>
                        </>
                      ) : (
                        <>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtNum(r.pbRatio, "x", 2)}</td>
                          <td className={`whitespace-nowrap px-2 py-1 text-right ${r.roeAvg !== null && r.roeAvg < 0 ? "text-rose-400" : "text-emerald-400"}`}>
                            {fmtPct(r.roeAvg)}
                          </td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPct(r.roa)}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPct(r.netProfitMargin)}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPct(r.equityRatio)}</td>
                          <td className="whitespace-nowrap px-2 py-1 text-right text-slate-200">{fmtPct(r.dividendPayoutRatio)}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}