"use client";

import { useEffect } from "react";
import { BookOpen, X } from "lucide-react";

interface Props {
  open: boolean;
  onClose: () => void;
}

export default function GuideModal({ open, onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[1px] print:hidden"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded border border-amber-500/50 bg-[#0F1318] shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-[#232A34] bg-[#141922] px-4 py-2.5">
          <div className="flex items-center gap-2 font-mono text-xs font-bold tracking-wider text-amber-400">
            <BookOpen className="h-4 w-4" />
            <span>SP100 TERMINAL — USER GUIDE {"&"} FEATURES</span>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close guide"
            className="rounded p-1 text-slate-400 hover:bg-[#1E2633] hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-xs leading-6 text-slate-300">
          <section className="rounded border border-[#232A34] bg-[#0B0E13] p-3">
            <h3 className="mb-1.5 font-mono text-xs font-semibold text-amber-400">
              1. OVERVIEW {"&"} POINT-IN-TIME DATA ARCHITECTURE
            </h3>
            <p>
              SP100 Terminal is a tiled quantitative workspace for fundamental, valuation,
              portfolio, risk, and event-study analysis across the <strong>S{"&"}P 100</strong>{" "}
              universe. Financial statements, segment breakdowns, 8-K events, Form 4 insider XMLs,
              and Schedule 13D/13G beneficial ownership XMLs are sourced directly from{" "}
              <strong>SEC EDGAR</strong> and paired with daily stock and <code>SPY</code>{" "}
              benchmark prices from <strong>Yahoo Finance</strong> plus live US Treasury / macro
              rates from <strong>FRED</strong> across 11 normalized PostgreSQL tables on Neon.
              Every ratio is computed strictly <strong>Point-in-Time (PIT)</strong> using actual
              SEC filing dates to eliminate look-ahead bias.
            </p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-400">
              <li>
                <strong>Daily Valuation Multiples (10 metrics):</strong> P/E, P/B, ROE, EV/EBITDA,
                EV/EBIT, EV/Revenue, P/FCF, FCF Yield, and D/E updated against each trading
                day{"'"}s close.
              </li>
              <li>
                <strong>Quarterly / TTM Accounting Metrics (40 metrics):</strong> Margins, returns
                on capital (ROA, ROE, ROIC, ROCE), liquidity, interest coverage, activity turnover
                (DSO, DOH), capital structure, dividend sustainability, and forensic scores
                (Piotroski F, Altman Z, Beneish M).
              </li>
            </ul>
          </section>

          <section className="rounded border border-[#232A34] bg-[#0B0E13] p-3">
            <h3 className="mb-1.5 font-mono text-xs font-semibold text-amber-400">
              2. KEYBOARD COMMAND BAR {"&"} REPORTING
            </h3>
            <p>
              Press{" "}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-amber-300">/</code>{" "}
              or{" "}
              <code className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-amber-300">
                Ctrl+K
              </code>{" "}
              from anywhere in the workspace to focus the top command bar, then enter a ticker, a
              module code, or both. Click <code>TEAR SHEET</code> in the top bar at any time to
              open a one-page print-ready PDF research summary for the active symbol.
            </p>
            <div className="mt-2 grid grid-cols-1 gap-1.5 font-mono text-[11px] sm:grid-cols-2">
              <div className="rounded border border-[#1E2530] bg-[#10151C] px-2.5 py-1.5">
                <span className="text-amber-300">NVDA</span>{" "}
                <span className="text-slate-400">— Switch all linked panes to NVDA</span>
              </div>
              <div className="rounded border border-[#1E2530] bg-[#10151C] px-2.5 py-1.5">
                <span className="text-amber-300">AAPL VAL</span>{" "}
                <span className="text-slate-400">— Open DCF {"&"} Football Field for AAPL</span>
              </div>
              <div className="rounded border border-[#1E2530] bg-[#10151C] px-2.5 py-1.5">
                <span className="text-amber-300">TMUS GPTR</span>{" "}
                <span className="text-slate-400">— Open Insiders, 13D/13G {"&"} Event Study</span>
              </div>
              <div className="rounded border border-[#1E2530] bg-[#10151C] px-2.5 py-1.5">
                <span className="text-amber-300">JPM PEER</span>{" "}
                <span className="text-slate-400">— Compare JPM against Financials peers</span>
              </div>
            </div>
          </section>

          <section className="rounded border border-[#232A34] bg-[#0B0E13] p-3">
            <h3 className="mb-1.5 font-mono text-xs font-semibold text-amber-400">
              3. MULTI-PANE WORKSPACE, LINKING, EXPORT {"&"} AUTO-SAVE
            </h3>
            <ul className="list-disc space-y-1.5 pl-5">
              <li>
                <strong>Tiled Layouts:</strong> Switch between Single Pane, 2-Pane Vertical Split,
                2-Pane Horizontal Split, and 4-Pane Quad layouts from the top-right toolbar. Drag
                any pane border to resize.
              </li>
              <li>
                <strong>Side-by-Side Comparison (Link / Unlink):</strong> Click the link icon in a
                pane header to <strong>Unlink</strong> it from the global ticker (badge turns
                purple), then click the ticker badge to pin an independent symbol (for example,
                compare MSFT next to AAPL).
              </li>
              <li>
                <strong>Temporary Maximize:</strong> Use the expand icon in any pane header to focus
                that module full-screen without losing your split layout.
              </li>
              <li>
                <strong>CSV Export {"&"} Tear Sheet:</strong> Export filtered/sorted rows from{" "}
                <code>SCR</code> (including Quant Scores) or active statements from{" "}
                <code>FIN</code> as Excel-ready UTF-8 CSV files, or generate a one-page white-paper{" "}
                <code>TEAR SHEET</code> for printing / saving to PDF.
              </li>
              <li>
                <strong>Persistent State:</strong> Your active symbol, pane assignments, split
                proportions, custom portfolios, and typography preferences are saved automatically
                in browser storage. Use <code>RESET LAYOUT</code> inside <code>FONTS</code> to
                restore defaults.
              </li>
            </ul>
          </section>

          <section className="rounded border border-[#232A34] bg-[#0B0E13] p-3">
            <h3 className="mb-1.5 font-mono text-xs font-semibold text-amber-400">
              4. CORE MODULES (13 WORKSPACE PANES)
            </h3>
            <div className="space-y-2">
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  SCR
                </span>{" "}
                <strong>Universe Screener {"&"} Quant Ranker:</strong> Cross-sectional S{"&"}P 100
                grid across eight views (Valuation, Profitability, Liquidity, Efficiency, Leverage{" "}
                {"&"} Div, Quality, <code>INSIDERS {"&"} 13D</code>, and <code>QUANT SCORE</code>).
                The <strong>Quant Ranker</strong> scores stocks 0–100 across{" "}
                <code>VALUE</code>, <code>QUALITY</code>, <code>MOMENTUM</code> (65%{" "}
                <code>12M-1M</code> + 35% <code>3M</code>), and <code>OWNERSHIP</code> (Form 4 +
                13D) in either <code>S{"&"}P 100</code> or <code>SECTOR-NEUTRAL</code> mode with 4
                weight presets. Includes GICS sector filtering, Max P/E and Min ROIC cutoffs,
                one-click <code>BUY P</code> and <code>13D</code> filters, and active-view{" "}
                <code>CSV</code> export.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  PX
                </span>{" "}
                <strong>Price {"&"} Valuation Bands:</strong> Daily price (<code>AREA</code> or{" "}
                <code>CANDLE</code>, <code>CLOSE</code> or dividend-adjusted <code>ADJ</code>) with
                optional volume histogram (<code>VOL</code>) and live OHLCV / range return readouts.
                Selecting any multiple (<code>P/E</code>, <code>EV/EBITDA</code>,{" "}
                <code>EV/EBIT</code>, <code>EV/REV</code>, <code>P/B</code>, <code>P/FCF</code>,{" "}
                <code>ROE</code>) adds a synchronized lower pane with historical{" "}
                <strong>P25</strong>, <strong>MED</strong>, and <strong>P75</strong> percentile
                bands and current percentile rank (<code>PCTL</code>). Toggle <code>EVT</code> to
                overlay <code>10-K</code>, <code>10-Q</code>, earnings <code>8-K 2.02</code>, and
                Form 4 open-market <code>BUY P</code> markers; click any marked bar to pin details
                and open the official SEC filing.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  MET
                </span>{" "}
                <strong>Ratios {"&"} DuPont Analysis:</strong> <code>SNAPSHOT</code> displays all
                50+ ratios organized by category alongside a live 5-factor (or 3-factor) DuPont ROE
                decomposition. <code>HISTORY</code> tracks PIT TTM or FY-only ratios across
                historical reporting periods.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  FIN
                </span>{" "}
                <strong>Financial Statements:</strong> Income Statement, Balance Sheet, and Cash
                Flow tables with <code>QUARTERLY / ANNUAL (FY)</code> switching,{" "}
                <code>VALUES / YOY %</code> toggle, derived Free Cash Flow, an SEC filing date audit
                row, and one-click <code>CSV</code> export of the active view. An amber{" "}
                <code>P</code> badge flags values backed by a verified supplemental patch.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  PEER
                </span>{" "}
                <strong>Sector Relative Value:</strong> Interactive scatter plot comparing all
                S{"&"}P 100 companies in the active stock{"'"}s GICS sector with sector-median
                crosshairs, IQR outlier <code>TRIM</code> toggle, and a sortable peer table anchored
                by a <code>MEDIAN</code> benchmark row.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  SEG
                </span>{" "}
                <strong>Operating Segments, Products {"&"} Geography:</strong> Annual 10-K ASC 280
                breakdowns across the S{"&"}P 100 universe showing segment revenue mix, operating
                profit/loss bars, segment margins, YoY growth, multi-year <code>HISTORY</code>{" "}
                matrix, and explicit reconciliation badges.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  COMP
                </span>{" "}
                <strong>Multi-Stock Comparison {"&"} Ratio:</strong> Compare up to 5 S{"&"}P 100
                stocks normalized to <code>BASE 100</code> or cumulative <code>RET %</code> (using
                dividend-adjusted <code>ADJ</code> or <code>CLOSE</code> prices), switch to{" "}
                <code>RATIO A/B</code> relative-strength bands (<code>P25 / MED / P75</code>), and
                inspect aligned CAGR, volatility, and max drawdown.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  RISK
                </span>{" "}
                <strong>Quantitative Risk, Tail VaR/ES {"&"} Benchmark Analytics:</strong> Realized
                annualized volatility, Sharpe/Sortino (seeded with live <code>DGS3MO</code>{" "}
                <code>Rf%</code>), underwater <code>DRAWDOWN</code> curve with recovery duration,
                empirical historical <code>1D VaR / ES (95% {"&"} 99%)</code>, sample skewness and
                excess kurtosis, <code>ROLL VOL</code>, and a live Pearson correlation matrix.
                Benchmarked by default against <code>SPY (S{"&"}P 500)</code> (or any peer) with
                OLS <code>Beta</code>, <code>ROLL BETA</code>, annualized{" "}
                <code>Jensen{"'"}s Alpha</code>, <code>Information Ratio</code>,{" "}
                <code>Tracking Error</code>, <code>Treynor Ratio</code>, and{" "}
                <code>Up/Down Capture</code>.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  VAL
                </span>{" "}
                <strong>DCF Valuation, Reverse DCF {"&"} Football Field:</strong> Two-stage
                enterprise DCF anchored to real SEC <code>FCFF TTM</code>, <code>FCF TTM</code>, or{" "}
                <code>3Y AVG FCF</code> and live Net Debt bridges, with a Bottom-Up WACC helper,
                Gordon Growth / Exit Multiple 5×5 sensitivity matrix, bisection{" "}
                <code>Reverse DCF</code>, and a live <strong>Valuation Football Field</strong>{" "}
                chart comparing the 52-week range, 5Y historical {"&"} GICS peer{" "}
                <code>P25–P75</code> bands, and live DCF / Justified P/B range against the
                current stock price and Blended Median (Justified P/B model for Financials).
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  PORT
                </span>{" "}
                <strong>Portfolio Backtest, Optimizer {"&"} Stress Tests:</strong> Build persistent
                custom portfolios/watchlists with weighted harmonic <code>P/E</code> {"&"}{" "}
                <code>P/B</code>, weighted quality metrics, GICS sector allocation, risk
                attribution, and backtesting (<code>B{"&"}H</code>, <code>MONTHLY</code>,{" "}
                <code>DAILY</code>) vs <code>SPY</code>. Switch to{" "}
                <code>OPTIMIZE {"&"} STRESS</code> for long-only <code>MIN-VAR</code>,{" "}
                <code>MAX SHARPE</code>, and <code>RISK PARITY</code> optimization (with max-weight
                caps, optional 15% covariance shrinkage, and one-click <code>APPLY WEIGHTS</code>)
                plus 2020–2026 historical crisis stress tests vs <code>SPY</code>.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  CRV
                </span>{" "}
                <strong>US Treasury Yield Curve {"&"} Macro Rates:</strong> Live 9-tenor US
                Treasury curve (<code>1M</code>–<code>30Y</code>) with 1M/3M/1Y shift
                overlays, recession spreads (<code>10Y-2Y</code>, <code>10Y-3M</code>), real 10Y
                yield (<code>DGS10 − T10YIE</code>), Fed Funds, and US HY OAS from Neon.
                Automatically seeds live <code>DGS3MO</code> into <code>RISK</code>/
                <code>PORT</code> and <code>DGS10</code> into <code>VAL</code>.
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  CF
                </span>{" "}
                <strong>SEC EDGAR Filings, 8-K Events {"&"} Event Study:</strong> Full filing
                timeline (<code>10-K</code>, <code>10-Q</code>, <code>8-K</code>,{" "}
                <code>DEF 14A</code>) with translated Form 8-K Item codes and direct{" "}
                <code>DOC</code>/<code>INDEX</code> SEC links. Switch to{" "}
                <code>EVENT STUDY (vs SPY)</code> for PIT abnormal-return analysis on{" "}
                <code>8-K 2.02</code> earnings, <code>8-K 5.02</code> exec/board changes, and{" "}
                <code>10-K</code> filings (<code>MKT-ADJ</code> or <code>OLS [-150,-21]</code>,{" "}
                <code>CAR / BHAR</code>, interactive <code>CAAR</code> path,{" "}
                <code>POS/NEG SHOCK PEAD</code> drift split, and <code>LOW N</code> guard).
              </div>
              <div>
                <span className="rounded bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950">
                  GPTR
                </span>{" "}
                <strong>Insiders (Form 4), 5%+ Owners (13D/13G) {"&"} Event Study:</strong> Parses
                official Form 4 XML filings separating open-market buys (<code>Code P</code>) from
                discretionary vs. planned <code>Rule 10b5-1</code> sales with 30-day{" "}
                <code>Cluster Buy</code> detection. Switch to <code>5%+ OWNERS</code> for SEC
                Schedule <code>13D</code> (activist) and <code>13G</code> (passive ≥5%)
                holders with co-filer deduplication, <code>Δ vs PRIOR</code>, voting power,
                and Item 4 summaries, or <code>EVENT STUDY (vs SPY)</code> for post-filing insider
                drift out to <code>+60D</code>.
              </div>
            </div>
          </section>

          <section className="rounded border border-[#232A34] bg-[#0B0E13] p-3">
            <h3 className="mb-1.5 font-mono text-xs font-semibold text-amber-400">
              5. FINANCIALS POLICY, TYPOGRAPHY {"&"} ATTRIBUTION
            </h3>
            <ul className="list-disc space-y-1 pl-5 text-slate-400">
              <li>
                <strong>GICS Financials Treatment:</strong> Enterprise value multiples
                (<code>EV/EBITDA</code>, <code>EV/EBIT</code>, <code>EV/Rev</code>), FCF/ROIC/ROCE,
                gross/operating margins, current/quick liquidity ratios, and F/Z/M scores are
                intentionally omitted (<code>FIN</code> / <code>N/A (FIN)</code>) for the 15
                Financials companies to prevent distorted comparisons. In <code>VAL</code> and{" "}
                <code>QUANT SCORE</code>, Financials are evaluated on bank-valid P/E, P/B, ROE,
                ROA, Equity Ratio, and Justified P/B.
              </li>
              <li>
                <strong>Custom Fonts:</strong> Open <code>FONTS</code> in the top bar to switch
                monospace and sans-serif font presets, enter any custom font installed on your
                machine, or adjust table density (<code>COMPACT</code> / <code>STANDARD</code> /{" "}
                <code>LARGE</code>).
              </li>
              <li>
                <strong>Charting Attribution:</strong> Interactive price and valuation charts are
                rendered with{" "}
                <a
                  href="https://www.tradingview.com/"
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-400 underline hover:text-sky-300"
                >
                  TradingView Lightweight Charts™
                </a>{" "}
                under the Apache License 2.0.
              </li>
            </ul>
          </section>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end border-t border-[#232A34] bg-[#0B0E13] px-4 py-2.5 font-mono text-[11px]">
          <button
            type="button"
            onClick={onClose}
            className="rounded bg-amber-500 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-400"
          >
            CLOSE
          </button>
        </div>
      </div>
    </div>
  );
}
