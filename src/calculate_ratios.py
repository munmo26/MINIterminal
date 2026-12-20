import argparse
import csv
import io
import math
import sys
from collections import defaultdict
from datetime import date, timedelta

import pandas as pd
from psycopg2.extras import execute_values
from sqlalchemy import text

from src.config import SP100_SYMBOLS, SYMBOLS
from src.db import get_engine

QUARTER_PERIODS = {"Q1", "Q2", "Q3", "Q4"}
INCR_OVERLAP_DAYS = 14
COPY_BATCH_SYMBOLS = 25


def clean_float(value):
    if value is None or pd.isna(value):
        return None
    val = float(value)
    if not math.isfinite(val):
        return None
    return val


def safe_div(numerator, denominator, require_positive_num=False, require_positive_den=True):
    num = clean_float(numerator)
    den = clean_float(denominator)
    if num is None or den is None:
        return None
    if require_positive_num and num <= 0:
        return None
    if require_positive_den and den <= 0:
        return None
    if den == 0:
        return None
    return clean_float(num / den)


def load_sync_metadata(conn, symbols: list[str]) -> list[dict]:
    rows = conn.execute(
        text(
            """
            WITH ratio_agg AS (
                SELECT
                    symbol,
                    MAX(calc_date) AS max_ratio_date,
                    MAX(updated_at) AS max_ratio_upd,
                    COUNT(*) AS ratio_cnt
                FROM fundamental_ratios
                WHERE symbol = ANY(:syms)
                GROUP BY symbol
            ),
            price_agg AS (
                SELECT
                    p.symbol,
                    MAX(p.date) AS max_price_date,
                    MAX(p.updated_at) AS max_price_upd,
                    MAX(p.updated_at) FILTER (
                        WHERE p.date < COALESCE(ra.max_ratio_date, DATE '1900-01-01') - INTERVAL '14 days'
                    ) AS hist_price_upd
                FROM prices p
                LEFT JOIN ratio_agg ra ON ra.symbol = p.symbol
                WHERE p.symbol = ANY(:syms)
                GROUP BY p.symbol
            ),
            fund_agg AS (
                SELECT
                    symbol,
                    MAX(updated_at) AS max_fund_upd
                FROM fundamentals
                WHERE symbol = ANY(:syms)
                GROUP BY symbol
            )
            SELECT
                c.symbol,
                COALESCE(c.sector, '') AS sector,
                pa.max_price_date,
                pa.max_price_upd,
                pa.hist_price_upd,
                fa.max_fund_upd,
                ra.max_ratio_date,
                ra.max_ratio_upd,
                COALESCE(ra.ratio_cnt, 0) AS ratio_cnt
            FROM companies c
            LEFT JOIN price_agg pa ON pa.symbol = c.symbol
            LEFT JOIN fund_agg fa ON fa.symbol = c.symbol
            LEFT JOIN ratio_agg ra ON ra.symbol = c.symbol
            WHERE c.symbol = ANY(:syms)
            ORDER BY c.symbol;
            """
        ),
        {"syms": symbols},
    ).mappings().all()
    return [dict(r) for r in rows]


def load_fundamentals_bulk(conn, symbols: list[str]) -> tuple[dict[str, list[dict]], dict[str, int]]:
    if not symbols:
        return {}, {}

    rows = conn.execute(
        text(
            """
            SELECT
                symbol,
                report_date,
                filing_date,
                period,
                revenue,
                operating_income,
                net_income,
                ebitda,
                weighted_avg_shares,
                total_assets,
                shareholders_equity,
                total_debt,
                cash_and_equivalents,
                operating_cash_flow,
                capital_expenditure
            FROM fundamentals
            WHERE symbol = ANY(:syms)
            ORDER BY symbol ASC, report_date ASC, period ASC;
            """
        ),
        {"syms": symbols},
    ).mappings().all()

    by_sym: dict[str, list[dict]] = defaultdict(list)
    null_fd_counts: dict[str, int] = defaultdict(int)

    for r in rows:
        if r["report_date"] is None:
            continue
        sym = r["symbol"]
        if r["filing_date"] is None:
            null_fd_counts[sym] += 1
            eff_dt = r["report_date"]
        else:
            eff_dt = r["filing_date"]
        by_sym[sym].append(
            {
                "report_date": r["report_date"],
                "effective_date": eff_dt,
                "period": str(r["period"]).strip().upper(),
                "revenue": clean_float(r["revenue"]),
                "operating_income": clean_float(r["operating_income"]),
                "net_income": clean_float(r["net_income"]),
                "ebitda": clean_float(r["ebitda"]),
                "weighted_avg_shares": clean_float(r["weighted_avg_shares"]),
                "total_assets": clean_float(r["total_assets"]),
                "shareholders_equity": clean_float(r["shareholders_equity"]),
                "total_debt": clean_float(r["total_debt"]),
                "cash_and_equivalents": clean_float(r["cash_and_equivalents"]),
                "operating_cash_flow": clean_float(r["operating_cash_flow"]),
                "capital_expenditure": clean_float(r["capital_expenditure"]),
            }
        )
    return by_sym, null_fd_counts


def load_prices_bulk(conn, symbols: list[str], min_date: date | None = None) -> dict[str, pd.DataFrame]:
    if not symbols:
        return {}

    if min_date is not None:
        rows = conn.execute(
            text(
                """
                SELECT symbol, date, close
                FROM prices
                WHERE symbol = ANY(:syms)
                  AND date >= :min_date
                ORDER BY symbol ASC, date ASC;
                """
            ),
            {"syms": symbols, "min_date": min_date},
        ).fetchall()
    else:
        rows = conn.execute(
            text(
                """
                SELECT symbol, date, close
                FROM prices
                WHERE symbol = ANY(:syms)
                ORDER BY symbol ASC, date ASC;
                """
            ),
            {"syms": symbols},
        ).fetchall()

    grouped: dict[str, list[tuple]] = defaultdict(list)
    for sym, dt, px in rows:
        grouped[sym].append((dt, px))

    return {
        sym: pd.DataFrame(pts, columns=["date", "close"])
        for sym, pts in grouped.items()
    }


def is_contiguous_4q(last4: list[dict]) -> bool:
    if len(last4) != 4:
        return False
    if len({r["period"] for r in last4}) != 4:
        return False
    for i in range(3):
        gap = (last4[i + 1]["report_date"] - last4[i]["report_date"]).days
        if not (70 <= gap <= 115):
            return False
    return True


def dedupe_by_report_date(rows: list[dict]) -> list[dict]:
    by_dt: dict = {}
    for r in sorted(rows, key=lambda x: (x["report_date"], x["effective_date"])):
        by_dt[r["report_date"]] = r
    return [by_dt[dt] for dt in sorted(by_dt.keys())]


def resolve_debt(
    current_val: float | None,
    source_report_date,
    avail_all: list[dict],
    period: str,
) -> float | None:
    """Return current debt, or carry forward prior debt <=400d ONLY for interim 10-Qs. Never fabricates 0.0."""
    if current_val is not None:
        return current_val

    if period in ("Q1", "Q2", "Q3"):
        for r in sorted(avail_all, key=lambda x: x["report_date"], reverse=True):
            if r["total_debt"] is not None:
                if 0 <= (source_report_date - r["report_date"]).days <= 400:
                    return r["total_debt"]
                break

    return None


def resolve_shares(
    current_val: float | None,
    source_report_date,
    avail_all: list[dict],
) -> float | None:
    if current_val is not None and current_val > 0:
        return current_val

    for r in sorted(avail_all, key=lambda x: x["report_date"], reverse=True):
        sh = r["weighted_avg_shares"]
        if sh is not None and sh > 0:
            if 0 <= (source_report_date - r["report_date"]).days <= 400:
                return sh
            break
    return None


def build_point_in_time_snapshots(fund_rows: list[dict]) -> pd.DataFrame:
    if not fund_rows:
        return pd.DataFrame()

    q_all = [r for r in fund_rows if r["period"] in QUARTER_PERIODS]
    fy_all = [r for r in fund_rows if r["period"] == "FY"]

    eff_dates = sorted({r["effective_date"] for r in fund_rows})
    snapshots = []

    for eff_dt in eff_dates:
        avail_all = [r for r in fund_rows if r["effective_date"] <= eff_dt]
        avail_q = dedupe_by_report_date([r for r in q_all if r["effective_date"] <= eff_dt])
        avail_fy = dedupe_by_report_date([r for r in fy_all if r["effective_date"] <= eff_dt])

        latest_fy = avail_fy[-1] if avail_fy else None
        last4 = avail_q[-4:] if len(avail_q) >= 4 else []
        use_ttm = is_contiguous_4q(last4)

        if use_ttm and latest_fy is not None and latest_fy["report_date"] > last4[-1]["report_date"]:
            use_ttm = False

        if use_ttm:
            latest_q = last4[-1]
            same_fy = next(
                (r for r in reversed(avail_fy) if r["report_date"] == latest_q["report_date"]),
                None,
            )

            ni_list = [r["net_income"] for r in last4]
            if all(v is not None for v in ni_list):
                net_income = sum(ni_list)
            elif same_fy is not None:
                net_income = same_fy["net_income"]
            else:
                net_income = None

            ebitda_list = [r["ebitda"] for r in last4]
            if all(v is not None for v in ebitda_list):
                ebitda = sum(ebitda_list)
            elif same_fy is not None:
                ebitda = same_fy["ebitda"]
            else:
                ebitda = None

            ebit_list = [r["operating_income"] for r in last4]
            if all(v is not None for v in ebit_list):
                operating_income = sum(ebit_list)
            elif same_fy is not None:
                operating_income = same_fy["operating_income"]
            else:
                operating_income = None

            rev_list = [r["revenue"] for r in last4]
            if all(v is not None for v in rev_list):
                revenue = sum(rev_list)
            elif same_fy is not None:
                revenue = same_fy["revenue"]
            else:
                revenue = None

            ocf_list = [r["operating_cash_flow"] for r in last4]
            if all(v is not None for v in ocf_list):
                ocf = sum(ocf_list)
            elif same_fy is not None:
                ocf = same_fy["operating_cash_flow"]
            else:
                ocf = None

            capex_list = [r["capital_expenditure"] for r in last4]
            if all(v is not None for v in capex_list):
                capex = sum(capex_list)
            elif same_fy is not None:
                capex = same_fy["capital_expenditure"]
            else:
                capex = None

            fcf = clean_float(ocf - abs(capex)) if (ocf is not None and capex is not None) else None

            def pick_bs(field: str):
                val = latest_q.get(field)
                if val is None and same_fy is not None:
                    val = same_fy.get(field)
                return val

            equity = pick_bs("shareholders_equity")
            debt = resolve_debt(
                pick_bs("total_debt"),
                latest_q["report_date"],
                avail_all,
                period=latest_q["period"],
            )
            shares = resolve_shares(
                pick_bs("weighted_avg_shares"),
                latest_q["report_date"],
                avail_all,
            )

            snapshots.append(
                {
                    "effective_date": eff_dt,
                    "source_report_date": latest_q["report_date"],
                    "basis": "TTM",
                    "revenue": revenue,
                    "net_income": net_income,
                    "operating_income": operating_income,
                    "ebitda": ebitda,
                    "fcf": fcf,
                    "weighted_avg_shares": shares,
                    "shareholders_equity": equity,
                    "total_debt": debt,
                    "cash_and_equivalents": pick_bs("cash_and_equivalents"),
                }
            )
        elif latest_fy is not None:
            equity = latest_fy["shareholders_equity"]
            debt = resolve_debt(
                latest_fy["total_debt"],
                latest_fy["report_date"],
                avail_all,
                period="FY",
            )
            shares = resolve_shares(
                latest_fy["weighted_avg_shares"],
                latest_fy["report_date"],
                avail_all,
            )
            snapshots.append(
                {
                    "effective_date": eff_dt,
                    "source_report_date": latest_fy["report_date"],
                    "basis": "FY",
                    "revenue": latest_fy["revenue"],
                    "net_income": latest_fy["net_income"],
                    "operating_income": latest_fy["operating_income"],
                    "ebitda": latest_fy["ebitda"],
                    "fcf": (
                        clean_float(latest_fy["operating_cash_flow"] - abs(latest_fy["capital_expenditure"]))
                        if (latest_fy["operating_cash_flow"] is not None and latest_fy["capital_expenditure"] is not None)
                        else None
                    ),
                    "weighted_avg_shares": shares,
                    "shareholders_equity": equity,
                    "total_debt": debt,
                    "cash_and_equivalents": latest_fy["cash_and_equivalents"],
                }
            )

    return pd.DataFrame(snapshots)


def compute_ratios_for_symbol(
    symbol: str,
    sector: str,
    prices_df: pd.DataFrame,
    fund_rows: list[dict],
) -> list[dict]:
    if prices_df.empty or not fund_rows:
        return []

    snap_df = build_point_in_time_snapshots(fund_rows)
    if snap_df.empty:
        return []

    p = prices_df.copy()
    p["calc_date_dt"] = pd.to_datetime(p["date"]).astype("datetime64[ns]")
    snap_df["effective_dt"] = pd.to_datetime(snap_df["effective_date"]).astype("datetime64[ns]")

    p = p.sort_values("calc_date_dt")
    snap_df = snap_df.sort_values("effective_dt").drop_duplicates(subset=["effective_dt"], keep="last")

    merged = pd.merge_asof(
        p,
        snap_df,
        left_on="calc_date_dt",
        right_on="effective_dt",
        direction="backward",
    )

    merged = merged.dropna(subset=["source_report_date"])
    if merged.empty:
        return []

    is_financial = sector.strip().lower() == "financials"
    results = []

    for row in merged.itertuples(index=False):
        price = clean_float(row.close)
        shares = clean_float(row.weighted_avg_shares)
        revenue = clean_float(row.revenue)
        net_income = clean_float(row.net_income)
        operating_income = clean_float(row.operating_income)
        ebitda = clean_float(row.ebitda)
        fcf = clean_float(row.fcf)
        equity = clean_float(row.shareholders_equity)
        debt = clean_float(row.total_debt)
        cash = clean_float(row.cash_and_equivalents)

        market_cap = None
        if price is not None and shares is not None and price > 0 and shares > 0:
            market_cap = clean_float(price * shares)

        pe_ratio = safe_div(market_cap, net_income, require_positive_num=True, require_positive_den=True)
        pb_ratio = safe_div(market_cap, equity, require_positive_num=True, require_positive_den=True)
        roe = safe_div(net_income, equity, require_positive_num=False, require_positive_den=True)

        if is_financial:
            ev_ebitda = None
            ev_ebit = None
            ev_revenue = None
            p_fcf = None
            fcf_yield = None
            debt_to_equity = None
        else:
            ev = None
            if market_cap is not None and debt is not None and cash is not None:
                ev = clean_float(market_cap + debt - cash)
            ev_ebitda = safe_div(ev, ebitda, require_positive_num=True, require_positive_den=True)
            ev_ebit = safe_div(ev, operating_income, require_positive_num=True, require_positive_den=True)
            ev_revenue = safe_div(ev, revenue, require_positive_num=True, require_positive_den=True)
            p_fcf = safe_div(market_cap, fcf, require_positive_num=True, require_positive_den=True)
            fcf_yield = safe_div(fcf, market_cap, require_positive_num=False, require_positive_den=True)
            debt_to_equity = safe_div(debt, equity, require_positive_num=False, require_positive_den=True)

        results.append(
            {
                "symbol": symbol,
                "calc_date": row.date,
                "price": price,
                "market_cap": market_cap,
                "pe_ratio": pe_ratio,
                "pb_ratio": pb_ratio,
                "roe": roe,
                "ev_ebitda": ev_ebitda,
                "ev_ebit": ev_ebit,
                "ev_revenue": ev_revenue,
                "p_fcf": p_fcf,
                "fcf_yield": fcf_yield,
                "debt_to_equity": debt_to_equity,
                "source_report_date": row.source_report_date,
                "basis": row.basis,
            }
        )

    return results


def upsert_ratios_incremental(conn, rows: list[dict]):
    if not rows:
        return

    sql = """
        INSERT INTO fundamental_ratios (
            symbol, calc_date, price, market_cap,
            pe_ratio, pb_ratio, roe, ev_ebitda,
            ev_ebit, ev_revenue, p_fcf, fcf_yield,
            debt_to_equity, source_report_date, basis, updated_at
        )
        VALUES %s
        ON CONFLICT (symbol, calc_date) DO UPDATE SET
            price = EXCLUDED.price,
            market_cap = EXCLUDED.market_cap,
            pe_ratio = EXCLUDED.pe_ratio,
            pb_ratio = EXCLUDED.pb_ratio,
            roe = EXCLUDED.roe,
            ev_ebitda = EXCLUDED.ev_ebitda,
            ev_ebit = EXCLUDED.ev_ebit,
            ev_revenue = EXCLUDED.ev_revenue,
            p_fcf = EXCLUDED.p_fcf,
            fcf_yield = EXCLUDED.fcf_yield,
            debt_to_equity = EXCLUDED.debt_to_equity,
            source_report_date = EXCLUDED.source_report_date,
            basis = EXCLUDED.basis,
            updated_at = NOW()
        WHERE
            fundamental_ratios.price IS DISTINCT FROM EXCLUDED.price
            OR fundamental_ratios.market_cap IS DISTINCT FROM EXCLUDED.market_cap
            OR fundamental_ratios.pe_ratio IS DISTINCT FROM EXCLUDED.pe_ratio
            OR fundamental_ratios.pb_ratio IS DISTINCT FROM EXCLUDED.pb_ratio
            OR fundamental_ratios.roe IS DISTINCT FROM EXCLUDED.roe
            OR fundamental_ratios.ev_ebitda IS DISTINCT FROM EXCLUDED.ev_ebitda
            OR fundamental_ratios.ev_ebit IS DISTINCT FROM EXCLUDED.ev_ebit
            OR fundamental_ratios.ev_revenue IS DISTINCT FROM EXCLUDED.ev_revenue
            OR fundamental_ratios.p_fcf IS DISTINCT FROM EXCLUDED.p_fcf
            OR fundamental_ratios.fcf_yield IS DISTINCT FROM EXCLUDED.fcf_yield
            OR fundamental_ratios.debt_to_equity IS DISTINCT FROM EXCLUDED.debt_to_equity
            OR fundamental_ratios.source_report_date IS DISTINCT FROM EXCLUDED.source_report_date
            OR fundamental_ratios.basis IS DISTINCT FROM EXCLUDED.basis;
    """
    values = [
        (
            r["symbol"],
            r["calc_date"],
            r["price"],
            r["market_cap"],
            r["pe_ratio"],
            r["pb_ratio"],
            r["roe"],
            r["ev_ebitda"],
            r["ev_ebit"],
            r["ev_revenue"],
            r["p_fcf"],
            r["fcf_yield"],
            r["debt_to_equity"],
            r["source_report_date"],
            r["basis"],
        )
        for r in rows
    ]

    template = "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())"
    raw_cur = conn.connection.driver_connection.cursor()
    try:
        execute_values(raw_cur, sql, values, template=template, page_size=2000)
    finally:
        raw_cur.close()


def replace_symbols_ratios_copy(conn, symbols_batch: list[str], rows: list[dict]):
    conn.execute(
        text("DELETE FROM fundamental_ratios WHERE symbol = ANY(:syms);"),
        {"syms": symbols_batch},
    )
    if not rows:
        return

    buf = io.StringIO()
    writer = csv.writer(buf)
    for r in rows:
        writer.writerow(
            [
                r["symbol"],
                r["calc_date"].isoformat(),
                "" if r["price"] is None else repr(r["price"]),
                "" if r["market_cap"] is None else repr(r["market_cap"]),
                "" if r["pe_ratio"] is None else repr(r["pe_ratio"]),
                "" if r["pb_ratio"] is None else repr(r["pb_ratio"]),
                "" if r["roe"] is None else repr(r["roe"]),
                "" if r["ev_ebitda"] is None else repr(r["ev_ebitda"]),
                "" if r["ev_ebit"] is None else repr(r["ev_ebit"]),
                "" if r["ev_revenue"] is None else repr(r["ev_revenue"]),
                "" if r["p_fcf"] is None else repr(r["p_fcf"]),
                "" if r["fcf_yield"] is None else repr(r["fcf_yield"]),
                "" if r["debt_to_equity"] is None else repr(r["debt_to_equity"]),
                r["source_report_date"].isoformat(),
                r["basis"],
            ]
        )
    buf.seek(0)

    raw_cur = conn.connection.driver_connection.cursor()
    try:
        raw_cur.copy_expert(
            """
            COPY fundamental_ratios (
                symbol, calc_date, price, market_cap,
                pe_ratio, pb_ratio, roe, ev_ebitda,
                ev_ebit, ev_revenue, p_fcf, fcf_yield,
                debt_to_equity, source_report_date, basis
            )
            FROM STDIN WITH (FORMAT CSV, NULL '');
            """,
            buf,
        )
    finally:
        raw_cur.close()


def fmt(val, suffix="", scale=1.0, decimals=2):
    if val is None:
        return "N/A"
    return f"{val * scale:,.{decimals}f}{suffix}"


def calculate_all_ratios(symbols: list[str], full_recalc: bool = False, show_table: bool = False):
    engine = get_engine()

    with engine.begin() as conn:
        meta_rows = load_sync_metadata(conn, symbols)

    sector_map = {m["symbol"]: m["sector"] for m in meta_rows}
    full_syms: list[str] = []
    incr_meta: dict[str, date] = {}
    skip_syms: list[str] = []

    for m in meta_rows:
        sym = m["symbol"]
        if m["max_price_date"] is None or m["max_fund_upd"] is None:
            skip_syms.append(sym)
            continue

        needs_full = (
            full_recalc
            or m["ratio_cnt"] == 0
            or m["max_ratio_upd"] is None
            or m["max_ratio_date"] is None
            or m["max_fund_upd"] > m["max_ratio_upd"]
            or (m["hist_price_upd"] is not None and m["hist_price_upd"] > m["max_ratio_upd"])
        )

        if needs_full:
            full_syms.append(sym)
        elif m["max_price_date"] > m["max_ratio_date"] or (
            m["max_price_upd"] is not None and m["max_price_upd"] > m["max_ratio_upd"]
        ):
            incr_meta[sym] = m["max_ratio_date"] - timedelta(days=INCR_OVERLAP_DAYS)
        else:
            skip_syms.append(sym)

    print(
        f"Ratio sync plan -> Skipped (up to date): {len(skip_syms)} | "
        f"Incremental: {len(incr_meta)} | Full (COPY): {len(full_syms)}"
    )

    active_syms = sorted(set(full_syms) | set(incr_meta.keys()))
    if active_syms:
        with engine.begin() as conn:
            fund_by_sym, null_fd_counts = load_fundamentals_bulk(conn, active_syms)
        for sym, cnt in sorted(null_fd_counts.items()):
            print(f"  WARN {sym}: {cnt} fundamentals row(s) missing filing_date (fallback to report_date).")
    else:
        fund_by_sym = {}

    errors: list[str] = []
    incr_rows_total = 0
    full_rows_total = 0

    # 1. Incremental updates (single bulk read + single bulk upsert)
    if incr_meta:
        incr_syms = sorted(incr_meta.keys())
        min_cutoff = min(incr_meta.values())
        with engine.begin() as conn:
            incr_prices = load_prices_bulk(conn, incr_syms, min_date=min_cutoff)

        all_incr_rows: list[dict] = []
        for sym in incr_syms:
            try:
                pdf = incr_prices.get(sym)
                if pdf is None or pdf.empty:
                    continue
                cutoff = incr_meta[sym]
                pdf_slice = pdf[pdf["date"] >= cutoff]
                rows = compute_ratios_for_symbol(sym, sector_map.get(sym, ""), pdf_slice, fund_by_sym.get(sym, []))
                all_incr_rows.extend(rows)
            except Exception as exc:
                msg = f"{sym} (incr): {exc}"
                print(f"  ERROR {msg}")
                errors.append(msg)

        if all_incr_rows:
            with engine.begin() as conn:
                upsert_ratios_incremental(conn, all_incr_rows)
            incr_rows_total = len(all_incr_rows)
            print(f"Incremental upsert complete: {incr_rows_total:,} rows across {len(incr_syms)} symbol(s).")

    # 2. Full symbol recalculations via PostgreSQL COPY in 25-symbol batches
    if full_syms:
        for i in range(0, len(full_syms), COPY_BATCH_SYMBOLS):
            batch_syms = full_syms[i : i + COPY_BATCH_SYMBOLS]
            with engine.begin() as conn:
                batch_prices = load_prices_bulk(conn, batch_syms, min_date=None)

            batch_rows: list[dict] = []
            valid_batch_syms: list[str] = []
            for sym in batch_syms:
                try:
                    pdf = batch_prices.get(sym, pd.DataFrame())
                    rows = compute_ratios_for_symbol(sym, sector_map.get(sym, ""), pdf, fund_by_sym.get(sym, []))
                    valid_batch_syms.append(sym)
                    batch_rows.extend(rows)
                except Exception as exc:
                    msg = f"{sym} (full): {exc}"
                    print(f"  ERROR {msg}")
                    errors.append(msg)

            if valid_batch_syms:
                with engine.begin() as conn:
                    replace_symbols_ratios_copy(conn, valid_batch_syms, batch_rows)
                full_rows_total += len(batch_rows)
                print(
                    f"  Full COPY batch [{i + len(batch_syms)}/{len(full_syms)}]: "
                    f"{len(batch_rows):,} rows across {len(valid_batch_syms)} symbol(s).",
                    flush=True,
                )

    if show_table or len(symbols) <= 25:
        with engine.begin() as conn:
            latest = conn.execute(
                text(
                    """
                    SELECT DISTINCT ON (symbol)
                        symbol,
                        basis,
                        calc_date,
                        price,
                        market_cap,
                        pe_ratio,
                        pb_ratio,
                        roe,
                        ev_ebitda,
                        debt_to_equity,
                        source_report_date
                    FROM fundamental_ratios
                    WHERE symbol = ANY(:syms)
                    ORDER BY symbol, calc_date DESC;
                    """
                ),
                {"syms": symbols},
            ).fetchall()

        print("\n--- Latest Calculated Ratios (TTM / Point-in-Time) ---")
        header = (
            f"{'SYM':<6} {'BASIS':<5} {'DATE':<12} {'PRICE':>9} {'MCAP($B)':>10} "
            f"{'P/E':>7} {'P/B':>7} {'ROE':>8} {'EV/EBITDA':>10} {'D/E':>7} {'REPORT':<12}"
        )
        print(header)
        print("-" * len(header))
        for r in latest:
            print(
                f"{r.symbol:<6} {(r.basis or '?'):<5} {str(r.calc_date):<12} "
                f"{fmt(r.price):>9} {fmt(r.market_cap, scale=1e-9, decimals=1):>10} "
                f"{fmt(r.pe_ratio):>7} {fmt(r.pb_ratio):>7} "
                f"{fmt(r.roe, suffix='%', scale=100, decimals=1):>8} "
                f"{fmt(r.ev_ebitda):>10} {fmt(r.debt_to_equity):>7} "
                f"{str(r.source_report_date):<12}"
            )

    print(
        f"\nSummary: {incr_rows_total:,} incremental row(s) upserted | "
        f"{full_rows_total:,} full-recalc row(s) copied."
    )

    if errors:
        print(f"\nErrors ({len(errors)}):", errors)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Calculate Point-in-Time TTM fundamental ratios.")
    parser.add_argument("--sp100", action="store_true", help="Run on full S&P 100 symbol list.")
    parser.add_argument("--symbols", nargs="+", help="Run only on specific ticker symbols.")
    parser.add_argument("--full-recalc", action="store_true", help="Force full DELETE+COPY recalculation.")
    parser.add_argument("--show-table", action="store_true", help="Print latest ratios table for all symbols.")
    args = parser.parse_args()

    if args.symbols:
        target_symbols = [s.upper() for s in args.symbols]
    elif args.sp100:
        target_symbols = SP100_SYMBOLS
    else:
        target_symbols = SYMBOLS
    calculate_all_ratios(target_symbols, full_recalc=args.full_recalc, show_table=args.show_table)


if __name__ == "__main__":
    main()