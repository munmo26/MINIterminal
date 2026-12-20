import argparse
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta

import requests
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text
from sqlalchemy.exc import InterfaceError, OperationalError

from src.config import LEGACY_CIKS
from src.db import get_engine

load_dotenv()

DEFAULT_START = "2022-01-01"
LOOKBACK_DAYS = 14
TARGET_FORMS = {"10-K", "10-K/A", "10-Q", "10-Q/A", "8-K", "8-K/A", "DEF 14A"}



class RateLimiter:
    def __init__(self, max_per_sec: float = 6.5):
        self._min_interval = 1.0 / max(0.5, max_per_sec)
        self._lock = threading.Lock()
        self._next_allowed = 0.0

    def acquire(self):
        with self._lock:
            now = time.monotonic()
            if now < self._next_allowed:
                sleep_for = self._next_allowed - now
                self._next_allowed += self._min_interval
            else:
                sleep_for = 0.0
                self._next_allowed = now + self._min_interval
        if sleep_for > 0:
            time.sleep(sleep_for)


def _get_thread_session(local_store: threading.local) -> requests.Session:
    sess = getattr(local_store, "session", None)
    if sess is None:
        sess = requests.Session()
        local_store.session = sess
    return sess


def get_sec_headers() -> dict[str, str]:
    ua = (
        os.getenv("SEC_USER_AGENT")
        or os.getenv("EDGAR_USER_AGENT")
        or "StockFundamentalsTerminal research@localhost"
    ).strip()
    return {
        "User-Agent": ua,
        "Accept": "application/json",
        "Accept-Encoding": "gzip, deflate",
    }


def fetch_json_with_retry(
    session: requests.Session,
    url: str,
    headers: dict[str, str],
    limiter: RateLimiter | None = None,
) -> dict:
    last_exc: Exception | None = None
    for attempt in range(1, 5):
        try:
            if limiter is not None:
                limiter.acquire()
            resp = session.get(url, headers=headers, timeout=30)
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(1.5 * attempt)
                continue
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * attempt)
    raise RuntimeError(f"SEC request failed for {url}: {last_exc}") from last_exc


def parse_iso_date(val: str | None) -> date | None:
    if not val:
        return None
    s = str(val).strip()
    if len(s) < 10:
        return None
    try:
        return date.fromisoformat(s[:10])
    except ValueError:
        return None


def parse_acceptance_dt(val: str | None) -> datetime | None:
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def parse_items(raw) -> list[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        out = [str(x).strip() for x in raw if str(x).strip()]
    elif isinstance(raw, str):
        out = [x.strip() for x in raw.split(",") if x.strip()]
    else:
        out = []
    # Deduplicate preserving order
    seen: set[str] = set()
    uniq: list[str] = []
    for item in out:
        if item not in seen:
            seen.add(item)
            uniq.append(item)
    return uniq


def parse_bool_flag(raw) -> bool:
    if isinstance(raw, bool):
        return raw
    if isinstance(raw, (int, float)):
        return raw != 0
    if isinstance(raw, str):
        return raw.strip().lower() in ("1", "true", "yes")
    return False


def extract_rows_from_block(
    symbol: str,
    cik10: str,
    block: dict,
    cutoff_date: date,
) -> tuple[list[dict], date | None]:
    forms = block.get("form") or []
    accessions = block.get("accessionNumber") or []
    filing_dates = block.get("filingDate") or []
    report_dates = block.get("reportDate") or []
    accept_dts = block.get("acceptanceDateTime") or []
    items_col = block.get("items") or []
    prim_docs = block.get("primaryDocument") or []
    prim_descs = block.get("primaryDocDescription") or []
    xbrl_col = block.get("isXBRL") or []
    ixbrl_col = block.get("isInlineXBRL") or []

    n = min(len(forms), len(accessions), len(filing_dates))
    out: list[dict] = []
    min_dt: date | None = None

    for i in range(n):
        f_dt = parse_iso_date(filing_dates[i])
        if f_dt is None:
            continue
        if min_dt is None or f_dt < min_dt:
            min_dt = f_dt
        if f_dt < cutoff_date:
            continue

        form_str = str(forms[i] or "").strip().upper()
        if form_str not in TARGET_FORMS:
            continue

        acc = str(accessions[i] or "").strip()
        if not acc:
            continue

        r_dt = parse_iso_date(report_dates[i]) if i < len(report_dates) else None
        acc_dt = parse_acceptance_dt(accept_dts[i]) if i < len(accept_dts) else None
        items = parse_items(items_col[i]) if i < len(items_col) else []
        p_doc = str(prim_docs[i] or "").strip() if i < len(prim_docs) else ""
        p_desc = str(prim_descs[i] or "").strip() if i < len(prim_descs) else ""
        is_xbrl = (
            (parse_bool_flag(xbrl_col[i]) if i < len(xbrl_col) else False)
            or (parse_bool_flag(ixbrl_col[i]) if i < len(ixbrl_col) else False)
        )

        out.append(
            {
                "symbol": symbol,
                "accession_number": acc,
                "cik": cik10,
                "form": form_str,
                "filing_date": f_dt,
                "report_date": r_dt,
                "acceptance_datetime": acc_dt,
                "items": items,
                "primary_document": p_doc or None,
                "primary_doc_description": p_desc or None,
                "is_xbrl": is_xbrl,
            }
        )

    return out, min_dt


def fetch_single_cik_filings(
    session: requests.Session,
    headers: dict[str, str],
    symbol: str,
    cik10: str,
    cutoff_date: date,
    max_archives: int,
    limiter: RateLimiter | None = None,
) -> tuple[list[dict], int]:
    url = f"https://data.sec.gov/submissions/CIK{cik10}.json"
    data = fetch_json_with_retry(session, url, headers, limiter=limiter)
    if limiter is None:
        time.sleep(0.15)

    filings_node = data.get("filings") or {}
    recent = filings_node.get("recent") or {}
    rows, min_recent_dt = extract_rows_from_block(symbol, cik10, recent, cutoff_date)

    by_acc: dict[str, dict] = {r["accession_number"]: r for r in rows}
    archives_fetched = 0

    if min_recent_dt is None or min_recent_dt > cutoff_date:
        archive_files = filings_node.get("files") or []
        for fmeta in archive_files:
            if archives_fetched >= max_archives:
                break
            fname = str(fmeta.get("name") or "").strip()
            if not fname:
                continue
            f_to = parse_iso_date(fmeta.get("filingTo"))
            f_from = parse_iso_date(fmeta.get("filingFrom"))
            if f_to is not None and f_to < cutoff_date:
                break

            arch_url = f"https://data.sec.gov/submissions/{fname}"
            arch_data = fetch_json_with_retry(session, arch_url, headers, limiter=limiter)
            archives_fetched += 1
            if limiter is None:
                time.sleep(0.15)

            arch_rows, _ = extract_rows_from_block(symbol, cik10, arch_data, cutoff_date)
            for r in arch_rows:
                if r["accession_number"] not in by_acc:
                    by_acc[r["accession_number"]] = r

            if f_from is not None and f_from <= cutoff_date:
                break

    return list(by_acc.values()), archives_fetched


def fetch_symbol_filings(
    session: requests.Session,
    headers: dict[str, str],
    symbol: str,
    cik_raw: str,
    cutoff_date: date,
    max_archives: int,
    limiter: RateLimiter | None = None,
) -> tuple[list[dict], int, int]:
    cik_digits = "".join(ch for ch in str(cik_raw) if ch.isdigit())
    if not cik_digits:
        return [], 0, 0
    primary_cik10 = cik_digits.zfill(10)

    ciks_to_fetch = [primary_cik10]
    for leg_cik in LEGACY_CIKS.get(symbol, []):
        leg_digits = "".join(ch for ch in str(leg_cik) if ch.isdigit())
        if not leg_digits:
            continue
        leg10 = leg_digits.zfill(10)
        if leg10 not in ciks_to_fetch:
            ciks_to_fetch.append(leg10)

    by_acc: dict[str, dict] = {}
    total_archives = 0
    for cik10 in ciks_to_fetch:
        cik_rows, n_arch = fetch_single_cik_filings(
            session=session,
            headers=headers,
            symbol=symbol,
            cik10=cik10,
            cutoff_date=cutoff_date,
            max_archives=max_archives,
            limiter=limiter,
        )
        total_archives += n_arch
        for r in cik_rows:
            if r["accession_number"] not in by_acc:
                by_acc[r["accession_number"]] = r

    final_rows = sorted(
        by_acc.values(),
        key=lambda r: (r["filing_date"], r["accession_number"]),
        reverse=True,
    )
    return final_rows, total_archives, len(ciks_to_fetch) - 1


def upsert_filings_with_retry(engine, rows: list[dict]) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO company_filings (
            symbol, accession_number, cik, form, filing_date, report_date,
            acceptance_datetime, items, primary_document, primary_doc_description,
            is_xbrl, updated_at
        )
        VALUES %s
        ON CONFLICT (symbol, accession_number) DO UPDATE SET
            cik = EXCLUDED.cik,
            form = EXCLUDED.form,
            filing_date = EXCLUDED.filing_date,
            report_date = EXCLUDED.report_date,
            acceptance_datetime = EXCLUDED.acceptance_datetime,
            items = EXCLUDED.items,
            primary_document = EXCLUDED.primary_document,
            primary_doc_description = EXCLUDED.primary_doc_description,
            is_xbrl = EXCLUDED.is_xbrl,
            updated_at = NOW()
        WHERE
            company_filings.form IS DISTINCT FROM EXCLUDED.form
            OR company_filings.filing_date IS DISTINCT FROM EXCLUDED.filing_date
            OR company_filings.report_date IS DISTINCT FROM EXCLUDED.report_date
            OR company_filings.items IS DISTINCT FROM EXCLUDED.items
            OR company_filings.primary_document IS DISTINCT FROM EXCLUDED.primary_document
        RETURNING 1;
    """
    values = [
        (
            r["symbol"],
            r["accession_number"],
            r["cik"],
            r["form"],
            r["filing_date"],
            r["report_date"],
            r["acceptance_datetime"],
            r["items"],
            r["primary_document"],
            r["primary_doc_description"],
            r["is_xbrl"],
        )
        for r in rows
    ]
    template = "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())"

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
    symbols: list[str] | None,
    start_date: str,
    save: bool,
    force: bool,
    quiet: bool,
    max_archives: int,
    workers: int = 4,
    rate_limit: float = 6.5,
):
    engine = get_engine()
    headers = get_sec_headers()
    base_cutoff = date.fromisoformat(start_date)
    limiter = RateLimiter(max_per_sec=rate_limit)

    with engine.connect() as conn:
        if symbols:
            comp_rows = conn.execute(
                text(
                    "SELECT symbol, cik FROM companies "
                    "WHERE symbol = ANY(:s) AND cik IS NOT NULL ORDER BY symbol;"
                ),
                {"s": symbols},
            ).fetchall()
        else:
            comp_rows = conn.execute(
                text("SELECT symbol, cik FROM companies WHERE cik IS NOT NULL ORDER BY symbol;")
            ).fetchall()

        existing_max_rows = conn.execute(
            text("SELECT symbol, MAX(filing_date) FROM company_filings GROUP BY symbol;")
        ).fetchall()
        existing_max: dict[str, date] = {r[0]: r[1] for r in existing_max_rows if r[1] is not None}

    if not quiet:
        print(
            f"Syncing SEC filings (10-K/10-Q/8-K/DEF 14A) for {len(comp_rows)} symbol(s) "
            f"(start={start_date}, force={force}, workers={workers}, rate={rate_limit}/s)...",
            flush=True,
        )

    local_sessions = threading.local()
    results_by_sym: dict[str, tuple[date, list[dict], int, int]] = {}
    errors: list[str] = []

    def _fetch_one(sym: str, cik: str):
        eff_cutoff = base_cutoff
        if not force and sym in existing_max:
            lookback = existing_max[sym] - timedelta(days=LOOKBACK_DAYS)
            eff_cutoff = max(base_cutoff, lookback)
        sess = _get_thread_session(local_sessions)
        rows, n_arch, n_leg = fetch_symbol_filings(
            session=sess,
            headers=headers,
            symbol=sym,
            cik_raw=cik,
            cutoff_date=eff_cutoff,
            max_archives=max_archives,
            limiter=limiter,
        )
        return sym, eff_cutoff, rows, n_arch, n_leg

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        futs = {pool.submit(_fetch_one, sym, cik): sym for sym, cik in comp_rows}
        for fut in as_completed(futs):
            sym = futs[fut]
            try:
                _, eff_cutoff, rows, n_arch, n_leg = fut.result()
                results_by_sym[sym] = (eff_cutoff, rows, n_arch, n_leg)
            except Exception as exc:
                msg = f"{sym}: {exc}"
                errors.append(msg)
                print(f"  ERROR {msg}", flush=True)

    all_rows: list[dict] = []
    total_archives = 0
    for sym, _ in comp_rows:
        if sym not in results_by_sym:
            continue
        eff_cutoff, rows, n_arch, n_leg = results_by_sym[sym]
        all_rows.extend(rows)
        total_archives += n_arch
        if not quiet:
            arch_note = f" | archives={n_arch}" if n_arch > 0 else ""
            leg_note = f" | legacy_ciks={n_leg}" if n_leg > 0 else ""
            print(
                f"  {sym:<6} from {eff_cutoff}: {len(rows):>3} filings{arch_note}{leg_note}",
                flush=True,
            )

    total_fetched = len(all_rows)
    total_changed = 0
    if save and all_rows:
        chunk_size = 5000
        for i in range(0, len(all_rows), chunk_size):
            total_changed += upsert_filings_with_retry(engine, all_rows[i : i + chunk_size])

    with engine.connect() as conn:
        summary = conn.execute(
            text(
                """
                SELECT
                    COUNT(DISTINCT symbol) AS sym_cnt,
                    COUNT(*) AS row_cnt,
                    COUNT(*) FILTER (WHERE form IN ('10-K', '10-K/A')) AS k10_cnt,
                    COUNT(*) FILTER (WHERE form IN ('10-Q', '10-Q/A')) AS q10_cnt,
                    COUNT(*) FILTER (WHERE form IN ('8-K', '8-K/A')) AS k8_cnt,
                    COUNT(*) FILTER (WHERE form = 'DEF 14A') AS def14a_cnt
                FROM company_filings;
                """
            )
        ).mappings().one()
        db_size = conn.execute(
            text("SELECT pg_size_pretty(pg_database_size(current_database()));")
        ).scalar()

    print(
        f"\nSEC filings sync complete -> symbols={summary['sym_cnt']}/{len(comp_rows)} | "
        f"fetched={total_fetched} | changed={total_changed} | archives={total_archives} | "
        f"table_rows={summary['row_cnt']} (10-K={summary['k10_cnt']}, 10-Q={summary['q10_cnt']}, "
        f"8-K={summary['k8_cnt']}, DEF14A={summary['def14a_cnt']}) | Neon DB={db_size}",
        flush=True,
    )

    if errors:
        print("\nErrors:")
        for e in errors:
            print(" ", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Fetch SEC EDGAR filings (10-K, 10-Q, 8-K, DEF 14A) into Neon.")
    parser.add_argument("--sp100", action="store_true", help="Sync all S&P 100 symbols in companies table.")
    parser.add_argument("--symbols", nargs="+", help="Specific ticker symbols to sync.")
    parser.add_argument("--start", default=DEFAULT_START, help="Start filing_date YYYY-MM-DD (default: 2022-01-01).")
    parser.add_argument("--save", action="store_true", help="Persist filings to Neon company_filings.")
    parser.add_argument("--force", action="store_true", help="Reload full window from --start instead of incremental lookback.")
    parser.add_argument("--quiet", action="store_true", help="Minimal output for scheduled pipeline runs.")
    parser.add_argument("--max-archives", type=int, default=45, help="Max SEC submission overflow archive files per issuer.")
    args = parser.parse_args()

    target = [s.strip().upper() for s in args.symbols] if args.symbols else None
    run(
        symbols=target,
        start_date=args.start,
        save=args.save,
        force=args.force,
        quiet=args.quiet,
        max_archives=args.max_archives,
    )


if __name__ == "__main__":
    main()