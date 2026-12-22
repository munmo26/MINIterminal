from datetime import date

from src.fetch_fundamentals_sec import (
    classify_duration,
    parse_sec_fundamentals,
    split_factor_for_fact,
)


def _dur_entry(start: str, end: str, filed: str, val: float, form: str, fp: str, fy: int):
    return {
        "start": start,
        "end": end,
        "filed": filed,
        "val": val,
        "form": form,
        "fp": fp,
        "fy": fy,
    }


def _inst_entry(end: str, filed: str, val: float, form: str, fp: str, fy: int):
    return {
        "end": end,
        "filed": filed,
        "val": val,
        "form": form,
        "fp": fp,
        "fy": fy,
    }


def test_fdx_shifted_comparative_quarter_does_not_overwrite_true_q1():
    """
    Regression test for Patch B (FDX fiscal calendar shift):
    Inside FY 2026-05-31, both true Q1 (2025-08-31, timely filed 2025-09-18, full balance sheet)
    and the restated comparative column (2025-09-30, filed 2026-10-28, no balance sheet)
    fall within the [240, 305] day gap for Q1.
    The parser must keep 2025-08-31 as Q1 and must NOT leak 2025-09-30 as an orphan row.
    """
    facts_json = {
        "facts": {
            "us-gaap": {
                "Revenues": {
                    "units": {
                        "USD": [
                            # Prior FY 2025-05-31
                            _dur_entry("2024-06-01", "2025-05-31", "2025-07-21", 87.9e9, "10-K", "FY", 2025),
                            # True Q1 2025-08-31 (filed timely in Sep 2025)
                            _dur_entry("2025-06-01", "2025-08-31", "2025-09-18", 22.244e9, "10-Q", "Q1", 2026),
                            # Shifted comparative Q1 2025-09-30 (appeared in 2026-10-28 10-Q, no balance sheet)
                            _dur_entry("2025-07-01", "2025-09-30", "2026-10-28", 22.100e9, "10-Q", "Q1", 2027),
                            # Q2, Q3, FY 2026-05-31
                            _dur_entry("2025-09-01", "2025-11-30", "2025-12-18", 23.469e9, "10-Q", "Q2", 2026),
                            _dur_entry("2025-12-01", "2026-02-28", "2026-03-19", 24.000e9, "10-Q", "Q3", 2026),
                            _dur_entry("2025-06-01", "2026-05-31", "2026-07-20", 94.720e9, "10-K", "FY", 2026),
                            # New-calendar Q1 2026-09-30 (filed timely 2026-10-28)
                            _dur_entry("2026-07-01", "2026-09-30", "2026-10-28", 22.855e9, "10-Q", "Q1", 2027),
                        ]
                    }
                },
                "NetIncomeLoss": {
                    "units": {
                        "USD": [
                            _dur_entry("2024-06-01", "2025-05-31", "2025-07-21", 4.10e9, "10-K", "FY", 2025),
                            _dur_entry("2025-06-01", "2025-08-31", "2025-09-18", 0.82e9, "10-Q", "Q1", 2026),
                            _dur_entry("2025-07-01", "2025-09-30", "2026-10-28", 0.80e9, "10-Q", "Q1", 2027),
                            _dur_entry("2025-09-01", "2025-11-30", "2025-12-18", 1.05e9, "10-Q", "Q2", 2026),
                            _dur_entry("2025-12-01", "2026-02-28", "2026-03-19", 1.15e9, "10-Q", "Q3", 2026),
                            _dur_entry("2025-06-01", "2026-05-31", "2026-07-20", 4.45e9, "10-K", "FY", 2026),
                            _dur_entry("2026-07-01", "2026-09-30", "2026-10-28", 0.90e9, "10-Q", "Q1", 2027),
                        ]
                    }
                },
                "Assets": {
                    "units": {
                        "USD": [
                            _inst_entry("2025-05-31", "2025-07-21", 87.627e9, "10-K", "FY", 2025),
                            _inst_entry("2025-08-31", "2025-09-18", 88.416e9, "10-Q", "Q1", 2026),
                            # Intentionally NO Assets for comparative 2025-09-30
                            _inst_entry("2025-11-30", "2025-12-18", 89.181e9, "10-Q", "Q2", 2026),
                            _inst_entry("2026-02-28", "2026-03-19", 94.733e9, "10-Q", "Q3", 2026),
                            _inst_entry("2026-05-31", "2026-07-20", 98.937e9, "10-K", "FY", 2026),
                            _inst_entry("2026-09-30", "2026-10-28", 92.926e9, "10-Q", "Q1", 2027),
                        ]
                    }
                },
                "StockholdersEquity": {
                    "units": {
                        "USD": [
                            _inst_entry("2025-05-31", "2025-07-21", 28.074e9, "10-K", "FY", 2025),
                            _inst_entry("2025-08-31", "2025-09-18", 27.771e9, "10-Q", "Q1", 2026),
                            _inst_entry("2025-11-30", "2025-12-18", 28.140e9, "10-Q", "Q2", 2026),
                            _inst_entry("2026-02-28", "2026-03-19", 29.804e9, "10-Q", "Q3", 2026),
                            _inst_entry("2026-05-31", "2026-07-20", 31.647e9, "10-K", "FY", 2026),
                            _inst_entry("2026-09-30", "2026-10-28", 34.568e9, "10-Q", "Q1", 2027),
                        ]
                    }
                },
            },
            "dei": {},
        }
    }

    rows = parse_sec_fundamentals(
        symbol="FDX",
        facts_json=facts_json,
        splits=[],
        sector="Industrials",
        sec_session=None,
        ciks=None,
        rate_limiter=None,
    )

    by_key = {(r["report_date"], r["period"]): r for r in rows}

    # True Q1 2025-08-31 must be retained with its full balance sheet and timely filing date
    assert (date(2025, 8, 31), "Q1") in by_key
    q1 = by_key[(date(2025, 8, 31), "Q1")]
    assert q1["filing_date"] == date(2025, 9, 18)
    assert q1["total_assets"] == 88.416e9
    assert q1["shareholders_equity"] == 27.771e9

    # Restated comparative 2025-09-30 must NOT appear anywhere
    assert all(r["report_date"] != date(2025, 9, 30) for r in rows)

    # New-calendar Q1 2026-09-30 must still be captured
    assert (date(2026, 9, 30), "Q1") in by_key
    assert by_key[(date(2026, 9, 30), "Q1")]["total_assets"] == 92.926e9


def test_classify_duration_and_split_factor():
    assert classify_duration(90) == "Q"
    assert classify_duration(182) == "YTD6"
    assert classify_duration(273) == "YTD9"
    assert classify_duration(365) == "FY"
    assert classify_duration(30) is None

    # 10-for-1 stock split on 2024-06-10: fact filed before split gets 10.0 factor; after split gets 1.0
    splits = [(date(2024, 6, 10), 10.0, "10:1", False)]
    assert split_factor_for_fact(date(2024, 5, 29), date(2024, 4, 28), splits) == 10.0
    assert split_factor_for_fact(date(2024, 8, 28), date(2024, 7, 28), splits) == 1.0
