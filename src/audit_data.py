from collections import defaultdict
from datetime import date

from sqlalchemy import text

from src.db import get_engine

STALE_REPORT_CUTOFF = date(2026, 6, 30)


def fmt_pct(num: int, den: int) -> str:
    if den == 0:
        return "0.0%"
    return f"{(num / den) * 100:.1f}%"


def fmt_num(val, scale=1.0, decimals=2) -> str:
    if val is None:
        return "N/A"
    return f"{val * scale:,.{decimals}f}"


def run_audit():
    engine = get_engine()

    with engine.begin() as conn:
        db_size = conn.execute(
            text("SELECT pg_size_pretty(pg_database_size(current_database()));")
        ).scalar()

        audit_table_specs = [
            ("companies", "symbol", None),
            ("prices", "symbol", "date"),
            ("benchmark_prices", "symbol", "date"),
            ("fundamentals", "symbol", "report_date"),
            ("fundamental_metrics", "symbol", "report_date"),
            ("fundamental_ratios", "symbol", "calc_date"),
            ("company_segments", "symbol", "report_date"),
            ("macro_rates", "series_id", "obs_date"),
            ("company_filings", "symbol", "filing_date"),
            ("insider_transactions", "symbol", "filing_date"),
            ("beneficial_ownership", "symbol", "filing_date"),
        ]

        table_summaries = []
        for tbl, key_col, dt_col in audit_table_specs:
            exists = conn.execute(
                text("SELECT to_regclass(:t) IS NOT NULL;"),
                {"t": f"public.{tbl}"},
            ).scalar()
            if not exists:
                table_summaries.append((tbl, 0, 0, None, None, "MISSING"))
                continue

            total_size = conn.execute(
                text("SELECT pg_size_pretty(pg_total_relation_size(CAST(:t AS regclass)));"),
                {"t": f"public.{tbl}"},
            ).scalar()

            if dt_col:
                cnt, keys, dmin, dmax = conn.execute(
                    text(
                        f"SELECT COUNT(*), COUNT(DISTINCT {key_col}), MIN({dt_col}), MAX({dt_col}) FROM {tbl};"
                    )
                ).fetchone()
            else:
                cnt, keys = conn.execute(
                    text(f"SELECT COUNT(*), COUNT(DISTINCT {key_col}) FROM {tbl};")
                ).fetchone()
                dmin, dmax = None, None

            table_summaries.append((tbl, int(cnt or 0), int(keys or 0), dmin, dmax, total_size))

        rows = conn.execute(
            text(
                """
                WITH price_agg AS (
                    SELECT symbol, COUNT(*) AS price_rows, MIN(date) AS min_price_dt, MAX(date) AS max_price_dt
                    FROM prices
                    GROUP BY symbol
                ),
                fund_agg AS (
                    SELECT
                        symbol,
                        COUNT(*) FILTER (WHERE period = 'FY') AS fy_rows,
                        COUNT(*) FILTER (WHERE period IN ('Q1', 'Q2', 'Q3', 'Q4')) AS q_rows,
                        MAX(report_date) AS max_report_dt
                    FROM fundamentals
                    GROUP BY symbol
                ),
                ratio_agg AS (
                    SELECT symbol, COUNT(*) AS ratio_rows
                    FROM fundamental_ratios
                    GROUP BY symbol
                ),
                latest_ratio AS (
                    SELECT DISTINCT ON (symbol)
                        symbol, calc_date, price, market_cap, pe_ratio, pb_ratio,
                        roe, ev_ebitda, debt_to_equity, source_report_date
                    FROM fundamental_ratios
                    ORDER BY symbol, calc_date DESC
                )
                SELECT
                    c.symbol,
                    c.sector,
                    COALESCE(p.price_rows, 0) AS price_rows,
                    p.min_price_dt,
                    p.max_price_dt,
                    COALESCE(f.fy_rows, 0) AS fy_rows,
                    COALESCE(f.q_rows, 0) AS q_rows,
                    f.max_report_dt,
                    COALESCE(ra.ratio_rows, 0) AS ratio_rows,
                    lr.calc_date,
                    lr.price,
                    lr.market_cap,
                    lr.pe_ratio,
                    lr.pb_ratio,
                    lr.roe,
                    lr.ev_ebitda,
                    lr.debt_to_equity,
                    lr.source_report_date
                FROM companies c
                LEFT JOIN price_agg p ON p.symbol = c.symbol
                LEFT JOIN fund_agg f ON f.symbol = c.symbol
                LEFT JOIN ratio_agg ra ON ra.symbol = c.symbol
                LEFT JOIN latest_ratio lr ON lr.symbol = c.symbol
                ORDER BY c.symbol;
                """
            )
        ).mappings().all()

        fy_shares_rows = conn.execute(
            text(
                """
                SELECT symbol, report_date, weighted_avg_shares
                FROM fundamentals
                WHERE period = 'FY' AND weighted_avg_shares IS NOT NULL AND weighted_avg_shares > 0
                ORDER BY symbol ASC, report_date ASC;
                """
            )
        ).fetchall()

    print("=== 1. NEON DATABASE STORAGE & ROW COUNTS (ALL 10 TABLES) ===")
    print(f"Total Database Size: {db_size}")
    for tbl, cnt, keys, dmin, dmax, total_size in table_summaries:
        span = f"{dmin}..{dmax}" if dmin and dmax else "n/a"
        print(f"  {tbl:<22} {cnt:>9,} rows | keys={keys:>3} | {span:<22} | {total_size:>8}")

    non_fin = [r for r in rows if (r["sector"] or "").strip().lower() != "financials"]
    fin = [r for r in rows if (r["sector"] or "").strip().lower() == "financials"]

    print("\n=== 2. LATEST RATIO COVERAGE BY GROUP ===")
    for label, group in [("Non-Financials", non_fin), ("Financials", fin)]:
        n = len(group)
        print(f"\n{label} ({n} companies):")
        for metric in ("market_cap", "pe_ratio", "pb_ratio", "roe", "ev_ebitda", "debt_to_equity"):
            valid = sum(1 for r in group if r[metric] is not None)
            print(f"  {metric:<16} {valid:>3}/{n:<3} ({fmt_pct(valid, n)})")

    # Detect share count jumps across FY reports (possible split or share-class tag glitch)
    shares_by_sym: dict[str, list[tuple]] = defaultdict(list)
    for r in fy_shares_rows:
        shares_by_sym[r.symbol].append((r.report_date, float(r.weighted_avg_shares)))

    share_jump_flags: dict[str, str] = {}
    for sym, pts in shares_by_sym.items():
        if len(pts) < 2:
            continue
        max_step = 1.0
        jump_desc = ""
        for i in range(1, len(pts)):
            prev_dt, prev_v = pts[i - 1]
            curr_dt, curr_v = pts[i]
            ratio = max(curr_v / prev_v, prev_v / curr_v)
            if ratio > max_step:
                max_step = ratio
                jump_desc = f"share_jump({prev_dt}:{prev_v/1e9:.2f}B->{curr_dt}:{curr_v/1e9:.2f}B, {curr_v/prev_v:.2f}x)"
        if max_step >= 1.8:
            share_jump_flags[sym] = jump_desc

    print("\n=== 3. FLAGGED SYMBOLS (MISSING / STALE / ANOMALIES) ===")
    flagged = []
    for r in rows:
        sym = r["symbol"]
        is_fin = (r["sector"] or "").strip().lower() == "financials"
        flags = []

        if r["price_rows"] == 0:
            flags.append("NO_PRICES")
        elif r["price_rows"] < 1000:
            flags.append(f"short_prices({r['price_rows']})")

        if r["fy_rows"] == 0 and r["q_rows"] == 0:
            flags.append("NO_FUNDAMENTALS")
        else:
            if r["fy_rows"] < 3:
                flags.append(f"few_FY({r['fy_rows']})")
            if r["q_rows"] < 4:
                flags.append(f"few_Q({r['q_rows']})")
            if r["max_report_dt"] is None or r["max_report_dt"] < STALE_REPORT_CUTOFF:
                flags.append(f"stale_report({r['max_report_dt']})")

        if r["ratio_rows"] == 0:
            flags.append("NO_RATIOS")
        else:
            mc = r["market_cap"]
            if mc is None:
                flags.append("NULL_MCAP")
            elif mc < 15e9 or mc > 6000e9:
                flags.append(f"outlier_MCAP(${mc/1e9:,.1f}B)")

            if not is_fin:
                if r["ev_ebitda"] is None:
                    flags.append("NULL_EV_EBITDA")
                elif r["ev_ebitda"] > 100 or r["ev_ebitda"] < 2:
                    flags.append(f"outlier_EV/EBITDA({r['ev_ebitda']:.1f})")
                if r["debt_to_equity"] is None:
                    flags.append("NULL_DE")
            else:
                if r["ev_ebitda"] is not None or r["debt_to_equity"] is not None:
                    flags.append("FIN_SHOULD_BE_NULL")

            if r["pe_ratio"] is not None and (r["pe_ratio"] > 200 or r["pe_ratio"] < 3):
                flags.append(f"outlier_PE({r['pe_ratio']:.1f})")
            if r["pb_ratio"] is not None and r["pb_ratio"] > 100:
                flags.append(f"outlier_PB({r['pb_ratio']:.1f})")

        if sym in share_jump_flags:
            flags.append(share_jump_flags[sym])

        if flags:
            flagged.append((sym, r["sector"], flags))

    if not flagged:
        print("No issues detected across all 100 companies.")
    else:
        print(f"Total flagged companies: {len(flagged)} / {len(rows)}")
        for sym, sec, flags in flagged:
            print(f"  {sym:<6} [{sec:<22}] -> {', '.join(flags)}")


if __name__ == "__main__":
    run_audit()
