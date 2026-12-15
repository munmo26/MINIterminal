import os

import requests
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text

from src.config import SP100_COMPANIES
from src.db import get_engine

load_dotenv()

SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
SEC_XBRL_TEST_URL = "https://data.sec.gov/api/xbrl/companyconcept/CIK0000320193/us-gaap/Assets.json"


def get_sec_headers() -> dict:
    ua = os.getenv("SEC_USER_AGENT", "").strip()
    if not ua or "@" not in ua:
        raise ValueError(
            "SEC_USER_AGENT must be set in .env with a real email, e.g. 'StockFundamentals you@example.com'"
        )
    return {
        "User-Agent": ua,
        "Accept-Encoding": "gzip, deflate",
    }


def fetch_sec_ticker_map(headers: dict) -> dict:
    resp = requests.get(SEC_TICKERS_URL, headers=headers, timeout=20)
    resp.raise_for_status()
    raw = resp.json()

    sec_map = {}
    for item in raw.values():
        ticker = str(item.get("ticker", "")).strip().upper()
        cik_str = item.get("cik_str")
        title = str(item.get("title", "")).strip()
        if not ticker or cik_str is None:
            continue

        entry = {
            "cik": str(int(cik_str)).zfill(10),
            "company_name": title,
        }
        sec_map[ticker] = entry
        sec_map.setdefault(ticker.replace(".", "-"), entry)
        sec_map.setdefault(ticker.replace("-", "."), entry)

    return sec_map


def test_xbrl_access(headers: dict) -> int:
    resp = requests.get(SEC_XBRL_TEST_URL, headers=headers, timeout=20)
    resp.raise_for_status()
    data = resp.json()
    usd_facts = data.get("units", {}).get("USD", [])
    return len(usd_facts)


def ensure_companies_table(conn):
    conn.execute(
        text(
            """
            CREATE TABLE IF NOT EXISTS companies (
                symbol VARCHAR(20) PRIMARY KEY,
                company_name TEXT,
                sector VARCHAR(50),
                cik VARCHAR(10) NOT NULL,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );
            """
        )
    )


def upsert_companies(conn, rows: list[dict]):
    if not rows:
        return

    sql = """
        INSERT INTO companies (symbol, company_name, sector, cik, updated_at)
        VALUES %s
        ON CONFLICT (symbol) DO UPDATE SET
            company_name = EXCLUDED.company_name,
            sector = EXCLUDED.sector,
            cik = EXCLUDED.cik,
            updated_at = NOW();
    """
    values = [(r["symbol"], r["company_name"], r["sector"], r["cik"]) for r in rows]
    template = "(%s, %s, %s, %s, NOW())"

    raw_cur = conn.connection.driver_connection.cursor()
    try:
        execute_values(raw_cur, sql, values, template=template, page_size=100)
    finally:
        raw_cur.close()


def sync_companies():
    headers = get_sec_headers()
    print("Fetching official ticker-to-CIK mapping from SEC ...")
    sec_map = fetch_sec_ticker_map(headers)
    print(f"Loaded {len(sec_map)} ticker mappings from SEC.")

    xbrl_count = test_xbrl_access(headers)
    print(f"SEC XBRL API test (AAPL Assets) OK -> {xbrl_count} historical USD records found.")

    matched = []
    missing = []

    for symbol, sector in SP100_COMPANIES.items():
        info = (
            sec_map.get(symbol.upper())
            or sec_map.get(symbol.upper().replace("-", "."))
            or sec_map.get(symbol.upper().replace(".", "-"))
        )
        if not info:
            missing.append(symbol)
            continue

        matched.append(
            {
                "symbol": symbol,
                "company_name": info["company_name"],
                "sector": sector,
                "cik": info["cik"],
            }
        )

    engine = get_engine()
    with engine.begin() as conn:
        ensure_companies_table(conn)
        upsert_companies(conn, matched)
        sector_counts = conn.execute(
            text(
                """
                SELECT sector, COUNT(*) AS cnt
                FROM companies
                GROUP BY sector
                ORDER BY cnt DESC, sector ASC;
                """
            )
        ).fetchall()

    print(f"\nMatched and saved: {len(matched)} / {len(SP100_COMPANIES)} companies.")
    if missing:
        print("Missing tickers in SEC mapping:", missing)

    print("\n--- Companies by Sector (Neon) ---")
    for row in sector_counts:
        print(f"{row.sector:<26} {row.cnt}")


if __name__ == "__main__":
    sync_companies()
