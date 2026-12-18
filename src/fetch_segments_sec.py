import argparse
import io
import math
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date

import requests
from lxml import etree as ET
from psycopg2.extras import execute_values
from sqlalchemy import text

from src.db import get_engine

try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

PILOT_SYMBOLS = [
    "AAPL", "MSFT", "AMZN", "GOOGL", "META",
    "NVDA", "TSLA", "WMT", "LLY", "JPM",
]

# Used only when a newly reorganized/reincorporated CIK has not yet filed its first 10-K
LEGACY_CIK_FALLBACKS = {
    "XOM": "0000034088",
}

SEC_USER_AGENT = (
    os.getenv("SEC_USER_AGENT")
    or "SP100FundamentalsTerminal research@sp100terminal.local"
)
SEC_HEADERS = {
    "User-Agent": SEC_USER_AGENT,
    "Accept-Encoding": "gzip, deflate",
}

SEG_AXIS = "StatementBusinessSegmentsAxis"
CONS_AXIS = "ConsolidationItemsAxis"
PROD_AXIS = "ProductOrServiceAxis"
GEO_AXIS = "StatementGeographicalAxis"

REVENUE_TAGS = [
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "Revenues",
    "SalesRevenueNet",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
    "RevenuesNetOfInterestExpense",
    "TotalRevenuesAndOtherIncome",
    "InterestAndDividendIncomeOperating",
    "RegulatedAndUnregulatedOperatingRevenue",
    "SalesRevenueGoodsNet",
    "SalesRevenueServicesNet",
    "RevenueFromContractWithCustomerAndOther",
]
REVENUE_TAG_PRIORITY = {t: i for i, t in enumerate(REVENUE_TAGS)}

STANDARD_PROFIT_TAGS = [
    ("OperatingIncomeLoss", "Operating Income (EBIT)"),
    ("SegmentReportingInformationOperatingIncomeLoss", "Segment Operating Income"),
    (
        "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
        "Pretax Income",
    ),
    (
        "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
        "Pretax Income",
    ),
    ("IncomeLossFromContinuingOperationsBeforeIncomeTaxesDomestic", "Pretax Income"),
    ("NetIncomeLoss", "Net Income"),
    ("ProfitLoss", "Net Income"),
    ("GrossProfit", "Segment Gross Profit"),
]
PROFIT_TAG_MAP = dict(STANDARD_PROFIT_TAGS)
PROFIT_TAG_PRIORITY = {t: i for i, (t, _) in enumerate(STANDARD_PROFIT_TAGS)}

CUSTOM_PROFIT_ALLOW_RE = re.compile(
    r"(segment.*(operatingincome|operatingprofit|profitloss|profit|ebitda|ebit|income|earnings)|"
    r"(operatingincome|operatingprofit|adjustedebitda|segmentprofit).*)",
    re.IGNORECASE,
)
CUSTOM_PROFIT_BLOCK_RE = re.compile(
    r"(margin|percent|rate|tax|asset|liabilit|depreciation|amortization|capex|"
    r"capitalexpenditure|revenue|sales|backlog|cost|expense|goodwill|intangible|"
    r"receivable|inventory|cash|debt|equity|share|pershare|eps|number|count)",
    re.IGNORECASE,
)

RECONCILING_MEMBER_RE = re.compile(
    r"(eliminat|intersegment|corporate|unallocated|reconcil|nonsegment|headquarter|"
    r"corporateandother|otherreconcil|consolidationadjust)",
    re.IGNORECASE,
)

DOMAIN_SKIP_RE = re.compile(
    r"(domain$|allsegmentsmember$|operatingsegmentsmember$|reportablesegmentsmember$|"
    r"consolidatedentitiesmember$|consolidatedmember$|total.*member$|"
    r"segmentsexcluding.*member$|allotherreportablesegmentsmember$)",
    re.IGNORECASE,
)

GENERIC_AGG_RE = re.compile(
    r"(^productmember$|^productsmember$|^serviceothermember$|^netproductsales|"
    r"^netservicesales|^outsideus|^nonus|^totalrevenues|^allproducts)",
    re.IGNORECASE,
)

XLINK_NS = "http://www.w3.org/1999/xlink"

COMPANY_SEGMENTS_DDL = """
CREATE TABLE IF NOT EXISTS company_segments (
    symbol TEXT NOT NULL REFERENCES companies(symbol) ON DELETE CASCADE,
    report_date DATE NOT NULL,
    filing_date DATE NOT NULL,
    fiscal_year INT NOT NULL,
    dimension_type TEXT NOT NULL CHECK (dimension_type IN ('operating_segment', 'product', 'geography')),
    member_key TEXT NOT NULL,
    segment_name TEXT NOT NULL,
    revenue DOUBLE PRECISION,
    profit DOUBLE PRECISION,
    profit_metric TEXT,
    revenue_tag TEXT,
    is_reconciling BOOLEAN NOT NULL DEFAULT FALSE,
    reconciled BOOLEAN NOT NULL DEFAULT FALSE,
    recon_diff_pct DOUBLE PRECISION,
    source_accession TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (symbol, report_date, dimension_type, member_key)
);

CREATE INDEX IF NOT EXISTS idx_company_segments_sym_dim_date
    ON company_segments (symbol, dimension_type, report_date DESC);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'web_readonly') THEN
        GRANT SELECT ON company_segments TO web_readonly;
    END IF;
END
$$;
"""


class RateLimiter:
    def __init__(self, rate_per_sec: float = 6.0):
        self.min_interval = 1.0 / rate_per_sec
        self.lock = threading.Lock()
        self.last_ts = 0.0

    def wait(self):
        with self.lock:
            now = time.monotonic()
            sleep_for = self.min_interval - (now - self.last_ts)
            if sleep_for > 0:
                time.sleep(sleep_for)
            self.last_ts = time.monotonic()


RATE_LIMITER = RateLimiter(rate_per_sec=7.0)
_THREAD_LOCAL = threading.local()


def get_session() -> requests.Session:
    sess = getattr(_THREAD_LOCAL, "session", None)
    if sess is None:
        sess = requests.Session()
        sess.headers.update(SEC_HEADERS)
        _THREAD_LOCAL.session = sess
    return sess


def sec_get(url: str, timeout: int = 35, retries: int = 3) -> requests.Response | None:
    sess = get_session()
    for attempt in range(retries):
        RATE_LIMITER.wait()
        try:
            resp = sess.get(url, timeout=timeout)
            if resp.status_code == 200:
                return resp
            if resp.status_code == 404:
                return None
            if resp.status_code in (429, 500, 502, 503, 504):
                time.sleep(1.2 * (attempt + 1))
                continue
            return None
        except requests.RequestException:
            time.sleep(1.2 * (attempt + 1))
    return None


def local_name(tag: str) -> str:
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1] if "}" in tag else tag


def strip_prefix(qname: str) -> str:
    return qname.split(":", 1)[-1].strip() if ":" in qname else qname.strip()


def humanize_member_key(member_key: str) -> str:
    raw = member_key.replace("CONS::", "")
    raw = re.sub(r"(Segment|Segments)?Member$", "", raw)
    spaced = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", " ", raw)
    spaced = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", " ", spaced)
    spaced = re.sub(r"[_\-]+", " ", spaced).strip()
    spaced = re.sub(r"\bThree Six Five\b", "365", spaced)
    spaced = re.sub(r"\bLinked In\b", "LinkedIn", spaced)
    spaced = re.sub(r"\bNon Us\b", "Non-U.S.", spaced)
    return spaced or member_key


def clean_label_text(txt: str) -> str:
    txt = re.sub(r"\s*\[Member\]\s*$", "", txt, flags=re.IGNORECASE)
    txt = re.sub(r"\s+", " ", txt).strip()
    return txt


def parse_label_linkbase(xml_bytes: bytes) -> dict[str, str]:
    loc_to_member: dict[str, str] = {}
    arc_from_to: dict[str, list[str]] = {}
    label_candidates: dict[str, list[tuple[int, str]]] = {}

    href_attr = f"{{{XLINK_NS}}}href"
    label_attr = f"{{{XLINK_NS}}}label"
    from_attr = f"{{{XLINK_NS}}}from"
    to_attr = f"{{{XLINK_NS}}}to"
    role_attr = f"{{{XLINK_NS}}}role"

    try:
        for _, elem in ET.iterparse(io.BytesIO(xml_bytes), events=("end",), huge_tree=True):
            lname = local_name(elem.tag)
            if lname == "loc":
                href = elem.get(href_attr) or ""
                lbl = elem.get(label_attr) or ""
                if "#" in href and lbl:
                    frag = href.split("#", 1)[1]
                    mem = frag.split("_", 1)[1] if "_" in frag else frag
                    loc_to_member[lbl] = mem
                elem.clear()
            elif lname == "labelArc":
                f_lbl = elem.get(from_attr) or ""
                t_lbl = elem.get(to_attr) or ""
                if f_lbl and t_lbl:
                    arc_from_to.setdefault(f_lbl, []).append(t_lbl)
                elem.clear()
            elif lname == "label":
                t_lbl = elem.get(label_attr) or ""
                role = (elem.get(role_attr) or "").lower()
                text_val = clean_label_text("".join(elem.itertext()))
                if t_lbl and text_val:
                    if "documentation" in role or "negated" in role:
                        pass
                    else:
                        if role.endswith("/terselabel"):
                            prio = 1
                        elif role.endswith("/label") or role == "":
                            prio = 2
                        elif role.endswith("/verboselabel"):
                            prio = 3
                        else:
                            prio = 4
                        label_candidates.setdefault(t_lbl, []).append((prio, text_val))
                elem.clear()
    except ET.XMLSyntaxError:
        return {}

    out: dict[str, str] = {}
    for loc_lbl, member_name in loc_to_member.items():
        cands: list[tuple[int, str]] = []
        for to_lbl in arc_from_to.get(loc_lbl, []):
            cands.extend(label_candidates.get(to_lbl, []))
        if cands:
            cands.sort(key=lambda x: (x[0], len(x[1])))
            out[member_name] = cands[0][1]
    return out


def is_candidate_profit_tag(lname: str) -> bool:
    if lname in PROFIT_TAG_MAP:
        return True
    if CUSTOM_PROFIT_BLOCK_RE.search(lname):
        return False
    return bool(CUSTOM_PROFIT_ALLOW_RE.search(lname))


def classify_axes(axes: dict[str, str]) -> tuple[str, str, bool, str] | None:
    keys = set(axes.keys())
    if not keys or len(keys) > 2:
        return None

    if keys == {SEG_AXIS}:
        mem = axes[SEG_AXIS]
        if DOMAIN_SKIP_RE.search(mem):
            return None
        return ("operating_segment", mem, bool(RECONCILING_MEMBER_RE.search(mem)), "pure")

    if keys == {SEG_AXIS, CONS_AXIS}:
        seg_mem = axes[SEG_AXIS]
        cons_mem = axes[CONS_AXIS]
        if DOMAIN_SKIP_RE.search(seg_mem):
            return None
        if cons_mem == "OperatingSegmentsMember":
            return (
                "operating_segment",
                seg_mem,
                bool(RECONCILING_MEMBER_RE.search(seg_mem)),
                "with_opseg",
            )
        return None

    if keys == {CONS_AXIS}:
        cons_mem = axes[CONS_AXIS]
        if DOMAIN_SKIP_RE.search(cons_mem):
            return None
        if RECONCILING_MEMBER_RE.search(cons_mem) or "allother" in cons_mem.lower():
            return ("operating_segment", f"CONS::{cons_mem}", True, "cons_only")
        return None

    if keys == {PROD_AXIS} or (
        keys == {PROD_AXIS, CONS_AXIS} and axes.get(CONS_AXIS) == "OperatingSegmentsMember"
    ):
        mem = axes[PROD_AXIS]
        if DOMAIN_SKIP_RE.search(mem):
            return None
        kind = "pure" if keys == {PROD_AXIS} else "with_opseg"
        return ("product", mem, False, kind)

    if keys == {GEO_AXIS} or (
        keys == {GEO_AXIS, CONS_AXIS} and axes.get(CONS_AXIS) == "OperatingSegmentsMember"
    ):
        mem = axes[GEO_AXIS]
        if DOMAIN_SKIP_RE.search(mem):
            return None
        kind = "pure" if keys == {GEO_AXIS} else "with_opseg"
        return ("geography", mem, False, kind)

    return None


def parse_instance_xml(xml_bytes: bytes) -> tuple[dict, list[tuple[str, str, float]], dict[date, float]]:
    usd_units: set[str] = set()
    contexts: dict[str, tuple[date, str, str, bool, str]] = {}
    consol_contexts: dict[str, date] = {}
    raw_facts: list[tuple[str, str, str, float]] = []

    rev_set = set(REVENUE_TAGS)

    for _, elem in ET.iterparse(io.BytesIO(xml_bytes), events=("end",), huge_tree=True):
        lname = local_name(elem.tag)

        if lname == "unit":
            uid = elem.get("id")
            if uid:
                measures = [
                    (m.text or "").strip().lower()
                    for m in elem.iter()
                    if local_name(m.tag) == "measure"
                ]
                has_usd = any("usd" in m for m in measures)
                has_shares = any("share" in m for m in measures)
                if has_usd and not has_shares:
                    usd_units.add(uid)
            elem.clear()
            continue

        if lname == "context":
            cid = elem.get("id")
            if cid:
                start_s = None
                end_s = None
                has_typed = False
                axes: dict[str, str] = {}
                for child in elem.iter():
                    cl = local_name(child.tag)
                    if cl == "startDate" and child.text:
                        start_s = child.text.strip()[:10]
                    elif cl == "endDate" and child.text:
                        end_s = child.text.strip()[:10]
                    elif cl == "typedMember":
                        has_typed = True
                        break
                    elif cl == "explicitMember" and child.text:
                        dim = strip_prefix(child.get("dimension") or "")
                        mem = strip_prefix(child.text)
                        if dim and mem:
                            axes[dim] = mem

                if not has_typed and start_s and end_s:
                    try:
                        d_start = date.fromisoformat(start_s)
                        d_end = date.fromisoformat(end_s)
                        dur = (d_end - d_start).days
                        if 330 <= dur <= 400:
                            if not axes:
                                consol_contexts[cid] = d_end
                            else:
                                classified = classify_axes(axes)
                                if classified is not None:
                                    dim_type, mem_key, is_rec, ctx_kind = classified
                                    contexts[cid] = (d_end, dim_type, mem_key, is_rec, ctx_kind)
                    except ValueError:
                        pass
            elem.clear()
            continue

        cid = elem.get("contextRef")
        uid = elem.get("unitRef")
        if cid is not None:
            if uid is not None and elem.text:
                is_rev = lname in rev_set
                is_prof = (not is_rev) and is_candidate_profit_tag(lname)
                if is_rev or is_prof:
                    txt = elem.text.strip()
                    if txt:
                        try:
                            val = float(txt)
                            if math.isfinite(val):
                                raw_facts.append((cid, uid, lname, val))
                        except ValueError:
                            pass
            elem.clear()
        elif lname in ("footnoteLink", "schemaRef", "linkbaseRef"):
            elem.clear()

    valid_facts = [
        (cid, lname, val)
        for (cid, uid, lname, val) in raw_facts
        if cid in contexts and uid in usd_units
    ]
    consol_best: dict[date, tuple[int, float]] = {}
    for cid, uid, lname, val in raw_facts:
        if cid in consol_contexts and uid in usd_units and lname in rev_set and val > 0:
            rd = consol_contexts[cid]
            prio = REVENUE_TAG_PRIORITY.get(lname, 99)
            prev = consol_best.get(rd)
            if prev is None or prio < prev[0]:
                consol_best[rd] = (prio, val)
    consol_rev_by_rd = {rd: val for rd, (_, val) in consol_best.items()}
    return contexts, valid_facts, consol_rev_by_rd


def find_filing_xml_urls(cik_int: int, accession: str) -> tuple[str | None, str | None]:
    acc_clean = accession.replace("-", "")
    base = f"https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_clean}"
    resp = sec_get(f"{base}/index.json")
    if resp is None:
        return None, None

    try:
        items = resp.json().get("directory", {}).get("item", [])
    except ValueError:
        return None, None

    htm_xmls: list[tuple[int, str]] = []
    fallback_xmls: list[tuple[int, str]] = []
    lab_xmls: list[tuple[int, str]] = []

    for it in items:
        name = str(it.get("name") or "")
        low = name.lower()
        try:
            sz = int(it.get("size") or 0)
        except (TypeError, ValueError):
            sz = 0

        if low.endswith(("_lab.xml", "-lab.xml")) or low == "lab.xml":
            lab_xmls.append((sz, name))
        elif low.endswith("_htm.xml"):
            htm_xmls.append((sz, name))
        elif (
            low.endswith(".xml")
            and low != "filingsummary.xml"
            and not low.endswith(("_cal.xml", "_def.xml", "_pre.xml", "_ref.xml", "-cal.xml", "-def.xml", "-pre.xml", "-ref.xml"))
            and not re.match(r"^r\d+\.xml$", low)
        ):
            fallback_xmls.append((sz, name))

    inst_name = None
    if htm_xmls:
        htm_xmls.sort(reverse=True)
        inst_name = htm_xmls[0][1]
    elif fallback_xmls:
        fallback_xmls.sort(reverse=True)
        inst_name = fallback_xmls[0][1]

    lab_name = None
    if lab_xmls:
        lab_xmls.sort(reverse=True)
        lab_name = lab_xmls[0][1]

    inst_url = f"{base}/{inst_name}" if inst_name else None
    lab_url = f"{base}/{lab_name}" if lab_name else None
    return inst_url, lab_url


def match_fund_row(rd: date, fund_fy_map: dict[date, dict]) -> dict | None:
    if rd in fund_fy_map:
        return fund_fy_map[rd]
    best = None
    best_gap = 10
    for f_rd, row in fund_fy_map.items():
        gap = abs((rd - f_rd).days)
        if gap <= 7 and gap < best_gap:
            best_gap = gap
            best = row
    return best


def deduplicate_revenue_partition(
    non_rec: dict[str, float],
    target: float,
    tol: float = 0.015,
) -> tuple[dict[str, float], float] | None:
    """
    When an axis contains hierarchical parent subtotals, parallel 100% partitions,
    or footnote breakout lines causing sum(non_rec) > target, select the most
    granular subset of positive members whose sum reconciles to consolidated revenue.
    """
    if target <= 0 or len(non_rec) < 3:
        return None

    pos_items = sorted(
        [(k, v) for k, v in non_rec.items() if v > 0],
        key=lambda kv: kv[1],
        reverse=True,
    )
    if len(pos_items) < 2:
        return None
    if sum(v for _, v in pos_items) <= target * (1.0 + tol):
        return None

    # Keep search space bounded if a filer has unusually many product tags
    if len(pos_items) > 22:
        pos_items = pos_items[:22]

    n = len(pos_items)
    vals = [v for _, v in pos_items]
    keys = [k for k, _ in pos_items]
    is_generic = [bool(GENERIC_AGG_RE.search(k)) for k in keys]

    suffix = [0.0] * (n + 1)
    for i in range(n - 1, -1, -1):
        suffix[i] = suffix[i + 1] + vals[i]

    lo = target * (1.0 - tol)
    hi = target * (1.0 + tol)

    best_score: tuple | None = None
    best_indices: list[int] | None = None
    chosen: list[int] = []
    visits = 0
    max_visits = 200_000

    def dfs(idx: int, curr: float, gen_cnt: int):
        nonlocal best_score, best_indices, visits
        visits += 1
        if visits > max_visits:
            return
        if curr > hi:
            return
        if curr + suffix[idx] < lo:
            return

        if curr >= lo and len(chosen) >= 2:
            err = abs(curr - target) / target
            score = (
                0 if err <= 0.004 else 1,
                -len(chosen),
                gen_cnt,
                round(err, 5),
            )
            if best_score is None or score < best_score:
                best_score = score
                best_indices = list(chosen)

        if idx == n:
            return

        # Branch 1: include idx
        chosen.append(idx)
        dfs(idx + 1, curr + vals[idx], gen_cnt + (1 if is_generic[idx] else 0))
        chosen.pop()

        # Branch 2: exclude idx
        dfs(idx + 1, curr, gen_cnt)

    dfs(0, 0.0, 0)

    if best_indices is None:
        return None

    selected = {keys[i]: vals[i] for i in best_indices}
    err = abs(sum(selected.values()) - target) / target
    return selected, err


def build_records_from_filing(
    symbol: str,
    filing_date: date,
    accession: str,
    contexts: dict,
    valid_facts: list[tuple[str, str, float]],
    labels: dict[str, str],
    fund_fy_map: dict[date, dict],
    consol_rev_by_rd: dict[date, float] | None = None,
) -> list[dict]:
    rev_set = set(REVENUE_TAGS)

    rev_by_bucket: dict[tuple[date, str], dict[str, dict[str, tuple[int, bool, float]]]] = {}
    prof_by_bucket: dict[date, dict[str, dict[str, tuple[int, bool, float]]]] = {}

    kind_rank = {"pure": 0, "cons_only": 0, "with_opseg": 1}

    for cid, tag, val in valid_facts:
        rd, dim_type, mem_key, is_rec, ctx_kind = contexts[cid]
        kr = kind_rank.get(ctx_kind, 2)

        if tag in rev_set:
            b = rev_by_bucket.setdefault((rd, dim_type), {}).setdefault(tag, {})
            prev = b.get(mem_key)
            if prev is None or kr < prev[0]:
                b[mem_key] = (kr, is_rec, val)
        elif dim_type == "operating_segment":
            b = prof_by_bucket.setdefault(rd, {}).setdefault(tag, {})
            prev = b.get(mem_key)
            if prev is None or kr < prev[0]:
                b[mem_key] = (kr, is_rec, val)

    all_buckets = set(rev_by_bucket.keys())
    for rd in prof_by_bucket.keys():
        all_buckets.add((rd, "operating_segment"))

    records: list[dict] = []

    for rd, dim_type in sorted(all_buckets):
        fund_ref = match_fund_row(rd, fund_fy_map)
        fund_rev = (
            fund_ref["revenue"]
            if (fund_ref and fund_ref["revenue"])
            else (consol_rev_by_rd.get(rd) if consol_rev_by_rd else None)
        )
        fund_opinc = fund_ref["operating_income"] if (fund_ref and fund_ref["operating_income"] is not None) else None

        # 1. Pick best revenue tag for this (rd, dim_type)
        tag_candidates = rev_by_bucket.get((rd, dim_type), {})
        best_rev_tag = None
        best_rev_members: dict[str, tuple[bool, float]] = {}
        best_recon_err: float | None = None

        scored_rev = []
        for tag, m_map in tag_candidates.items():
            non_rec = {k: v[2] for k, v in m_map.items() if not v[1]}
            rec = {k: v[2] for k, v in m_map.items() if v[1]}
            if len(non_rec) < 1:
                continue

            sum_non = sum(non_rec.values())
            sum_all = sum_non + sum(rec.values())

            chosen_clean: dict[str, tuple[bool, float]] = {}
            if fund_rev and fund_rev > 0:
                # Evaluate non-reconciling alone, all reconciling items, and (when multiple rec items exist)
                # individual/subset reconciling combinations to avoid double-counting subtotal rec rows (e.g. CAT)
                err = abs(sum_non - fund_rev) / fund_rev
                chosen_clean = {k: (False, v) for k, v in non_rec.items()}
                if rec:
                    rec_items = list(rec.items())
                    err_all = abs(sum_all - fund_rev) / fund_rev
                    if err_all <= err + 0.005:
                        err = err_all
                        chosen_clean = {k: (v[1], v[2]) for k, v in m_map.items()}
                    if err > 0.025 and 2 <= len(rec_items) <= 6:
                        best_sub_err = err
                        best_sub_rec = None
                        for mask in range(1, 1 << len(rec_items)):
                            sub = [rec_items[i] for i in range(len(rec_items)) if (mask >> i) & 1]
                            s_err = abs(sum_non + sum(v for _, v in sub) - fund_rev) / fund_rev
                            if s_err < best_sub_err - 0.002:
                                best_sub_err = s_err
                                best_sub_rec = sub
                        if best_sub_rec is not None:
                            err = best_sub_err
                            chosen_clean = {k: (False, v) for k, v in non_rec.items()}
                            for rk, rv in best_sub_rec:
                                chosen_clean[rk] = (True, rv)

                # If over-counted (hierarchical subtotals / parallel partitions / memo breakouts), deduplicate
                if err > 0.025 and sum_non > fund_rev * 1.015:
                    dedup = deduplicate_revenue_partition(non_rec, fund_rev)
                    if dedup is not None:
                        sel_non_rec, dedup_err = dedup
                        if dedup_err < err:
                            err = dedup_err
                            chosen_clean = {k: (False, v) for k, v in sel_non_rec.items()}
            else:
                err = 999.0
                chosen_clean = {k: (v[1], v[2]) for k, v in m_map.items()}

            non_rec_cnt = sum(1 for is_r, _ in chosen_clean.values() if not is_r)
            tag_prio = REVENUE_TAG_PRIORITY.get(tag, 99)
            scored_rev.append(
                (
                    0 if err <= 0.025 else 1,
                    0 if non_rec_cnt >= 2 else 1,
                    round(err, 4),
                    tag_prio,
                    -non_rec_cnt,
                    tag,
                    chosen_clean,
                    err if fund_rev else None,
                )
            )

        if scored_rev:
            scored_rev.sort(key=lambda x: x[:5])
            _, _, _, _, _, best_rev_tag, best_rev_members, best_recon_err = scored_rev[0]

        # 2. Pick best profit tag (operating_segment only)
        best_prof_tag = None
        best_prof_metric = None
        best_prof_members: dict[str, tuple[bool, float]] = {}

        if dim_type == "operating_segment":
            p_cands = prof_by_bucket.get(rd, {})
            non_rec_rev_keys = {k for k, (is_r, _) in best_rev_members.items() if not is_r}
            scored_prof = []
            for tag, m_map in p_cands.items():
                non_rec_keys = {k for k, v in m_map.items() if not v[1]}
                if not non_rec_keys:
                    continue
                overlap = len(non_rec_keys & non_rec_rev_keys) if non_rec_rev_keys else len(non_rec_keys)
                is_std = 0 if tag in PROFIT_TAG_MAP else 1
                prio = PROFIT_TAG_PRIORITY.get(tag, 50)
                scored_prof.append(
                    (
                        -overlap,
                        is_std,
                        prio,
                        -len(non_rec_keys),
                        tag,
                        m_map,
                    )
                )
            if scored_prof:
                scored_prof.sort(key=lambda x: x[:4])
                _, _, _, _, best_prof_tag, chosen_pmap = scored_prof[0]
                best_prof_metric = PROFIT_TAG_MAP.get(best_prof_tag, f"Segment Profit ({best_prof_tag})")
                raw_prof = {mk: (is_r, val) for mk, (_, is_r, val) in chosen_pmap.items()}

                # Guard against subtotal rows mistakenly tagged on ConsolidationItemsAxis (e.g. NVDA)
                non_rec_prof_sum = sum(v for is_r, v in raw_prof.values() if not is_r)
                filtered_prof: dict[str, tuple[bool, float]] = {}
                for mk, (is_r, val) in raw_prof.items():
                    if (
                        is_r
                        and mk.startswith("CONS::")
                        and non_rec_prof_sum != 0
                        and abs(val - non_rec_prof_sum) <= max(1e6, 0.01 * abs(non_rec_prof_sum))
                    ):
                        continue
                    filtered_prof[mk] = (is_r, val)

                # For EBIT-based segment profits, drop CONS:: items if they worsen reconciliation to consolidated EBIT
                if (
                    fund_opinc is not None
                    and best_prof_tag in ("OperatingIncomeLoss", "SegmentReportingInformationOperatingIncomeLoss")
                ):
                    cons_rec_sum = sum(v for mk, (is_r, v) in filtered_prof.items() if is_r and mk.startswith("CONS::"))
                    other_rec_sum = sum(v for mk, (is_r, v) in filtered_prof.items() if is_r and not mk.startswith("CONS::"))
                    if cons_rec_sum != 0:
                        base_sum = non_rec_prof_sum + other_rec_sum
                        err_without = abs(base_sum - fund_opinc)
                        err_with = abs(base_sum + cons_rec_sum - fund_opinc)
                        if err_with > err_without + max(1e7, 0.03 * abs(fund_opinc)):
                            filtered_prof = {
                                mk: item
                                for mk, item in filtered_prof.items()
                                if not (item[0] and mk.startswith("CONS::"))
                            }

                best_prof_members = filtered_prof

        all_members = set(best_rev_members.keys()) | set(best_prof_members.keys())
        non_rec_count = sum(
            1
            for mk in all_members
            if not (
                best_rev_members.get(mk, (False, 0.0))[0]
                or best_prof_members.get(mk, (False, 0.0))[0]
            )
        )
        if non_rec_count < 2 and dim_type != "operating_segment":
            continue
        if not all_members:
            continue

        reconciled = best_recon_err is not None and best_recon_err <= 0.025

        for mk in sorted(all_members):
            rev_entry = best_rev_members.get(mk)
            prof_entry = best_prof_members.get(mk)
            is_rec = bool((rev_entry and rev_entry[0]) or (prof_entry and prof_entry[0]))
            raw_mem = mk.replace("CONS::", "")
            seg_name = labels.get(raw_mem) or humanize_member_key(mk)

            records.append(
                {
                    "symbol": symbol,
                    "report_date": rd,
                    "filing_date": filing_date,
                    "fiscal_year": rd.year,
                    "dimension_type": dim_type,
                    "member_key": mk,
                    "segment_name": seg_name,
                    "revenue": rev_entry[1] if rev_entry else None,
                    "profit": prof_entry[1] if prof_entry else None,
                    "profit_metric": best_prof_metric if prof_entry else None,
                    "revenue_tag": best_rev_tag if rev_entry else None,
                    "is_reconciling": is_rec,
                    "reconciled": reconciled,
                    "recon_diff_pct": best_recon_err,
                    "source_accession": accession,
                }
            )

    return records


def process_symbol(
    symbol: str,
    cik: str,
    fund_fy_map: dict[date, dict],
    max_filings: int = 3,
    existing_accessions: set[str] | None = None,
    force: bool = False,
) -> tuple[str, list[dict], str | None, bool]:
    def _load_ten_ks(cik_val: str) -> tuple[int, list[tuple[date, str]], str | None]:
        c10 = str(cik_val).zfill(10)
        c_int = int(c10)
        r = sec_get(f"https://data.sec.gov/submissions/CIK{c10}.json")
        if r is None:
            return c_int, [], "Failed to fetch SEC submissions JSON"
        try:
            rec_obj = r.json().get("filings", {}).get("recent", {})
        except ValueError:
            return c_int, [], "Invalid submissions JSON"
        out: list[tuple[date, str]] = []
        for form, acc, fdate_s in zip(
            rec_obj.get("form", []),
            rec_obj.get("accessionNumber", []),
            rec_obj.get("filingDate", []),
        ):
            if form == "10-K" and acc and fdate_s:
                try:
                    out.append((date.fromisoformat(fdate_s[:10]), acc))
                except ValueError:
                    continue
            if len(out) >= max_filings:
                break
        return c_int, out, None

    cik_int, ten_ks, fetch_err = _load_ten_ks(cik)
    if fetch_err:
        return symbol, [], fetch_err, False

    if not ten_ks and symbol in LEGACY_CIK_FALLBACKS:
        cik_int, ten_ks, fetch_err = _load_ten_ks(LEGACY_CIK_FALLBACKS[symbol])
        if fetch_err:
            return symbol, [], fetch_err, False

    if not ten_ks:
        # Non-fatal skip if a newly incorporated entity has no 10-K filings yet
        return symbol, [], None, True

    if not force and existing_accessions and ten_ks[0][1] in existing_accessions:
        return symbol, [], None, True

    merged_by_bucket: dict[tuple[date, str], list[dict]] = {}

    for fdate, acc in ten_ks:
        inst_url, lab_url = find_filing_xml_urls(cik_int, acc)
        if not inst_url:
            continue
        inst_resp = sec_get(inst_url, timeout=60)
        if inst_resp is None:
            continue
        labels: dict[str, str] = {}
        if lab_url:
            lab_resp = sec_get(lab_url, timeout=35)
            if lab_resp is not None:
                labels = parse_label_linkbase(lab_resp.content)

        contexts, valid_facts, consol_rev_by_rd = parse_instance_xml(inst_resp.content)
        recs = build_records_from_filing(
            symbol, fdate, acc, contexts, valid_facts, labels, fund_fy_map, consol_rev_by_rd
        )

        by_b: dict[tuple[date, str], list[dict]] = {}
        for r in recs:
            by_b.setdefault((r["report_date"], r["dimension_type"]), []).append(r)

        for b_key, b_rows in by_b.items():
            if b_key not in merged_by_bucket:
                merged_by_bucket[b_key] = b_rows

    all_rows: list[dict] = []
    for b_rows in merged_by_bucket.values():
        all_rows.extend(b_rows)

    all_rows.sort(
        key=lambda r: (
            r["dimension_type"],
            r["report_date"],
            r["is_reconciling"],
            -(r["revenue"] or -1e18),
        )
    )
    return symbol, all_rows, None, False


def ensure_segments_schema(engine) -> None:
    with engine.begin() as conn:
        conn.execute(text(COMPANY_SEGMENTS_DDL))


def upsert_segments(engine, rows: list[dict]) -> tuple[int, int]:
    if not rows:
        return 0, 0
    cols = [
        "symbol", "report_date", "filing_date", "fiscal_year", "dimension_type",
        "member_key", "segment_name", "revenue", "profit", "profit_metric",
        "revenue_tag", "is_reconciling", "reconciled", "recon_diff_pct", "source_accession",
    ]
    upd_cols = [c for c in cols if c not in ("symbol", "report_date", "dimension_type", "member_key")]
    set_sql = ", ".join(f"{c} = EXCLUDED.{c}" for c in upd_cols)
    where_sql = " OR ".join(f"company_segments.{c} IS DISTINCT FROM EXCLUDED.{c}" for c in upd_cols)

    upsert_sql = f"""
        INSERT INTO company_segments ({", ".join(cols)})
        VALUES %s
        ON CONFLICT (symbol, report_date, dimension_type, member_key) DO UPDATE SET
            {set_sql},
            updated_at = NOW()
        WHERE {where_sql}
        RETURNING 1;
    """
    values = [tuple(r[c] for c in cols) for r in rows]
    tmpl = "(" + ", ".join(["%s"] * len(cols)) + ")"
    keep_keys = [(r["symbol"], r["report_date"], r["dimension_type"], r["member_key"]) for r in rows]

    with engine.begin() as conn:
        raw_cur = conn.connection.driver_connection.cursor()
        try:
            raw_cur.execute(
                """
                CREATE TEMP TABLE _seg_keep (
                    symbol TEXT NOT NULL,
                    report_date DATE NOT NULL,
                    dimension_type TEXT NOT NULL,
                    member_key TEXT NOT NULL
                ) ON COMMIT DROP;
                """
            )
            execute_values(
                raw_cur,
                "INSERT INTO _seg_keep (symbol, report_date, dimension_type, member_key) VALUES %s",
                keep_keys,
                page_size=1000,
            )
            raw_cur.execute(
                """
                DELETE FROM company_segments cs
                USING (SELECT DISTINCT symbol, report_date, dimension_type FROM _seg_keep) b
                WHERE cs.symbol = b.symbol
                  AND cs.report_date = b.report_date
                  AND cs.dimension_type = b.dimension_type
                  AND NOT EXISTS (
                      SELECT 1 FROM _seg_keep k
                      WHERE k.symbol = cs.symbol
                        AND k.report_date = cs.report_date
                        AND k.dimension_type = cs.dimension_type
                        AND k.member_key = cs.member_key
                  );
                """
            )
            deleted = raw_cur.rowcount or 0
            changed = execute_values(raw_cur, upsert_sql, values, template=tmpl, page_size=500, fetch=True)
            return len(changed), deleted
        finally:
            raw_cur.close()


def fmt_b(val: float | None) -> str:
    if val is None:
        return "   N/A"
    return f"${val / 1e9:6.2f}B"


def print_symbol_summary(symbol: str, rows: list[dict], fund_fy_map: dict[date, dict]):
    print(f"\n==================== {symbol} ====================")
    if not rows:
        print("  (no segment records extracted)")
        return

    for dim in ("operating_segment", "product", "geography"):
        dim_rows = [r for r in rows if r["dimension_type"] == dim]
        if not dim_rows:
            continue
        latest_rd = max(r["report_date"] for r in dim_rows)
        years_cnt = len({r["report_date"] for r in dim_rows})
        latest_rows = [r for r in dim_rows if r["report_date"] == latest_rd]
        recon = latest_rows[0]["reconciled"]
        diff_pct = latest_rows[0]["recon_diff_pct"]
        f_ref = match_fund_row(latest_rd, fund_fy_map)
        f_rev = f_ref["revenue"] if f_ref else None
        p_metric = next((r["profit_metric"] for r in latest_rows if r["profit_metric"]), None)

        diff_str = f"{diff_pct * 100:.2f}%" if diff_pct is not None else "N/A"
        status = "OK" if recon else "CHECK"
        print(
            f"  [{dim.upper()}] latest={latest_rd} ({years_cnt} FYs) | "
            f"FundRev={fmt_b(f_rev)} | Recon={status} (diff={diff_str})"
            + (f" | ProfitBasis={p_metric}" if p_metric else "")
        )
        for r in latest_rows:
            tag_rec = " [REC]" if r["is_reconciling"] else ""
            margin = ""
            if r["revenue"] and r["profit"] is not None and r["revenue"] > 0:
                margin = f" | Margin={r['profit'] / r['revenue'] * 100:5.1f}%"
            print(
                f"    - {r['segment_name'][:36]:<36}{tag_rec:<6} "
                f"Rev={fmt_b(r['revenue'])} | Prof={fmt_b(r['profit'])}{margin}"
            )


def main():
    parser = argparse.ArgumentParser(description="Extract SEC 10-K XBRL segments (Operating, Product, Geography).")
    parser.add_argument("--pilot", action="store_true", help="Run on 10 diverse pilot companies.")
    parser.add_argument("--top50", action="store_true", help="Run on top 50 S&P 100 companies by latest market cap.")
    parser.add_argument("--sp100", action="store_true", help="Run on all S&P 100 companies in the companies table.")
    parser.add_argument("--symbols", nargs="+", help="Specific ticker symbols.")
    parser.add_argument("--max-filings", type=int, default=3, help="Number of recent 10-K filings per symbol (default: 3).")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent SEC workers (default: 4).")
    parser.add_argument("--save", action="store_true", help="Persist extracted rows to Neon company_segments table.")
    parser.add_argument("--dry-run", action="store_true", help="Print summary without writing to DB.")
    parser.add_argument("--quiet", action="store_true", help="Print compact coverage table instead of per-symbol detail.")
    parser.add_argument("--force", action="store_true", help="Re-download and re-parse even if latest 10-K is already saved.")
    args = parser.parse_args()

    engine = get_engine()

    with engine.connect() as conn:
        if args.symbols:
            syms = [s.upper() for s in args.symbols]
            comp_rows = conn.execute(
                text("SELECT symbol, cik FROM companies WHERE symbol = ANY(:s) AND cik IS NOT NULL ORDER BY symbol;"),
                {"s": syms},
            ).fetchall()
        elif args.sp100:
            comp_rows = conn.execute(
                text(
                    """
                    SELECT c.symbol, c.cik
                    FROM companies c
                    LEFT JOIN LATERAL (
                        SELECT market_cap FROM fundamental_ratios fr
                        WHERE fr.symbol = c.symbol
                        ORDER BY fr.calc_date DESC
                        LIMIT 1
                    ) lr ON TRUE
                    WHERE c.cik IS NOT NULL
                    ORDER BY lr.market_cap DESC NULLS LAST, c.symbol ASC;
                    """
                )
            ).fetchall()
        elif args.top50:
            comp_rows = conn.execute(
                text(
                    """
                    SELECT c.symbol, c.cik
                    FROM companies c
                    CROSS JOIN LATERAL (
                        SELECT market_cap FROM fundamental_ratios fr
                        WHERE fr.symbol = c.symbol
                        ORDER BY fr.calc_date DESC
                        LIMIT 1
                    ) lr
                    WHERE c.cik IS NOT NULL
                    ORDER BY lr.market_cap DESC NULLS LAST, c.symbol ASC
                    LIMIT 50;
                    """
                )
            ).fetchall()
        else:
            syms = PILOT_SYMBOLS
            comp_rows = conn.execute(
                text("SELECT symbol, cik FROM companies WHERE symbol = ANY(:s) AND cik IS NOT NULL ORDER BY symbol;"),
                {"s": syms},
            ).fetchall()

        target_syms = [r.symbol for r in comp_rows]
        cik_map = {r.symbol: r.cik for r in comp_rows}

        fy_rows = conn.execute(
            text(
                """
                SELECT symbol, report_date, revenue, operating_income
                FROM fundamentals
                WHERE symbol = ANY(:s) AND period = 'FY'
                ORDER BY symbol, report_date;
                """
            ),
            {"s": target_syms},
        ).mappings().all()

        existing_acc_map: dict[str, set[str]] = {s: set() for s in target_syms}
        has_seg_tbl = conn.execute(text("SELECT to_regclass('public.company_segments') IS NOT NULL;")).scalar()
        if has_seg_tbl and not args.force and not args.dry_run:
            acc_rows = conn.execute(
                text(
                    """
                    SELECT DISTINCT symbol, source_accession
                    FROM company_segments
                    WHERE symbol = ANY(:s) AND source_accession IS NOT NULL;
                    """
                ),
                {"s": target_syms},
            ).fetchall()
            for sym_a, acc_a in acc_rows:
                existing_acc_map.setdefault(sym_a, set()).add(acc_a)

    fund_map: dict[str, dict[date, dict]] = {s: {} for s in target_syms}
    for fr in fy_rows:
        fund_map[fr["symbol"]][fr["report_date"]] = {
            "revenue": float(fr["revenue"]) if fr["revenue"] is not None else None,
            "operating_income": float(fr["operating_income"]) if fr["operating_income"] is not None else None,
        }

    print(
        f"Fetching 10-K XBRL segments for {len(target_syms)} symbols "
        f"(max_filings={args.max_filings}, workers={max(1, min(args.workers, 4))}, force={args.force})...",
        flush=True,
    )
    t0 = time.monotonic()

    all_extracted: list[dict] = []
    errors: list[str] = []
    results_by_sym: dict[str, list[dict]] = {}
    skipped_syms: list[str] = []
    done_cnt = 0

    with ThreadPoolExecutor(max_workers=max(1, min(args.workers, 4))) as pool:
        futs = {
            pool.submit(
                process_symbol,
                sym,
                cik_map[sym],
                fund_map[sym],
                args.max_filings,
                existing_acc_map.get(sym),
                args.force or args.dry_run,
            ): sym
            for sym in target_syms
        }
        for fut in as_completed(futs):
            sym = futs[fut]
            done_cnt += 1
            try:
                s, rows, err, skipped = fut.result()
                if err:
                    errors.append(f"{s}: {err}")
                if skipped:
                    skipped_syms.append(s)
                else:
                    results_by_sym[s] = rows
                    all_extracted.extend(rows)
            except Exception as exc:
                errors.append(f"{sym}: {exc}")

            if done_cnt % 5 == 0 or done_cnt == len(target_syms):
                print(
                    f"  progress: {done_cnt}/{len(target_syms)} "
                    f"(elapsed={time.monotonic() - t0:.1f}s | rows={len(all_extracted)} | skipped={len(skipped_syms)})",
                    flush=True,
                )

    if not args.quiet:
        for sym in target_syms:
            if sym in results_by_sym:
                print_symbol_summary(sym, results_by_sym[sym], fund_map[sym])

    processed_syms = [s for s in target_syms if s in results_by_sym]
    cov = {"operating_segment": [0, 0, 0], "product": [0, 0, 0], "geography": [0, 0, 0]}
    anomalies: list[str] = []

    for sym in processed_syms:
        srows = results_by_sym.get(sym, [])
        has_op = False
        for dim in ("operating_segment", "product", "geography"):
            drows = [r for r in srows if r["dimension_type"] == dim]
            if not drows:
                continue
            if dim == "operating_segment":
                has_op = True
            cov[dim][0] += 1
            latest_rd = max(r["report_date"] for r in drows)
            lrows = [r for r in drows if r["report_date"] == latest_rd]
            is_ok = bool(lrows[0]["reconciled"])
            has_prof = any(r["profit"] is not None for r in lrows)
            if is_ok:
                cov[dim][1] += 1
            if has_prof:
                cov[dim][2] += 1

            diff_pct = lrows[0]["recon_diff_pct"]
            diff_str = f"{diff_pct * 100:.1f}%" if diff_pct is not None else "N/A"
            if not is_ok:
                anomalies.append(f"  CHECK  {sym:<6} [{dim:<17}] latest={latest_rd} n={len(lrows)} diff={diff_str}")
            elif dim == "operating_segment" and not has_prof:
                anomalies.append(f"  NOPROF {sym:<6} [operating_segment] latest={latest_rd} n={len(lrows)} diff={diff_str}")

        if not has_op:
            anomalies.append(f"  NO_OP  {sym:<6} [operating_segment] (single-segment or custom axis)")

    elapsed = time.monotonic() - t0
    print(
        f"\n--- Extraction Complete in {elapsed:.1f}s | target={len(target_syms)} | "
        f"processed={len(processed_syms)} | skipped={len(skipped_syms)} | total_rows={len(all_extracted)} ---"
    )
    if processed_syms:
        for dim, (tot, rec_ok, prof_ok) in cov.items():
            print(f"  {dim:<18}: symbols={tot:>2}/{len(processed_syms)} | recon_OK={rec_ok:>2} | with_profit={prof_ok:>2}")

    if anomalies:
        print(f"\n--- Audit Flags ({len(anomalies)}) ---")
        for line in anomalies:
            print(line)

    if args.save and not args.dry_run:
        ensure_segments_schema(engine)
        changed, deleted = upsert_segments(engine, all_extracted)
        with engine.connect() as conn:
            db_size = conn.execute(text("SELECT pg_size_pretty(pg_database_size(current_database()));")).scalar()
            total_db_rows = conn.execute(text("SELECT COUNT(*) FROM company_segments;")).scalar()
        print(
            f"\nSaved to Neon company_segments -> changed={changed} | pruned={deleted} | "
            f"table_rows={total_db_rows} | Neon DB Size={db_size}"
        )
    else:
        print("\nDry-run mode (no database writes performed).")

    if errors:
        print("Errors:", errors)
        sys.exit(1)


if __name__ == "__main__":
    main()
