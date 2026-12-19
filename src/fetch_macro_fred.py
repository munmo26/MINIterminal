import argparse
import csv
import io
import math
import os
import sys
import time
from datetime import date, datetime, timedelta

import requests
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text
from sqlalchemy.exc import InterfaceError, OperationalError

from src.db import get_engine

load_dotenv()

DEFAULT_START = "2018-01-01"
REVISION_LOOKBACK_DAYS = 14

FRED_SERIES: list[tuple[str, str, str]] = [
    ("DGS1MO", "1-Month US Treasury", "yield_curve"),
    ("DGS3MO", "3-Month US Treasury", "yield_curve"),
    ("DGS6MO", "6-Month US Treasury", "yield_curve"),
    ("DGS1", "1-Year US Treasury", "yield_curve"),
    ("DGS2", "2-Year US Treasury", "yield_curve"),
    ("DGS5", "5-Year US Treasury", "yield_curve"),
    ("DGS10", "10-Year US Treasury", "yield_curve"),
    ("DGS20", "20-Year US Treasury", "yield_curve"),
    ("DGS30", "30-Year US Treasury", "yield_curve"),
    ("DFF", "Effective Federal Funds Rate", "policy"),
    ("T10Y2Y", "10Y-2Y Treasury Spread", "spread"),
    ("T10Y3M", "10Y-3M Treasury Spread", "spread"),
    ("BAMLH0A0HYM2", "ICE BofA US High Yield OAS", "credit"),
    ("T10YIE", "10-Year Breakeven Inflation", "inflation"),
]

TREASURY_COL_MAP: dict[str, str] = {
    "1 Mo": "DGS1MO",
    "3 Mo": "DGS3MO",
    "6 Mo": "DGS6MO",
    "1 Yr": "DGS1",
    "2 Yr": "DGS2",
    "5 Yr": "DGS5",
    "10 Yr": "DGS10",
    "20 Yr": "DGS20",
    "30 Yr": "DGS30",
}

TREASURY_BACKED_IDS: set[str] = set(TREASURY_COL_MAP.values()) | {"T10Y2Y", "T10Y3M"}

CLEAN_HEADERS = {
    "User-Agent": "stock-fundamentals-terminal/1.0 (macro-rates-sync)",
    "Accept": "application/json,text/csv,*/*",
}


def parse_obs_value(raw: str | None) -> float | None:
    if raw is None:
        return None
    s = raw.strip()
    if not s or s == ".":
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return v if math.isfinite(v) else None


def parse_treasury_date(raw: str | None) -> date | None:
    if not raw:
        return None
    s = raw.strip()
    for fmt in ("%m/%d/%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    return None


def fetch_treasury_year(
    session: requests.Session,
    year: int,
) -> dict[str, list[tuple[str, date, float]]]:
    url = (
        "https://home.treasury.gov/resource-center/data-chart-center/"
        f"interest-rates/daily-treasury-rates.csv/{year}/all"
    )
    params = {
        "_format": "csv",
        "field_tdr_date_value": str(year),
        "page": "",
        "type": "daily_treasury_yield_curve",
    }

    last_exc: Exception | None = None
    resp: requests.Response | None = None
    for attempt in range(1, 4):
        try:
            resp = session.get(url, params=params, headers=CLEAN_HEADERS, timeout=30)
            if resp.status_code == 404:
                return {}
            resp.raise_for_status()
            break
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * attempt)
    else:
        raise RuntimeError(f"U.S. Treasury CSV fetch failed for {year}: {last_exc}") from last_exc

    assert resp is not None
    text_body = resp.text.lstrip("\ufeff")
    reader = csv.DictReader(io.StringIO(text_body))
    if not reader.fieldnames or "Date" not in reader.fieldnames:
        raise ValueError(f"Unexpected U.S. Treasury CSV header for {year}: {reader.fieldnames}")

    out: dict[str, list[tuple[str, date, float]]] = {}
    for row in reader:
        dt = parse_treasury_date(row.get("Date"))
        if dt is None:
            continue

        day_vals: dict[str, float] = {}
        for col_name, sid in TREASURY_COL_MAP.items():
            val = parse_obs_value(row.get(col_name))
            if val is not None:
                day_vals[sid] = val
                out.setdefault(sid, []).append((sid, dt, val))

        if "DGS10" in day_vals and "DGS2" in day_vals:
            spread_2 = round(day_vals["DGS10"] - day_vals["DGS2"], 4)
            out.setdefault("T10Y2Y", []).append(("T10Y2Y", dt, spread_2))
        if "DGS10" in day_vals and "DGS3MO" in day_vals:
            spread_3m = round(day_vals["DGS10"] - day_vals["DGS3MO"], 4)
            out.setdefault("T10Y3M", []).append(("T10Y3M", dt, spread_3m))

    return out


def fetch_via_api(
    session: requests.Session,
    series_id: str,
    start_date: str,
    api_key: str,
) -> list[tuple[str, date, float]]:
    url = "https://api.stlouisfed.org/fred/series/observations"
    params = {
        "series_id": series_id,
        "api_key": api_key,
        "file_type": "json",
        "observation_start": start_date,
    }
    resp = session.get(url, params=params, headers=CLEAN_HEADERS, timeout=30)
    resp.raise_for_status()
    payload = resp.json()
    obs_list = payload.get("observations")
    if not isinstance(obs_list, list):
        raise ValueError(f"Unexpected FRED JSON payload for {series_id}")

    rows: list[tuple[str, date, float]] = []
    for item in obs_list:
        dt_str = item.get("date")
        val = parse_obs_value(item.get("value"))
        if not dt_str or val is None:
            continue
        rows.append((series_id, date.fromisoformat(dt_str), val))
    return rows


def fetch_via_csv(
    session: requests.Session,
    series_id: str,
    start_date: str,
) -> list[tuple[str, date, float]]:
    url = "https://fred.stlouisfed.org/graph/fredgraph.csv"
    params = {"id": series_id, "cosd": start_date}
    resp = session.get(url, params=params, headers=CLEAN_HEADERS, timeout=25)
    resp.raise_for_status()

    text_body = resp.text.lstrip("\ufeff")
    first_line = text_body.splitlines()[0] if text_body else ""
    if not (first_line.startswith("observation_date,") or first_line.startswith("DATE,")):
        raise ValueError(f"Unexpected FRED CSV header for {series_id}: {first_line[:80]!r}")

    rows: list[tuple[str, date, float]] = []
    reader = csv.reader(io.StringIO(text_body))
    next(reader, None)
    for parts in reader:
        if len(parts) < 2:
            continue
        dt_str = parts[0].strip()
        val = parse_obs_value(parts[1])
        if not dt_str or val is None or dt_str < start_date:
            continue
        rows.append((series_id, date.fromisoformat(dt_str), val))
    return rows


def fetch_fred_series(
    session: requests.Session,
    series_id: str,
    start_date: str,
    api_key: str | None,
) -> tuple[list[tuple[str, date, float]], str]:
    last_exc: Exception | None = None
    for attempt in range(1, 5):
        try:
            if api_key:
                return fetch_via_api(session, series_id, start_date, api_key), "FRED-API"
            return fetch_via_csv(session, series_id, start_date), "FRED-CSV"
        except Exception as exc:
            last_exc = exc
            time.sleep(2.0 * attempt)
    raise RuntimeError(f"Failed to fetch {series_id}: {last_exc}") from last_exc


def upsert_macro_rates_with_retry(engine, rows: list[tuple[str, date, float]]) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO macro_rates (series_id, obs_date, value, updated_at)
        VALUES %s
        ON CONFLICT (series_id, obs_date) DO UPDATE SET
            value = EXCLUDED.value,
            updated_at = NOW()
        WHERE macro_rates.value IS DISTINCT FROM EXCLUDED.value
        RETURNING 1;
    """
    last_exc: Exception | None = None
    for attempt in range(1, 4):
        try:
            with engine.begin() as conn:
                raw_cur = conn.connection.driver_connection.cursor()
                try:
                    changed = execute_values(
                        raw_cur,
                        sql,
                        rows,
                        template="(%s, %s, %s, NOW())",
                        page_size=400,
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


def run(
    start_date: str,
    save: bool,
    force: bool,
    quiet: bool,
    only_series: list[str] | None = None,
    missing_only: bool = False,
):
    api_key = (os.getenv("FRED_API_KEY") or "").strip() or None
    mode_label = (
        "FRED JSON API (all 14 series)"
        if api_key
        else "U.S. Treasury Official CSV (11 curve/spread series) + FRED CSV (3 macro series)"
    )
    engine = get_engine()

    with engine.connect() as conn:
        res = conn.execute(
            text("SELECT series_id, MAX(obs_date) FROM macro_rates GROUP BY series_id;")
        ).fetchall()
        existing_max: dict[str, date] = {r[0]: r[1] for r in res if r[1] is not None}

    target_series = list(FRED_SERIES)
    if only_series:
        wanted = {s.strip().upper() for s in only_series}
        target_series = [s for s in target_series if s[0] in wanted]
    if missing_only:
        target_series = [s for s in target_series if s[0] not in existing_max]

    if not target_series:
        print("All 14 macro rate series are already present in Neon macro_rates.", flush=True)
        return

    if not quiet:
        print(f"Syncing {len(target_series)} series via {mode_label} (force={force})...", flush=True)

    eff_starts: dict[str, str] = {}
    for sid, _, _ in target_series:
        eff_start = start_date
        if not force and sid in existing_max:
            lookback = existing_max[sid] - timedelta(days=REVISION_LOOKBACK_DAYS)
            eff_start = max(start_date, lookback.isoformat())
        eff_starts[sid] = eff_start

    total_fetched = 0
    total_changed = 0
    errors: list[str] = []
    session = requests.Session()

    if api_key:
        treasury_targets: list[tuple[str, str, str]] = []
        fred_targets = target_series
    else:
        treasury_targets = [s for s in target_series if s[0] in TREASURY_BACKED_IDS]
        fred_targets = [s for s in target_series if s[0] not in TREASURY_BACKED_IDS]

    # 1. Official U.S. Treasury CSV batch for yield curve & spreads (when FRED_API_KEY is unset)
    if treasury_targets:
        min_year = min(int(eff_starts[s[0]][:4]) for s in treasury_targets)
        max_year = date.today().year
        merged_by_sid: dict[str, list[tuple[str, date, float]]] = {s[0]: [] for s in treasury_targets}

        try:
            for yr in range(min_year, max_year + 1):
                yr_data = fetch_treasury_year(session, yr)
                for sid in merged_by_sid:
                    if sid in yr_data:
                        merged_by_sid[sid].extend(yr_data[sid])
                time.sleep(0.25)

            for sid, label, _ in treasury_targets:
                cutoff_dt = date.fromisoformat(eff_starts[sid])
                dedup: dict[date, tuple[str, date, float]] = {}
                for item in merged_by_sid[sid]:
                    if item[1] >= cutoff_dt:
                        dedup[item[1]] = item
                rows = [dedup[k] for k in sorted(dedup.keys())]
                total_fetched += len(rows)
                changed = upsert_macro_rates_with_retry(engine, rows) if save else 0
                total_changed += changed
                if not quiet:
                    latest_str = f"{rows[-1][1]} = {rows[-1][2]:.2f}%" if rows else "no rows"
                    print(
                        f"  {sid:<13} [TREASURY] from {eff_starts[sid]}: {len(rows):>4} obs | "
                        f"saved={changed:>4} | latest {latest_str}",
                        flush=True,
                    )
        except Exception as exc:
            msg = f"U.S. Treasury batch ({min_year}-{max_year}): {exc}"
            errors.append(msg)
            print(f"  ERROR {msg}", flush=True)

    # 2. FRED API / CSV for non-Treasury macro series (or all 14 when FRED_API_KEY is set)
    for idx, (sid, label, _) in enumerate(fred_targets):
        try:
            rows, src_tag = fetch_fred_series(session, sid, eff_starts[sid], api_key)
            total_fetched += len(rows)
            changed = upsert_macro_rates_with_retry(engine, rows) if save else 0
            total_changed += changed
            if not quiet:
                latest_str = f"{rows[-1][1]} = {rows[-1][2]:.2f}%" if rows else "no rows"
                print(
                    f"  {sid:<13} [{src_tag}] from {eff_starts[sid]}: {len(rows):>4} obs | "
                    f"saved={changed:>4} | latest {latest_str}",
                    flush=True,
                )
        except Exception as exc:
            msg = f"{sid} ({label}): {exc}"
            errors.append(msg)
            print(f"  ERROR {msg}", flush=True)

        if idx < len(fred_targets) - 1:
            time.sleep(0.3 if api_key else 1.5)

    with engine.connect() as conn:
        total_rows = conn.execute(text("SELECT COUNT(*) FROM macro_rates;")).scalar()
        db_size = conn.execute(text("SELECT pg_size_pretty(pg_database_size(current_database()));")).scalar()
        latest_snap = conn.execute(
            text(
                """
                SELECT DISTINCT ON (series_id) series_id, obs_date, value
                FROM macro_rates
                ORDER BY series_id, obs_date DESC;
                """
            )
        ).fetchall()

    print(
        f"\nMacro rates sync complete -> series={len(latest_snap)}/{len(FRED_SERIES)} in DB | "
        f"fetched={total_fetched} | changed={total_changed} | table_rows={total_rows} | Neon DB={db_size}",
        flush=True,
    )

    if not quiet and latest_snap:
        snap_map = {r[0]: (r[1], r[2]) for r in latest_snap}
        print("\n--- Latest Live US Rates Snapshot (Neon macro_rates) ---")
        for sid, label, _ in FRED_SERIES:
            if sid in snap_map:
                dt, val = snap_map[sid]
                print(f"  {sid:<13} ({dt}): {val:>6.2f}%   {label}")

    if errors:
        print("\nErrors:")
        for e in errors:
            print(" ", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Fetch US Treasury yield curve & macro rates into Neon.")
    parser.add_argument("--start", default=DEFAULT_START, help="Start date YYYY-MM-DD (default: 2018-01-01).")
    parser.add_argument("--save", action="store_true", help="Persist observations to Neon macro_rates.")
    parser.add_argument("--force", action="store_true", help="Reload full history from --start instead of incremental lookback.")
    parser.add_argument("--quiet", action="store_true", help="Minimal output for scheduled pipeline runs.")
    parser.add_argument("--series", nargs="+", help="Specific series IDs to sync.")
    parser.add_argument("--missing-only", action="store_true", help="Sync only series not yet stored in macro_rates.")
    args = parser.parse_args()
    run(
        start_date=args.start,
        save=args.save,
        force=args.force,
        quiet=args.quiet,
        only_series=args.series,
        missing_only=args.missing_only,
    )


if __name__ == "__main__":
    main()