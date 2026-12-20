import argparse
import math
import os
import random
import statistics
import xml.etree.ElementTree as ET
import sys
import threading
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone

import requests
from dotenv import load_dotenv
from psycopg2.extras import execute_values
from sqlalchemy import text

from src.config import LEGACY_CIKS, SP100_SYMBOLS, SYMBOLS
from src.db import get_engine

load_dotenv()

SEC_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"
SEC_SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik}.json"
SEC_ARCHIVE_BASE_URL = "https://www.sec.gov/Archives/edgar/data/{cik_int}/{acc_nodash}"
YAHOO_CHART_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
YAHOO_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
}

VALID_FORMS = {"10-K", "10-K/A", "10-Q", "10-Q/A"}
MIN_END_DATE = date(2019, 1, 1)
MAX_WORKERS = 4

DURATION_TAGS = {
    "revenue": (
        [
            "Revenues",
            "RegulatedAndUnregulatedOperatingRevenue",
            "RevenuesNetOfInterestExpense",
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "RevenueFromContractWithCustomerIncludingAssessedTax",
            "SalesRevenueNet",
            "SalesRevenueGoodsNet",
            "InterestAndDividendIncomeOperating",
        ],
        "USD",
    ),
    "revenue_fin": (
        [
            "RevenuesNetOfInterestExpense",
            "RevenueFromContractWithCustomerExcludingAssessedTax",
            "RevenueFromContractWithCustomerIncludingAssessedTax",
            "Revenues",
            "InterestAndDividendIncomeOperating",
        ],
        "USD",
    ),
    "net_income": (
        [
            "NetIncomeLoss",
            "NetIncomeLossAvailableToCommonStockholdersBasic",
            "ProfitLoss",
        ],
        "USD",
    ),
    "operating_income": (
        [
            "OperatingIncomeLoss",
        ],
        "USD",
    ),
    "pretax_income": (
        [
            "IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest",
            "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments",
        ],
        "USD",
    ),
    "interest_expense": (
        [
            "InterestExpense",
            "InterestExpenseNonoperating",
            "InterestExpenseDebt",
            "InterestAndDebtExpense",
        ],
        "USD",
    ),
    "da_combined": (
        [
            "DepreciationDepletionAndAmortization",
            "DepreciationAmortizationAndAccretionNet",
            "DepreciationAndAmortization",
            "OtherDepreciationAndAmortization",
        ],
        "USD",
    ),
    "depreciation": (
        [
            "Depreciation",
            "DepreciationNonproduction",
            "DepreciationExpenseOnReclassifiedAssets",
        ],
        "USD",
    ),
    "amortization": (
        [
            "AmortizationOfIntangibleAssets",
            "AdjustmentForAmortization",
        ],
        "USD",
    ),
    "depletion": (
        [
            "Depletion",
        ],
        "USD",
    ),
    "eps": (
        [
            "EarningsPerShareDiluted",
            "EarningsPerShareBasic",
        ],
        "USD/shares",
    ),
    "weighted_avg_shares": (
        [
            "WeightedAverageNumberOfDilutedSharesOutstanding",
            "WeightedAverageNumberOfSharesOutstandingBasic",
            "WeightedAverageNumberOfShareOutstandingBasicAndDiluted",
        ],
        "shares",
    ),
    "operating_cash_flow": (
        [
            "NetCashProvidedByUsedInOperatingActivities",
            "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
        ],
        "USD",
    ),
    "capex": (
        [
            "PaymentsToAcquirePropertyPlantAndEquipment",
            "PaymentsToAcquireProductiveAssets",
            "PaymentsToAcquireOtherPropertyPlantAndEquipment",
            "PaymentsToAcquireOtherProductiveAssets",
        ],
        "USD",
    ),
    "cost_of_revenue": (
        [
            "CostOfGoodsAndServicesSold",
            "CostOfRevenue",
            "CostOfGoodsAndServiceExcludingDepreciationDepletionAndAmortization",
            "CostOfGoodsSold",
        ],
        "USD",
    ),
    "gross_profit": (["GrossProfit"], "USD"),
    "income_tax_expense": (["IncomeTaxExpenseBenefit"], "USD"),
    "sga_expense": (
        [
            "SellingGeneralAndAdministrativeExpense",
            "GeneralAndAdministrativeExpense",
            "SellingAndMarketingExpense",
        ],
        "USD",
    ),
    "rd_expense": (
        [
            "ResearchAndDevelopmentExpense",
            "ResearchAndDevelopmentExpenseExcludingAcquiredInProcessCost",
        ],
        "USD",
    ),
    "common_dividends": (
        [
            "PaymentsOfDividendsCommonStock",
            "PaymentsOfDividends",
            "PaymentsOfOrdinaryDividends",
            "DividendsCommonStockCash",
            "DividendsCommonStock",
        ],
        "USD",
    ),
    "preferred_dividends": (
        [
            "DividendsPreferredStock",
            "PreferredStockDividendsIncomeStatementImpact",
            "DividendsPreferredStockCash",
            "PaymentsOfDividendsPreferredStockAndPreferenceStock",
        ],
        "USD",
    ),
}

INSTANT_TAGS = {
    "total_assets": (["Assets"], "USD"),
    "total_liabilities": (["Liabilities"], "USD"),
    "shareholders_equity": (
        [
            "StockholdersEquity",
            "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
            "PartnersCapital",
        ],
        "USD",
    ),
    "cash_and_equivalents": (
        [
            "CashAndCashEquivalentsAtCarryingValue",
            "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
            "CashAndDueFromBanks",
            "Cash",
        ],
        "USD",
    ),
    "lt_debt_noncurrent": (["LongTermDebtNoncurrent"], "USD"),
    "lt_debt_cap_lease": (["LongTermDebtAndCapitalLeaseObligations"], "USD"),
    "lt_debt_generic": (["LongTermDebt"], "USD"),
    "debt_current": (["DebtCurrent"], "USD"),
    "lt_debt_current": (["LongTermDebtCurrent"], "USD"),
    "lt_debt_cap_lease_current": (["LongTermDebtAndCapitalLeaseObligationsCurrent"], "USD"),
    "short_term_borrowings": (["ShortTermBorrowings"], "USD"),
    "other_st_borrowings": (["OtherShortTermBorrowings"], "USD"),
    "commercial_paper": (["CommercialPaper"], "USD"),
    "op_lease_total": (["OperatingLeaseLiability"], "USD"),
    "op_lease_current": (["OperatingLeaseLiabilityCurrent"], "USD"),
    "op_lease_noncurrent": (["OperatingLeaseLiabilityNoncurrent"], "USD"),
    "fin_lease_total": (["FinanceLeaseLiability", "CapitalLeaseObligations"], "USD"),
    "fin_lease_current": (["FinanceLeaseLiabilityCurrent", "CapitalLeaseObligationsCurrent"], "USD"),
    "fin_lease_noncurrent": (["FinanceLeaseLiabilityNoncurrent", "CapitalLeaseObligationsNoncurrent"], "USD"),
    "current_assets": (["AssetsCurrent"], "USD"),
    "current_liabilities": (["LiabilitiesCurrent"], "USD"),
    "short_term_investments": (
        [
            "ShortTermInvestments",
            "MarketableSecuritiesCurrent",
            "AvailableForSaleSecuritiesDebtSecuritiesCurrent",
            "OtherShortTermInvestments",
        ],
        "USD",
    ),
    "accounts_receivable": (
        [
            "AccountsReceivableNetCurrent",
            "ReceivablesNetCurrent",
            "AccountsNotesAndLoansReceivableNetCurrent",
            "AccountsReceivableNet",
        ],
        "USD",
    ),
    "inventory": (["InventoryNet", "Inventories"], "USD"),
    "net_ppe": (
        [
            "PropertyPlantAndEquipmentNet",
            "PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization",
        ],
        "USD",
    ),
    "retained_earnings": (
        [
            "RetainedEarningsAccumulatedDeficit",
        ],
        "USD",
    ),
}

CORE_FILING_TAGS = [
    "Revenues",
    "RevenuesNetOfInterestExpense",
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "RegulatedAndUnregulatedOperatingRevenue",
    "NetIncomeLoss",
    "NetIncomeLossAvailableToCommonStockholdersBasic",
    "ProfitLoss",
    "OperatingIncomeLoss",
    "Assets",
    "Liabilities",
    "StockholdersEquity",
    "CashAndCashEquivalentsAtCarryingValue",
]

_thread_local = threading.local()


class RateLimiter:
    """Thread-safe minimum-interval limiter to stay safely under SEC EDGAR 10 req/s cap."""

    def __init__(self, min_interval: float = 0.16):
        self.min_interval = min_interval
        self._lock = threading.Lock()
        self._next_allowed = 0.0

    def wait(self):
        with self._lock:
            now = time.monotonic()
            if now < self._next_allowed:
                sleep_for = self._next_allowed - now
                self._next_allowed += self.min_interval
            else:
                sleep_for = 0.0
                self._next_allowed = now + self.min_interval
        if sleep_for > 0:
            time.sleep(sleep_for)


def get_sec_headers() -> dict:
    ua = os.getenv("SEC_USER_AGENT", "").strip()
    if not ua or "@" not in ua:
        raise ValueError("SEC_USER_AGENT must be set in .env with a real email.")
    return {
        "User-Agent": ua,
        "Accept-Encoding": "gzip, deflate",
    }


def get_thread_sessions(sec_headers: dict) -> tuple[requests.Session, requests.Session]:
    sec_sess = getattr(_thread_local, "sec_session", None)
    if sec_sess is None:
        sec_sess = requests.Session()
        sec_sess.headers.update(sec_headers)
        _thread_local.sec_session = sec_sess

    yahoo_sess = getattr(_thread_local, "yahoo_session", None)
    if yahoo_sess is None:
        yahoo_sess = requests.Session()
        yahoo_sess.headers.update(YAHOO_HEADERS)
        _thread_local.yahoo_session = yahoo_sess

    return sec_sess, yahoo_sess


def _retry_sleep(resp, attempt: int):
    ra = resp.headers.get("Retry-After") if (resp is not None and hasattr(resp, "headers")) else None
    if ra and str(ra).strip().isdigit():
        delay = min(float(ra.strip()), 30.0)
    else:
        delay = (1.5 * (2 ** attempt)) * random.uniform(0.85, 1.25)
    time.sleep(delay)


def sec_get_json(
    session: requests.Session,
    url: str,
    rate_limiter: RateLimiter | None = None,
    timeout: int = 30,
    retries: int = 4,
) -> dict:
    last_exc = None
    for attempt in range(retries):
        if rate_limiter is not None:
            rate_limiter.wait()
        resp = None
        try:
            resp = session.get(url, timeout=timeout)
            if resp.status_code == 404:
                resp.raise_for_status()
            if resp.status_code in (403, 429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
            resp.raise_for_status()
            return resp.json()
        except requests.HTTPError as exc:
            if getattr(exc.response, "status_code", None) == 404:
                raise RuntimeError(f"SEC 404 Not Found ({url})") from None
            last_exc = exc
            if attempt < retries - 1:
                _retry_sleep(resp, attempt)
        except Exception as exc:
            last_exc = exc
            if attempt < retries - 1:
                _retry_sleep(resp, attempt)
    raise RuntimeError(f"SEC request failed ({url}): {last_exc}")


def sec_get_bytes(
    session: requests.Session,
    url: str,
    rate_limiter: RateLimiter | None = None,
    timeout: int = 45,
    retries: int = 4,
) -> bytes:
    last_exc = None
    for attempt in range(retries):
        if rate_limiter is not None:
            rate_limiter.wait()
        resp = None
        try:
            resp = session.get(url, timeout=timeout)
            if resp.status_code == 404:
                resp.raise_for_status()
            if resp.status_code in (403, 429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
            resp.raise_for_status()
            return resp.content
        except requests.HTTPError as exc:
            if getattr(exc.response, "status_code", None) == 404:
                raise RuntimeError(f"SEC 404 Not Found ({url})") from None
            last_exc = exc
            if attempt < retries - 1:
                _retry_sleep(resp, attempt)
        except Exception as exc:
            last_exc = exc
            if attempt < retries - 1:
                _retry_sleep(resp, attempt)
    raise RuntimeError(f"SEC bytes request failed ({url}): {last_exc}")


def parse_date(val) -> date | None:
    if not val:
        return None
    try:
        return date.fromisoformat(str(val).strip()[:10])
    except ValueError:
        return None


def classify_duration(days: int) -> str | None:
    if 330 <= days <= 385:
        return "FY"
    if 75 <= days <= 110:
        return "Q"
    if 165 <= days <= 200:
        return "YTD6"
    if 250 <= days <= 295:
        return "YTD9"
    return None


def is_spinoff_ratio(num: float, den: float) -> bool:
    if max(num, den) <= 50:
        return False
    ratio = num / den
    if ratio >= 1.5 and abs(ratio - round(ratio)) < 1e-3:
        return False
    if 0 < ratio <= 0.67 and abs((1.0 / ratio) - round(1.0 / ratio)) < 1e-3:
        return False
    return True


def fetch_yahoo_splits(session: requests.Session, symbol: str) -> list[tuple[date, float, str, bool]]:
    start_dt = datetime(2018, 1, 1, tzinfo=timezone.utc)
    end_dt = datetime.now(timezone.utc) + timedelta(days=1)

    url = YAHOO_CHART_URL.format(symbol=symbol)
    params = {
        "period1": int(start_dt.timestamp()),
        "period2": int(end_dt.timestamp()),
        "interval": "1d",
        "events": "splits",
    }

    last_exc = None
    for attempt in range(3):
        try:
            resp = session.get(url, params=params, timeout=15)
            if resp.status_code in (429, 500, 502, 503, 504):
                raise requests.HTTPError(f"HTTP {resp.status_code}", response=resp)
            resp.raise_for_status()
            data = resp.json()
            results = data.get("chart", {}).get("result") or []
            if not results:
                return []

            splits_dict = results[0].get("events", {}).get("splits") or {}
            splits = []
            for item in splits_dict.values():
                ts = item.get("date")
                num = item.get("numerator")
                den = item.get("denominator")
                if ts is None or not num or not den:
                    continue
                fnum, fden = float(num), float(den)
                ratio = fnum / fden
                if ratio <= 0:
                    continue
                s_date = datetime.fromtimestamp(int(ts), tz=timezone.utc).date()
                label = str(item.get("splitRatio") or f"{num}:{den}")
                splits.append((s_date, ratio, label, is_spinoff_ratio(fnum, fden)))

            return sorted(splits, key=lambda x: x[0])
        except Exception as exc:
            last_exc = exc
            if attempt < 2:
                time.sleep(1.0 * (attempt + 1) * random.uniform(0.85, 1.25))

    raise RuntimeError(f"Failed to fetch Yahoo splits for {symbol}: {last_exc}")


def split_factor_for_fact(
    filed_dt: date,
    end_dt: date,
    splits: list[tuple[date, float, str, bool]],
) -> float:
    factor = 1.0
    for s_date, ratio, _, spinoff in splits:
        if spinoff:
            if s_date > (end_dt + timedelta(days=45)):
                factor *= ratio
        else:
            if s_date > filed_dt:
                factor *= ratio
    return factor


def get_unit_facts(ns_dict: dict, tag: str, unit: str) -> list[dict]:
    tag_obj = ns_dict.get(tag)
    if not tag_obj:
        return []
    units = tag_obj.get("units", {})
    if unit in units:
        return units[unit]
    return []


def extract_duration_metric(
    us_gaap: dict,
    tags: list[str],
    unit: str,
    splits: list[tuple[date, float, str, bool]] | None = None,
    split_mode: str | None = None,
) -> dict[tuple[date, str], float]:
    best: dict[tuple[date, str], tuple[int, date, int, float]] = {}

    for priority, tag in enumerate(tags):
        for item in get_unit_facts(us_gaap, tag, unit):
            form = str(item.get("form", "")).upper()
            if form not in VALID_FORMS:
                continue

            start_dt = parse_date(item.get("start"))
            end_dt = parse_date(item.get("end"))
            filed_dt = parse_date(item.get("filed"))
            val = item.get("val")
            if start_dt is None or end_dt is None or filed_dt is None or val is None:
                continue
            if end_dt < MIN_END_DATE:
                continue

            bucket = classify_duration((end_dt - start_dt).days)
            if bucket is None:
                continue

            if bucket == "FY" and not form.startswith("10-K"):
                continue

            try:
                fval = float(val)
            except (TypeError, ValueError):
                continue

            if splits and split_mode:
                factor = split_factor_for_fact(filed_dt, end_dt, splits)
                if factor != 1.0:
                    if split_mode == "multiply":
                        fval = fval * factor
                    elif split_mode == "divide":
                        fval = fval / factor

            key = (end_dt, bucket)
            is_amended = 1 if form.endswith("/A") else 0
            cur = best.get(key)
            if cur is None or priority < cur[0] or (priority == cur[0] and (filed_dt, is_amended) > (cur[1], cur[2])):
                best[key] = (priority, filed_dt, is_amended, fval)

    return {k: v[3] for k, v in best.items()}


def extract_instant_metric(
    ns_dict: dict,
    tags: list[str],
    unit: str,
    splits: list[tuple[date, float, str, bool]] | None = None,
    split_mode: str | None = None,
) -> dict[date, float]:
    best: dict[date, tuple[int, date, int, float]] = {}

    for priority, tag in enumerate(tags):
        for item in get_unit_facts(ns_dict, tag, unit):
            form = str(item.get("form", "")).upper()
            if form not in VALID_FORMS:
                continue
            if item.get("start") is not None:
                continue

            end_dt = parse_date(item.get("end"))
            filed_dt = parse_date(item.get("filed"))
            val = item.get("val")
            if end_dt is None or filed_dt is None or val is None:
                continue
            if end_dt < MIN_END_DATE:
                continue

            try:
                fval = float(val)
            except (TypeError, ValueError):
                continue

            if splits and split_mode:
                factor = split_factor_for_fact(filed_dt, end_dt, splits)
                if factor != 1.0:
                    if split_mode == "multiply":
                        fval = fval * factor
                    elif split_mode == "divide":
                        fval = fval / factor

            is_amended = 1 if form.endswith("/A") else 0
            cur = best.get(end_dt)
            if cur is None or priority < cur[0] or (priority == cur[0] and (filed_dt, is_amended) > (cur[1], cur[2])):
                best[end_dt] = (priority, filed_dt, is_amended, fval)

    return {k: v[3] for k, v in best.items()}


def extract_filing_dates(
    us_gaap: dict,
) -> tuple[dict[date, date], dict[date, date], dict[date, date], dict[date, date]]:
    k_dates: dict[date, list[date]] = defaultdict(list)
    q_dates: dict[date, list[date]] = defaultdict(list)
    k_late: dict[date, list[date]] = defaultdict(list)
    q_late: dict[date, list[date]] = defaultdict(list)

    for tag in CORE_FILING_TAGS:
        for item in get_unit_facts(us_gaap, tag, "USD"):
            form = str(item.get("form", "")).upper()
            if form not in VALID_FORMS:
                continue

            end_dt = parse_date(item.get("end"))
            filed_dt = parse_date(item.get("filed"))
            if end_dt is None or filed_dt is None or end_dt < MIN_END_DATE:
                continue

            lag = (filed_dt - end_dt).days
            if lag < 0:
                continue

            if lag <= 180:
                if form.startswith("10-K"):
                    k_dates[end_dt].append(filed_dt)
                elif form.startswith("10-Q"):
                    q_dates[end_dt].append(filed_dt)
            else:
                if form.startswith("10-K"):
                    k_late[end_dt].append(filed_dt)
                elif form.startswith("10-Q"):
                    q_late[end_dt].append(filed_dt)

    return (
        {d: min(vals) for d, vals in k_dates.items()},
        {d: min(vals) for d, vals in q_dates.items()},
        {d: min(vals) for d, vals in k_late.items()},
        {d: min(vals) for d, vals in q_late.items()},
    )


def fetch_recent_submissions(
    session: requests.Session,
    cik: str,
    rate_limiter: RateLimiter | None = None,
) -> list[tuple[str, date, date, str]]:
    """Return list of (form, report_date, filing_date, accessionNumber) for recent 10-K/10-Q filings."""
    url = SEC_SUBMISSIONS_URL.format(cik=str(cik).zfill(10))
    data = sec_get_json(session, url, rate_limiter=rate_limiter, timeout=20)
    rec = data.get("filings", {}).get("recent", {})
    out: list[tuple[str, date, date, str]] = []
    for fm, rd, fd, acc in zip(
        rec.get("form", []),
        rec.get("reportDate", []),
        rec.get("filingDate", []),
        rec.get("accessionNumber", []),
    ):
        form = str(fm or "").upper()
        if form not in VALID_FORMS:
            continue
        r_dt = parse_date(rd)
        f_dt = parse_date(fd)
        if r_dt is None or f_dt is None or r_dt < MIN_END_DATE or not acc:
            continue
        out.append((form, r_dt, f_dt, str(acc)))
    return out


def get_companyfacts_max_dates(facts_json: dict) -> tuple[date | None, date | None]:
    us_gaap = facts_json.get("facts", {}).get("us-gaap", {})
    max_end: date | None = None
    max_filed: date | None = None
    for tag in CORE_FILING_TAGS:
        for item in get_unit_facts(us_gaap, tag, "USD"):
            if str(item.get("form", "")).upper() not in VALID_FORMS:
                continue
            end_dt = parse_date(item.get("end"))
            filed_dt = parse_date(item.get("filed"))
            if end_dt is not None and (max_end is None or end_dt > max_end):
                max_end = end_dt
            if filed_dt is not None and (max_filed is None or filed_dt > max_filed):
                max_filed = filed_dt
    return max_end, max_filed


def _split_xml_tag(tag: str) -> tuple[str, str]:
    if tag.startswith("{") and "}" in tag:
        uri, local = tag[1:].split("}", 1)
        return uri, local
    return "", tag


def _decimals_rank(dec_str: str | None) -> int:
    if not dec_str:
        return -999
    s = dec_str.strip().upper()
    if s == "INF":
        return 100
    try:
        return int(s)
    except ValueError:
        return -999


def parse_xbrl_instance_xml(
    xml_bytes: bytes,
    form: str,
    filing_date: date,
    report_date: date,
    expected_cik: str,
) -> dict:
    """Extract consolidated (non-dimensional) us-gaap and dei facts from an SEC *_htm.xml instance."""
    target_us_gaap: set[str] = set(CORE_FILING_TAGS)
    for tags, _ in DURATION_TAGS.values():
        target_us_gaap.update(tags)
    for tags, _ in INSTANT_TAGS.values():
        target_us_gaap.update(tags)
    target_dei = {"EntityCommonStockSharesOutstanding"}

    expected_cik_int = int(str(expected_cik))
    root = ET.fromstring(xml_bytes)

    contexts: dict[str, tuple[str, date | None, date | None]] = {}
    units: dict[str, str] = {}

    for child in root:
        _, local = _split_xml_tag(child.tag)
        if local == "context":
            ctx_id = child.attrib.get("id")
            if not ctx_id:
                continue
            has_dim = False
            cik_ok = True
            start_dt: date | None = None
            end_dt: date | None = None
            kind = ""

            for sub in child:
                _, slocal = _split_xml_tag(sub.tag)
                if slocal == "entity":
                    for esub in sub:
                        _, elocal = _split_xml_tag(esub.tag)
                        if elocal == "segment" and len(esub) > 0:
                            has_dim = True
                        elif elocal == "identifier" and esub.text:
                            id_txt = esub.text.strip()
                            if id_txt.isdigit() and int(id_txt) != expected_cik_int:
                                cik_ok = False
                elif slocal == "scenario" and len(sub) > 0:
                    has_dim = True
                elif slocal == "period":
                    for psub in sub:
                        _, plocal = _split_xml_tag(psub.tag)
                        if plocal == "instant":
                            kind = "instant"
                            end_dt = parse_date(psub.text)
                        elif plocal == "startDate":
                            kind = "duration"
                            start_dt = parse_date(psub.text)
                        elif plocal == "endDate":
                            kind = "duration"
                            end_dt = parse_date(psub.text)

            if not has_dim and cik_ok and kind and end_dt is not None and (kind == "instant" or start_dt is not None):
                contexts[ctx_id] = (kind, start_dt, end_dt)

        elif local == "unit":
            u_id = child.attrib.get("id")
            if not u_id:
                continue
            measures = []
            num_m = []
            den_m = []
            for sub in child:
                _, slocal = _split_xml_tag(sub.tag)
                if slocal == "measure" and sub.text:
                    measures.append(sub.text.strip().lower())
                elif slocal == "divide":
                    for dsub in sub:
                        _, dlocal = _split_xml_tag(dsub.tag)
                        if dlocal == "unitNumerator":
                            for m in dsub:
                                if _split_xml_tag(m.tag)[1] == "measure" and m.text:
                                    num_m.append(m.text.strip().lower())
                        elif dlocal == "unitDenominator":
                            for m in dsub:
                                if _split_xml_tag(m.tag)[1] == "measure" and m.text:
                                    den_m.append(m.text.strip().lower())

            if len(measures) == 1:
                m0 = measures[0]
                if m0 == "usd" or m0.endswith(":usd"):
                    units[u_id] = "USD"
                elif m0 == "shares" or m0.endswith(":shares"):
                    units[u_id] = "shares"
            elif len(num_m) == 1 and len(den_m) == 1:
                n0, d0 = num_m[0], den_m[0]
                if (n0 == "usd" or n0.endswith(":usd")) and (d0 == "shares" or d0.endswith(":shares")):
                    units[u_id] = "USD/shares"

    # Keep highest-precision fact per (ns, tag, unit, start_dt, end_dt) for this filing's own period
    best: dict[tuple[str, str, str, date | None, date], tuple[int, float]] = {}

    for child in root:
        uri, local = _split_xml_tag(child.tag)
        if "fasb.org/us-gaap/" in uri and local in target_us_gaap:
            ns = "us-gaap"
        elif "xbrl.sec.gov/dei/" in uri and local in target_dei:
            ns = "dei"
        else:
            continue

        if any(k.endswith("}nil") and str(v).strip().lower() in ("true", "1") for k, v in child.attrib.items()):
            continue

        ctx_ref = child.attrib.get("contextRef")
        unit_ref = child.attrib.get("unitRef")
        if not ctx_ref or not unit_ref:
            continue
        ctx = contexts.get(ctx_ref)
        unit_name = units.get(unit_ref)
        if ctx is None or unit_name is None:
            continue

        kind, start_dt, end_dt = ctx
        if end_dt is None:
            continue
        if ns == "us-gaap":
            if abs((end_dt - report_date).days) > 15:
                continue
        else:
            if not ((report_date - timedelta(days=15)) <= end_dt <= (filing_date + timedelta(days=5))):
                continue

        if not child.text or not child.text.strip():
            continue
        try:
            fval = float(child.text.strip())
        except ValueError:
            continue
        if not math.isfinite(fval):
            continue

        rank = _decimals_rank(child.attrib.get("decimals"))
        key = (ns, local, unit_name, start_dt if kind == "duration" else None, end_dt)
        cur = best.get(key)
        if cur is None or rank > cur[0]:
            best[key] = (rank, fval)

    mini: dict = {"facts": {"us-gaap": {}, "dei": {}}}
    for (ns, local, unit_name, start_dt, end_dt), (_, fval) in best.items():
        tag_entry = mini["facts"][ns].setdefault(local, {"units": {}})
        item = {
            "end": end_dt.isoformat(),
            "val": fval,
            "form": form,
            "filed": filing_date.isoformat(),
        }
        if start_dt is not None:
            item["start"] = start_dt.isoformat()
        tag_entry["units"].setdefault(unit_name, []).append(item)

    return mini


def fetch_supplemental_xbrl_facts(
    session: requests.Session,
    cik: str,
    recent_subs: list[tuple[str, date, date, str]],
    cf_max_end: date | None,
    cf_max_filed: date | None = None,
    rate_limiter: RateLimiter | None = None,
) -> tuple[list[dict], int]:
    """Fetch and parse *_htm.xml for recent 10-K/10-Q filings absent from SEC companyfacts."""
    if cf_max_end is None or not recent_subs:
        return [], 0

    lagging = [
        (fm, r_dt, f_dt, acc)
        for fm, r_dt, f_dt, acc in recent_subs
        if r_dt > (cf_max_end + timedelta(days=5))
        or (r_dt >= (cf_max_end - timedelta(days=5)) and cf_max_filed is not None and f_dt > cf_max_filed)
    ]
    if not lagging:
        return [], 0

    lagging.sort(key=lambda x: (x[1], x[2]))
    lagging = lagging[:8]
    cik_int = int(str(cik))
    extra_facts: list[dict] = []

    for fm, r_dt, f_dt, acc in lagging:
        acc_nodash = acc.replace("-", "")
        base = SEC_ARCHIVE_BASE_URL.format(cik_int=cik_int, acc_nodash=acc_nodash)
        idx_json = sec_get_json(session, f"{base}/index.json", rate_limiter=rate_limiter, timeout=20)
        items = idx_json.get("directory", {}).get("item", [])
        xml_name = next((it.get("name") for it in items if str(it.get("name", "")).endswith("_htm.xml")), None)
        if not xml_name:
            continue
        xml_bytes = sec_get_bytes(session, f"{base}/{xml_name}", rate_limiter=rate_limiter, timeout=45)
        mini = parse_xbrl_instance_xml(xml_bytes, fm, f_dt, r_dt, cik)
        extra_facts.append(mini)

    return extra_facts, len(extra_facts)


def fetch_submission_filing_dates(
    session: requests.Session,
    ciks: list[str],
    rate_limiter: RateLimiter | None = None,
) -> tuple[dict[date, date], dict[date, date]]:
    k_sub: dict[date, list[date]] = defaultdict(list)
    q_sub: dict[date, list[date]] = defaultdict(list)

    for cik in ciks:
        url = SEC_SUBMISSIONS_URL.format(cik=str(cik).zfill(10))
        try:
            data = sec_get_json(session, url, rate_limiter=rate_limiter, timeout=20)
        except Exception:
            continue
        rec = data.get("filings", {}).get("recent", {})
        for fm, fd, rd in zip(
            rec.get("form", []),
            rec.get("filingDate", []),
            rec.get("reportDate", []),
        ):
            form = str(fm or "").upper()
            if form not in VALID_FORMS:
                continue
            r_dt = parse_date(rd)
            f_dt = parse_date(fd)
            if r_dt is None or f_dt is None or r_dt < MIN_END_DATE or f_dt < r_dt:
                continue
            if form.startswith("10-K"):
                k_sub[r_dt].append(f_dt)
            elif form.startswith("10-Q"):
                q_sub[r_dt].append(f_dt)

    return (
        {d: min(vals) for d, vals in k_sub.items()},
        {d: min(vals) for d, vals in q_sub.items()},
    )


def match_nearest_date(target: date, mapping: dict[date, date], max_days: int = 10) -> date | None:
    if not mapping:
        return None
    if target in mapping:
        return mapping[target]
    closest = min(mapping.keys(), key=lambda d: abs((d - target).days))
    if abs((closest - target).days) <= max_days:
        return mapping[closest]
    return None


def extract_quarter_fp_hints(us_gaap: dict) -> dict[date, tuple[int, str]]:
    hints: dict[date, tuple[date, int, str]] = {}
    for tag in ("Revenues", "RevenuesNetOfInterestExpense", "RevenueFromContractWithCustomerExcludingAssessedTax", "NetIncomeLoss"):
        for item in get_unit_facts(us_gaap, tag, "USD"):
            form = str(item.get("form", "")).upper()
            if not form.startswith("10-Q"):
                continue
            fp = str(item.get("fp", "")).upper()
            if fp not in ("Q1", "Q2", "Q3"):
                continue
            end_dt = parse_date(item.get("end"))
            filed_dt = parse_date(item.get("filed")) or date(1900, 1, 1)
            if end_dt is None or end_dt < MIN_END_DATE:
                continue
            fy = item.get("fy")
            try:
                fy_int = int(fy) if fy is not None else end_dt.year
            except (TypeError, ValueError):
                fy_int = end_dt.year
            cur = hints.get(end_dt)
            if cur is None or filed_dt > cur[0]:
                hints[end_dt] = (filed_dt, fy_int, fp)
    return {dt: (fy, fp) for dt, (_, fy, fp) in hints.items()}


def compute_debt_breakdown(inst: dict[str, dict[date, float]], dt: date) -> tuple[float | None, float]:
    lt_noncurr = inst["lt_debt_noncurrent"].get(dt)
    lt_cap_lease = inst["lt_debt_cap_lease"].get(dt)
    lt_generic = inst["lt_debt_generic"].get(dt)

    debt_curr = inst["debt_current"].get(dt)
    lt_curr = inst["lt_debt_current"].get(dt)
    lt_cap_curr = inst["lt_debt_cap_lease_current"].get(dt)
    st_borr = inst["short_term_borrowings"].get(dt)
    other_st_borr = inst["other_st_borrowings"].get(dt)
    cp = inst["commercial_paper"].get(dt)

    # ShortTermBorrowings already includes CommercialPaper; only add cp when OtherShortTermBorrowings is used
    st_pieces = [st_borr] if st_borr is not None else [x for x in (other_st_borr, cp) if x is not None]

    used_cap_lease_curr = False
    if debt_curr is not None:
        current_part = debt_curr
    else:
        if lt_curr is not None:
            curr_lt_piece = lt_curr
        elif lt_cap_curr is not None:
            curr_lt_piece = lt_cap_curr
            used_cap_lease_curr = True
        else:
            curr_lt_piece = None
        pieces = ([curr_lt_piece] if curr_lt_piece is not None else []) + st_pieces
        current_part = sum(pieces) if pieces else None

    used_cap_lease_lt = False
    lt_fin_part = 0.0
    if lt_noncurr is not None:
        fin_debt = lt_noncurr + (current_part or 0.0)
        lt_fin_part = lt_noncurr
    elif lt_cap_lease is not None:
        fin_debt = lt_cap_lease + (current_part or 0.0)
        lt_fin_part = lt_cap_lease
        used_cap_lease_lt = True
    elif lt_generic is not None:
        extra = sum(st_pieces) if st_pieces else 0.0
        fin_debt = lt_generic + extra
        lt_fin_part = lt_generic
    elif current_part is not None:
        fin_debt = current_part
    else:
        fin_debt = None

    op_total = inst["op_lease_total"].get(dt)
    op_curr = inst["op_lease_current"].get(dt)
    op_noncurr = inst["op_lease_noncurrent"].get(dt)
    if op_total is not None:
        op_lease = op_total
    elif op_curr is not None or op_noncurr is not None:
        op_lease = (op_curr or 0.0) + (op_noncurr or 0.0)
    else:
        op_lease = None

    fl_total = inst["fin_lease_total"].get(dt)
    fl_curr = inst["fin_lease_current"].get(dt)
    fl_noncurr = inst["fin_lease_noncurrent"].get(dt)

    if used_cap_lease_lt and used_cap_lease_curr:
        fin_lease = None
    elif used_cap_lease_lt:
        fin_lease = fl_curr
    elif used_cap_lease_curr:
        fin_lease = fl_noncurr
    else:
        if fl_total is not None:
            fin_lease = fl_total
        elif fl_curr is not None or fl_noncurr is not None:
            fin_lease = (fl_curr or 0.0) + (fl_noncurr or 0.0)
        else:
            fin_lease = None

    parts = [x for x in (fin_debt, op_lease, fin_lease) if x is not None]
    if not parts:
        return None, 0.0
    return sum(parts), lt_fin_part


def compute_total_debt(inst: dict[str, dict[date, float]], dt: date) -> float | None:
    tot, _ = compute_debt_breakdown(inst, dt)
    return tot


def normalize_shares(
    symbol: str,
    shares: float | None,
    r_date: date,
    net_income: float | None,
    eps: float | None,
    dei_shares: dict[date, float],
    dei_median: float | None,
    allow_implied: bool = True,
) -> float | None:
    if symbol == "BRK-B":
        if shares is not None and shares > 0:
            if 5e5 <= shares <= 5e6:
                return shares * 1500.0
            return shares
        return None

    nearest_dei = None
    if dei_shares:
        closest_dt = min(dei_shares.keys(), key=lambda d: abs((d - r_date).days))
        if abs((closest_dt - r_date).days) <= 60:
            nearest_dei = dei_shares[closest_dt]

    implied_shares = None
    if (
        allow_implied
        and net_income is not None
        and eps is not None
        and abs(eps) >= 0.10
        and (net_income * eps) > 0
    ):
        implied_shares = abs(net_income / eps)

    ref = nearest_dei or implied_shares or dei_median

    if shares is not None and shares > 0:
        if ref is not None and ref > 0:
            ratio = ref / shares
            if 5e5 <= ratio <= 2e6:
                return shares * 1e6
            if 5e2 <= ratio <= 2e3:
                return shares * 1e3
        return shares

    if nearest_dei is not None and nearest_dei > 0:
        return nearest_dei
    if implied_shares is not None and implied_shares > 0:
        return implied_shares
    return None


def fetch_company_facts(
    session: requests.Session,
    cik: str,
    rate_limiter: RateLimiter | None = None,
) -> dict:
    url = SEC_FACTS_URL.format(cik=str(cik).zfill(10))
    return sec_get_json(session, url, rate_limiter=rate_limiter, timeout=30)


def merge_facts_json(facts_list: list[dict]) -> dict:
    merged: dict = {"facts": {}}
    for fj in facts_list:
        for ns, ns_dict in fj.get("facts", {}).items():
            target_ns = merged["facts"].setdefault(ns, {})
            for tag, tag_obj in ns_dict.items():
                target_tag = target_ns.setdefault(tag, {"units": {}})
                target_units = target_tag.setdefault("units", {})
                for unit, items in tag_obj.get("units", {}).items():
                    target_units.setdefault(unit, []).extend(items)
    return merged


def parse_sec_fundamentals(
    symbol: str,
    facts_json: dict,
    splits: list[tuple[date, float, str, bool]],
    sector: str = "",
    sec_session: requests.Session | None = None,
    ciks: list[str] | None = None,
    rate_limiter: RateLimiter | None = None,
) -> list[dict]:
    facts = facts_json.get("facts", {})
    us_gaap = facts.get("us-gaap", {})
    dei = facts.get("dei", {})
    if not us_gaap:
        return []

    is_financial = sector.strip().lower() == "financials"

    dur = {}
    for name, (tags, unit) in DURATION_TAGS.items():
        if name == "revenue_fin":
            continue
        if name == "revenue" and is_financial:
            dur[name] = extract_duration_metric(us_gaap, DURATION_TAGS["revenue_fin"][0], unit)
        elif name == "weighted_avg_shares":
            dur[name] = extract_duration_metric(us_gaap, tags, unit, splits=splits, split_mode="multiply")
        elif name == "eps":
            dur[name] = extract_duration_metric(us_gaap, tags, unit, splits=splits, split_mode="divide")
        else:
            dur[name] = extract_duration_metric(us_gaap, tags, unit)

    inst = {
        name: extract_instant_metric(us_gaap, tags, unit)
        for name, (tags, unit) in INSTANT_TAGS.items()
    }

    dei_shares = extract_instant_metric(
        dei,
        ["EntityCommonStockSharesOutstanding"],
        "shares",
        splits=splits,
        split_mode="multiply",
    )
    dei_pos = [v for v in dei_shares.values() if v and v > 0]
    dei_median = statistics.median(dei_pos) if dei_pos else None

    k_filing, q_filing, k_late, q_late = extract_filing_dates(us_gaap)
    q_fp_hints = extract_quarter_fp_hints(us_gaap)

    fy_dates = sorted(
        {
            dt
            for metric in ("revenue", "net_income")
            for (dt, bucket) in dur[metric].keys()
            if bucket == "FY"
        }
    )

    fy_debt_info: dict[date, tuple[float | None, float]] = {
        fd: compute_debt_breakdown(inst, fd) for fd in fy_dates
    }

    raw_q_dates = sorted(
        {
            dt
            for metric in ("revenue", "net_income")
            for (dt, bucket) in dur[metric].keys()
            if bucket in ("Q", "YTD6", "YTD9")
        }
    )
    q_dates = [
        qd
        for qd in raw_q_dates
        if not any(abs((qd - fd).days) <= 15 for fd in fy_dates)
    ]

    fy_groups: list[dict] = []
    assigned_q_dates: set[date] = set()

    def _quarter_slot_score(qd: date, gap: int, target_gap: int) -> tuple[int, int, int, int]:
        fd = q_filing.get(qd)
        has_timely_fd = 1 if (fd is not None and 0 <= (fd - qd).days <= 120) else 0
        has_assets = 1 if inst["total_assets"].get(qd) is not None else 0
        has_equity = 1 if inst["shareholders_equity"].get(qd) is not None else 0
        return (has_timely_fd, has_assets, has_equity, -abs(gap - target_gap))

    def _assign_quarter_slot(
        slot_map: dict[str, date],
        slot_scores: dict[str, tuple[int, int, int, int]],
        slot: str,
        qd: date,
        gap: int,
        target_gap: int,
    ):
        score = _quarter_slot_score(qd, gap, target_gap)
        if slot not in slot_map or score > slot_scores[slot]:
            slot_map[slot] = qd
            slot_scores[slot] = score
        assigned_q_dates.add(qd)

    for i, fy_end in enumerate(fy_dates):
        prev_fy = fy_dates[i - 1] if i > 0 else (fy_end - timedelta(days=380))
        q_map: dict[str, date] = {}
        q_scores: dict[str, tuple[int, int, int, int]] = {}
        for qd in q_dates:
            if prev_fy < qd < fy_end:
                gap = (fy_end - qd).days
                if 240 <= gap <= 305:
                    _assign_quarter_slot(q_map, q_scores, "Q1", qd, gap, 273)
                elif 150 <= gap <= 215:
                    _assign_quarter_slot(q_map, q_scores, "Q2", qd, gap, 182)
                elif 60 <= gap <= 125:
                    _assign_quarter_slot(q_map, q_scores, "Q3", qd, gap, 91)
        fy_groups.append({"fy_end": fy_end, "quarters": q_map})

    if fy_dates:
        latest_fy = fy_dates[-1]
        in_prog: dict[str, date] = {}
        in_prog_scores: dict[str, tuple[int, int, int, int]] = {}
        for qd in q_dates:
            if qd > latest_fy:
                gap = (qd - latest_fy).days
                if 60 <= gap <= 125:
                    _assign_quarter_slot(in_prog, in_prog_scores, "Q1", qd, gap, 91)
                elif 150 <= gap <= 215:
                    _assign_quarter_slot(in_prog, in_prog_scores, "Q2", qd, gap, 182)
                elif 240 <= gap <= 305:
                    _assign_quarter_slot(in_prog, in_prog_scores, "Q3", qd, gap, 273)
        if in_prog:
            fy_groups.append({"fy_end": None, "quarters": in_prog})

    orphan_by_fy: dict[int, dict[str, date]] = defaultdict(dict)
    for qd in q_dates:
        if qd in assigned_q_dates:
            continue
        hint = q_fp_hints.get(qd)
        if hint:
            fy_yr, fp = hint
            orphan_by_fy[fy_yr][fp] = qd
        else:
            q_num = ((qd.month - 1) // 3) + 1
            if q_num in (1, 2, 3):
                orphan_by_fy[qd.year][f"Q{q_num}"] = qd
    for fy_yr in sorted(orphan_by_fy.keys()):
        fy_groups.append({"fy_end": None, "quarters": orphan_by_fy[fy_yr]})

    def get_balance_fields(dt: date, period: str) -> dict:
        assets = inst["total_assets"].get(dt)
        equity = inst["shareholders_equity"].get(dt)
        liab = inst["total_liabilities"].get(dt)
        if liab is None and assets is not None and equity is not None:
            liab = assets - equity

        total_debt, lt_part = compute_debt_breakdown(inst, dt)
        if period in ("Q1", "Q2", "Q3") and total_debt is not None:
            prev_fys = [fd for fd in fy_dates if 0 < (dt - fd).days <= 400]
            next_fys = [fd for fd in fy_dates if 0 < (fd - dt).days <= 400]
            if prev_fys:
                p_fd = max(prev_fys)
                p_tot, p_lt = fy_debt_info[p_fd]
                if p_tot is not None and p_tot > 0 and p_lt >= 0.30 * p_tot:
                    if next_fys:
                        n_fd = min(next_fys)
                        _, n_lt = fy_debt_info[n_fd]
                        if lt_part < 0.25 * p_lt and n_lt >= 0.50 * p_lt:
                            total_debt = None
                    else:
                        if lt_part < 0.15 * p_lt:
                            total_debt = None

        return {
            "total_assets": assets,
            "current_assets": inst["current_assets"].get(dt),
            "total_liabilities": liab,
            "current_liabilities": inst["current_liabilities"].get(dt),
            "shareholders_equity": equity,
            "total_debt": total_debt,
            "cash_and_equivalents": inst["cash_and_equivalents"].get(dt),
            "short_term_investments": inst["short_term_investments"].get(dt),
            "accounts_receivable": inst["accounts_receivable"].get(dt),
            "inventory": inst["inventory"].get(dt),
            "net_ppe": inst["net_ppe"].get(dt),
            "retained_earnings": inst["retained_earnings"].get(dt),
        }

    additive_metrics = [
        "revenue",
        "cost_of_revenue",
        "gross_profit",
        "net_income",
        "operating_income",
        "pretax_income",
        "income_tax_expense",
        "interest_expense",
        "da_combined",
        "depreciation",
        "amortization",
        "depletion",
        "sga_expense",
        "rd_expense",
        "operating_cash_flow",
        "capex",
        "common_dividends",
        "preferred_dividends",
    ]

    records: dict[tuple[date, str], dict] = {}

    for grp in fy_groups:
        fy_end = grp["fy_end"]
        q_map = grp["quarters"]
        q1_dt = q_map.get("Q1")
        q2_dt = q_map.get("Q2")
        q3_dt = q_map.get("Q3")

        flow_vals: dict[str, dict[str, float | None]] = {
            p: {} for p in ("Q1", "Q2", "Q3", "Q4", "FY")
        }

        for m in additive_metrics:
            md = dur[m]

            fy_v = md.get((fy_end, "FY")) if fy_end else None
            q1_v = md.get((q1_dt, "Q")) if q1_dt else None

            q2_v = md.get((q2_dt, "Q")) if q2_dt else None
            ytd6_v = md.get((q2_dt, "YTD6")) if q2_dt else None
            if q2_v is None and ytd6_v is not None and q1_v is not None:
                q2_v = ytd6_v - q1_v

            q3_v = md.get((q3_dt, "Q")) if q3_dt else None
            ytd9_v = md.get((q3_dt, "YTD9")) if q3_dt else None
            if q3_v is None and ytd9_v is not None:
                if ytd6_v is not None:
                    q3_v = ytd9_v - ytd6_v
                elif q1_v is not None and q2_v is not None:
                    q3_v = ytd9_v - q1_v - q2_v

            q4_direct = md.get((fy_end, "Q")) if fy_end else None
            if q4_direct is not None and fy_v is not None and abs(fy_v) > 0:
                prior_sum = ytd9_v
                if prior_sum is None and q1_v is not None and q2_v is not None and q3_v is not None:
                    prior_sum = q1_v + q2_v + q3_v
                if (
                    prior_sum is not None
                    and abs(q4_direct - fy_v) <= 0.01 * abs(fy_v)
                    and abs(prior_sum) >= 0.20 * abs(fy_v)
                ):
                    q4_direct = None

            q4_v = q4_direct
            if q4_v is None and fy_v is not None:
                if ytd9_v is not None:
                    q4_v = fy_v - ytd9_v
                elif q1_v is not None and q2_v is not None and q3_v is not None:
                    q4_v = fy_v - q1_v - q2_v - q3_v

            flow_vals["FY"][m] = fy_v
            flow_vals["Q1"][m] = q1_v
            flow_vals["Q2"][m] = q2_v
            flow_vals["Q3"][m] = q3_v
            flow_vals["Q4"][m] = q4_v

        def make_row(period: str, r_date: date | None, filing_dt: date | None):
            if r_date is None:
                return
            fv = flow_vals[period]
            if fv["revenue"] is None and fv["net_income"] is None:
                return

            if is_financial:
                ebit = None
                da_val = None
                ebitda = None
                cost_of_rev = None
                gross_profit = None
            else:
                da_val = fv["da_combined"]
                if da_val is None:
                    da_parts = [x for x in (fv["depreciation"], fv["amortization"], fv["depletion"]) if x is not None]
                    da_val = sum(da_parts) if da_parts else None

                ebit = fv["operating_income"]
                if ebit is None and fv["pretax_income"] is not None:
                    int_exp = fv["interest_expense"]
                    add_int = int_exp if (int_exp is not None and int_exp > 0) else 0.0
                    ebit = fv["pretax_income"] + add_int

                ebitda = (ebit + da_val) if (ebit is not None and da_val is not None) else None

                cost_of_rev = fv["cost_of_revenue"]
                gross_profit = fv["gross_profit"]
                if gross_profit is None and fv["revenue"] is not None and cost_of_rev is not None:
                    gross_profit = fv["revenue"] - cost_of_rev
                elif cost_of_rev is None and fv["revenue"] is not None and gross_profit is not None:
                    cost_of_rev = fv["revenue"] - gross_profit

            capex_raw = fv["capex"]
            capex = -abs(capex_raw) if capex_raw is not None else None

            direct_eps = None
            if period == "FY":
                raw_shares = dur["weighted_avg_shares"].get((r_date, "FY"))
                direct_eps = dur["eps"].get((r_date, "FY"))
                eps = direct_eps
            elif period == "Q4":
                raw_shares = (
                    dur["weighted_avg_shares"].get((r_date, "Q"))
                    or dur["weighted_avg_shares"].get((r_date, "FY"))
                )
                direct_eps = dur["eps"].get((r_date, "Q"))
                eps = direct_eps
                if eps is None:
                    fy_eps = dur["eps"].get((r_date, "FY"))
                    ytd9_eps = dur["eps"].get((q3_dt, "YTD9")) if q3_dt else None
                    if fy_eps is not None and ytd9_eps is not None:
                        eps = fy_eps - ytd9_eps
            else:
                raw_shares = (
                    dur["weighted_avg_shares"].get((r_date, "Q"))
                    or dur["weighted_avg_shares"].get((r_date, "YTD6"))
                    or dur["weighted_avg_shares"].get((r_date, "YTD9"))
                )
                direct_eps = dur["eps"].get((r_date, "Q"))
                eps = direct_eps

            shares = normalize_shares(
                symbol,
                raw_shares,
                r_date,
                fv["net_income"],
                direct_eps,
                dei_shares,
                dei_median,
                allow_implied=(direct_eps is not None),
            )

            if period == "Q4" and eps is None and fv["net_income"] is not None and shares and shares > 0:
                eps = fv["net_income"] / shares

            bal = get_balance_fields(r_date, period)
            records[(r_date, period)] = {
                "symbol": symbol,
                "report_date": r_date,
                "filing_date": filing_dt,
                "period": period,
                "revenue": fv["revenue"],
                "cost_of_revenue": cost_of_rev,
                "gross_profit": gross_profit,
                "operating_income": ebit,
                "pretax_income": fv["pretax_income"],
                "income_tax_expense": fv["income_tax_expense"],
                "interest_expense": fv["interest_expense"],
                "depreciation_amortization": da_val,
                "sga_expense": None if is_financial else fv["sga_expense"],
                "rd_expense": None if is_financial else fv["rd_expense"],
                "net_income": fv["net_income"],
                "ebitda": ebitda,
                "eps": eps,
                "weighted_avg_shares": shares,
                "total_assets": bal["total_assets"],
                "current_assets": None if is_financial else bal["current_assets"],
                "total_liabilities": bal["total_liabilities"],
                "current_liabilities": None if is_financial else bal["current_liabilities"],
                "shareholders_equity": bal["shareholders_equity"],
                "total_debt": bal["total_debt"],
                "cash_and_equivalents": bal["cash_and_equivalents"],
                "short_term_investments": None if is_financial else bal["short_term_investments"],
                "accounts_receivable": None if is_financial else bal["accounts_receivable"],
                "inventory": None if is_financial else bal["inventory"],
                "net_ppe": bal["net_ppe"],
                "retained_earnings": bal["retained_earnings"],
                "operating_cash_flow": fv["operating_cash_flow"],
                "capital_expenditure": capex,
                "common_dividends": fv["common_dividends"],
                "preferred_dividends": fv["preferred_dividends"],
            }

        if q1_dt:
            make_row("Q1", q1_dt, q_filing.get(q1_dt))
        if q2_dt:
            make_row("Q2", q2_dt, q_filing.get(q2_dt))
        if q3_dt:
            make_row("Q3", q3_dt, q_filing.get(q3_dt))
        if fy_end:
            f_dt = k_filing.get(fy_end)
            make_row("FY", fy_end, f_dt)
            make_row("Q4", fy_end, f_dt)

    missing_rows = [r for r in records.values() if r["filing_date"] is None]
    if missing_rows:
        k_sub, q_sub = {}, {}
        if sec_session is not None and ciks:
            try:
                k_sub, q_sub = fetch_submission_filing_dates(sec_session, ciks, rate_limiter=rate_limiter)
            except Exception as exc:
                print(f"{symbol}: warning -> submissions lookup failed: {exc}")

        for r in missing_rows:
            rd = r["report_date"]
            is_annual = r["period"] in ("FY", "Q4")
            fd = match_nearest_date(rd, k_sub if is_annual else q_sub, max_days=10)
            if fd is None:
                fd = match_nearest_date(rd, q_sub if is_annual else k_sub, max_days=10)
            if fd is None:
                fd = k_late.get(rd) if is_annual else q_late.get(rd)
            if fd is None:
                fd = q_late.get(rd) if is_annual else k_late.get(rd)
            r["filing_date"] = fd

    return sorted(records.values(), key=lambda r: (r["report_date"], r["period"]))


def upsert_fundamentals(conn, rows: list[dict]) -> int:
    if not rows:
        return 0

    all_cols = [
        "symbol", "report_date", "filing_date", "period",
        "revenue", "cost_of_revenue", "gross_profit", "operating_income",
        "pretax_income", "income_tax_expense", "interest_expense",
        "depreciation_amortization", "sga_expense", "rd_expense",
        "net_income", "ebitda", "eps", "weighted_avg_shares",
        "total_assets", "current_assets", "total_liabilities", "current_liabilities",
        "shareholders_equity", "total_debt", "cash_and_equivalents",
        "short_term_investments", "accounts_receivable", "inventory", "net_ppe", "retained_earnings",
        "operating_cash_flow", "capital_expenditure",
        "common_dividends", "preferred_dividends",
    ]
    protected = {"eps", "weighted_avg_shares", "total_debt"}
    update_cols = [c for c in all_cols if c not in ("symbol", "report_date", "period")]

    set_clauses = []
    where_clauses = []
    for col in update_cols:
        if col in protected:
            set_clauses.append(
                f"{col} = CASE WHEN '{col}' = ANY(fundamentals.patched_fields) THEN fundamentals.{col} ELSE EXCLUDED.{col} END"
            )
            where_clauses.append(
                f"(NOT ('{col}' = ANY(fundamentals.patched_fields)) AND fundamentals.{col} IS DISTINCT FROM EXCLUDED.{col})"
            )
        else:
            set_clauses.append(f"{col} = EXCLUDED.{col}")
            where_clauses.append(f"fundamentals.{col} IS DISTINCT FROM EXCLUDED.{col}")

    sql = f"""
        INSERT INTO fundamentals ({", ".join(all_cols)}, updated_at)
        VALUES %s
        ON CONFLICT (symbol, report_date, period) DO UPDATE SET
            {", ".join(set_clauses)},
            updated_at = NOW()
        WHERE {" OR ".join(where_clauses)}
        RETURNING 1;
    """
    values = [tuple(r.get(col) for col in all_cols) for r in rows]
    template = "(" + ", ".join(["%s"] * len(all_cols)) + ", NOW())"
    raw_cur = conn.connection.driver_connection.cursor()
    try:
        changed = execute_values(raw_cur, sql, values, template=template, page_size=500, fetch=True)
        return len(changed)
    finally:
        raw_cur.close()


def load_company_meta(conn, symbols: list[str]) -> dict[str, tuple[str, str]]:
    rows = conn.execute(
        text("SELECT symbol, cik, sector FROM companies WHERE symbol = ANY(:syms);"),
        {"syms": symbols},
    ).fetchall()
    return {r.symbol: (r.cik, r.sector or "") for r in rows}


def load_db_fund_state(conn, symbols: list[str]) -> dict[str, dict]:
    rows = conn.execute(
        text(
            """
            SELECT
                symbol,
                MAX(filing_date) AS max_filing_date,
                MAX(updated_at) AS max_updated_at,
                COUNT(*) AS row_cnt
            FROM fundamentals
            WHERE symbol = ANY(:syms)
            GROUP BY symbol;
            """
        ),
        {"syms": symbols},
    ).fetchall()
    return {
        r.symbol: {
            "max_filing_date": r.max_filing_date,
            "max_updated_at": r.max_updated_at,
            "row_cnt": int(r.row_cnt),
        }
        for r in rows
    }


def process_symbol_task(
    sym: str,
    primary_cik: str,
    sector: str,
    db_state: dict | None,
    sec_headers: dict,
    rate_limiter: RateLimiter,
    force: bool,
) -> tuple[str, str, list[dict], str]:
    """Return (status['SKIP'|'UPDATE'], symbol, rows, note)."""
    sec_sess, yahoo_sess = get_thread_sessions(sec_headers)
    splits = fetch_yahoo_splits(yahoo_sess, sym)

    recent_subs = fetch_recent_submissions(sec_sess, primary_cik, rate_limiter=rate_limiter)
    latest_sub_fd = max((f_dt for _, _, f_dt, _ in recent_subs), default=None)

    if (
        not force
        and db_state is not None
        and db_state["row_cnt"] >= 4
        and db_state["max_filing_date"] is not None
    ):
        latest_split_dt = splits[-1][0] if splits else None
        db_upd_dt = (
            db_state["max_updated_at"].date()
            if db_state["max_updated_at"] is not None
            else date(1900, 1, 1)
        )

        has_new_filing = (latest_sub_fd is None) or (latest_sub_fd > db_state["max_filing_date"])
        has_new_split = (latest_split_dt is not None) and (latest_split_dt >= db_upd_dt - timedelta(days=3))

        if not has_new_filing and not has_new_split:
            return "SKIP", sym, [], f"unchanged (latest filing: {db_state['max_filing_date']})"

    all_ciks = [primary_cik] + [
        c for c in LEGACY_CIKS.get(sym, []) if str(c).zfill(10) != str(primary_cik).zfill(10)
    ]

    facts_list = [fetch_company_facts(sec_sess, ck, rate_limiter=rate_limiter) for ck in all_ciks]
    facts = merge_facts_json(facts_list) if len(facts_list) > 1 else facts_list[0]

    cf_max_end, cf_max_filed = get_companyfacts_max_dates(facts)
    supp_facts, supp_cnt = fetch_supplemental_xbrl_facts(
        sec_sess,
        primary_cik,
        recent_subs,
        cf_max_end,
        cf_max_filed=cf_max_filed,
        rate_limiter=rate_limiter,
    )
    if supp_facts:
        facts = merge_facts_json([facts] + supp_facts)

    sec_rows = parse_sec_fundamentals(
        sym,
        facts,
        splits,
        sector=sector,
        sec_session=sec_sess,
        ciks=all_ciks,
        rate_limiter=rate_limiter,
    )

    fy_cnt = sum(1 for r in sec_rows if r["period"] == "FY")
    q_cnt = len(sec_rows) - fy_cnt
    null_fd = sum(1 for r in sec_rows if r["filing_date"] is None)
    extra = f" | legacy_ciks={len(all_ciks)-1}" if len(all_ciks) > 1 else ""
    if supp_cnt:
        extra += f" | xml_supp={supp_cnt}"
    warn = f" | WARN null_filing_date={null_fd}" if null_fd else ""
    return "UPDATE", sym, sec_rows, f"{len(sec_rows)} rows ({fy_cnt} FY, {q_cnt} Q){extra}{warn}"


def run(symbols: list[str], save: bool, force: bool = False):
    headers = get_sec_headers()
    engine = get_engine()

    with engine.begin() as conn:
        meta_map = load_company_meta(conn, symbols)
        db_states = load_db_fund_state(conn, symbols)

    rate_limiter = RateLimiter(min_interval=0.16)
    all_rows_to_save: list[dict] = []
    errors: list[str] = []
    skipped_cnt = 0
    updated_syms: list[str] = []

    valid_tasks = []
    for sym in symbols:
        meta = meta_map.get(sym)
        if not meta or not meta[0]:
            msg = f"{sym}: CIK not found in companies table"
            print(msg)
            errors.append(msg)
            continue
        valid_tasks.append((sym, meta[0], meta[1]))

    print(f"Checking {len(valid_tasks)} symbol(s) against SEC EDGAR (force={force}, workers={MAX_WORKERS})...")

    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as pool:
        futures = {
            pool.submit(
                process_symbol_task,
                sym,
                cik,
                sector,
                db_states.get(sym),
                headers,
                rate_limiter,
                force,
            ): sym
            for sym, cik, sector in valid_tasks
        }
        for fut in as_completed(futures):
            sym = futures[fut]
            try:
                status, _, sec_rows, note = fut.result()
                if status == "SKIP":
                    skipped_cnt += 1
                else:
                    updated_syms.append(sym)
                    all_rows_to_save.extend(sec_rows)
                    prefix = "saved" if save else "DRY-RUN"
                    print(f"  {sym}: {prefix} {note}.", flush=True)
            except Exception as exc:
                msg = f"{sym}: error -> {exc}"
                print(f"  {msg}", flush=True)
                errors.append(msg)

    changed_rows = 0
    if save and all_rows_to_save:
        with engine.begin() as conn:
            changed_rows = upsert_fundamentals(conn, all_rows_to_save)

    print("\n--- Run Complete ---")
    print(f"Updated symbols: {len(updated_syms)} | Skipped (no new SEC filing/split): {skipped_cnt}")
    if save:
        print(f"Total SEC rows checked: {len(all_rows_to_save)} | Actually inserted/modified: {changed_rows}")
    else:
        print("Mode: DRY-RUN (no database writes were made).")
    if errors:
        print(f"Errors ({len(errors)}):", errors)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Fetch SEC EDGAR XBRL fundamentals (FY + Q1-Q4).")
    parser.add_argument("--save", action="store_true", help="Write extracted rows to Neon fundamentals table.")
    parser.add_argument("--force", action="store_true", help="Force full companyfacts download even if no new filing.")
    parser.add_argument("--sp100", action="store_true", help="Run on full S&P 100 symbol list.")
    parser.add_argument("--symbols", nargs="+", help="Run only on specific ticker symbols.")
    args = parser.parse_args()

    if args.symbols:
        target_symbols = list(dict.fromkeys(s.upper() for s in args.symbols))
    elif args.sp100:
        target_symbols = SP100_SYMBOLS
    else:
        target_symbols = SYMBOLS
    run(target_symbols, save=args.save, force=args.force)


if __name__ == "__main__":
    main()