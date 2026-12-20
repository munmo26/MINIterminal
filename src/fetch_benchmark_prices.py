import argparse
import math
import sys
import time
from datetime import date, timedelta

import pandas as pd
import yfinance as yf
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text
from sqlalchemy.exc import InterfaceError, OperationalError

from src.db import get_engine

load_dotenv()

DEFAULT_BENCHMARKS = ["SPY"]
DEFAULT_FALLBACK_START = "2016-01-01"
LOOKBACK_DAYS = 14


def to_clean_float(val) -> float | None:
    if val is None or pd.isna(val):
        return None
    try:
        v = float(val)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) else None


def to_clean_int(val) -> int | None:
    if val is None or pd.isna(val):
        return None
    try:
        v = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(v) or v < 0:
        return None
    return int(round(v))


def download_benchmark_history(symbol: str, start_dt: date) -> list[dict]:
    last_exc: Exception | None = None
    df: pd.DataFrame | None = None
    for attempt in range(1, 4):
        try:
            df = yf.download(
                symbol,
                start=start_dt.isoformat(),
                auto_adjust=False,
                actions=False,
                progress=False,
                threads=False,
            )
            if df is not None and not df.empty:
                break
        except Exception as exc:
            last_exc = exc
        time.sleep(1.5 * attempt)

    if df is None or df.empty:
        if last_exc:
            raise RuntimeError(f"yfinance failed for {symbol}: {last_exc}") from last_exc
        return []

    # Flatten MultiIndex columns produced by modern yfinance versions
    if isinstance(df.columns, pd.MultiIndex):
        lvl0 = [str(c[0]) for c in df.columns]
        if "Close" in lvl0:
            df.columns = lvl0
        else:
            df.columns = [str(c[-1]) for c in df.columns]

    df = df.reset_index()
    date_col = "Date" if "Date" in df.columns else df.columns[0]

    rows: list[dict] = []
    for _, rec in df.iterrows():
        raw_dt = rec[date_col]
        if pd.isna(raw_dt):
            continue
        dt_val = pd.Timestamp(raw_dt).date()

        close_px = to_clean_float(rec.get("Close"))
        if close_px is None or close_px <= 0:
            continue

        adj_px = to_clean_float(rec.get("Adj Close"))
        if adj_px is None or adj_px <= 0:
            adj_px = close_px

        rows.append(
            {
                "symbol": symbol.upper(),
                "date": dt_val,
                "open": to_clean_float(rec.get("Open")),
                "high": to_clean_float(rec.get("High")),
                "low": to_clean_float(rec.get("Low")),
                "close": close_px,
                "adj_close": adj_px,
                "volume": to_clean_int(rec.get("Volume")),
            }
        )

    rows.sort(key=lambda r: r["date"])
    return rows


def upsert_benchmark_with_retry(engine, rows: list[dict]) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO benchmark_prices (
            symbol, date, open, high, low, close, adj_close, volume, updated_at
        )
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
            benchmark_prices.close IS DISTINCT FROM EXCLUDED.close
            OR benchmark_prices.adj_close IS DISTINCT FROM EXCLUDED.adj_close
            OR benchmark_prices.volume IS DISTINCT FROM EXCLUDED.volume
        RETURNING 1;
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

    last_exc: Exception | None = None
    for attempt in range(1, 4):
        try:
            with engine.begin() as conn:
                raw_cur = conn.connection.driver_connection.cursor()
                try:
                    changed = execute_values(
                        raw_cur,
                        sql,
                        values,
                        template=template,
                        page_size=500,
                        fetch=True,
                    )
                    return len(changed)
                finally:
                    raw_cur.close()
        except (OperationalError, InterfaceError) as exc:
            last_exc = exc
            engine.dispose()
            time.sleep(2.0 * attempt)
    raise RuntimeError(f"Neon upsert failed after retries: {last_exc}") from last_exc


def run(symbols: list[str], start_override: str | None, save: bool, force: bool, quiet: bool):
    engine = get_engine()

    with engine.connect() as conn:
        if start_override:
            base_start = date.fromisoformat(start_override)
        else:
            min_px_dt = conn.execute(text("SELECT MIN(date) FROM prices;")).scalar()
            base_start = min_px_dt if isinstance(min_px_dt, date) else date.fromisoformat(DEFAULT_FALLBACK_START)

        existing_max_rows = conn.execute(
            text("SELECT symbol, MAX(date) FROM benchmark_prices GROUP BY symbol;")
        ).fetchall()
        existing_max: dict[str, date] = {r[0]: r[1] for r in existing_max_rows if r[1] is not None}

    if not quiet:
        print(
            f"Syncing benchmark prices for {symbols} (base_start={base_start}, force={force})...",
            flush=True,
        )

    total_fetched = 0
    total_changed = 0
    errors: list[str] = []

    for sym in symbols:
        eff_start = base_start
        if not force and sym in existing_max:
            eff_start = max(base_start, existing_max[sym] - timedelta(days=LOOKBACK_DAYS))

        try:
            rows = download_benchmark_history(sym, eff_start)
            total_fetched += len(rows)
            changed = upsert_benchmark_with_retry(engine, rows) if (save and rows) else 0
            total_changed += changed
            if not quiet:
                span = f"{rows[0]['date']}..{rows[-1]['date']}" if rows else "empty"
                print(
                    f"  {sym:<6} from {eff_start}: {len(rows):>4} bars ({span}) | saved={changed:>4}",
                    flush=True,
                )
        except Exception as exc:
            msg = f"{sym}: {exc}"
            errors.append(msg)
            print(f"  ERROR {msg}", flush=True)

    with engine.connect() as conn:
        summary = conn.execute(
            text(
                """
                SELECT symbol, COUNT(*) AS n, MIN(date) AS min_dt, MAX(date) AS max_dt
                FROM benchmark_prices
                GROUP BY symbol ORDER BY symbol;
                """
            )
        ).fetchall()
        db_size = conn.execute(
            text("SELECT pg_size_pretty(pg_database_size(current_database()));")
        ).scalar()

    print(
        f"\nBenchmark sync complete -> fetched={total_fetched} | changed={total_changed} | "
        f"series={[(r[0], r[1], str(r[2]), str(r[3])) for r in summary]} | Neon DB={db_size}",
        flush=True,
    )

    if errors:
        print("\nErrors:")
        for e in errors:
            print(" ", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Fetch daily market benchmark prices (SPY) into Neon.")
    parser.add_argument("--symbols", nargs="+", default=DEFAULT_BENCHMARKS, help="Benchmark symbols (default: SPY).")
    parser.add_argument("--start", default=None, help="Override start date YYYY-MM-DD (default: MIN(date) of prices).")
    parser.add_argument("--save", action="store_true", help="Persist rows into Neon benchmark_prices.")
    parser.add_argument("--force", action="store_true", help="Reload full history from base start date.")
    parser.add_argument("--quiet", action="store_true", help="Minimal output for scheduled pipeline runs.")
    args = parser.parse_args()

    syms = [s.strip().upper() for s in args.symbols if s.strip()]
    run(symbols=syms, start_override=args.start, save=args.save, force=args.force, quiet=args.quiet)


if __name__ == "__main__":
    main()