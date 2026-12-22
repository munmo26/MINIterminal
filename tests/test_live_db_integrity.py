import os
import pytest
from sqlalchemy import text

from src.db import get_engine

pytestmark = pytest.mark.live_db


def _require_db():
    if not os.getenv("DATABASE_URL"):
        pytest.skip("DATABASE_URL not set")
    return get_engine()


def test_live_zero_pit_violations_across_sp100():
    engine = _require_db()
    with engine.connect() as conn:
        viol = conn.execute(
            text(
                """
                SELECT COUNT(*)
                FROM fundamental_ratios fr
                JOIN fundamentals f
                  ON f.symbol = fr.symbol
                 AND f.report_date = fr.source_report_date
                 AND ((fr.basis = 'FY' AND f.period = 'FY') OR (fr.basis = 'TTM' AND f.period <> 'FY'))
                WHERE COALESCE(f.filing_date, f.report_date) > fr.calc_date;
                """
            )
        ).scalar()
    assert viol == 0


def test_live_fdx_q1_integrity_and_zero_null_roa():
    engine = _require_db()
    with engine.connect() as conn:
        stale = conn.execute(
            text(
                "SELECT COUNT(*) FROM fundamentals "
                "WHERE symbol = 'FDX' AND report_date = DATE '2025-09-30' AND period = 'Q1';"
            )
        ).scalar()
        true_q1_assets = conn.execute(
            text(
                "SELECT total_assets FROM fundamentals "
                "WHERE symbol = 'FDX' AND report_date = DATE '2025-08-31' AND period = 'Q1';"
            )
        ).scalar()
        null_roa = conn.execute(
            text(
                "SELECT COUNT(*) FROM fundamental_metrics "
                "WHERE symbol = 'FDX' AND report_date >= DATE '2025-01-01' AND roa IS NULL;"
            )
        ).scalar()

    assert stale == 0
    assert true_q1_assets is not None and true_q1_assets > 50e9
    assert null_roa == 0


def test_live_financials_exemption_and_universe_coverage():
    engine = _require_db()
    with engine.connect() as conn:
        bad_ratio_fin = conn.execute(
            text(
                """
                SELECT COUNT(*)
                FROM fundamental_ratios fr
                JOIN companies c ON c.symbol = fr.symbol
                WHERE LOWER(c.sector) = 'financials'
                  AND (fr.ev_ebitda IS NOT NULL OR fr.fcf_yield IS NOT NULL);
                """
            )
        ).scalar()
        bad_metric_fin = conn.execute(
            text(
                """
                SELECT COUNT(*)
                FROM fundamental_metrics fm
                JOIN companies c ON c.symbol = fm.symbol
                WHERE LOWER(c.sector) = 'financials'
                  AND (fm.roic IS NOT NULL OR fm.current_ratio IS NOT NULL OR fm.altman_z_score IS NOT NULL);
                """
            )
        ).scalar()
        counts = conn.execute(
            text(
                """
                SELECT
                    (SELECT COUNT(*) FROM companies) AS n_comp,
                    (SELECT COUNT(DISTINCT symbol) FROM prices) AS n_px,
                    (SELECT COUNT(DISTINCT symbol) FROM fundamentals) AS n_fund,
                    (SELECT COUNT(DISTINCT symbol) FROM fundamental_ratios) AS n_rat,
                    (SELECT COUNT(DISTINCT symbol) FROM beneficial_ownership) AS n_own,
                    (SELECT COUNT(*) FROM benchmark_prices WHERE symbol = 'SPY') AS n_spy;
                """
            )
        ).mappings().one()

    assert bad_ratio_fin == 0
    assert bad_metric_fin == 0
    assert counts["n_comp"] == 100
    assert counts["n_px"] == 100
    assert counts["n_fund"] == 100
    assert counts["n_rat"] == 100
    assert counts["n_own"] == 100
    assert counts["n_spy"] > 1000
