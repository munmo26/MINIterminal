import argparse
import os
import re
import sys
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta

import requests
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text
from sqlalchemy.exc import InterfaceError, OperationalError

from src.config import LEGACY_CIKS
from src.db import get_engine

load_dotenv()

# SEC mandated structured XML for Schedule 13D / 13G starting 2024-12-18
DEFAULT_START = "2024-12-18"
LOOKBACK_DAYS = 14
SYNC_OVERLAP_DAYS = 3
TARGET_FORMS = {
    "SCHEDULE 13D",
    "SCHEDULE 13D/A",
    "SCHEDULE 13G",
    "SCHEDULE 13G/A",
}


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


def get_sec_headers(accept: str = "application/json") -> dict[str, str]:
    ua = (
        os.getenv("SEC_USER_AGENT")
        or os.getenv("EDGAR_USER_AGENT")
        or "StockFundamentalsTerminal research@localhost"
    ).strip()
    return {
        "User-Agent": ua,
        "Accept": accept,
        "Accept-Encoding": "gzip, deflate",
    }


def fetch_with_retry(
    session: requests.Session,
    url: str,
    headers: dict[str, str],
    limiter: RateLimiter,
    expect_json: bool = True,
):
    last_exc: Exception | None = None
    for attempt in range(1, 5):
        try:
            limiter.acquire()
            resp = session.get(url, headers=headers, timeout=30)
            if resp.status_code in (429, 500, 502, 503, 504):
                retry_after = resp.headers.get("Retry-After")
                wait_s = float(retry_after) if (retry_after and retry_after.isdigit()) else 1.5 * attempt
                time.sleep(min(wait_s, 10.0))
                continue
            resp.raise_for_status()
            return resp.json() if expect_json else resp.content
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * attempt)
    raise RuntimeError(f"SEC request failed for {url}: {last_exc}") from last_exc


def parse_sec_date(val: str | None) -> date | None:
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    if len(s) >= 10 and s[4] == "-" and s[7] == "-":
        try:
            return date.fromisoformat(s[:10])
        except ValueError:
            pass
    m = re.match(r"^(\d{1,2})[/-](\d{1,2})[/-](\d{4})", s)
    if m:
        try:
            return date(int(m.group(3)), int(m.group(1)), int(m.group(2)))
        except ValueError:
            return None
    return None


def parse_float(val: str | None) -> float | None:
    if not val:
        return None
    s = str(val).strip().replace(",", "").replace("%", "").replace("$", "")
    if not s:
        return None
    try:
        num = float(s)
        if num != num or num in (float("inf"), float("-inf")):
            return None
        return num
    except ValueError:
        return None


def clean_ws(val: str | None, max_len: int | None = None) -> str | None:
    if not val:
        return None
    s = re.sub(r"\s+", " ", str(val)).strip()
    if not s:
        return None
    if max_len is not None and len(s) > max_len:
        return s[: max_len - 3].rstrip() + "..."
    return s


def norm_cik10(val: str | None) -> str | None:
    if not val:
        return None
    digits = "".join(ch for ch in str(val) if ch.isdigit())
    if not digits:
        return None
    return digits.zfill(10)


def _local(tag: str) -> str:
    return tag.split("}", 1)[-1] if "}" in tag else tag


def _find_child_ci(parent: ET.Element | None, name: str) -> ET.Element | None:
    if parent is None:
        return None
    target = name.lower()
    for ch in parent:
        if _local(ch.tag).lower() == target:
            return ch
    return None


def _find_children_ci(parent: ET.Element | None, name: str) -> list[ET.Element]:
    if parent is None:
        return []
    target = name.lower()
    return [ch for ch in parent if _local(ch.tag).lower() == target]


def _find_path_text(root: ET.Element | None, path: str) -> str | None:
    cur = root
    for part in path.split("/"):
        cur = _find_child_ci(cur, part)
        if cur is None:
            return None
    return (cur.text or "").strip() or None


def _find_path_all_texts(root: ET.Element | None, path: str) -> list[str]:
    parts = path.split("/")
    nodes: list[ET.Element] = [root] if root is not None else []
    for part in parts:
        nxt: list[ET.Element] = []
        for nd in nodes:
            nxt.extend(_find_children_ci(nd, part))
        nodes = nxt
    out: list[str] = []
    for nd in nodes:
        t = clean_ws(nd.text)
        if t:
            out.append(t)
    return out


def extract_stubs_from_block(
    cik10: str,
    block: dict,
    cutoff_date: date,
) -> tuple[list[dict], date | None]:
    forms = block.get("form") or []
    fdates = block.get("filingDate") or []
    accs = block.get("accessionNumber") or []
    pdocs = block.get("primaryDocument") or []
    fnums = block.get("fileNumber") or []

    n = min(len(forms), len(fdates), len(accs))
    stubs: list[dict] = []
    min_dt: date | None = None

    for i in range(n):
        fd = parse_sec_date(fdates[i])
        if fd is None:
            continue
        if min_dt is None or fd < min_dt:
            min_dt = fd
        if fd < cutoff_date:
            continue

        form = str(forms[i] or "").strip().upper()
        if form not in TARGET_FORMS:
            continue

        fnum = str(fnums[i] if i < len(fnums) else "").strip()
        # Critical SEC EDGAR invariant: issuer-subject filings carry a '005-' fileNumber,
        # whereas outbound investor filings by financial firms (BLK, JPM, etc.) have empty fileNumber.
        if not fnum.startswith("005-"):
            continue

        pdoc = str(pdocs[i] if i < len(pdocs) else "").strip()
        raw_xml_name = pdoc.split("/")[-1] if pdoc else ""
        if not raw_xml_name.lower().endswith(".xml"):
            continue

        acc = str(accs[i] or "").strip()
        if not acc:
            continue

        stubs.append(
            {
                "accession_number": acc,
                "cik": cik10,
                "form": form,
                "filing_date": fd,
                "file_number": fnum,
                "primary_document": pdoc,
                "raw_xml_name": raw_xml_name,
            }
        )

    return stubs, min_dt


def list_symbol_ownership_stubs(
    session: requests.Session,
    headers: dict[str, str],
    limiter: RateLimiter,
    symbol: str,
    cik_raw: str,
    cutoff_date: date,
    max_archives: int,
) -> tuple[list[dict], set[str], int]:
    primary_cik10 = norm_cik10(cik_raw)
    if not primary_cik10:
        return [], set(), 0

    ciks_to_fetch = [primary_cik10]
    for leg in LEGACY_CIKS.get(symbol, []):
        leg10 = norm_cik10(leg)
        if leg10 and leg10 not in ciks_to_fetch:
            ciks_to_fetch.append(leg10)
    allowed_ciks = set(ciks_to_fetch)

    by_acc: dict[str, dict] = {}
    total_archives = 0

    for cik10 in ciks_to_fetch:
        url = f"https://data.sec.gov/submissions/CIK{cik10}.json"
        data = fetch_with_retry(session, url, headers, limiter, expect_json=True)
        filings_node = data.get("filings") or {}
        recent = filings_node.get("recent") or {}
        stubs, min_recent_dt = extract_stubs_from_block(cik10, recent, cutoff_date)
        for st in stubs:
            by_acc.setdefault(st["accession_number"], st)

        if min_recent_dt is None or min_recent_dt > cutoff_date:
            arch_files = filings_node.get("files") or []
            arch_count = 0
            for fmeta in arch_files:
                if arch_count >= max_archives:
                    break
                fname = str(fmeta.get("name") or "").strip()
                if not fname:
                    continue
                f_to = parse_sec_date(fmeta.get("filingTo"))
                f_from = parse_sec_date(fmeta.get("filingFrom"))
                if f_to is not None and f_to < cutoff_date:
                    break

                arch_url = f"https://data.sec.gov/submissions/{fname}"
                arch_data = fetch_with_retry(session, arch_url, headers, limiter, expect_json=True)
                arch_count += 1
                total_archives += 1

                arch_stubs, _ = extract_stubs_from_block(cik10, arch_data, cutoff_date)
                for st in arch_stubs:
                    by_acc.setdefault(st["accession_number"], st)

                if f_from is not None and f_from <= cutoff_date:
                    break

    return list(by_acc.values()), allowed_ciks, total_archives


def parse_ownership_xml(
    symbol: str,
    stub: dict,
    allowed_ciks: set[str],
    xml_bytes: bytes,
) -> list[dict]:
    root = ET.fromstring(xml_bytes)
    form = stub["form"]
    is_13d = "13D" in form
    schedule_type = "13D" if is_13d else "13G"
    is_amendment = form.endswith("/A")

    form_data = _find_child_ci(root, "formData")
    if form_data is None:
        return []

    cover = _find_child_ci(form_data, "coverPageHeader")
    issuer_info = _find_child_ci(cover, "issuerInfo")
    issuer_cik = norm_cik10(_find_path_text(issuer_info, "issuerCik"))
    # Strict issuer CIK guard: reject any third-party issuer filing
    if issuer_cik is not None and issuer_cik not in allowed_ciks:
        return []

    filer_cik = norm_cik10(
        _find_path_text(root, "headerData/filerInfo/filer/filerCredentials/cik")
    )
    securities_class = clean_ws(_find_path_text(cover, "securitiesClassTitle"), max_len=140)

    if is_13d:
        event_date = parse_sec_date(_find_path_text(cover, "dateOfEvent"))
        rule_designation = None
        purpose_summary = clean_ws(
            _find_path_text(form_data, "items1To7/item4/transactionPurpose"),
            max_len=600,
        )
        rp_container = _find_child_ci(form_data, "reportingPersons")
        rp_nodes = _find_children_ci(rp_container, "reportingPersonInfo")
    else:
        event_date = parse_sec_date(
            _find_path_text(cover, "eventDateRequiresFilingThisStatement")
        )
        rules = _find_path_all_texts(
            cover,
            "designateRulesPursuantThisScheduleFiled/designateRulePursuantThisScheduleFiled",
        )
        rule_designation = ", ".join(dict.fromkeys(rules))[:120] if rules else None
        purpose_summary = None
        rp_nodes = _find_children_ci(form_data, "coverPageHeaderReportingPersonDetails")

    rows: list[dict] = []
    for idx, rp in enumerate(rp_nodes):
        name = clean_ws(_find_path_text(rp, "reportingPersonName"), max_len=200)
        if not name:
            continue

        rp_cik = norm_cik10(_find_path_text(rp, "reportingPersonCIK"))
        if rp_cik is None and len(rp_nodes) == 1:
            rp_cik = filer_cik

        types_list = _find_path_all_texts(rp, "typeOfReportingPerson")
        rp_types = ", ".join(dict.fromkeys(types_list))[:80] if types_list else None
        citizenship = clean_ws(_find_path_text(rp, "citizenshipOrOrganization"), max_len=80)

        if is_13d:
            shares_owned = parse_float(_find_path_text(rp, "aggregateAmountOwned"))
            pct_class = parse_float(_find_path_text(rp, "percentOfClass"))
            sole_vote = parse_float(_find_path_text(rp, "soleVotingPower"))
            shared_vote = parse_float(_find_path_text(rp, "sharedVotingPower"))
            sole_disp = parse_float(_find_path_text(rp, "soleDispositivePower"))
            shared_disp = parse_float(_find_path_text(rp, "sharedDispositivePower"))
        else:
            shares_owned = parse_float(
                _find_path_text(rp, "reportingPersonBeneficiallyOwnedAggregateNumberOfShares")
            )
            pct_class = parse_float(_find_path_text(rp, "classPercent"))
            sh_node = _find_child_ci(rp, "reportingPersonBeneficiallyOwnedNumberOfShares")
            sole_vote = parse_float(_find_path_text(sh_node, "soleVotingPower"))
            shared_vote = parse_float(_find_path_text(sh_node, "sharedVotingPower"))
            sole_disp = parse_float(_find_path_text(sh_node, "soleDispositivePower"))
            shared_disp = parse_float(_find_path_text(sh_node, "sharedDispositivePower"))

        if pct_class is not None and (pct_class < 0 or pct_class > 100.5):
            pct_class = None

        rows.append(
            {
                "symbol": symbol,
                "accession_number": stub["accession_number"],
                "reporting_person_index": idx,
                "cik": issuer_cik or stub["cik"],
                "form": form,
                "schedule_type": schedule_type,
                "is_amendment": is_amendment,
                "filing_date": stub["filing_date"],
                "event_date": event_date,
                "file_number": stub["file_number"],
                "securities_class": securities_class,
                "rule_designation": rule_designation,
                "reporting_person_name": name,
                "reporting_person_cik": rp_cik,
                "reporting_person_types": rp_types,
                "citizenship": citizenship,
                "shares_owned": shares_owned,
                "percent_of_class": pct_class,
                "sole_voting_power": sole_vote,
                "shared_voting_power": shared_vote,
                "sole_dispositive_power": sole_disp,
                "shared_dispositive_power": shared_disp,
                "purpose_summary": purpose_summary,
                "primary_document": stub["primary_document"],
            }
        )

    return rows


def fetch_and_parse_one(
    symbol: str,
    stub: dict,
    allowed_ciks: set[str],
    xml_headers: dict[str, str],
    limiter: RateLimiter,
    local_sessions: threading.local,
) -> list[dict]:
    sess = _get_thread_session(local_sessions)
    cik_num = str(int(stub["cik"]))
    acc_nodash = stub["accession_number"].replace("-", "")
    xml_url = f"https://www.sec.gov/Archives/edgar/data/{cik_num}/{acc_nodash}/{stub['raw_xml_name']}"
    xml_bytes = fetch_with_retry(sess, xml_url, xml_headers, limiter, expect_json=False)
    return parse_ownership_xml(symbol, stub, allowed_ciks, xml_bytes)


def upsert_ownership_with_retry(engine, rows: list[dict]) -> int:
    if not rows:
        return 0

    sql = """
        INSERT INTO beneficial_ownership (
            symbol, accession_number, reporting_person_index, cik, form,
            schedule_type, is_amendment, filing_date, event_date, file_number,
            securities_class, rule_designation, reporting_person_name,
            reporting_person_cik, reporting_person_types, citizenship,
            shares_owned, percent_of_class, sole_voting_power, shared_voting_power,
            sole_dispositive_power, shared_dispositive_power, purpose_summary,
            primary_document, updated_at
        )
        VALUES %s
        ON CONFLICT (symbol, accession_number, reporting_person_index) DO UPDATE SET
            cik = EXCLUDED.cik,
            form = EXCLUDED.form,
            schedule_type = EXCLUDED.schedule_type,
            is_amendment = EXCLUDED.is_amendment,
            filing_date = EXCLUDED.filing_date,
            event_date = EXCLUDED.event_date,
            file_number = EXCLUDED.file_number,
            securities_class = EXCLUDED.securities_class,
            rule_designation = EXCLUDED.rule_designation,
            reporting_person_name = EXCLUDED.reporting_person_name,
            reporting_person_cik = EXCLUDED.reporting_person_cik,
            reporting_person_types = EXCLUDED.reporting_person_types,
            citizenship = EXCLUDED.citizenship,
            shares_owned = EXCLUDED.shares_owned,
            percent_of_class = EXCLUDED.percent_of_class,
            sole_voting_power = EXCLUDED.sole_voting_power,
            shared_voting_power = EXCLUDED.shared_voting_power,
            sole_dispositive_power = EXCLUDED.sole_dispositive_power,
            shared_dispositive_power = EXCLUDED.shared_dispositive_power,
            purpose_summary = EXCLUDED.purpose_summary,
            primary_document = EXCLUDED.primary_document,
            updated_at = NOW()
        WHERE (
            beneficial_ownership.form,
            beneficial_ownership.filing_date,
            beneficial_ownership.event_date,
            beneficial_ownership.reporting_person_name,
            beneficial_ownership.shares_owned,
            beneficial_ownership.percent_of_class,
            beneficial_ownership.purpose_summary,
            beneficial_ownership.primary_document
        ) IS DISTINCT FROM (
            EXCLUDED.form,
            EXCLUDED.filing_date,
            EXCLUDED.event_date,
            EXCLUDED.reporting_person_name,
            EXCLUDED.shares_owned,
            EXCLUDED.percent_of_class,
            EXCLUDED.purpose_summary,
            EXCLUDED.primary_document
        )
        RETURNING 1;
    """

    values = [
        (
            r["symbol"],
            r["accession_number"],
            r["reporting_person_index"],
            r["cik"],
            r["form"],
            r["schedule_type"],
            r["is_amendment"],
            r["filing_date"],
            r["event_date"],
            r["file_number"],
            r["securities_class"],
            r["rule_designation"],
            r["reporting_person_name"],
            r["reporting_person_cik"],
            r["reporting_person_types"],
            r["citizenship"],
            r["shares_owned"],
            r["percent_of_class"],
            r["sole_voting_power"],
            r["shared_voting_power"],
            r["sole_dispositive_power"],
            r["shared_dispositive_power"],
            r["purpose_summary"],
            r["primary_document"],
        )
        for r in rows
    ]
    template = (
        "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
        "%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())"
    )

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
    start_date: date,
    save: bool,
    force: bool,
    quiet: bool,
    max_archives: int,
    workers: int,
    rate_limit: float,
):
    engine = get_engine()
    json_headers = get_sec_headers("application/json")
    xml_headers = get_sec_headers("application/xml, text/xml, */*")
    limiter = RateLimiter(max_per_sec=rate_limit)

    with engine.connect() as conn:
        if symbols:
            comp_rows = conn.execute(
                text(
                    "SELECT symbol, cik, ownership_synced_date FROM companies "
                    "WHERE symbol = ANY(:s) AND cik IS NOT NULL ORDER BY symbol;"
                ),
                {"s": symbols},
            ).fetchall()
        else:
            comp_rows = conn.execute(
                text(
                    "SELECT symbol, cik, ownership_synced_date FROM companies "
                    "WHERE cik IS NOT NULL ORDER BY symbol;"
                )
            ).fetchall()

        existing_max_rows = conn.execute(
            text("SELECT symbol, MAX(filing_date) FROM beneficial_ownership GROUP BY symbol;")
        ).fetchall()
        existing_max: dict[str, date] = {r[0]: r[1] for r in existing_max_rows if r[1] is not None}

        existing_acc_rows = conn.execute(
            text(
                "SELECT DISTINCT symbol, accession_number FROM beneficial_ownership "
                "WHERE filing_date >= :dt;"
            ),
            {"dt": start_date},
        ).fetchall()
        existing_acc: dict[str, set[str]] = {}
        for s_val, a_val in existing_acc_rows:
            existing_acc.setdefault(s_val, set()).add(a_val)

    if not quiet:
        print(
            f"Syncing SEC Schedule 13D/13G XML filings for {len(comp_rows)} symbol(s) "
            f"(start={start_date}, force={force}, workers={workers}, rate={rate_limit}/s)...",
            flush=True,
        )

    local_sessions = threading.local()
    errors: list[str] = []
    stub_results: dict[str, tuple[date, list[dict], set[str], int]] = {}
    failed_stub_syms: set[str] = set()

    def _list_one(sym: str, cik: str, synced_dt: date | None):
        eff_cutoff = start_date
        if not force:
            if synced_dt is not None:
                eff_cutoff = max(start_date, synced_dt - timedelta(days=SYNC_OVERLAP_DAYS))
            elif sym in existing_max:
                eff_cutoff = max(start_date, existing_max[sym] - timedelta(days=LOOKBACK_DAYS))

        sess = _get_thread_session(local_sessions)
        stubs, allowed_ciks, n_arch = list_symbol_ownership_stubs(
            session=sess,
            headers=json_headers,
            limiter=limiter,
            symbol=sym,
            cik_raw=cik,
            cutoff_date=eff_cutoff,
            max_archives=max_archives,
        )
        return sym, eff_cutoff, stubs, allowed_ciks, n_arch

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        stub_futs = {
            pool.submit(_list_one, sym, cik, synced_dt): sym
            for sym, cik, synced_dt in comp_rows
        }
        for fut in as_completed(stub_futs):
            sym = stub_futs[fut]
            try:
                _, eff_cutoff, stubs, allowed_ciks, n_arch = fut.result()
                stub_results[sym] = (eff_cutoff, stubs, allowed_ciks, n_arch)
            except Exception as exc:
                failed_stub_syms.add(sym)
                msg = f"{sym}: {exc}"
                errors.append(msg)
                print(f"  ERROR {msg}", flush=True)

        pending_tasks: list[tuple[str, dict, set[str]]] = []
        pending_cnt_by_sym: dict[str, int] = {}
        total_archives = 0

        for sym, _, _ in comp_rows:
            if sym not in stub_results:
                continue
            _, stubs, allowed_ciks, n_arch = stub_results[sym]
            total_archives += n_arch
            seen_set = existing_acc.get(sym, set())
            pending = stubs if force else [st for st in stubs if st["accession_number"] not in seen_set]
            pending_cnt_by_sym[sym] = len(pending)
            for st in pending:
                pending_tasks.append((sym, st, allowed_ciks))

        all_rows: list[dict] = []
        rows_by_sym: dict[str, list[dict]] = {}
        xml_errs_by_sym: dict[str, int] = {}
        xml_error_samples: list[str] = []

        if pending_tasks:
            xml_futs = {
                pool.submit(
                    fetch_and_parse_one,
                    sym,
                    st,
                    allowed_ciks,
                    xml_headers,
                    limiter,
                    local_sessions,
                ): (sym, st)
                for sym, st, allowed_ciks in pending_tasks
            }
            for fut in as_completed(xml_futs):
                sym, st = xml_futs[fut]
                try:
                    parsed = fut.result()
                    if parsed:
                        all_rows.extend(parsed)
                        rows_by_sym.setdefault(sym, []).extend(parsed)
                except Exception as exc:
                    xml_errs_by_sym[sym] = xml_errs_by_sym.get(sym, 0) + 1
                    if len(xml_error_samples) < 5:
                        xml_error_samples.append(f"{sym} {st.get('accession_number')}: {exc}")

    total_xml_fetched = len(pending_tasks)
    total_rows_parsed = len(all_rows)
    total_changed = 0

    if save and all_rows:
        chunk_size = 4000
        for i in range(0, len(all_rows), chunk_size):
            total_changed += upsert_ownership_with_retry(engine, all_rows[i : i + chunk_size])

    if save:
        synced_ok_syms = [
            sym
            for sym, _, _ in comp_rows
            if sym not in failed_stub_syms and xml_errs_by_sym.get(sym, 0) == 0
        ]
        if synced_ok_syms:
            sync_dt = date.today()
            with engine.begin() as conn:
                conn.execute(
                    text(
                        "UPDATE companies SET ownership_synced_date = :dt "
                        "WHERE symbol = ANY(:syms) "
                        "AND (ownership_synced_date IS NULL OR ownership_synced_date < :dt);"
                    ),
                    {"dt": sync_dt, "syms": synced_ok_syms},
                )

    total_xml_errs = sum(xml_errs_by_sym.values())
    if xml_error_samples:
        print(f"  WARN: {total_xml_errs} 13D/13G XML error(s); samples:", flush=True)
        for sample in xml_error_samples:
            print(f"    {sample}", flush=True)

    if not quiet:
        for idx, (sym, _, _) in enumerate(comp_rows, start=1):
            if sym not in stub_results:
                continue
            eff_cutoff, stubs, _, n_arch = stub_results[sym]
            sym_rows = rows_by_sym.get(sym, [])
            d_cnt = sum(1 for r in sym_rows if r["schedule_type"] == "13D")
            g_cnt = sum(1 for r in sym_rows if r["schedule_type"] == "13G")
            arch_note = f" | arch={n_arch}" if n_arch > 0 else ""
            err_cnt = xml_errs_by_sym.get(sym, 0)
            err_note = f" | xml_err={err_cnt}" if err_cnt > 0 else ""
            print(
                f"  [{idx:>3}/{len(comp_rows)}] {sym:<6} from {eff_cutoff}: "
                f"filings={len(stubs):>3} (new={pending_cnt_by_sym.get(sym, 0):>3}) -> rows={len(sym_rows):>3} "
                f"(13D={d_cnt}, 13G={g_cnt}){arch_note}{err_note}",
                flush=True,
            )

    with engine.connect() as conn:
        summary = conn.execute(
            text(
                """
                SELECT
                    COUNT(DISTINCT symbol) AS sym_cnt,
                    COUNT(*) AS row_cnt,
                    COUNT(DISTINCT accession_number) AS filing_cnt,
                    COUNT(*) FILTER (WHERE schedule_type = '13D') AS cnt_13d,
                    COUNT(*) FILTER (WHERE schedule_type = '13G') AS cnt_13g,
                    COUNT(DISTINCT symbol) FILTER (WHERE schedule_type = '13D') AS syms_13d
                FROM beneficial_ownership;
                """
            )
        ).mappings().one()
        db_size = conn.execute(
            text("SELECT pg_size_pretty(pg_database_size(current_database()));")
        ).scalar()

    print(
        f"\nSEC Schedule 13D/13G sync complete -> symbols_in_db={summary['sym_cnt']} | "
        f"xml_fetched={total_xml_fetched} | parsed_rows={total_rows_parsed} | changed={total_changed} | "
        f"archives={total_archives} | xml_err={total_xml_errs} | "
        f"table_rows={summary['row_cnt']} (filings={summary['filing_cnt']}, "
        f"13D={summary['cnt_13d']} across {summary['syms_13d']} syms, 13G={summary['cnt_13g']}) | "
        f"Neon DB={db_size}",
        flush=True,
    )

    if errors:
        print("\nErrors:")
        for e in errors:
            print(" ", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(
        description="Fetch & parse SEC Schedule 13D/13G XML beneficial ownership filings into Neon."
    )
    parser.add_argument("--sp100", action="store_true", help="Sync all S&P 100 symbols in companies table.")
    parser.add_argument("--symbols", nargs="+", help="Specific ticker symbols to sync.")
    parser.add_argument(
        "--start",
        default=DEFAULT_START,
        help=f"Start filing_date YYYY-MM-DD (default: {DEFAULT_START}, SEC XML mandate).",
    )
    parser.add_argument("--save", action="store_true", help="Persist rows to Neon beneficial_ownership.")
    parser.add_argument("--force", action="store_true", help="Re-fetch and re-parse XMLs already stored in DB.")
    parser.add_argument("--quiet", action="store_true", help="Minimal output for scheduled pipeline runs.")
    parser.add_argument("--max-archives", type=int, default=30, help="Max SEC submission overflow archives per CIK.")
    parser.add_argument("--workers", type=int, default=5, help="Concurrent fetch workers (default: 5).")
    parser.add_argument("--rate", type=float, default=6.5, help="Global SEC requests/sec cap (default: 6.5).")
    args = parser.parse_args()

    if not args.sp100 and not args.symbols:
        parser.error("Specify --sp100 or --symbols SYMBOL ...")

    syms = [s.strip().upper() for s in args.symbols] if args.symbols else None
    run(
        symbols=syms,
        start_date=date.fromisoformat(args.start),
        save=args.save,
        force=args.force,
        quiet=args.quiet,
        max_archives=args.max_archives,
        workers=args.workers,
        rate_limit=args.rate,
    )


if __name__ == "__main__":
    main()
