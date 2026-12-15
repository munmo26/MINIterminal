import argparse
import os
import re
import sys
import time
from datetime import date
from html.parser import HTMLParser

import requests
from dotenv import load_dotenv
from sqlalchemy import text

from src.db import get_engine
from src.fetch_fundamentals_sec import get_sec_headers, upsert_fundamentals

load_dotenv()

FMP_BASE_URL = "https://financialmodelingprep.com/stable"
SEC_SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik}.json"
SEC_ARCHIVE_R1_URL = "https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_nodash}/R1.htm"

MIN_REPORT_DATE = date(2019, 1, 1)


def redact_secret(msg: str, secret: str) -> str:
    if not secret:
        return msg
    return msg.replace(secret, "***REDACTED***")


def to_float(val) -> float | None:
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def parse_date(val) -> date | None:
    if not val:
        return None
    try:
        return date.fromisoformat(str(val)[:10])
    except ValueError:
        return None


def pick_first(rec: dict, *keys):
    for k in keys:
        if k in rec and rec[k] not in (None, ""):
            return rec[k]
    return None


def fetch_fmp(
    session: requests.Session,
    endpoint: str,
    symbol: str,
    period: str,
    api_key: str,
    limit: int = 5,
) -> list[dict]:
    url = f"{FMP_BASE_URL}/{endpoint}"
    params = {"symbol": symbol, "period": period, "limit": limit, "apikey": api_key}
    try:
        resp = session.get(url, params=params, timeout=20)
    except requests.RequestException as exc:
        safe_msg = redact_secret(str(exc), api_key)
        raise RuntimeError(f"FMP request error ({endpoint} {symbol} {period}): {safe_msg}") from None

    if resp.status_code != 200:
        snippet = redact_secret(resp.text[:160].replace("\n", " "), api_key)
        raise RuntimeError(f"FMP {endpoint} {symbol} ({period}) HTTP {resp.status_code}: {snippet}")

    data = resp.json()
    if isinstance(data, dict) and ("Error Message" in data or "error" in data):
        err_txt = redact_secret(str(data.get("Error Message") or data.get("error")), api_key)
        raise RuntimeError(f"FMP {endpoint} {symbol}: {err_txt}")
    return data if isinstance(data, list) else []


def merge_fmp_statements(
    symbol: str,
    income_list: list[dict],
    balance_list: list[dict],
    cashflow_list: list[dict],
) -> list[dict]:
    merged: dict[tuple[date, str], dict] = {}

    def get_entry(rec: dict):
        r_date = parse_date(rec.get("date"))
        period = str(rec.get("period") or "FY").strip().upper()
        if r_date is None:
            return None
        key = (r_date, period)
        if key not in merged:
            merged[key] = {
                "symbol": symbol,
                "report_date": r_date,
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
        f_dt = parse_date(pick_first(rec, "filingDate", "fillingDate"))
        if f_dt and merged[key]["filing_date"] is None:
            merged[key]["filing_date"] = f_dt
        return merged[key]

    for rec in income_list:
        entry = get_entry(rec)
        if not entry:
            continue
        entry["revenue"] = to_float(rec.get("revenue"))
        entry["net_income"] = to_float(rec.get("netIncome"))
        op_inc = to_float(rec.get("operatingIncome"))
        da = to_float(rec.get("depreciationAndAmortization"))
        if op_inc is not None and da is not None:
            entry["ebitda"] = op_inc + da
        else:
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
        capex_raw = to_float(rec.get("capitalExpenditure"))
        entry["capital_expenditure"] = -abs(capex_raw) if capex_raw is not None else None

    return sorted(merged.values(), key=lambda x: (x["report_date"], x["period"]))


def sync_xom_from_fmp_if_needed(engine, fmp_session: requests.Session, api_key: str, force: bool = False):
    print("\n--- 1. XOM Fallback Check ---")
    with engine.begin() as conn:
        counts = conn.execute(
            text(
                """
                SELECT
                    COUNT(*) FILTER (WHERE period = 'FY') AS fy_cnt,
                    COUNT(*) FILTER (WHERE period IN ('Q1', 'Q2', 'Q3', 'Q4')) AS q_cnt
                FROM fundamentals
                WHERE symbol = 'XOM';
                """
            )
        ).fetchone()

    if not force and counts.fy_cnt >= 5 and counts.q_cnt >= 20:
        print(f"XOM: already complete from merged SEC CIKs ({counts.fy_cnt} FY, {counts.q_cnt} Q); skipping.")
        return

    all_rows = []
    for period in ("annual", "quarter"):
        inc = fetch_fmp(fmp_session, "income-statement", "XOM", period, api_key, limit=5)
        bal = fetch_fmp(fmp_session, "balance-sheet-statement", "XOM", period, api_key, limit=5)
        cf = fetch_fmp(fmp_session, "cash-flow-statement", "XOM", period, api_key, limit=5)
        rows = merge_fmp_statements("XOM", inc, bal, cf)
        all_rows.extend(rows)
        time.sleep(0.25)

    if not all_rows:
        raise RuntimeError("XOM FMP fallback returned 0 rows.")

    with engine.begin() as conn:
        upsert_fundamentals(conn, all_rows)

    fy_cnt = sum(1 for r in all_rows if r["period"] == "FY")
    q_cnt = len(all_rows) - fy_cnt
    print(f"XOM: upserted {len(all_rows)} rows from FMP ({fy_cnt} FY, {q_cnt} Q).")


def patch_visa_shares_from_fmp(engine, fmp_session: requests.Session, api_key: str, force: bool = False):
    print("\n--- 2. Visa (V) Shares Patch (FMP) ---")
    if not force:
        with engine.begin() as conn:
            missing_recent = conn.execute(
                text(
                    """
                    SELECT COUNT(*)
                    FROM fundamentals
                    WHERE symbol = 'V'
                      AND weighted_avg_shares IS NULL
                      AND report_date >= (
                          SELECT COALESCE(MAX(report_date), DATE '2019-01-01') - INTERVAL '365 days'
                          FROM fundamentals
                          WHERE symbol = 'V'
                      );
                    """
                )
            ).scalar()
        if missing_recent == 0:
            print("V: recent rows already have weighted_avg_shares; skipping FMP call.")
            return

    updated_total = 0
    for period_arg in ("annual", "quarter"):
        inc = fetch_fmp(fmp_session, "income-statement", "V", period_arg, api_key, limit=5)
        with engine.begin() as conn:
            for rec in inc:
                r_date = parse_date(rec.get("date"))
                fmp_period = str(rec.get("period") or "FY").strip().upper()
                shares = to_float(pick_first(rec, "weightedAverageShsOutDil", "weightedAverageShsOut"))
                eps = to_float(pick_first(rec, "epsDiluted", "epsdiluted", "eps"))
                if r_date is None or shares is None or shares <= 0:
                    continue

                target_periods = ["FY", "Q4"] if period_arg == "annual" else [fmp_period]
                res = conn.execute(
                    text(
                        """
                        UPDATE fundamentals
                        SET
                            weighted_avg_shares = :shares,
                            eps = COALESCE(eps, :eps),
                            patched_fields = CASE
                                WHEN NOT ('weighted_avg_shares' = ANY(patched_fields))
                                THEN array_append(patched_fields, 'weighted_avg_shares')
                                ELSE patched_fields
                            END,
                            updated_at = NOW()
                        WHERE symbol = 'V'
                          AND period = ANY(:periods)
                          AND ABS(report_date - CAST(:rdate AS DATE)) <= 10;
                        """
                    ),
                    {
                        "shares": shares,
                        "eps": eps,
                        "periods": target_periods,
                        "rdate": r_date,
                    },
                )
                updated_total += res.rowcount
        time.sleep(0.25)

    print(f"V: patched weighted_avg_shares on {updated_total} DB rows.")


def patch_gm_debt_from_fmp(engine, fmp_session: requests.Session, api_key: str, force: bool = False):
    print("\n--- 3. General Motors (GM) Total Debt Patch (FMP) ---")
    if not force:
        with engine.begin() as conn:
            unpatched_recent = conn.execute(
                text(
                    """
                    SELECT COUNT(*)
                    FROM fundamentals
                    WHERE symbol = 'GM'
                      AND NOT ('total_debt' = ANY(patched_fields))
                      AND report_date >= (
                          SELECT COALESCE(MAX(report_date), DATE '2019-01-01') - INTERVAL '365 days'
                          FROM fundamentals
                          WHERE symbol = 'GM'
                      );
                    """
                )
            ).scalar()
        if unpatched_recent == 0:
            print("GM: recent rows already have patched total_debt; skipping FMP call.")
            return

    updated_total = 0
    for period_arg in ("annual", "quarter"):
        bal = fetch_fmp(fmp_session, "balance-sheet-statement", "GM", period_arg, api_key, limit=5)
        with engine.begin() as conn:
            for rec in bal:
                r_date = parse_date(rec.get("date"))
                fmp_period = str(rec.get("period") or "FY").strip().upper()
                debt = to_float(rec.get("totalDebt"))
                if r_date is None or debt is None:
                    continue

                target_periods = ["FY", "Q4"] if period_arg == "annual" else [fmp_period]
                res = conn.execute(
                    text(
                        """
                        UPDATE fundamentals
                        SET
                            total_debt = :debt,
                            patched_fields = CASE
                                WHEN NOT ('total_debt' = ANY(patched_fields))
                                THEN array_append(patched_fields, 'total_debt')
                                ELSE patched_fields
                            END,
                            updated_at = NOW()
                        WHERE symbol = 'GM'
                          AND period = ANY(:periods)
                          AND ABS(report_date - CAST(:rdate AS DATE)) <= 10;
                        """
                    ),
                    {
                        "debt": debt,
                        "periods": target_periods,
                        "rdate": r_date,
                    },
                )
                updated_total += res.rowcount
                if period_arg == "quarter" and rec is bal[0]:
                    print(f"GM latest FMP totalDebt ({r_date}, {fmp_period}): ${debt / 1e9:,.2f}B")
        time.sleep(0.25)

    print(f"GM: patched total_debt on {updated_total} DB rows.")


class TableRowParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows: list[list[str]] = []
        self._in_tr = False
        self._in_cell = False
        self._cur_row: list[str] = []
        self._cur_cell: list[str] = []

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t == "tr":
            self._in_tr = True
            self._cur_row = []
        elif t in ("td", "th") and self._in_tr:
            self._in_cell = True
            self._cur_cell = []

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in ("td", "th") and self._in_cell:
            txt = " ".join("".join(self._cur_cell).split())
            self._cur_row.append(txt)
            self._in_cell = False
        elif t == "tr" and self._in_tr:
            if any(c for c in self._cur_row):
                self.rows.append(self._cur_row)
            self._in_tr = False

    def handle_data(self, data):
        if self._in_cell:
            self._cur_cell.append(data)


def extract_numbers(text_str: str) -> list[float]:
    return [
        float(tok.replace(",", ""))
        for tok in re.findall(r"\b\d{1,3}(?:,\d{3})+\b|\b\d{5,}\b", text_str)
    ]


def parse_brk_r1_shares(html_text: str) -> tuple[float | None, list[list[str]]]:
    parser = TableRowParser()
    parser.feed(html_text)

    class_a = None
    class_b = None
    matched_rows = []
    current_class = None

    for row in parser.rows:
        joined = " ".join(row).lower()
        if "class a" in joined and "shares outstanding" not in joined:
            current_class = "A"
        elif "class b" in joined and "shares outstanding" not in joined:
            current_class = "B"

        if "shares outstanding" in joined and ("entity common stock" in joined or "common stock" in joined):
            matched_rows.append(row)
            nums = []
            for cell in row:
                nums.extend(extract_numbers(cell))

            if "class a" in joined and "class b" not in joined and nums:
                if class_a is None:
                    class_a = nums[0]
            elif "class b" in joined and "class a" not in joined and nums:
                if class_b is None:
                    class_b = nums[0]
            elif current_class == "A" and nums and class_a is None:
                class_a = nums[0]
            elif current_class == "B" and nums and class_b is None:
                class_b = nums[0]

    if class_a is None or class_b is None:
        all_nums = []
        for row in matched_rows:
            for cell in row:
                all_nums.extend(extract_numbers(cell))
        if class_a is None:
            class_a = next((v for v in all_nums if 100_000 <= v <= 2_000_000), None)
        if class_b is None:
            class_b = next((v for v in all_nums if 500_000_000 <= v <= 5_000_000_000), None)

    if class_a is not None and class_b is not None and class_a < class_b:
        eq_class_b = class_a * 1500.0 + class_b
        if 1_000_000_000 <= eq_class_b <= 5_000_000_000:
            return eq_class_b, matched_rows
    return None, matched_rows


def patch_brk_shares_from_sec_cover(engine, sec_session: requests.Session, force: bool = False) -> list[str]:
    print("\n--- 4. Berkshire Hathaway (BRK-B) Class-B Shares (SEC R1.htm) ---")
    errors: list[str] = []

    with engine.begin() as conn:
        cik = conn.execute(text("SELECT cik FROM companies WHERE symbol = 'BRK-B';")).scalar()
        missing_rows = conn.execute(
            text(
                """
                SELECT DISTINCT report_date, period
                FROM fundamentals
                WHERE symbol = 'BRK-B'
                  AND (weighted_avg_shares IS NULL OR NOT ('weighted_avg_shares' = ANY(patched_fields)));
                """
            )
        ).fetchall()

    if not cik:
        msg = "BRK-B: CIK not found in companies table."
        print(msg)
        return [msg]

    if not force and not missing_rows:
        print("BRK-B: all rows already patched with Class-B equivalent shares; skipping R1.htm downloads.")
        return []

    needed_dates = {r.report_date for r in missing_rows}
    cik_int = int(cik)
    sub_resp = sec_session.get(SEC_SUBMISSIONS_URL.format(cik=str(cik).zfill(10)), timeout=20)
    sub_resp.raise_for_status()
    recent = sub_resp.json().get("filings", {}).get("recent", {})

    filings = []
    seen = set()
    for fm, acc, rd in zip(
        recent.get("form", []),
        recent.get("accessionNumber", []),
        recent.get("reportDate", []),
    ):
        if fm not in ("10-K", "10-Q"):
            continue
        r_dt = parse_date(rd)
        if r_dt is None or r_dt < MIN_REPORT_DATE:
            continue
        if not force and not any(abs((r_dt - nd).days) <= 10 for nd in needed_dates):
            continue
        key = (r_dt, fm)
        if key in seen:
            continue
        seen.add(key)
        filings.append((r_dt, fm, acc))

    filings.sort(key=lambda x: x[0])
    if not filings:
        print("BRK-B: no matching SEC filings to download.")
        return []

    updates_to_apply: list[tuple[float, list[str], date]] = []
    latest_parsed = None

    for r_dt, fm, acc in filings:
        acc_nodash = acc.replace("-", "")
        url = SEC_ARCHIVE_R1_URL.format(cik_int=cik_int, acc_nodash=acc_nodash)
        try:
            resp = sec_session.get(url, timeout=20)
            if resp.status_code != 200:
                msg = f"BRK-B ({fm} {r_dt}): HTTP {resp.status_code} fetching R1.htm"
                print(f"  WARN {msg}")
                errors.append(msg)
                continue
            eq_b, dbg_rows = parse_brk_r1_shares(resp.text)
            if eq_b is None:
                msg = f"BRK-B ({fm} {r_dt}): parse miss (matched rows={dbg_rows})"
                print(f"  WARN {msg}")
                errors.append(msg)
                continue

            latest_parsed = (r_dt, fm, eq_b)
            target_periods = ["FY", "Q4"] if fm == "10-K" else ["Q1", "Q2", "Q3"]
            updates_to_apply.append((eq_b, target_periods, r_dt))
        except Exception as exc:
            msg = f"BRK-B ({fm} {r_dt}) error: {exc}"
            print(f"  ERROR {msg}")
            errors.append(msg)

        time.sleep(0.16)

    updated_total = 0
    if updates_to_apply:
        with engine.begin() as conn:
            for eq_b, target_periods, r_dt in updates_to_apply:
                res = conn.execute(
                    text(
                        """
                        UPDATE fundamentals
                        SET
                            weighted_avg_shares = :shares,
                            patched_fields = CASE
                                WHEN NOT ('weighted_avg_shares' = ANY(patched_fields))
                                THEN array_append(patched_fields, 'weighted_avg_shares')
                                ELSE patched_fields
                            END,
                            updated_at = NOW()
                        WHERE symbol = 'BRK-B'
                          AND period = ANY(:periods)
                          AND ABS(report_date - CAST(:rdate AS DATE)) <= 10;
                        """
                    ),
                    {
                        "shares": eq_b,
                        "periods": target_periods,
                        "rdate": r_dt,
                    },
                )
                updated_total += res.rowcount

    if latest_parsed:
        print(
            f"BRK-B: parsed {len(updates_to_apply)}/{len(filings)} SEC cover page(s) | "
            f"latest ({latest_parsed[1]} {latest_parsed[0]}): {latest_parsed[2] / 1e9:.3f}B Class-B eq. shares | "
            f"updated {updated_total} DB rows."
        )
    else:
        errors.append(f"BRK-B: failed to parse any of {len(filings)} SEC R1.htm cover pages.")
    return errors


def run(force: bool = False, force_xom: bool = False):
    engine = get_engine()
    errors: list[str] = []

    api_key = os.getenv("FMP_API_KEY", "").strip()
    if api_key:
        fmp_session = requests.Session()
        fmp_session.headers.update({"User-Agent": "stock-fundamentals-pipeline/1.0"})
        for step_name, fn in [
            ("XOM", lambda: sync_xom_from_fmp_if_needed(engine, fmp_session, api_key, force=force_xom)),
            ("V", lambda: patch_visa_shares_from_fmp(engine, fmp_session, api_key, force=force)),
            ("GM", lambda: patch_gm_debt_from_fmp(engine, fmp_session, api_key, force=force)),
        ]:
            try:
                fn()
            except Exception as exc:
                safe_msg = redact_secret(f"{step_name}: {exc}", api_key)
                print(f"ERROR {safe_msg}")
                errors.append(safe_msg)
    else:
        msg = "FMP_API_KEY not set in .env; skipped FMP fallback steps (XOM, V, GM)."
        print(f"WARN {msg}")
        errors.append(msg)

    sec_session = requests.Session()
    sec_session.headers.update(get_sec_headers())
    errors.extend(patch_brk_shares_from_sec_cover(engine, sec_session, force=force))

    if errors:
        print(f"\nFallback completed with {len(errors)} error(s):")
        for e in errors:
            print("  -", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Apply targeted fallback patches (XOM if needed, V, GM, BRK-B).")
    parser.add_argument("--force", action="store_true", help="Force re-patching V, GM, and BRK-B even if already patched.")
    parser.add_argument("--force-xom", action="store_true", help="Force FMP fallback for XOM even if SEC rows exist.")
    args = parser.parse_args()
    run(force=args.force, force_xom=args.force_xom)


if __name__ == "__main__":
    main()