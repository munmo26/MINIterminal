import os
import time
from datetime import date

import requests
from dotenv import load_dotenv
from sqlalchemy import text

from src.db import get_engine

load_dotenv()

SEC_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
VALID_FORMS = {"10-K", "10-K/A", "10-Q", "10-Q/A"}

XOM_SYM = ["XOM"]
SHARE_SYMS = ["MCD", "COP", "BRK-B", "V"]
STALE_SYMS = ["C", "DUK", "NEE", "SO"]
EV_DEBT_SYMS = [
    "ANET", "ISRG", "BMY", "CAT", "COP", "CVX", "DE", "EMR",
    "GE", "GILD", "GM", "IBM", "JNJ", "LLY", "MRK", "PFE",
]
DEBT_CHECK_SYMS = {"ANET", "ISRG", "CAT", "GM"}
SANITY_SYMS = ["PANW"]

ALL_INSPECT_SYMS = sorted(
    set(XOM_SYM + SHARE_SYMS + STALE_SYMS + EV_DEBT_SYMS + SANITY_SYMS)
)


def get_sec_headers() -> dict:
    ua = os.getenv("SEC_USER_AGENT", "").strip()
    if not ua or "@" not in ua:
        raise ValueError("SEC_USER_AGENT must be set in .env with a real email.")
    return {
        "User-Agent": ua,
        "Accept-Encoding": "gzip, deflate",
    }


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


def fetch_facts(session: requests.Session, cik: str) -> dict:
    url = SEC_FACTS_URL.format(cik=str(cik).zfill(10))
    resp = session.get(url, timeout=30)
    resp.raise_for_status()
    return resp.json()


def load_ciks(conn, symbols: list[str]) -> dict[str, str]:
    rows = conn.execute(
        text("SELECT symbol, cik FROM companies WHERE symbol = ANY(:syms);"),
        {"syms": symbols},
    ).fetchall()
    return {r.symbol: r.cik for r in rows}


def scan_matching_tags(
    ns_dict: dict,
    keywords: list[str],
    min_end: date,
    unit_filter: str | None = None,
    limit: int = 12,
) -> list[tuple]:
    """Return [(tag, unit, latest_end, days, form, val, count)] for matching tags."""
    matches = []
    kw_lower = [k.lower() for k in keywords]

    for tag, obj in ns_dict.items():
        tl = tag.lower()
        if not any(k in tl for k in kw_lower):
            continue
        for unit, items in obj.get("units", {}).items():
            if unit_filter and unit != unit_filter:
                continue
            valid = []
            for it in items:
                form = str(it.get("form", "")).upper()
                if form not in VALID_FORMS:
                    continue
                end_dt = parse_date(it.get("end"))
                if end_dt is None or end_dt < min_end:
                    continue
                start_dt = parse_date(it.get("start"))
                days = (end_dt - start_dt).days if start_dt else 0
                filed_dt = parse_date(it.get("filed")) or date(1900, 1, 1)
                valid.append((end_dt, filed_dt, days, form, it.get("val")))
            if valid:
                valid.sort(key=lambda x: (x[0], x[1]))
                latest = valid[-1]
                matches.append((tag, unit, latest[0], latest[2], latest[3], latest[4], len(valid)))

    matches.sort(key=lambda x: (x[2], x[6]), reverse=True)
    return matches[:limit]


def inspect_xom(facts: dict):
    print("\n================ 1. XOM DEEP DIVE ================")
    all_ns = facts.get("facts", {})
    print("Namespaces:", {k: len(v) for k, v in all_ns.items()})
    us_gaap = all_ns.get("us-gaap", {})

    forms_seen = set()
    max_end = None
    for obj in us_gaap.values():
        for items in obj.get("units", {}).values():
            for it in items:
                f = str(it.get("form", "")).upper()
                if f:
                    forms_seen.add(f)
                if f in VALID_FORMS:
                    ed = parse_date(it.get("end"))
                    if ed and (max_end is None or ed > max_end):
                        max_end = ed
    print(f"Forms seen in us-gaap: {sorted(forms_seen)} | Latest 10-K/Q end: {max_end}")

    print("\nTop Revenue / Sales / NetIncome / Profit tags (end >= 2024-01-01):")
    for row in scan_matching_tags(
        us_gaap,
        ["revenue", "sales", "netincome", "profitloss", "operatingincome"],
        date(2024, 1, 1),
        unit_filter="USD",
        limit=20,
    ):
        tag, unit, end_dt, days, form, val, cnt = row
        print(f"  {tag:<60} end={end_dt} days={days:<3} {form:<6} val={fmt_val(val):>12} (n={cnt})")


def inspect_shares(facts_map: dict[str, dict]):
    print("\n================ 2. SHARES & MULTI-CLASS AUDIT (MCD, COP, BRK-B, V) ================")
    for sym in SHARE_SYMS:
        facts = facts_map.get(sym, {})
        us_gaap = facts.get("facts", {}).get("us-gaap", {})
        dei = facts.get("facts", {}).get("dei", {})
        print(f"\n--- {sym} ---")

        if sym in ("MCD", "COP"):
            for tag in [
                "WeightedAverageNumberOfDilutedSharesOutstanding",
                "WeightedAverageNumberOfSharesOutstandingBasic",
                "CommonStockSharesOutstanding",
            ]:
                items = us_gaap.get(tag, {}).get("units", {}).get("shares", [])
                fy_pts = []
                for it in items:
                    form = str(it.get("form", "")).upper()
                    if not form.startswith("10-K"):
                        continue
                    end_dt = parse_date(it.get("end"))
                    start_dt = parse_date(it.get("start"))
                    filed_dt = parse_date(it.get("filed"))
                    if end_dt is None or end_dt < date(2019, 1, 1):
                        continue
                    days = (end_dt - start_dt).days if start_dt else 0
                    if start_dt and not (330 <= days <= 385):
                        continue
                    fy_pts.append((end_dt, filed_dt, form, it.get("val")))
                if fy_pts:
                    # Keep latest filed per end_dt
                    by_end = {}
                    for end_dt, filed_dt, form, val in sorted(fy_pts, key=lambda x: (x[0], x[1] or date(1900, 1, 1))):
                        by_end[end_dt] = (filed_dt, form, val)
                    print(f"  us-gaap:{tag} (FY 10-K):")
                    for ed in sorted(by_end.keys()):
                        fd, fm, v = by_end[ed]
                        print(f"    end={ed} filed={fd} {fm:<6} raw_val={v}")
            dei_items = dei.get("EntityCommonStockSharesOutstanding", {}).get("units", {}).get("shares", [])
            recent_dei = [
                (parse_date(i.get("end")), parse_date(i.get("filed")), i.get("form"), i.get("val"))
                for i in dei_items
                if parse_date(i.get("end")) and parse_date(i.get("end")) >= date(2024, 1, 1)
            ]
            if recent_dei:
                recent_dei.sort(key=lambda x: (x[0], x[1] or date(1900, 1, 1)))
                print("  dei:EntityCommonStockSharesOutstanding (latest 3):")
                for ed, fd, fm, v in recent_dei[-3:]:
                    print(f"    end={ed} filed={fd} {fm:<6} raw_val={v}")
        else:
            print("  us-gaap tags with unit='shares' (end >= 2025-01-01):")
            for row in scan_matching_tags(us_gaap, [""], date(2025, 1, 1), unit_filter="shares", limit=15):
                tag, unit, end_dt, days, form, val, cnt = row
                print(f"    {tag:<58} end={end_dt} days={days:<3} {form:<6} raw_val={val}")
            print("  dei tags with unit='shares' (end >= 2025-01-01):")
            for row in scan_matching_tags(dei, [""], date(2025, 1, 1), unit_filter="shares", limit=5):
                tag, unit, end_dt, days, form, val, cnt = row
                print(f"    {tag:<58} end={end_dt} days={days:<3} {form:<6} raw_val={val}")


def inspect_stale(facts_map: dict[str, dict]):
    print("\n================ 3. STALE REPORT AUDIT (C, DUK, NEE, SO) ================")
    for sym in STALE_SYMS:
        facts = facts_map.get(sym, {})
        us_gaap = facts.get("facts", {}).get("us-gaap", {})
        max_10k = None
        max_10q = None
        for obj in us_gaap.values():
            for items in obj.get("units", {}).values():
                for it in items:
                    f = str(it.get("form", "")).upper()
                    ed = parse_date(it.get("end"))
                    if not ed:
                        continue
                    if f.startswith("10-K") and (max_10k is None or ed > max_10k):
                        max_10k = ed
                    elif f.startswith("10-Q") and (max_10q is None or ed > max_10q):
                        max_10q = ed
        print(f"\n--- {sym} | Max 10-K end: {max_10k} | Max 10-Q end: {max_10q} ---")
        for row in scan_matching_tags(
            us_gaap,
            ["revenue", "netincome", "profitloss", "interestanddividend", "operatingincome"],
            date(2026, 1, 1),
            unit_filter="USD",
            limit=10,
        ):
            tag, unit, end_dt, days, form, val, cnt = row
            print(f"  {tag:<58} end={end_dt} days={days:<3} {form:<6} val={fmt_val(val):>11}")


def inspect_ev_and_debt(conn, facts_map: dict[str, dict]):
    print("\n================ 4. NULL EV/EBITDA & DEBT AUDIT (16 NON-FINANCIALS) ================")
    for sym in EV_DEBT_SYMS:
        db_rows = conn.execute(
            text(
                """
                SELECT report_date, period, revenue, net_income, ebitda, total_debt, cash_and_equivalents, shareholders_equity
                FROM fundamentals
                WHERE symbol = :sym
                ORDER BY report_date DESC, period ASC
                LIMIT 6;
                """
            ),
            {"sym": sym},
        ).mappings().all()

        ebitda_nulls = [f"{r['period']}({r['report_date']})" for r in db_rows if r["ebitda"] is None]
        debt_nulls = [f"{r['period']}({r['report_date']})" for r in db_rows if r["total_debt"] is None]
        cash_nulls = [f"{r['period']}({r['report_date']})" for r in db_rows if r["cash_and_equivalents"] is None]
        eq_nulls = [
            f"{r['period']}({r['report_date']})={fmt_val(r['shareholders_equity'])}"
            for r in db_rows
            if r["shareholders_equity"] is None or r["shareholders_equity"] <= 0
        ]

        facts = facts_map.get(sym, {})
        us_gaap = facts.get("facts", {}).get("us-gaap", {})

        # Check presence of OperatingIncomeLoss and our D&A tags in 2025-2026
        op_hits = scan_matching_tags(us_gaap, ["OperatingIncomeLoss"], date(2025, 1, 1), "USD", limit=3)
        da_hits = scan_matching_tags(
            us_gaap,
            ["Depreciation", "Amortization", "Depletion"],
            date(2025, 1, 1),
            "USD",
            limit=6,
        )

        print(f"\n--- {sym} ---")
        print(f"  DB recent NULLs -> ebitda:{ebitda_nulls or 'OK'} | debt:{debt_nulls or 'OK'} | cash:{cash_nulls or 'OK'} | eq<=0:{eq_nulls or 'OK'}")
        if not op_hits:
            alt_op = scan_matching_tags(
                us_gaap,
                ["IncomeLossFromContinuingOperationsBefore", "OperatingIncome", "CostsAndExpenses", "InterestExpense"],
                date(2025, 1, 1),
                "USD",
                limit=6,
            )
            print("  NO OperatingIncomeLoss (2025+). Candidates:")
            for tag, _, end_dt, days, form, val, _ in alt_op:
                print(f"    {tag:<62} end={end_dt} d={days:<3} {form:<5} val={fmt_val(val):>10}")
        else:
            t, _, ed, d, fm, v, c = op_hits[0]
            print(f"  OperatingIncomeLoss OK: {t} end={ed} d={d} {fm} val={fmt_val(v)} (n={c})")

        print("  D&A tags (2025+):")
        if not da_hits:
            print("    NONE")
        else:
            for tag, _, end_dt, days, form, val, cnt in da_hits:
                print(f"    {tag:<62} end={end_dt} d={days:<3} {form:<5} val={fmt_val(val):>10} (n={cnt})")

        if sym in DEBT_CHECK_SYMS:
            debt_hits = scan_matching_tags(
                us_gaap,
                ["Debt", "LeaseLiability", "Borrowing", "CommercialPaper", "NotesPayable"],
                date(2025, 1, 1),
                "USD",
                limit=8,
            )
            print("  Debt/Lease tags (2025+):")
            if not debt_hits:
                print("    NONE")
            else:
                for tag, _, end_dt, days, form, val, _ in debt_hits:
                    print(f"    {tag:<62} end={end_dt} d={days:<3} {form:<5} val={fmt_val(val):>10}")


def inspect_sanity(conn):
    print("\n================ 5. SANITY CHECK (PANW) ================")
    rows = conn.execute(
        text(
            """
            SELECT report_date, filing_date, period, revenue, net_income, ebitda, weighted_avg_shares, total_debt, cash_and_equivalents
            FROM fundamentals
            WHERE symbol = 'PANW'
            ORDER BY report_date DESC, period ASC
            LIMIT 6;
            """
        )
    ).mappings().all()
    for r in rows:
        print(
            f"  {r['period']:<3} end={r['report_date']} filed={r['filing_date']} "
            f"rev={fmt_val(r['revenue'])} ni={fmt_val(r['net_income'])} "
            f"ebitda={fmt_val(r['ebitda'])} sh={fmt_val(r['weighted_avg_shares'])}"
        )


def run():
    headers = get_sec_headers()
    engine = get_engine()

    with engine.begin() as conn:
        cik_map = load_ciks(conn, ALL_INSPECT_SYMS)

    session = requests.Session()
    session.headers.update(headers)

    facts_map: dict[str, dict] = {}
    print(f"Fetching SEC companyfacts for {len(ALL_INSPECT_SYMS)} diagnostic symbols (read-only)...")
    for sym in ALL_INSPECT_SYMS:
        cik = cik_map.get(sym)
        if not cik:
            print(f"  {sym}: missing CIK")
            continue
        try:
            facts_map[sym] = fetch_facts(session, cik)
        except Exception as exc:
            print(f"  {sym}: fetch error -> {exc}")
        time.sleep(0.18)

    if "XOM" in facts_map:
        inspect_xom(facts_map["XOM"])

    inspect_shares(facts_map)
    inspect_stale(facts_map)

    with engine.begin() as conn:
        inspect_ev_and_debt(conn, facts_map)
        inspect_sanity(conn)


if __name__ == "__main__":
    run()
