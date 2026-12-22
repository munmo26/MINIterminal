"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Columns2, Grid2x2, Rows2, Square, Terminal, Type, FileText } from "lucide-react";
import { fmtCap, fmtNum, fmtPct, fmtPrice } from "@/lib/format";
import type { LayoutMode, ModuleId, ScreenerRow } from "@/lib/types";

const MODULE_IDS: ModuleId[] = ["SCR", "PX", "MET", "FIN", "PEER", "SEG", "COMP", "RISK", "VAL", "PORT", "CRV", "CF", "GPTR"];

interface Props {
  activeSymbol: string;
  activeRow: ScreenerRow | undefined;
  validSymbols: Set<string>;
  layout: LayoutMode;
  latestCalcDate: string | null;
  onLayoutChange: (mode: LayoutMode) => void;
  onCommand: (symbol: string | null, mod: ModuleId | null) => void;
  onOpenFontSettings: () => void;
  onOpenGuide: () => void;
  onOpenTearSheet: () => void;
}

export default function CommandBar({
  activeSymbol,
  activeRow,
  validSymbols,
  layout,
  latestCalcDate,
  onLayoutChange,
  onCommand,
  onOpenFontSettings,
  onOpenGuide,
  onOpenTearSheet,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [cmd, setCmd] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const inInput =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      } else if (!inInput && e.key === "/") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const raw = cmd.trim().toUpperCase();
    if (!raw) return;

    const tokens = raw.split(/\s+/).filter(Boolean);
    let foundSym: string | null = null;
    let foundMod: ModuleId | null = null;

    for (const t of tokens) {
      if (MODULE_IDS.includes(t as ModuleId)) {
        foundMod = t as ModuleId;
      } else if (validSymbols.has(t)) {
        foundSym = t;
      }
    }

    if (!foundSym && !foundMod) {
      setFeedback(`Unknown command "${raw}" — try NVDA, AAPL MET, or SCR`);
      return;
    }

    setFeedback(null);
    onCommand(foundSym, foundMod);
    setCmd("");
    inputRef.current?.blur();
  }

  const layouts: { id: LayoutMode; label: string; icon: React.ReactNode }[] = [
    { id: "1", label: "Single Pane", icon: <Square className="h-3.5 w-3.5" /> },
    { id: "2H", label: "2-Pane Split Vertical", icon: <Columns2 className="h-3.5 w-3.5" /> },
    { id: "2V", label: "2-Pane Split Horizontal", icon: <Rows2 className="h-3.5 w-3.5" /> },
    { id: "4Q", label: "4-Pane Quad", icon: <Grid2x2 className="h-3.5 w-3.5" /> },
  ];

  return (
    <header className="print:hidden flex h-11 shrink-0 items-center justify-between gap-3 border-b border-[#232A34] bg-[#0D1015] px-3 text-xs">
      {/* Brand + Command Input */}
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="flex shrink-0 items-center gap-1.5 font-mono font-bold tracking-wider text-amber-400">
          <Terminal className="h-4 w-4" />
          <span>SP100</span>
          <span className="rounded bg-amber-500/15 px-1 py-0.5 text-[10px] font-semibold text-amber-300">
            TERM
          </span>
        </div>

        <form onSubmit={handleSubmit} className="relative flex min-w-0 max-w-md flex-1 items-center">
          <span className="pointer-events-none absolute left-2.5 font-mono text-[11px] font-bold text-amber-400">
            {">"}
          </span>
          <input
            ref={inputRef}
            type="text"
            value={cmd}
            onChange={(e) => {
              setCmd(e.target.value);
              if (feedback) setFeedback(null);
            }}
            placeholder="Command: NVDA | AMZN SEG | AAPL MET | MSFT FIN | SCR  (/ or Ctrl+K)"
            className="h-7 w-full rounded border border-[#283140] bg-[#07090C] pl-6 pr-2 font-mono text-xs uppercase text-amber-200 placeholder:normal-case placeholder:text-slate-500 focus:border-amber-500 focus:outline-none"
          />
          {feedback && (
            <div className="absolute left-0 top-8 z-50 whitespace-nowrap rounded border border-rose-500/40 bg-[#141016] px-2.5 py-1 font-mono text-[11px] text-rose-300 shadow-lg">
              {feedback}
            </div>
          )}
        </form>

        {/* Active Ticker Tape */}
        {activeRow && (
          <div className="hidden items-center gap-3 border-l border-[#232A34] pl-3 font-mono tabular-nums xl:flex">
            <span className="font-bold text-sky-400">{activeSymbol}</span>
            <span className="text-slate-100">{fmtPrice(activeRow.price)}</span>
            <span className="text-slate-400">
              MCAP <span className="text-slate-200">{fmtCap(activeRow.marketCap)}</span>
            </span>
            <span className="text-slate-400">
              P/E <span className="text-slate-200">{fmtNum(activeRow.peRatio, "x")}</span>
            </span>
            {!activeRow.isFinancial && (
              <span className="text-slate-400">
                ROIC <span className="text-emerald-400">{fmtPct(activeRow.roic)}</span>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Right Controls: Freshness + Font Settings + Layout Switcher */}
      <div className="flex shrink-0 items-center gap-2.5">
        <div className="hidden items-center gap-1.5 font-mono text-[11px] text-slate-400 md:flex">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
          <span>CLOSE</span>
          <span className="text-emerald-400">{latestCalcDate ?? "—"}</span>
        </div>

        <button
          type="button"
          title="Typography & Workspace Settings"
          onClick={onOpenFontSettings}
          className="flex items-center gap-1 rounded border border-[#232A34] bg-[#090B0E] px-2 py-1 font-mono text-[10px] font-semibold text-slate-300 transition-colors hover:border-amber-500/60 hover:text-amber-300"
        >
          <Type className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">FONTS</span>
        </button>

        <button
          type="button"
          onClick={onOpenTearSheet}
          title={`Open One-Page Printable Research Tear Sheet for ${activeSymbol}`}
          className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300 hover:bg-amber-500/20"
        >
          <FileText className="h-3 w-3" />
          TEAR SHEET
        </button>
        <button
          type="button"
          title="Terminal Features & User Guide"
          onClick={onOpenGuide}
          className="flex items-center gap-1 rounded border border-[#232A34] bg-[#090B0E] px-2 py-1 font-mono text-[10px] font-semibold text-slate-300 transition-colors hover:border-sky-500/60 hover:text-sky-300"
        >
          <BookOpen className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">GUIDE</span>
        </button>

        <div className="flex items-center rounded border border-[#232A34] bg-[#090B0E] p-0.5">
          {layouts.map((l) => (
            <button
              key={l.id}
              type="button"
              title={l.label}
              onClick={() => onLayoutChange(l.id)}
              className={`rounded px-1.5 py-1 transition-colors ${
                layout === l.id
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              }`}
            >
              {l.icon}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}