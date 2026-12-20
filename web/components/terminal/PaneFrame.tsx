"use client";

import { useState } from "react";
import { Link2, Maximize2, Minimize2, Unlink2 } from "lucide-react";
import type { ModuleId, PaneState } from "@/lib/types";

const MODULES: { id: ModuleId; title: string }[] = [
  { id: "SCR", title: "Universe Screener" },
  { id: "PX", title: "Price & Valuation Bands" },
  { id: "MET", title: "Ratios & DuPont" },
  { id: "FIN", title: "Financial Statements" },
  { id: "PEER", title: "Sector Relative Value" },
  { id: "SEG", title: "Operating Segments, Products & Geography" },
  { id: "COMP", title: "Multi-Stock Comparison & Price Ratio" },
  { id: "RISK", title: "Risk Analytics, Tail VaR/ES, Rolling Beta & Correlation" },
  { id: "VAL", title: "DCF Valuation, 5x5 Sensitivity Matrix & Reverse DCF" },
  { id: "PORT", title: "Portfolio Analytics, GICS Allocation, Risk & Backtest" },
  { id: "CRV", title: "US Treasury Yield Curve, Spreads, Real Yield & HY OAS (FRED)" },
  { id: "CF", title: "SEC EDGAR Filings (10-K/10-Q/DEF 14A) & Translated Form 8-K Events" },
  { id: "GPTR", title: "SEC Form 4 Insider Trading (Code P Buys, Discretionary vs 10b5-1 Sales)" },
];

interface Props {
  pane: PaneState;
  effectiveSymbol: string;
  isActive: boolean;
  isMaximized: boolean;
  validSymbols: Set<string>;
  onFocus: () => void;
  onModuleChange: (mod: ModuleId) => void;
  onToggleLink: () => void;
  onToggleMaximize: () => void;
  onLocalSymbolChange: (symbol: string) => void;
  children: React.ReactNode;
}

export default function PaneFrame({
  pane,
  effectiveSymbol,
  isActive,
  isMaximized,
  validSymbols,
  onFocus,
  onModuleChange,
  onToggleLink,
  onToggleMaximize,
  onLocalSymbolChange,
  children,
}: Props) {
  const [editingSym, setEditingSym] = useState(false);
  const [draftSym, setDraftSym] = useState(effectiveSymbol);

  function commitLocalSymbol(e: React.FormEvent) {
    e.preventDefault();
    const clean = draftSym.trim().toUpperCase();
    if (validSymbols.has(clean)) {
      onLocalSymbolChange(clean);
    }
    setEditingSym(false);
  }

  return (
    <section
      onMouseDown={onFocus}
      className={`flex h-full w-full flex-col overflow-hidden border bg-[#0F1318] ${
        isActive ? "border-amber-500/70" : "border-[#232A34]"
      }`}
    >
      {/* Pane Header */}
      <div
        className={`flex h-8 shrink-0 items-center justify-between gap-2 border-b px-2 text-[11px] ${
          isActive
            ? "border-amber-500/30 bg-[#151A22]"
            : "border-[#232A34] bg-[#11151B]"
        }`}
      >
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {MODULES.map((m) => (
            <button
              key={m.id}
              type="button"
              title={m.title}
              onClick={() => onModuleChange(m.id)}
              className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold transition-colors ${
                pane.module === m.id
                  ? "bg-amber-500 text-slate-950"
                  : "text-slate-400 hover:bg-[#1E2633] hover:text-slate-100"
              }`}
            >
              {m.id}
            </button>
          ))}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 font-mono">
          {pane.module !== "SCR" && (
            <>
              {editingSym && !pane.linked ? (
                <form onSubmit={commitLocalSymbol}>
                  <input
                    autoFocus
                    value={draftSym}
                    onChange={(e) => setDraftSym(e.target.value)}
                    onBlur={() => setEditingSym(false)}
                    className="w-16 rounded border border-amber-500 bg-[#07090C] px-1.5 py-0.5 text-[11px] uppercase text-amber-200 focus:outline-none"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  title={
                    pane.linked
                      ? "Linked to global symbol (click UNLINK to pin independent ticker)"
                      : "Click to change pinned ticker for this pane"
                  }
                  onClick={() => {
                    if (!pane.linked) {
                      setDraftSym(effectiveSymbol);
                      setEditingSym(true);
                    }
                  }}
                  className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${
                    pane.linked
                      ? "bg-sky-500/15 text-sky-300"
                      : "bg-purple-500/20 text-purple-200 hover:bg-purple-500/30"
                  }`}
                >
                  {effectiveSymbol}
                </button>
              )}

              <button
                type="button"
                title={pane.linked ? "Linked (LINK-1) — click to unlink" : "Unlinked (Pinned) — click to re-link"}
                onClick={onToggleLink}
                className={`rounded p-1 transition-colors ${
                  pane.linked
                    ? "text-amber-400 hover:bg-amber-500/15"
                    : "text-purple-300 hover:bg-purple-500/15"
                }`}
              >
                {pane.linked ? <Link2 className="h-3.5 w-3.5" /> : <Unlink2 className="h-3.5 w-3.5" />}
              </button>
            </>
          )}

          <button
            type="button"
            title={isMaximized ? "Restore Workspace" : "Maximize Pane"}
            onClick={onToggleMaximize}
            className="rounded p-1 text-slate-400 hover:bg-[#1E2633] hover:text-slate-100"
          >
            {isMaximized ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Independent Scrollable Pane Body */}
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </section>
  );
}