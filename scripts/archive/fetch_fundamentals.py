import os
import time
from datetime import date

import requests
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text

from src.config import SYMBOLS
from src.db import get_engine

load_dotenv()

FMP_BASE_URL = "https://financialmodelingprep.com/stable"


def to_float(value):
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_date(value):
    if not value:
        return None
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def pick_first(record: dict, *keys):
    for key in keys:
        if key in record and record[key] not in (None, ""):
            return record[key]
    return None


def fetch_fmp_statement(session: requests.Session, endpoint: str, symbol: str, api_key: str, limit: int = 5) -> list[dict]:
    url = f"{FMP_BASE_URL}/{endpoint}"
    params = {
        "symbol": symbol,
        "period": "annual",
        "limit": limit,
        "apikey": api_key,
    }

    resp = session.get(url, params=params, timeout=15)
    if resp.status_code != 200:
        msg = resp.text[:200].replace("\n", " ")
        raise RuntimeError(f"{endpoint} HTTP {resp.status_code}: {msg}")

    data = resp.json()
    if isinstance(data, dict) and ("Error Message" in data or "error" in data):
        err = data.get("Error Message") or data.get("error")
        raise RuntimeError(f"{endpoint} API error: {err}")

    if not isinstance(data, list):
        return []
    return data


def merge_statements(symbol: str, income_list: list[dict], balance_list: list[dict], cashflow_list: list[dict]) -> list[dict]:
    merged: dict[tuple[date, str], dict] = {}

    def get_entry(rec: dict):
        report_date = parse_date(rec.get("date"))
        period = str(rec.get("period") or "FY").strip().upper()
        if report_date is None:
            return None

        key = (report_date, period)
        if key not in merged:
            merged[key] = {
                "symbol": symbol,
                "report_date": report_date,
                "filing_date": None,
                "period": period,
                "revenue": None,
                "net_income": None,
                "ebitda": None,
                "eps": None,
                "weighted_avg_shares": None,
                "total_assets": None,
                "total_liabilities": None,
                "shareholders_equity": None,
                "total_debt": None,
                "cash_and_equivalents": None,
                "operating_cash_flow": None,
                "capital_expenditure": None,
            }

        filing_dt = parse_date(pick_first(rec, "filingDate", "fillingDate"))
        if filing_dt and merged[key]["filing_date"] is None:
            merged[key]["filing_date"] = filing_dt

        return merged[key]

    for rec in income_list:
        entry = get_entry(rec)
        if not entry:
            continue
        entry["revenue"] = to_float(rec.get("revenue"))
        entry["net_income"] = to_float(rec.get("netIncome"))
        entry["ebitda"] = to_float(rec.get("ebitda"))
        entry["eps"] = to_float(pick_first(rec, "epsDiluted", "epsdiluted", "eps"))
        entry["weighted_avg_shares"] = to_float(
            pick_first(rec, "weightedAverageShsOutDil", "weightedAverageShsOut")
        )

    for rec in balance_list:
        entry = get_entry(rec)
        if not entry:
            continue
        entry["total_assets"] = to_float(rec.get("totalAssets"))
        entry["total_liabilities"] = to_float(rec.get("totalLiabilities"))
        entry["shareholders_equity"] = to_float(
            pick_first(rec, "totalStockholdersEquity", "totalEquity")
        )
        entry["total_debt"] = to_float(rec.get("totalDebt"))
        entry["cash_and_equivalents"] = to_float(
            pick_first(rec, "cashAndCashEquivalents", "cashAndShortTermInvestments")
        )

    for rec in cashflow_list:
        entry = get_entry(rec)
        if not entry:
            continue
        entry["operating_cash_flow"] = to_float(rec.get("operatingCashFlow"))
        entry["capital_expenditure"] = to_float(rec.get("capitalExpenditure"))

    return sorted(merged.values(), key=lambda x: x["report_date"])


def upsert_fundamentals(conn, rows: list[dict]):
    if not rows:
        return

    sql = """
        INSERT INTO fundamentals (
            symbol, report_date, filing_date, period,
            revenue, net_income, ebitda, eps, weighted_avg_shares,
            total_assets, total_liabilities, shareholders_equity,
            total_debt, cash_and_equivalents,
            operating_cash_flow, capital_expenditure, updated_at
        )
        VALUES %s
        ON CONFLICT (symbol, report_date, period) DO UPDATE SET
            filing_date = EXCLUDED.filing_date,
            revenue = EXCLUDED.revenue,
            net_income = EXCLUDED.net_income,
            ebitda = EXCLUDED.ebitda,
            eps = EXCLUDED.eps,
            weighted_avg_shares = EXCLUDED.weighted_avg_shares,
            total_assets = EXCLUDED.total_assets,
            total_liabilities = EXCLUDED.total_liabilities,
            shareholders_equity = EXCLUDED.shareholders_equity,
            total_debt = EXCLUDED.total_debt,
            cash_and_equivalents = EXCLUDED.cash_and_equivalents,
            operating_cash_flow = EXCLUDED.operating_cash_flow,
            capital_expenditure = EXCLUDED.capital_expenditure,
            updated_at = NOW();
    """
    values = [
        (
            r["symbol"],
            r["report_date"],
            r["filing_date"],
            r["period"],
            r["revenue"],
            r["net_income"],
            r["ebitda"],
            r["eps"],
            r["weighted_avg_shares"],
            r["total_assets"],
            r["total_liabilities"],
            r["shareholders_equity"],
            r["total_debt"],
            r["cash_and_equivalents"],
            r["operating_cash_flow"],
            r["capital_expenditure"],
        )
        for r in rows
    ]

    template = "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())"
    raw_cur = conn.connection.driver_connection.cursor()
    try:
        execute_values(raw_cur, sql, values, template=template, page_size=100)
    finally:
        raw_cur.close()


def fetch_all_fundamentals():
    api_key = os.getenv("FMP_API_KEY")
    if not api_key:
        raise ValueError("FMP_API_KEY is not set in .env")

    engine = get_engine()
    session = requests.Session()
    session.headers.update({"User-Agent": "stock-fundamentals-pipeline/1.0"})

    for symbol in SYMBOLS:
        try:
            print(f"{symbol}: fetching annual statements from FMP ...")
            income = fetch_fmp_statement(session, "income-statement", symbol, api_key)
            balance = fetch_fmp_statement(session, "balance-sheet-statement", symbol, api_key)
            cashflow = fetch_fmp_statement(session, "cash-flow-statement", symbol, api_key)

            rows = merge_statements(symbol, income, balance, cashflow)
            if not rows:
                print(f"{symbol}: no fundamental records returned.")
            else:
                with engine.begin() as conn:
                    upsert_fundamentals(conn, rows)
                print(f"{symbol}: saved {len(rows)} annual reports.")
        except Exception as exc:
            print(f"{symbol}: error -> {exc}")

        time.sleep(0.5)

    with engine.begin() as conn:
        summary = conn.execute(
            text(
                """
                SELECT
                    f.symbol,
                    COUNT(*) AS reports_count,
                    MIN(f.report_date) AS first_report,
                    MAX(f.report_date) AS last_report,
                    (
                        SELECT f2.net_income
                        FROM fundamentals f2
                        WHERE f2.symbol = f.symbol
                        ORDER BY f2.report_date DESC
                        LIMIT 1
                    ) AS latest_net_income
                FROM fundamentals f
                GROUP BY f.symbol
                ORDER BY f.symbol;
                """
            )
        ).fetchall()

    print("\n--- Database Summary (fundamentals) ---")
    for row in summary:
        ni_billions = f"${row.latest_net_income / 1e9:,.2f}B" if row.latest_net_income is not None else "N/A"
        print(
            f"{row.symbol}: {row.reports_count} reports | "
            f"{row.first_report} -> {row.last_report} | Latest Net Income: {ni_billions}"
        )


if __name__ == "__main__":
    fetch_all_fundamentals()
