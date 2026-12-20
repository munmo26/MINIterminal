import argparse
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pandas as pd
import requests
from psycopg2.extras import execute_values
from sqlalchemy import text

from src.config import DEFAULT_START_DATE, SP100_SYMBOLS, SYMBOLS
from src.db import get_engine

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
}
NY_TZ = ZoneInfo("America/New_York")
SPLIT_DIFF_THRESHOLD = 0.005  # 0.5% mismatch on overlap date triggers full history re-download
MAX_WORKERS = 4

_thread_local = threading.local()


def get_session() -> requests.Session:
    sess = getattr(_thread_local, "session", None)
    if sess is None:
        sess = requests.Session()
        sess.headers.update(HEADERS)
        _thread_local.session = sess
    return sess


def to_float(value):
    if value is None or pd.isna(value):
        return None
    return float(value)


def to_int(value):
    if value is None or pd.isna(value):
        return None
    return int(value)


def get_latest_closed_nyse_date() -> date:
    """Return latest completed NYSE trading calendar date (post 16:30 ET settlement)."""
    now_ny = datetime.now(NY_TZ)
    wd = now_ny.weekday()
    if wd == 5:  # Saturday -> Friday
        return now_ny.date() - timedelta(days=1)
    if wd == 6:  # Sunday -> Friday
        return now_ny.date() - timedelta(days=2)
    if (now_ny.hour, now_ny.minute) >= (16, 30):
        return now_ny.date()
    if wd == 0:  # Monday before close -> Friday
        return now_ny.date() - timedelta(days=3)
    return now_ny.date() - timedelta(days=1)


def load_last_price_bars(conn, symbols: list[str]) -> dict[str, tuple[date, float]]:
    rows = conn.execute(
        text(
            """
            SELECT DISTINCT ON (symbol) symbol, date, close
            FROM prices
            WHERE symbol = ANY(:syms)
            ORDER BY symbol, date DESC;
            """
        ),
        {"syms": symbols},
    ).fetchall()
    return {
        r.symbol: (r.date, float(r.close))
        for r in rows
        if r.date is not None and r.close is not None
    }


def download_prices(
    session: requests.Session,
    symbol: str,
    start_date: str,
    max_trade_date: date,
    retries: int = 4,
) -> list[dict]:
    start_dt = datetime.strptime(start_date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    end_dt = datetime.now(timezone.utc) + timedelta(days=1)

    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
    params = {
        "period1": int(start_dt.timestamp()),
        "period2": int(end_dt.timestamp()),
        "interval": "1d",
        "includeAdjustedClose": "true",
    }

    data = None
    last_exc = None
    for attempt in range(retries):
        try:
            resp = session.get(url, params=params, timeout=20)
            if resp.status_code in (429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
            resp.raise_for_status()
            data = resp.json()
            break
        except Exception as exc:
            last_exc = exc
            if attempt < retries - 1:
                time.sleep(1.5 * (attempt + 1))

    if data is None:
        raise RuntimeError(f"Failed after {retries} attempts: {last_exc}")

    chart = data.get("chart", {})
    if chart.get("error"):
        raise RuntimeError(f"Yahoo API error: {chart['error']}")

    results = chart.get("result") or []
    if not results:
        return []

    result = results[0]
    timestamps = result.get("timestamp") or []
    if not timestamps:
        return []

    tz_name = result.get("meta", {}).get("exchangeTimezoneName", "America/New_York")
    indicators = result.get("indicators", {})
    quote = (indicators.get("quote") or [{}])[0]
    adjclose_list = (indicators.get("adjclose") or [{}])[0].get("adjclose") or []

    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    rows_by_date = {}
    for i, ts in enumerate(timestamps):
        close_val = to_float(closes[i]) if i < len(closes) else None
        if close_val is None:
            continue

        trade_date = pd.to_datetime(ts, unit="s", utc=True).tz_convert(tz_name).date()
        if trade_date < start_dt.date() or trade_date > max_trade_date:
            continue

        adj_close_val = to_float(adjclose_list[i]) if i < len(adjclose_list) else None

        rows_by_date[trade_date] = {
            "symbol": symbol,
            "date": trade_date,
            "open": to_float(opens[i]) if i < len(opens) else None,
            "high": to_float(highs[i]) if i < len(highs) else None,
            "low": to_float(lows[i]) if i < len(lows) else None,
            "close": close_val,
            "adj_close": adj_close_val,
            "volume": to_int(volumes[i]) if i < len(volumes) else None,
        }

    return list(rows_by_date.values())


def upsert_prices(conn, rows: list[dict]):
    if not rows:
        return

    sql = """
        INSERT INTO prices (symbol, date, open, high, low, close, adj_close, volume, updated_at)
        VALUES %s
        ON CONFLICT (symbol, date) DO UPDATE SET
            open = EXCLUDED.open,
            high = EXCLUDED.high,
            low = EXCLUDED.low,
            close = EXCLUDED.close,
            adj_close = EXCLUDED.adj_close,
            volume = EXCLUDED.volume,
            updated_at = NOW()
        WHERE
            prices.open IS DISTINCT FROM EXCLUDED.open
            OR prices.high IS DISTINCT FROM EXCLUDED.high
            OR prices.low IS DISTINCT FROM EXCLUDED.low
            OR prices.close IS DISTINCT FROM EXCLUDED.close
            OR prices.adj_close IS DISTINCT FROM EXCLUDED.adj_close
            OR prices.volume IS DISTINCT FROM EXCLUDED.volume;
    """
    values = [
        (
            r["symbol"],
            r["date"],
            r["open"],
            r["high"],
            r["low"],
            r["close"],
            r["adj_close"],
            r["volume"],
        )
        for r in rows
    ]

    template = "(%s, %s, %s, %s, %s, %s, %s, %s, NOW())"
    raw_cur = conn.connection.driver_connection.cursor()
    try:
        execute_values(raw_cur, sql, values, template=template, page_size=2000)
    finally:
        raw_cur.close()


def fetch_symbol_task(
    symbol: str,
    last_bar: tuple[date, float] | None,
    max_closed_date: date,
    full_refresh: bool,
) -> tuple[str, str, list[dict], bool]:
    """Return (symbol, mode_tag, rows, split_triggered)."""
    session = get_session()
    split_triggered = False

    if full_refresh or last_bar is None:
        rows = download_prices(session, symbol, DEFAULT_START_DATE, max_closed_date)
        mode_tag = "FULL"
    else:
        last_date, last_db_close = last_bar
        overlap_start = max(
            date.fromisoformat(DEFAULT_START_DATE),
            last_date - timedelta(days=7),
        )
        rows = download_prices(session, symbol, overlap_start.isoformat(), max_closed_date)
        mode_tag = f"INCR from {overlap_start}"

        overlap_row = next((r for r in rows if r["date"] == last_date), None)
        if overlap_row and last_db_close > 0:
            rel_diff = abs(overlap_row["close"] - last_db_close) / last_db_close
            if rel_diff > SPLIT_DIFF_THRESHOLD:
                print(
                    f"  {symbol}: SPLIT/ADJUSTMENT DETECTED on {last_date} "
                    f"(DB={last_db_close:.4f} vs Live={overlap_row['close']:.4f}, diff={rel_diff*100:.2f}%). "
                    f"Re-downloading full history...",
                    flush=True,
                )
                rows = download_prices(session, symbol, DEFAULT_START_DATE, max_closed_date)
                mode_tag = "SPLIT_FULL_REFRESH"
                split_triggered = True

    time.sleep(0.1)
    return symbol, mode_tag, rows, split_triggered


def fetch_all_prices(symbols: list[str], full_refresh: bool = False):
    engine = get_engine()
    max_closed_date = get_latest_closed_nyse_date()

    with engine.begin() as conn:
        last_bars = load_last_price_bars(conn, symbols)

    to_fetch: list[str] = []
    up_to_date = 0
    for sym in symbols:
        lb = last_bars.get(sym)
        if not full_refresh and lb is not None and lb[0] >= max_closed_date:
            up_to_date += 1
        else:
            to_fetch.append(sym)

    print(
        f"Latest closed NYSE date (America/New_York): {max_closed_date} | "
        f"full_refresh={full_refresh} | up_to_date={up_to_date}/{len(symbols)} | to_fetch={len(to_fetch)}"
    )

    all_rows: list[dict] = []
    errors: list[str] = []
    split_refreshes: list[str] = []

    if to_fetch:
        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
            futures = {
                pool.submit(fetch_symbol_task, sym, last_bars.get(sym), max_closed_date, full_refresh): sym
                for sym in to_fetch
            }
            done_cnt = 0
            for fut in as_completed(futures):
                sym = futures[fut]
                done_cnt += 1
                try:
                    _, mode_tag, rows, split_trig = fut.result()
                    if split_trig:
                        split_refreshes.append(sym)
                    if rows:
                        all_rows.extend(rows)
                    if done_cnt % 25 == 0 or done_cnt == len(to_fetch) or split_trig:
                        print(f"  [{done_cnt}/{len(to_fetch)}] {sym}: fetched {len(rows)} rows ({mode_tag}).", flush=True)
                except Exception as exc:
                    msg = f"{sym}: {exc}"
                    print(f"  [{done_cnt}/{len(to_fetch)}] {sym}: ERROR -> {exc}", flush=True)
                    errors.append(msg)

    if all_rows:
        chunk_size = 25000
        for i in range(0, len(all_rows), chunk_size):
            batch = all_rows[i : i + chunk_size]
            with engine.begin() as conn:
                upsert_prices(conn, batch)
        print(f"Upserted {len(all_rows):,} price rows in {(len(all_rows) - 1) // chunk_size + 1} transaction(s).")

    with engine.begin() as conn:
        stats = conn.execute(
            text(
                """
                SELECT
                    COUNT(DISTINCT symbol) AS sym_count,
                    COUNT(*) AS total_rows,
                    MIN(date) AS first_date,
                    MAX(date) AS last_date
                FROM prices;
                """
            )
        ).fetchone()

    print("\n--- Database Summary (prices) ---")
    print(
        f"Symbols: {stats.sym_count} | Total rows: {stats.total_rows:,} | "
        f"Range: {stats.first_date} -> {stats.last_date}"
    )
    if split_refreshes:
        print("Split full refreshes triggered:", split_refreshes)
    if errors:
        print(f"Errors ({len(errors)}):")
        for e in errors:
            print(" ", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Fetch NYSE daily prices from Yahoo Finance with split detection.")
    parser.add_argument("--full-refresh", action="store_true", help="Re-download full history from 2020-01-01.")
    parser.add_argument("--sp100", action="store_true", help="Run on full S&P 100 symbol list.")
    parser.add_argument("--symbols", nargs="+", help="Run only on specific ticker symbols.")
    args = parser.parse_args()

    if args.symbols:
        target_symbols = [s.upper() for s in args.symbols]
    elif args.sp100:
        target_symbols = SP100_SYMBOLS
    else:
        target_symbols = SYMBOLS
    fetch_all_prices(target_symbols, full_refresh=args.full_refresh)


if __name__ == "__main__":
    main()