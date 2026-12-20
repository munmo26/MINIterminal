import argparse
import math
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, timedelta

import requests
from dotenv import load_dotenv
from lxml import etree
from psycopg2.extras import execute_values
from sqlalchemy import text
from sqlalchemy.exc import InterfaceError, OperationalError

from src.config import LEGACY_CIKS
from src.db import get_engine

load_dotenv()

DEFAULT_DAYS = 365
LOOKBACK_DAYS = 14
TARGET_FORMS = {"4", "4/A"}
XSL_PREFIX_RE = re.compile(r"^xsl[^/]+/", re.IGNORECASE)
RULE_10B5_RE = re.compile(r"10b5[\s-]*1", re.IGNORECASE)
NEGATION_RE = re.compile(r"\b(not|no|never|neither|without)\b", re.IGNORECASE)


class RateLimiter:
    def __init__(self, max_per_sec: float = 6.5):
        self.min_interval = 1.0 / max(0.5, max_per_sec)
        self._lock = threading.Lock()
        self._next_time = 0.0

    def wait(self):
        with self._lock:
            now = time.monotonic()
            if now < self._next_time:
                sleep_s = self._next_time - now
                self._next_time += self.min_interval
            else:
                sleep_s = 0.0
                self._next_time = now + self.min_interval
        if sleep_s > 0:
            time.sleep(sleep_s)


def get_sec_headers() -> dict[str, str]:
    ua = (
        os.getenv("SEC_USER_AGENT")
        or os.getenv("EDGAR_USER_AGENT")
        or "StockFundamentalsTerminal research@localhost"
    ).strip()
    return {
        "User-Agent": ua,
        "Accept": "application/json, application/xml, text/xml, */*",
        "Accept-Encoding": "gzip, deflate",
    }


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


def parse_float(raw: str | None) -> float | None:
    if not raw:
        return None
    s = raw.replace("$", "").replace(",", "").strip()
    if not s:
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return v if math.isfinite(v) else None


def parse_xml_bool(raw: str | None) -> bool:
    if not raw:
        return False
    return raw.strip().lower() in ("1", "true", "yes")


def elem_text(parent, path: str) -> str | None:
    if parent is None:
        return None
    node = parent.find(path)
    if node is None or node.text is None:
        return None
    s = " ".join(node.text.split()).strip()
    return s or None


def has_positive_10b5_1(note_text: str) -> bool:
    if not note_text:
        return False
    for m in RULE_10B5_RE.finditer(note_text):
        prefix = note_text[max(0, m.start() - 40) : m.start()]
        if not NEGATION_RE.search(prefix):
            return True
    return False


def fetch_sec_bytes(
    session: requests.Session,
    url: str,
    headers: dict[str, str],
    limiter: RateLimiter,
) -> bytes:
    last_exc: Exception | None = None
    for attempt in range(1, 5):
        limiter.wait()
        try:
            resp = session.get(url, headers=headers, timeout=30)
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(1.5 * attempt)
                continue
            resp.raise_for_status()
            return resp.content
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * attempt)
    raise RuntimeError(f"SEC request failed for {url}: {last_exc}") from last_exc


def fetch_sec_json(
    session: requests.Session,
    url: str,
    headers: dict[str, str],
    limiter: RateLimiter,
) -> dict:
    last_exc: Exception | None = None
    for attempt in range(1, 5):
        limiter.wait()
        try:
            resp = session.get(url, headers=headers, timeout=30)
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(1.5 * attempt)
                continue
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            last_exc = exc
            time.sleep(1.5 * attempt)
    raise RuntimeError(f"SEC JSON request failed for {url}: {last_exc}") from last_exc


def extract_form4_stubs(
    cik10: str,
    block: dict,
    cutoff_date: date,
) -> tuple[list[dict], date | None]:
    forms = block.get("form") or []
    accessions = block.get("accessionNumber") or []
    filing_dates = block.get("filingDate") or []
    prim_docs = block.get("primaryDocument") or []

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
        p_doc = str(prim_docs[i] or "").strip() if i < len(prim_docs) else ""
        if not acc or not p_doc:
            continue

        raw_xml_doc = XSL_PREFIX_RE.sub("", p_doc.lstrip("/"))
        if not raw_xml_doc.lower().endswith(".xml"):
            continue

        out.append(
            {
                "accession_number": acc,
                "cik": cik10,
                "form": form_str,
                "filing_date": f_dt,
                "primary_document": p_doc,
                "raw_xml_doc": raw_xml_doc,
            }
        )

    return out, min_dt


def list_symbol_form4_stubs(
    session: requests.Session,
    headers: dict[str, str],
    limiter: RateLimiter,
    symbol: str,
    cik_raw: str,
    cutoff_date: date,
    max_archives: int,
) -> tuple[list[dict], int]:
    cik_digits = "".join(ch for ch in str(cik_raw) if ch.isdigit())
    if not cik_digits:
        return [], 0
    primary_cik10 = cik_digits.zfill(10)

    ciks_to_fetch = [primary_cik10]
    for leg in LEGACY_CIKS.get(symbol, []):
        leg_d = "".join(ch for ch in str(leg) if ch.isdigit())
        if leg_d:
            leg10 = leg_d.zfill(10)
            if leg10 not in ciks_to_fetch:
                ciks_to_fetch.append(leg10)

    by_acc: dict[str, dict] = {}
    total_archives = 0

    for cik10 in ciks_to_fetch:
        url = f"https://data.sec.gov/submissions/CIK{cik10}.json"
        data = fetch_sec_json(session, url, headers, limiter)

        filings_node = data.get("filings") or {}
        recent = filings_node.get("recent") or {}
        stubs, min_recent_dt = extract_form4_stubs(cik10, recent, cutoff_date)
        for st in stubs:
            by_acc.setdefault(st["accession_number"], st)

        if min_recent_dt is None or min_recent_dt > cutoff_date:
            arch_used = 0
            for fmeta in filings_node.get("files") or []:
                if arch_used >= max_archives:
                    break
                fname = str(fmeta.get("name") or "").strip()
                if not fname:
                    continue
                f_to = parse_iso_date(fmeta.get("filingTo"))
                f_from = parse_iso_date(fmeta.get("filingFrom"))
                if f_to is not None and f_to < cutoff_date:
                    break

                arch_url = f"https://data.sec.gov/submissions/{fname}"
                arch_data = fetch_sec_json(session, arch_url, headers, limiter)
                arch_used += 1
                total_archives += 1

                arch_stubs, _ = extract_form4_stubs(cik10, arch_data, cutoff_date)
                for st in arch_stubs:
                    by_acc.setdefault(st["accession_number"], st)

                if f_from is not None and f_from <= cutoff_date:
                    break

    ordered = sorted(
        by_acc.values(),
        key=lambda x: (x["filing_date"], x["accession_number"]),
        reverse=True,
    )
    return ordered, total_archives


def parse_form4_xml(symbol: str, stub: dict, raw_bytes: bytes) -> list[dict]:
    head = raw_bytes[:300].lstrip().lower()
    if head.startswith(b"<!doctype html") or head.startswith(b"<html"):
        return []

    parser = etree.XMLParser(recover=True, remove_comments=True)
    root = etree.fromstring(raw_bytes, parser=parser)
    if root is None:
        return []

    # Strip any XML namespace prefixes for direct tag lookup
    for el in root.iter():
        if isinstance(el.tag, str) and "}" in el.tag:
            el.tag = el.tag.split("}", 1)[1]

    if root.tag != "ownershipDocument":
        found_doc = root.find(".//ownershipDocument")
        if found_doc is None:
            return []
        root = found_doc

    # Reject third-party Form 4s where this S&P 100 company is only a reportingOwner of another issuer
    issuer_cik_raw = elem_text(root, "issuer/issuerCik")
    issuer_cik_digits = "".join(ch for ch in (issuer_cik_raw or "") if ch.isdigit())
    if not issuer_cik_digits:
        return []
    allowed_ciks = {stub["cik"]}
    for leg in LEGACY_CIKS.get(symbol, []):
        leg_d = "".join(ch for ch in str(leg) if ch.isdigit())
        if leg_d:
            allowed_ciks.add(leg_d.zfill(10))
    if issuer_cik_digits.zfill(10) not in allowed_ciks:
        return []

    # Parse reportingOwner(s)
    owners = root.findall("reportingOwner")
    if not owners:
        return []

    is_director = False
    is_officer = False
    is_ten_pct = False
    chosen_name: str | None = None
    chosen_cik: str | None = None
    chosen_title: str | None = None

    for ow in owners:
        o_name = elem_text(ow, "reportingOwnerId/rptOwnerName")
        o_cik = elem_text(ow, "reportingOwnerId/rptOwnerCik")
        rel = ow.find("reportingOwnerRelationship")
        o_dir = parse_xml_bool(elem_text(rel, "isDirector"))
        o_off = parse_xml_bool(elem_text(rel, "isOfficer"))
        o_ten = parse_xml_bool(elem_text(rel, "isTenPercentOwner"))
        o_title = elem_text(rel, "officerTitle")

        is_director = is_director or o_dir
        is_officer = is_officer or o_off
        is_ten_pct = is_ten_pct or o_ten

        # Prefer officer/director owner record over passive trust/entity record
        if chosen_name is None or (o_off and not chosen_title):
            if o_name:
                chosen_name = o_name
            if o_cik:
                chosen_cik = "".join(ch for ch in o_cik if ch.isdigit()).zfill(10)
            if o_title:
                chosen_title = o_title

    if not chosen_name:
        chosen_name = "Unknown Insider"

    if not chosen_title:
        roles = []
        if is_officer:
            roles.append("Officer")
        if is_director:
            roles.append("Director")
        if is_ten_pct:
            roles.append("10% Owner")
        chosen_title = " / ".join(roles) if roles else "Insider"

    # Rule 10b5-1 document flag + footnote dictionary
    doc_aff_10b5 = parse_xml_bool(elem_text(root, "aff10b5One"))
    footnotes: dict[str, str] = {}
    for fn in root.findall(".//footnotes/footnote"):
        fid = (fn.get("id") or "").strip()
        ftxt = " ".join("".join(fn.itertext()).split()).strip()
        if fid and ftxt:
            footnotes[fid] = ftxt

    non_deriv_txs = root.findall("nonDerivativeTable/nonDerivativeTransaction")
    if not non_deriv_txs:
        return []

    rows: list[dict] = []
    for idx, tx in enumerate(non_deriv_txs, start=1):
        code = (elem_text(tx, "transactionCoding/transactionCode") or "").upper()
        if not code:
            continue

        sec_title = elem_text(tx, "securityTitle/value")
        tx_date = parse_iso_date(elem_text(tx, "transactionDate/value"))
        shares = parse_float(elem_text(tx, "transactionAmounts/transactionShares/value"))
        price = parse_float(elem_text(tx, "transactionAmounts/transactionPricePerShare/value"))
        acq_disp = (
            elem_text(tx, "transactionAmounts/transactionAcquiredDisposedCode/value") or ""
        ).upper() or None
        shares_after = parse_float(
            elem_text(tx, "postTransactionAmounts/sharesOwnedFollowingTransaction/value")
        )
        own_type = (
            elem_text(tx, "ownershipNature/directOrIndirectOwnership/value") or ""
        ).upper() or None

        tx_value = (
            round(shares * price, 2)
            if shares is not None and price is not None and shares >= 0 and price >= 0
            else None
        )

        # Determine Rule 10b5-1 status with transparent source tag
        is_10b5 = False
        src_10b5: str | None = None
        if doc_aff_10b5 and code in ("P", "S", "M", "C"):
            is_10b5 = True
            src_10b5 = "XML_FLAG"
        else:
            ref_ids = [(f.get("id") or "").strip() for f in tx.findall(".//footnoteId")]
            for fid in ref_ids:
                if fid in footnotes and has_positive_10b5_1(footnotes[fid]):
                    is_10b5 = True
                    src_10b5 = "FOOTNOTE"
                    break

        rows.append(
            {
                "symbol": symbol,
                "accession_number": stub["accession_number"],
                "transaction_index": idx,
                "cik": stub["cik"],
                "form": stub["form"],
                "filing_date": stub["filing_date"],
                "transaction_date": tx_date,
                "insider_name": chosen_name[:200],
                "insider_cik": chosen_cik,
                "insider_title": chosen_title[:200] if chosen_title else None,
                "is_director": is_director,
                "is_officer": is_officer,
                "is_ten_percent_owner": is_ten_pct,
                "security_title": sec_title[:120] if sec_title else None,
                "transaction_code": code[:8],
                "acquired_disposed": acq_disp[:2] if acq_disp else None,
                "shares": shares,
                "price_per_share": price,
                "transaction_value": tx_value,
                "shares_after": shares_after,
                "ownership_type": own_type[:2] if own_type else None,
                "is_10b5_1": is_10b5,
                "is_10b5_1_source": src_10b5,
                "primary_document": stub["primary_document"],
            }
        )

    return rows


def fetch_and_parse_one(
    symbol: str,
    stub: dict,
    headers: dict[str, str],
    limiter: RateLimiter,
    local_sessions: threading.local,
) -> list[dict]:
    sess = getattr(local_sessions, "session", None)
    if sess is None:
        sess = requests.Session()
        local_sessions.session = sess

    cik_int = int(stub["cik"])
    acc_no_dash = stub["accession_number"].replace("-", "")
    url = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_no_dash}/{stub['raw_xml_doc']}"
    raw_bytes = fetch_sec_bytes(sess, url, headers, limiter)
    return parse_form4_xml(symbol, stub, raw_bytes)


def upsert_transactions_with_retry(engine, rows: list[dict]) -> int:
    if not rows:
        return 0
    sql = """
        INSERT INTO insider_transactions (
            symbol, accession_number, transaction_index, cik, form,
            filing_date, transaction_date, insider_name, insider_cik, insider_title,
            is_director, is_officer, is_ten_percent_owner, security_title,
            transaction_code, acquired_disposed, shares, price_per_share,
            transaction_value, shares_after, ownership_type,
            is_10b5_1, is_10b5_1_source, primary_document, updated_at
        )
        VALUES %s
        ON CONFLICT (symbol, accession_number, transaction_index) DO UPDATE SET
            cik = EXCLUDED.cik,
            form = EXCLUDED.form,
            filing_date = EXCLUDED.filing_date,
            transaction_date = EXCLUDED.transaction_date,
            insider_name = EXCLUDED.insider_name,
            insider_cik = EXCLUDED.insider_cik,
            insider_title = EXCLUDED.insider_title,
            is_director = EXCLUDED.is_director,
            is_officer = EXCLUDED.is_officer,
            is_ten_percent_owner = EXCLUDED.is_ten_percent_owner,
            security_title = EXCLUDED.security_title,
            transaction_code = EXCLUDED.transaction_code,
            acquired_disposed = EXCLUDED.acquired_disposed,
            shares = EXCLUDED.shares,
            price_per_share = EXCLUDED.price_per_share,
            transaction_value = EXCLUDED.transaction_value,
            shares_after = EXCLUDED.shares_after,
            ownership_type = EXCLUDED.ownership_type,
            is_10b5_1 = EXCLUDED.is_10b5_1,
            is_10b5_1_source = EXCLUDED.is_10b5_1_source,
            primary_document = EXCLUDED.primary_document,
            updated_at = NOW()
        WHERE
            insider_transactions.shares IS DISTINCT FROM EXCLUDED.shares
            OR insider_transactions.price_per_share IS DISTINCT FROM EXCLUDED.price_per_share
            OR insider_transactions.transaction_code IS DISTINCT FROM EXCLUDED.transaction_code
            OR insider_transactions.is_10b5_1 IS DISTINCT FROM EXCLUDED.is_10b5_1
            OR insider_transactions.is_10b5_1_source IS DISTINCT FROM EXCLUDED.is_10b5_1_source
        RETURNING 1;
    """
    values = [
        (
            r["symbol"],
            r["accession_number"],
            r["transaction_index"],
            r["cik"],
            r["form"],
            r["filing_date"],
            r["transaction_date"],
            r["insider_name"],
            r["insider_cik"],
            r["insider_title"],
            r["is_director"],
            r["is_officer"],
            r["is_ten_percent_owner"],
            r["security_title"],
            r["transaction_code"],
            r["acquired_disposed"],
            r["shares"],
            r["price_per_share"],
            r["transaction_value"],
            r["shares_after"],
            r["ownership_type"],
            r["is_10b5_1"],
            r["is_10b5_1_source"],
            r["primary_document"],
        )
        for r in rows
    ]
    template = (
        "(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, "
        "%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())"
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


def _get_thread_session(local_store: threading.local) -> requests.Session:
    sess = getattr(local_store, "session", None)
    if sess is None:
        sess = requests.Session()
        local_store.session = sess
    return sess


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
    headers = get_sec_headers()
    limiter = RateLimiter(max_per_sec=rate_limit)
    sync_overlap_days = 3

    with engine.connect() as conn:
        if symbols:
            comp_rows = conn.execute(
                text(
                    "SELECT symbol, cik, insiders_synced_date FROM companies "
                    "WHERE symbol = ANY(:s) AND cik IS NOT NULL ORDER BY symbol;"
                ),
                {"s": symbols},
            ).fetchall()
        else:
            comp_rows = conn.execute(
                text(
                    "SELECT symbol, cik, insiders_synced_date FROM companies "
                    "WHERE cik IS NOT NULL ORDER BY symbol;"
                )
            ).fetchall()

        existing_max_rows = conn.execute(
            text("SELECT symbol, MAX(filing_date) FROM insider_transactions GROUP BY symbol;")
        ).fetchall()
        existing_max: dict[str, date] = {r[0]: r[1] for r in existing_max_rows if r[1] is not None}

        existing_acc_rows = conn.execute(
            text(
                "SELECT DISTINCT symbol, accession_number FROM insider_transactions "
                "WHERE filing_date >= :dt;"
            ),
            {"dt": start_date},
        ).fetchall()
        existing_acc: dict[str, set[str]] = {}
        for s_val, a_val in existing_acc_rows:
            existing_acc.setdefault(s_val, set()).add(a_val)

    if not quiet:
        print(
            f"Syncing SEC Form 4 insider XMLs for {len(comp_rows)} symbol(s) "
            f"(start={start_date}, force={force}, workers={workers}, rate={rate_limit}/s)...",
            flush=True,
        )

    local_sessions = threading.local()
    errors: list[str] = []
    stub_results: dict[str, tuple[date, list[dict], int]] = {}
    failed_stub_syms: set[str] = set()

    def _list_one(sym: str, cik: str, synced_dt: date | None):
        eff_cutoff = start_date
        if not force:
            if synced_dt is not None:
                eff_cutoff = max(start_date, synced_dt - timedelta(days=sync_overlap_days))
            elif sym in existing_max:
                eff_cutoff = max(start_date, existing_max[sym] - timedelta(days=LOOKBACK_DAYS))

        sess = _get_thread_session(local_sessions)
        stubs, n_arch = list_symbol_form4_stubs(
            session=sess,
            headers=headers,
            limiter=limiter,
            symbol=sym,
            cik_raw=cik,
            cutoff_date=eff_cutoff,
            max_archives=max_archives,
        )
        return sym, eff_cutoff, stubs, n_arch

    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        # Phase 1: Concurrent submission index listing across all symbols
        stub_futs = {
            pool.submit(_list_one, sym, cik, synced_dt): sym
            for sym, cik, synced_dt in comp_rows
        }
        for fut in as_completed(stub_futs):
            sym = stub_futs[fut]
            try:
                _, eff_cutoff, stubs, n_arch = fut.result()
                stub_results[sym] = (eff_cutoff, stubs, n_arch)
            except Exception as exc:
                failed_stub_syms.add(sym)
                msg = f"{sym}: {exc}"
                errors.append(msg)
                print(f"  ERROR {msg}", flush=True)

        # Phase 2: Unified concurrent XML fetch & parse across all pending Form 4 stubs
        pending_tasks: list[tuple[str, dict]] = []
        pending_cnt_by_sym: dict[str, int] = {}
        for sym, _, _ in comp_rows:
            if sym not in stub_results:
                continue
            _, stubs, _ = stub_results[sym]
            seen_set = existing_acc.get(sym, set())
            pending = stubs if force else [st for st in stubs if st["accession_number"] not in seen_set]
            pending_cnt_by_sym[sym] = len(pending)
            for st in pending:
                pending_tasks.append((sym, st))

        all_rows: list[dict] = []
        rows_by_sym: dict[str, list[dict]] = {}
        xml_errs_by_sym: dict[str, int] = {}
        xml_error_samples: list[str] = []

        if pending_tasks:
            xml_futs = {
                pool.submit(fetch_and_parse_one, sym, st, headers, limiter, local_sessions): (sym, st)
                for sym, st in pending_tasks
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

    # Phase 3: Single batched Neon upsert + advance per-symbol watermark for clean symbols
    total_xml_fetched = len(pending_tasks)
    total_tx_parsed = len(all_rows)
    total_changed = 0

    if save and all_rows:
        chunk_size = 5000
        for i in range(0, len(all_rows), chunk_size):
            total_changed += upsert_transactions_with_retry(engine, all_rows[i : i + chunk_size])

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
                        "UPDATE companies SET insiders_synced_date = :dt "
                        "WHERE symbol = ANY(:syms) "
                        "AND (insiders_synced_date IS NULL OR insiders_synced_date < :dt);"
                    ),
                    {"dt": sync_dt, "syms": synced_ok_syms},
                )

    total_xml_errs = sum(xml_errs_by_sym.values())
    if xml_error_samples:
        print(f"  WARN: {total_xml_errs} Form 4 XML error(s); samples:", flush=True)
        for sample in xml_error_samples:
            print(f"    {sample}", flush=True)

    if not quiet:
        for idx, (sym, _, _) in enumerate(comp_rows, start=1):
            if sym not in stub_results:
                continue
            eff_cutoff, stubs, n_arch = stub_results[sym]
            sym_rows = rows_by_sym.get(sym, [])
            p_cnt = sum(1 for r in sym_rows if r["transaction_code"] == "P")
            s_disc = sum(1 for r in sym_rows if r["transaction_code"] == "S" and not r["is_10b5_1"])
            s_10b5 = sum(1 for r in sym_rows if r["transaction_code"] == "S" and r["is_10b5_1"])
            arch_note = f" | arch={n_arch}" if n_arch > 0 else ""
            err_cnt = xml_errs_by_sym.get(sym, 0)
            err_note = f" | xml_err={err_cnt}" if err_cnt > 0 else ""
            print(
                f"  [{idx:>3}/{len(comp_rows)}] {sym:<6} from {eff_cutoff}: "
                f"f4={len(stubs):>3} (new={pending_cnt_by_sym.get(sym, 0):>3}) -> tx={len(sym_rows):>3} "
                f"(P={p_cnt}, S_disc={s_disc}, S_10b5={s_10b5}){arch_note}{err_note}",
                flush=True,
            )

    with engine.connect() as conn:
        summary = conn.execute(
            text(
                """
                SELECT
                    COUNT(DISTINCT symbol) AS sym_cnt,
                    COUNT(*) AS row_cnt,
                    COUNT(*) FILTER (WHERE transaction_code = 'P') AS buy_p,
                    COUNT(*) FILTER (WHERE transaction_code = 'S' AND NOT is_10b5_1) AS sell_disc,
                    COUNT(*) FILTER (WHERE transaction_code = 'S' AND is_10b5_1) AS sell_10b5,
                    COUNT(*) FILTER (WHERE transaction_code NOT IN ('P', 'S')) AS other_tx
                FROM insider_transactions;
                """
            )
        ).mappings().one()
        db_size = conn.execute(
            text("SELECT pg_size_pretty(pg_database_size(current_database()));")
        ).scalar()

    print(
        f"\nSEC Form 4 sync complete -> symbols_in_db={summary['sym_cnt']} | "
        f"xml_fetched={total_xml_fetched} | tx_parsed={total_tx_parsed} | changed={total_changed} | "
        f"xml_err={total_xml_errs} | table_rows={summary['row_cnt']} "
        f"(P={summary['buy_p']}, S_disc={summary['sell_disc']}, "
        f"S_10b5={summary['sell_10b5']}, other={summary['other_tx']}) | Neon DB={db_size}",
        flush=True,
    )

    if errors:
        print("\nErrors:")
        for e in errors:
            print(" ", e)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Fetch & parse SEC Form 4 insider XML filings into Neon.")
    parser.add_argument("--sp100", action="store_true", help="Sync all S&P 100 symbols in companies table.")
    parser.add_argument("--symbols", nargs="+", help="Specific ticker symbols to sync.")
    parser.add_argument("--start", default=None, help="Start filing_date YYYY-MM-DD (overrides --days).")
    parser.add_argument("--days", type=int, default=DEFAULT_DAYS, help="Trailing days lookback (default: 365).")
    parser.add_argument("--save", action="store_true", help="Persist transactions to Neon insider_transactions.")
    parser.add_argument("--force", action="store_true", help="Re-fetch and re-parse XMLs already stored in DB.")
    parser.add_argument("--quiet", action="store_true", help="Minimal output for scheduled pipeline runs.")
    parser.add_argument("--max-archives", type=int, default=35, help="Max SEC submission overflow archives per CIK.")
    parser.add_argument("--workers", type=int, default=5, help="Concurrent XML fetch workers (default: 5).")
    parser.add_argument("--rate", type=float, default=6.5, help="Global SEC requests/sec cap (default: 6.5).")
    args = parser.parse_args()

    start_dt = (
        date.fromisoformat(args.start)
        if args.start
        else (date.today() - timedelta(days=args.days))
    )
    target = [s.strip().upper() for s in args.symbols] if args.symbols else None
    run(
        symbols=target,
        start_date=start_dt,
        save=args.save,
        force=args.force,
        quiet=args.quiet,
        max_archives=args.max_archives,
        workers=args.workers,
        rate_limit=args.rate,
    )


if __name__ == "__main__":
    main()