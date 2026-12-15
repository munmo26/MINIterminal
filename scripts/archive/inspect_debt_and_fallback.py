import os
import time
from datetime import date

import requests
from dotenv import load_dotenv
from sqlalchemy import text

from src.db import get_engine
from src.fetch_fundamentals_sec import (
    INSTANT_TAGS,
    compute_total_debt,
    extract_instant_metric,
    get_sec_headers,
)

load_dotenv()

SEC_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
SEC_SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik}.json"
FMP_BASE_URL = "https://financialmodelingprep.com/stable"

VALID_FORMS = {"10-K", "10-K/A", "10-Q", "10-Q/A"}

DEBT_KEYWORDS = (
    "debt",
    "borrow",
    "note",
    "loan",
    "credit",
    "lease",
    "commercialpaper",
    "bond",
    "obligation",
    "financing",
    "payable",
)

EXCLUDE_KEYWORDS = (
    "availableforsale",
    "debtsecurities",
    "marketable",
    "fairvalue",
    "maturities",
    "unrealized",
    "allowance",
    "accretion",
    "heldtomaturity",
    "interestpaid",
    "proceeds",
    "repayment",
    "tax",
    "dividend",
    "accountspayable",
    "employeerelated",
    "pension",
    "postretirement",
    "assetretirement",
    "environmental",
    "deferredrevenue",
)

DEBT_TAG_KEYS = [
    "lt_debt_noncurrent",
    "lt_debt_cap_lease",
    "lt_debt_generic",
    "debt_current",
    "lt_debt_current",
    "lt_debt_cap_lease_current",
    "short_term_borrowings",
    "commercial_paper",
    "op_lease_total",
    "op_lease_current",
    "op_lease_noncurrent",
    "fin_lease_total",
    "fin_lease_current",
    "fin_lease_noncurrent",
]


def parse_date(val) -> date | None:
    if not val:
        return None
    try:
        return date.fromisoformat(str(val)[:10])
    except ValueError:
        return None


def fmt_val(val) -> str:
    if val is None:
        return "None"
    try:
        f = float(val)
    except (TypeError, ValueError):
        return str(val)
    if abs(f) >= 1e9:
        return f"{f / 1e9:,.3f}B"
    if abs(f) >= 1e6:
        return f"{f / 1e6:,.2f}M"
    return f"{f:,.2f}"


def scan_nonfin_low_debt(conn):
    print("================ 1. NON-FINANCIAL LOW/NULL DEBT SCAN (NEON) ================")
    rows = conn.execute(
        text(
            """
            WITH latest_ratio AS (
                SELECT DISTINCT ON (symbol)
                    symbol, calc_date, price, market_cap, ev_ebitda, debt_to_equity, source_report_date
                FROM fundamental_ratios
                ORDER BY symbol, calc_date DESC
            ),
            latest_fund AS (
                SELECT DISTINCT ON (symbol)
                    symbol, report_date, period, total_assets, shareholders_equity, total_debt, cash_and_equivalents
                FROM fundamentals
                ORDER BY symbol, report_date DESC, CASE WHEN period = 'FY' THEN 1 ELSE 2 END
            )
            SELECT
                c.symbol,
                c.sector,
                lr.debt_to_equity,
                lr.ev_ebitda,
                lr.source_report_date,
                lf.total_debt,
                lf.shareholders_equity
            FROM companies c
            LEFT JOIN latest_ratio lr ON lr.symbol = c.symbol
            LEFT JOIN latest_fund lf ON lf.symbol = c.symbol
            WHERE LOWER(COALESCE(c.sector, '')) <> 'financials'
              AND (
                    (lr.debt_to_equity IS NOT NULL AND lr.debt_to_equity < 0.05)
                 OR (lr.debt_to_equity IS NULL AND COALESCE(lf.shareholders_equity, 1) > 0)
              )
            ORDER BY lr.debt_to_equity ASC NULLS FIRST, c.symbol;
            """
        )
    ).mappings().all()

    for r in rows:
        de_str = f"{r['debt_to_equity']:.3f}" if r["debt_to_equity"] is not None else "NULL"
        ev_str = f"{r['ev_ebitda']:.2f}" if r["ev_ebitda"] is not None else "NULL"
        print(
            f"  {r['symbol']:<6} [{r['sector']:<22}] D/E={de_str:<6} EV/EBITDA={ev_str:<6} "
            f"debt={fmt_val(r['total_debt']):>10} eq={fmt_val(r['shareholders_equity']):>10} "
            f"rep={r['source_report_date']}"
        )

    print("\n--- Recent DB rows for ANET, CVX, GM ---")
    for sym in ("ANET", "CVX", "GM"):
        f_rows = conn.execute(
            text(
                """
                SELECT report_date, period, total_assets, shareholders_equity, total_debt, cash_and_equivalents
                FROM fundamentals
                WHERE symbol = :sym
                ORDER BY report_date DESC, period ASC
                LIMIT 6;
                """
            ),
            {"sym": sym},
        ).mappings().all()
        print(f"  {sym}:")
        for r in f_rows:
            print(
                f"    {r['period']:<3} {r['report_date']} | assets={fmt_val(r['total_assets']):>10} "
                f"eq={fmt_val(r['shareholders_equity']):>10} debt={fmt_val(r['total_debt']):>10} "
                f"cash={fmt_val(r['cash_and_equivalents']):>10}"
            )


def inspect_bs_debt_tags(sec_session: requests.Session, cik_map: dict[str, str]):
    print("\n================ 2. SEC BALANCE-SHEET DEBT TAGS (CVX, GM, ANET) ================")
    for sym in ("CVX", "GM", "ANET"):
        cik = cik_map.get(sym)
        if not cik:
            print(f"\n--- {sym}: missing CIK ---")
            continue

        resp = sec_session.get(SEC_FACTS_URL.format(cik=cik.zfill(10)), timeout=30)
        resp.raise_for_status()
        facts = resp.json().get("facts", {})
        us_gaap = facts.get("us-gaap", {})
        print(f"\n--- {sym} (CIK {cik}) | Namespaces: {list(facts.keys())} ---")

        # Show what our current INSTANT_TAGS matched on latest dates
        inst = {
            name: extract_instant_metric(us_gaap, tags, unit)
            for name, (tags, unit) in INSTANT_TAGS.items()
        }
        all_dts = sorted({dt for k in DEBT_TAG_KEYS for dt in inst[k].keys()})
        recent_dts = all_dts[-3:] if all_dts else []
        print("  Current INSTANT_TAGS debt matches (latest 3 dates):")
        if not recent_dts:
            print("    NONE")
        for dt in recent_dts:
            hits = {k: fmt_val(inst[k][dt]) for k in DEBT_TAG_KEYS if dt in inst[k]}
            tot = compute_total_debt(inst, dt)
            print(f"    {dt} -> computed={fmt_val(tot)} | parts={hits}")

        # Scan ALL instant USD balance-sheet debt/liability tags (2025+)
        candidates = []
        for ns_name, ns_dict in facts.items():
            for tag, obj in ns_dict.items():
                tl = tag.lower()
                if not any(k in tl for k in DEBT_KEYWORDS):
                    continue
                if any(ex in tl for ex in EXCLUDE_KEYWORDS):
                    continue
                usd_items = obj.get("units", {}).get("USD", [])
                by_end = {}
                for it in usd_items:
                    form = str(it.get("form", "")).upper()
                    if form not in VALID_FORMS or it.get("start") is not None:
                        continue
                    end_dt = parse_date(it.get("end"))
                    filed_dt = parse_date(it.get("filed")) or date(1900, 1, 1)
                    val = it.get("val")
                    if end_dt is None or end_dt < date(2025, 1, 1) or val is None:
                        continue
                    try:
                        fval = float(val)
                    except (TypeError, ValueError):
                        continue
                    cur = by_end.get(end_dt)
                    if cur is None or filed_dt > cur[0]:
                        by_end[end_dt] = (filed_dt, form, fval)

                if by_end:
                    latest_dt = max(by_end.keys())
                    k_dts = [d for d, (_, fm, _) in by_end.items() if fm.startswith("10-K")]
                    latest_k = max(k_dts) if k_dts else None
                    max_abs = max(abs(v[2]) for v in by_end.values())
                    candidates.append(
                        (
                            max_abs,
                            f"{ns_name}:{tag}",
                            latest_dt,
                            by_end[latest_dt][1],
                            by_end[latest_dt][2],
                            latest_k,
                            by_end[latest_k][2] if latest_k else None,
                            len(by_end),
                        )
                    )

        candidates.sort(key=lambda x: x[0], reverse=True)
        print("  Top balance-sheet debt/lease candidates (2025+, instant USD, sorted by value):")
        if not candidates:
            print("    NONE")
        for _, fqtag, l_dt, l_fm, l_val, k_dt, k_val, cnt in candidates[:18]:
            k_str = f"10-K({k_dt})={fmt_val(k_val)}" if k_dt else "10-K=None"
            print(
                f"    {fqtag:<62} latest({l_dt},{l_fm})={fmt_val(l_val):>10} | {k_str:<24} (n={cnt})"
            )

        time.sleep(0.2)


def inspect_xom_and_fmp(conn, sec_session: requests.Session, cik_map: dict[str, str]):
    print("\n================ 3. XOM SEC SUBMISSIONS & FMP FALLBACK PROBE ================")
    meta = conn.execute(
        text(
            """
            SELECT c.symbol, c.company_name, c.cik,
                   (SELECT p.close FROM prices p WHERE p.symbol = c.symbol ORDER BY p.date DESC LIMIT 1) AS last_close
            FROM companies c
            WHERE c.symbol IN ('XOM', 'BRK-B', 'V')
            ORDER BY c.symbol;
            """
        )
    ).mappings().all()
    close_map = {m["symbol"]: float(m["last_close"]) if m["last_close"] is not None else None for m in meta}

    for m in meta:
        print(f"  DB company: {m['symbol']:<6} | CIK={m['cik']} | {m['company_name']} | last_close={m['last_close']}")

    # Check XOM submissions on SEC
    xom_cik = cik_map.get("XOM")
    if xom_cik:
        try:
            resp = sec_session.get(SEC_SUBMISSIONS_URL.format(cik=xom_cik.zfill(10)), timeout=20)
            resp.raise_for_status()
            recent = resp.json().get("filings", {}).get("recent", {})
            forms = recent.get("form", [])
            fdates = recent.get("filingDate", [])
            rdates = recent.get("reportDate", [])
            hits = []
            for fm, fd, rd in zip(forms, fdates, rdates):
                if fm in ("10-K", "10-K/A", "10-Q", "10-Q/A"):
                    hits.append(f"{fm}(rep={rd}, filed={fd})")
                    if len(hits) >= 8:
                        break
            print(f"  XOM SEC submissions (latest 10-K/Q): {', '.join(hits)}")
        except Exception as exc:
            print(f"  XOM SEC submissions error: {exc}")

    # Probe FMP free-tier coverage without exposing API key
    api_key = os.getenv("FMP_API_KEY", "").strip()
    if not api_key:
        print("\n  FMP_API_KEY not found in .env; skipping FMP probe.")
        return

    fmp_session = requests.Session()
    fmp_session.headers.update({"User-Agent": "stock-fundamentals-pipeline/1.0"})

    print("\n--- FMP Stable Endpoint Probe (XOM, BRK-B, BRK.B, V) ---")
    probe_list = [
        ("XOM", "XOM", "annual"),
        ("XOM", "XOM", "quarter"),
        ("BRK-B", "BRK-B", "annual"),
        ("BRK-B", "BRK.B", "annual"),
        ("V", "V", "annual"),
        ("V", "V", "quarter"),
    ]
    for db_sym, fmp_sym, period in probe_list:
        url = f"{FMP_BASE_URL}/income-statement"
        params = {"symbol": fmp_sym, "period": period, "limit": 4, "apikey": api_key}
        try:
            r = fmp_session.get(url, params=params, timeout=15)
            if r.status_code != 200:
                snippet = r.text[:140].replace("\n", " ")
                print(f"  FMP {fmp_sym:<6} ({period:<7}) -> HTTP {r.status_code}: {snippet}")
            else:
                data = r.json()
                if isinstance(data, list) and data:
                    rec = data[0]
                    sh_dil = rec.get("weightedAverageShsOutDil")
                    sh_bas = rec.get("weightedAverageShsOut")
                    sh_use = sh_dil or sh_bas
                    close_px = close_map.get(db_sym)
                    mcap = (float(sh_use) * close_px) if (sh_use and close_px) else None
                    print(
                        f"  FMP {fmp_sym:<6} ({period:<7}) -> OK ({len(data)} rows) | "
                        f"latest={rec.get('date')} ({rec.get('period')}, filed={rec.get('filingDate')}) | "
                        f"rev={fmt_val(rec.get('revenue'))} ni={fmt_val(rec.get('netIncome'))} "
                        f"sh_dil={fmt_val(sh_dil)} sh_bas={fmt_val(sh_bas)} implied_mcap={fmt_val(mcap)}"
                    )
                else:
                    print(f"  FMP {fmp_sym:<6} ({period:<7}) -> HTTP 200 empty/non-list: {str(data)[:120]}")
        except Exception as exc:
            print(f"  FMP {fmp_sym:<6} ({period:<7}) -> exception: {exc}")
        time.sleep(0.35)


def run():
    engine = get_engine()
    sec_session = requests.Session()
    sec_session.headers.update(get_sec_headers())

    with engine.begin() as conn:
        scan_nonfin_low_debt(conn)
        rows = conn.execute(
            text("SELECT symbol, cik FROM companies WHERE symbol IN ('CVX', 'GM', 'ANET', 'XOM', 'BRK-B', 'V');")
        ).fetchall()
        cik_map = {r.symbol: r.cik for r in rows}

    inspect_bs_debt_tags(sec_session, cik_map)

    with engine.begin() as conn:
        inspect_xom_and_fmp(conn, sec_session, cik_map)


if __name__ == "__main__":
    run()
