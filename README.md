# S&P 100 Fundamentals & Quantitative Research Terminal

<!-- HERO_START -->
[![Live Terminal](https://img.shields.io/badge/Live%20Demo-Vercel-000000?style=flat&logo=vercel)](https://stock-fundamentals-sigma.vercel.app) [![CI Quality & Unit Tests](https://github.com/munmo26/stock-fundamentals/actions/workflows/ci_tests.yml/badge.svg)](https://github.com/munmo26/stock-fundamentals/actions/workflows/ci_tests.yml) [![Data Pipeline](https://github.com/munmo26/stock-fundamentals/actions/workflows/update_pipeline.yml/badge.svg)](https://github.com/munmo26/stock-fundamentals/actions/workflows/update_pipeline.yml) ![Next.js 16.5](https://img.shields.io/badge/Next.js-16.5-black?style=flat&logo=next.js) ![Python 3.14](https://img.shields.io/badge/Python-3.14-3776AB?style=flat&logo=python&logoColor=white) ![Neon PostgreSQL](https://img.shields.io/badge/Neon-PostgreSQL-00E599?style=flat&logo=postgresql&logoColor=white)

**Live Terminal:** [stock-fundamentals-sigma.vercel.app](https://stock-fundamentals-sigma.vercel.app)
<!-- HERO_END -->

A full-stack, strictly **Point-in-Time (PIT)** equity research terminal for the **S&P 100** universe. Built with a Python 3.14 ETL pipeline backed by **Neon PostgreSQL**, a **Next.js 16.5 (Turbopack / React 19 / TypeScript)** multi-pane terminal frontend on **Vercel**, automated nightly/weekly **GitHub Actions** synchronization with instant cache revalidation, and an automated **pytest + TypeScript/ESLint CI** suite.

---

## Key Architectural Principles

1. **Strict Point-in-Time (Zero Look-Ahead Bias):** Every daily valuation multiple and historical ratio joins market prices strictly backward against official SEC `filing_date` (never `report_date`), verified by automated unit and live-database integrity tests.
2. **GICS Financials Exemption:** For the 15 S&P 100 Financials companies (banks & insurers), structurally invalid metrics (`EV/EBITDA`, `EV/EBIT`, `EV/Revenue`, `FCF`, `ROIC`, `ROCE`, `Gross/Operating Margin`, `Current/Quick Ratio`, `Piotroski F`, `Altman Z`, `Beneish M`) are kept strictly `NULL` / `FIN`. Valuation (`VAL`), Screening (`QUANT SCORE`), and `TEAR SHEET` evaluate Financials using bank-valid `P/E`, `P/B`, `ROE`, `ROA`, `Equity Ratio`, and a **Justified P/B Excess-Return Model**.
3. **Zero Third-Party Leakage in SEC Filings:** Form 4 and Schedule 13D/13G XML parsers enforce issuer CIK guards and EDGAR `005-` file-number filtering so outbound filings by institutional managers (`BLK`, `JPM`, `GS`, `MS`, `BRK-B`) never contaminate issuer ownership tables.
4. **Incremental, Low-Footprint Storage (~94 MB across 11 Tables):** Upserts use `IS DISTINCT FROM` write guards, watermark sync dates (`insiders_synced_date`, `ownership_synced_date`), and `COPY`-based full rebuilds only when fundamentals actually change.

---

## Terminal Workspace Modules (13 Panes)

| Code | Module | Capabilities |
| :--- | :--- | :--- |
| **`SCR`** | **Screener & Multi-Factor Quant Ranker** | 8 views (`VAL`, `PROF`, `LIQ`, `EFF`, `LEV`, `QUAL`, `INSIDERS & 13D`, `QUANT SCORE`). Cross-sectional `0?100` percentile ranker across **Value**, **Quality**, **Momentum** (`12M-1M` + `3M`), and **Smart Money** (Form 4 + 13D) in `S&P 100` or `SECTOR-NEUTRAL` mode with 4 weight presets. One-click `BUY P` and `13D` filters + filtered `CSV` export. |
| **`PX`** | **Price & Valuation Bands** | Lightweight Charts `AREA` / `CANDLE` (`CLOSE` / `ADJ`) + `VOL`, synchronized lower multiple bands (`P25 / MED / P75`, `PCTL`), and toggleable `EVT` overlay (`10-K`, `10-Q`, `8-K 2.02`, Form 4 `BUY P`) with click-to-pin SEC links. |
| **`MET`** | **Ratios & DuPont Analysis** | 50+ PIT ratios in `SNAPSHOT` and historical `HISTORY` views plus live exact 3-factor and 5-factor DuPont ROE decomposition. |
| **`FIN`** | **Financial Statements** | Income Statement, Balance Sheet, and Cash Flow (`QUARTERLY / ANNUAL`, `VALUES / YOY %`), derived FCF, SEC filing-date audit row, patch flags (`P`), and active-view `CSV` export. |
| **`PEER`** | **Sector Relative Value** | GICS sector scatter plot with sector-median crosshairs, IQR outlier `TRIM`, and sortable peer benchmark table. |
| **`SEG`** | **Operating Segments & Geography** | Annual 10-K ASC 280 operating segment, product, and geographic revenue/profit mix, margins, YoY growth, multi-year history, and reconciliation checks. |
| **`COMP`** | **Multi-Stock Comparison & Ratio** | Compare up to 5 tickers (`BASE 100`, `RET %`) or plot `RATIO A/B` relative-strength bands (`P25 / MED / P75`) with aligned CAGR, volatility, and max drawdown. |
| **`RISK`** | **Quantitative Risk & Benchmark Analytics** | Realized volatility, Sharpe/Sortino (live `DGS3MO`), underwater drawdown, empirical `1D VaR / ES (95% & 99%)`, skewness/kurtosis, rolling volatility, correlation matrix, and OLS `Beta`, `Jensen's Alpha`, `IR`, `Tracking Error`, `Treynor`, and `Up/Down Capture` vs `SPY`. |
| **`VAL`** | **DCF, Reverse DCF & Valuation Football Field** | Two-stage Enterprise DCF (`FCFF TTM`, `FCF TTM`, `3Y AVG FCF`) with Bottom-Up WACC helper, 5x5 sensitivity grid, bisection Reverse DCF (Justified P/B for Financials), and a live **Valuation Football Field** comparing 52W range, 5Y historical & GICS peer `P25?P75` bands, and live model valuation vs current price and Blended Median. |
| **`PORT`** | **Portfolio Backtest, Optimizer & Stress Tests** | Persistent custom portfolios, weighted harmonic `P/E` & `P/B`, risk attribution, and `B&H / MONTHLY / DAILY` backtests vs `SPY`. **`OPTIMIZE & STRESS`** tab computes capped long-only **`MIN-VAR`**, **`MAX SHARPE`**, and **`RISK PARITY (ERC)`** (with optional 15% diagonal covariance shrinkage and one-click `APPLY WEIGHTS`) plus 2020?2026 historical crisis stress tests vs `SPY`. |
| **`CRV`** | **US Treasury Yield Curve & Macro** | Live 9-tenor FRED Treasury curve (`1M?30Y`), historical shift overlays, `10Y-2Y` / `10Y-3M` spreads, real 10Y yield, Fed Funds, and US HY OAS; automatically seeds `DGS3MO` and `DGS10` into `RISK`, `PORT`, and `VAL`. |
| **`CF`** | **SEC Filings, 8-K Events & Event Study** | `10-K`, `10-Q`, `8-K`, and `DEF 14A` timeline with translated 8-K Item badges and direct SEC EDGAR links. **`EVENT STUDY (vs SPY)`** computes PIT abnormal returns (`MKT-ADJ` or `OLS [-150,-21]`, `CAR / BHAR`) on `8-K 2.02`, `8-K 5.02`, and `10-K` filings with interactive `CAAR` path, `POS/NEG SHOCK PEAD` split, and `LOW N` statistical guard. |
| **`GPTR`** | **Insiders (Form 4), 5%+ Owners (13D/13G) & Event Study** | Form 4 XML parser separating `Code P` buys, discretionary `Code S` sales, and `Rule 10b5-1` planned sales with 30-day Cluster Buy detection. **`5%+ OWNERS`** tracks structured SEC Schedule `13D` (activist) & `13G` (passive >=5%) filings with co-filer deduplication, `Delta vs PRIOR`, voting power, and Item 4 purpose summaries. **`EVENT STUDY (vs SPY)`** tracks post-filing abnormal drift out to `+60D`. |

### Global Reporting & Workspace Tools
* **Research Tear Sheet (`TEAR SHEET`):** One-click modal generating a clean, white-background, one-page printable / save-as-PDF equity research summary (52W range, 4-pillar Quant Grade, Valuation & Quality snapshot, 5-year FY summary, Form 4 + 13D/13G ownership, and recent SEC filings).
* **CSV Export (`CSV`):** RFC 4180 / UTF-8 BOM Excel-ready downloads on `SCR` (filtered/sorted active tab) and `FIN` (active statement, period, and `VALUES`/`YOY %` view).
* **Command Bar & Layouts:** `/` or `Ctrl+K` navigation (`NVDA VAL`, `TMUS GPTR`), 1 / 2H / 2V / 4Q resizable split panes, pane Link/Unlink for side-by-side tickers, and custom typography settings.

---

## Neon PostgreSQL Schema (11 Tables)

| Table | Purpose & Granularity | Primary Key |
| :--- | :--- | :--- |
| `companies` | S&P 100 master metadata, CIK, GICS sector, sync watermarks (`insiders_synced_date`, `ownership_synced_date`) | `(symbol)` |
| `prices` | Daily Yahoo Finance OHLCV + split/dividend `adj_close` (2020+) | `(symbol, date)` |
| `benchmark_prices` | Daily `SPY` benchmark OHLCV + `adj_close` (2020+) | `(symbol, date)` |
| `fundamentals` | SEC EDGAR XBRL quarterly & annual statements (32 financial fields + `filing_date` + `patched_fields`) | `(symbol, report_date, period)` |
| `fundamental_metrics` | 40 PIT quarterly/TTM & FY accounting, DuPont, liquidity, efficiency, and F/Z/M forensic scores | `(symbol, report_date, basis)` |
| `fundamental_ratios` | Daily PIT valuation multiples (`pe_ratio`, `pb_ratio`, `ev_ebitda`, `fcf_yield`, etc.) | `(symbol, calc_date)` |
| `company_segments` | Annual 10-K ASC 280 operating segment, product, and geography revenue/profit | `(symbol, report_date, dimension_type, member_key)` |
| `macro_rates` | FRED US Treasury curve (`DGS1MO`?`DGS30`), `T10YIE`, `DFF`, `BAMLH0A0HYM2` | `(series_id, obs_date)` |
| `company_filings` | SEC EDGAR filing index (`10-K`, `10-Q`, `8-K` with Item codes, `DEF 14A`) | `(symbol, accession_number)` |
| `insider_transactions` | SEC Form 4 XML transactions with `aff10b5One` & footnote Rule 10b5-1 detection | `(symbol, accession_number, transaction_index)` |
| `beneficial_ownership` | SEC Schedule 13D/13G structured XML (Dec 2024+) reporting persons, stakes, voting power, Item 4 | `(symbol, accession_number, reporting_person_index)` |

---

## Repository Structure

```text
stock-fundamentals/
??? .github/workflows/
?   ??? update_pipeline.yml        # Nightly Mon-Fri (daily) & Saturday (full) Neon sync + Vercel cache purge
?   ??? ci_tests.yml               # Push/PR CI: Python pytest (offline) + Next.js tsc & eslint
??? src/
?   ??? init_db.py                 # Idempotent DDL for all 11 tables, constraints, indexes & web_readonly grants
?   ??? sync_companies_sec.py      # S&P 100 company & CIK metadata sync
?   ??? fetch_prices.py            # Incremental Yahoo Finance daily stock prices
?   ??? fetch_benchmark_prices.py  # SPY benchmark price sync
?   ??? fetch_macro_fred.py        # FRED US Treasury & credit spread sync
?   ??? fetch_fundamentals_sec.py  # SEC XBRL parser (with fiscal-shift & split-adjustment guards)
?   ??? fetch_fundamentals_fallback.py # Verified supplemental patches (e.g. V, GM, BRK-B)
?   ??? calculate_metrics.py       # 40 PIT/TTM accounting metrics & F/Z/M scores
?   ??? calculate_ratios.py        # Daily PIT valuation ratios (incremental + COPY full rebuild)
?   ??? fetch_segments_sec.py      # Annual 10-K ASC 280 segment extraction
?   ??? fetch_filings_sec.py       # SEC filing timeline & 8-K item parser
?   ??? fetch_insiders_sec.py      # Concurrent Form 4 XML parser (Rule 10b5-1 aware)
?   ??? fetch_ownership_sec.py     # Concurrent Schedule 13D/13G XML parser (005- + issuerCik guarded)
?   ??? run_pipeline.py            # Unified orchestrator (--mode daily | full | fast)
?   ??? audit_data.py              # 11-table data quality & Neon storage audit
??? tests/
?   ??? test_sec_parser.py         # FDX fiscal-shift regression, duration classifier & split factor tests
?   ??? test_pit_and_financials.py # Strict PIT no-lookahead, 4Q contiguity, Financials exemption & DuPont tests
?   ??? test_ownership_xml.py      # 13D/13G XML parsing, 005- filter & third-party issuer guard tests
?   ??? test_live_db_integrity.py  # Live Neon invariants (-m live_db)
??? web/
?   ??? app/
?   ?   ??? page.tsx               # Cached SSR shell (use cache + market-data tag)
?   ?   ??? globals.css            # Terminal typography & @media print Tear Sheet rules
?   ?   ??? api/
?   ?       ??? symbol/[symbol]/   # Cached per-symbol bundle API
?   ?       ??? macro/             # Cached FRED macro history API
?   ?       ??? benchmark/         # SPY benchmark series API
?   ?       ??? revalidate/        # Bearer-authenticated Next.js 16 on-demand cache purge webhook
?   ??? components/terminal/       # 13 workspace panes + EventStudyView, PortOptimizerView, OwnershipView,
?   ?                              # FootballFieldView, TearSheetModal, CommandBar, GuideModal
?   ??? lib/                       # queries.ts, types.ts, eventStudy.ts, portfolioOptimizer.ts,
?                                  # quantRanker.ts, benchmarkAnalytics.ts, pxEvents.ts, csvExport.ts
??? pytest.ini
??? requirements.txt
```

---

## Local Setup & Environment Variables

### 1. Python Pipeline (`.env` at repo root)
```env
DATABASE_URL=postgresql://<owner>:<password>@<neon-host>/<db>?sslmode=require
SEC_USER_AGENT="YourName your.email@example.com"
FRED_API_KEY=<optional_fred_key>
FMP_API_KEY=<optional_fmp_key>
```

```bash
python -m venv .venv
# Windows PowerShell: .\.venv\Scripts\Activate.ps1
pip install -r requirements.txt pytest

# Initialize schema & run full or daily pipeline
python -m src.init_db
python -m src.run_pipeline --mode daily
python -m src.audit_data
```

### 2. Next.js Frontend (`web/.env.local`)
```env
DATABASE_URL=postgresql://<web_readonly>:<password>@<neon-host>/<db>?sslmode=require
REVALIDATE_SECRET=<random-32-byte-secret>
```

```bash
cd web
npm ci
npm run dev
```

---

## Automated Pipeline, Cache Revalidation & CI

* **Nightly / Weekly ETL (`.github/workflows/update_pipeline.yml`):**
  * Runs Mon?Fri at `23:00 UTC` (`--mode daily`) and Saturday at `06:00 UTC` (`--mode full --full-refresh-prices`).
  * On success, calls `POST ${VERCEL_APP_URL}/api/revalidate` with `Authorization: Bearer ${REVALIDATE_SECRET}` to purge Next.js 16 cache tags (`market-data`, `macro-rates`) immediately (`revalidateTag(tag, { expire: 0 })`).
  * Required GitHub Actions Secrets: `DATABASE_URL`, `SEC_USER_AGENT`, plus optional `FRED_API_KEY`, `FMP_API_KEY`, `VERCEL_APP_URL`, and `REVALIDATE_SECRET` (also set `REVALIDATE_SECRET` in Vercel Environment Variables).
* **CI & Verification Commands:**
  ```bash
  # Offline Python unit & regression tests (runs on every push/PR)
  pytest -m "not live_db" -v

  # Live Neon PostgreSQL integrity audit (requires DATABASE_URL)
  pytest -m live_db -v

  # Web typecheck, lint & production build
  cd web && npx tsc --noEmit && npm run lint && npm run build
  ```

---

## Attribution

* Market & Fundamental Data: **SEC EDGAR** (XBRL / Form 4 XML / Schedule 13D & 13G XML), **FRED** (Federal Reserve Bank of St. Louis), and **Yahoo Finance**.
* Charting: Interactive charts powered by [TradingView Lightweight Charts](https://www.tradingview.com/) (Apache License 2.0).