from datetime import date
import math
import pandas as pd

from src.calculate_metrics import build_metrics_for_symbol
from src.calculate_ratios import (
    build_point_in_time_snapshots,
    compute_ratios_for_symbol,
    is_contiguous_4q,
)


def _make_fund_row(
    report_date: date,
    filing_date: date,
    period: str,
    revenue: float,
    net_income: float,
    operating_income: float,
    ebitda: float,
    equity: float,
    assets: float,
    debt: float = 200.0,
    cash: float = 100.0,
    shares: float = 100.0,
    ocf: float = 120.0,
    capex: float = 20.0,
    is_financial: bool = False,
) -> dict:
    pretax = operating_income - (0.0 if is_financial else 10.0)
    tax = pretax - net_income
    return {
        "symbol": "TEST",
        "report_date": report_date,
        "filing_date": filing_date,
        "effective_date": filing_date,
        "period": period,
        "revenue": revenue,
        "cost_of_revenue": None if is_financial else revenue * 0.4,
        "gross_profit": None if is_financial else revenue * 0.6,
        "operating_income": None if is_financial else operating_income,
        "pretax_income": pretax,
        "income_tax_expense": tax,
        "interest_expense": None if is_financial else 10.0,
        "depreciation_amortization": None if is_financial else (ebitda - operating_income),
        "sga_expense": None if is_financial else revenue * 0.15,
        "rd_expense": None if is_financial else revenue * 0.10,
        "net_income": net_income,
        "ebitda": None if is_financial else ebitda,
        "eps": net_income / shares,
        "weighted_avg_shares": shares,
        "total_assets": assets,
        "current_assets": None if is_financial else assets * 0.35,
        "total_liabilities": assets - equity,
        "current_liabilities": None if is_financial else assets * 0.15,
        "shareholders_equity": equity,
        "total_debt": debt,
        "cash_and_equivalents": cash,
        "short_term_investments": None if is_financial else 25.0,
        "accounts_receivable": None if is_financial else revenue * 0.12,
        "inventory": None if is_financial else revenue * 0.08,
        "net_ppe": assets * 0.20,
        "retained_earnings": equity * 0.70,
        "operating_cash_flow": ocf,
        "capital_expenditure": capex,
        "common_dividends": 20.0,
        "preferred_dividends": 0.0,
    }


def test_strict_point_in_time_no_lookahead_in_ratios():
    """
    FY 2025 (report_date=2025-12-31) is filed on 2026-02-20.
    Prices on 2026-01-15 and 2026-02-19 MUST use FY 2024 (no look-ahead).
    Prices on 2026-02-20 and later MUST switch to FY 2025.
    """
    fy24 = _make_fund_row(
        report_date=date(2024, 12, 31),
        filing_date=date(2025, 2, 18),
        period="FY",
        revenue=1000.0,
        net_income=100.0,
        operating_income=150.0,
        ebitda=200.0,
        equity=500.0,
        assets=1000.0,
        shares=100.0,
    )
    fy25 = _make_fund_row(
        report_date=date(2025, 12, 31),
        filing_date=date(2026, 2, 20),
        period="FY",
        revenue=2000.0,
        net_income=200.0,
        operating_income=300.0,
        ebitda=400.0,
        equity=600.0,
        assets=1200.0,
        shares=100.0,
    )

    prices_df = pd.DataFrame(
        [
            {"date": date(2025, 2, 17), "close": 20.0},  # Before any filing -> dropped
            {"date": date(2026, 1, 15), "close": 20.0},  # Must use FY24 (P/E = 2000/100 = 20.0)
            {"date": date(2026, 2, 19), "close": 20.0},  # 1 day before FY25 filing -> still FY24
            {"date": date(2026, 2, 20), "close": 20.0},  # FY25 filing date -> P/E = 2000/200 = 10.0
            {"date": date(2026, 3, 1),  "close": 20.0},  # After FY25 filing -> FY25
        ]
    )

    out = compute_ratios_for_symbol("TEST", "Information Technology", prices_df, [fy24, fy25])
    by_dt = {r["calc_date"]: r for r in out}

    assert date(2025, 2, 17) not in by_dt
    assert by_dt[date(2026, 1, 15)]["source_report_date"] == date(2024, 12, 31)
    assert math.isclose(by_dt[date(2026, 1, 15)]["pe_ratio"], 20.0, rel_tol=1e-9)

    assert by_dt[date(2026, 2, 19)]["source_report_date"] == date(2024, 12, 31)
    assert math.isclose(by_dt[date(2026, 2, 19)]["pe_ratio"], 20.0, rel_tol=1e-9)

    assert by_dt[date(2026, 2, 20)]["source_report_date"] == date(2025, 12, 31)
    assert math.isclose(by_dt[date(2026, 2, 20)]["pe_ratio"], 10.0, rel_tol=1e-9)
    assert by_dt[date(2026, 3, 1)]["source_report_date"] == date(2025, 12, 31)


def test_non_contiguous_4q_falls_back_to_fy():
    """
    When a fiscal calendar shift creates a >115d gap (e.g., 122d transition month),
    is_contiguous_4q must return False and PIT snapshot must fall back to FY.
    """
    q_dates = [
        {"report_date": date(2025, 11, 30), "period": "Q2"},
        {"report_date": date(2026, 2, 28), "period": "Q3"},
        {"report_date": date(2026, 5, 31), "period": "Q4"},
        {"report_date": date(2026, 9, 30), "period": "Q1"},  # 122-day jump across June transition month
    ]
    assert is_contiguous_4q(q_dates) is False

    rows = [
        _make_fund_row(date(2025, 11, 30), date(2025, 12, 18), "Q2", 23.0, 1.0, 1.5, 2.0, 28.0, 89.0),
        _make_fund_row(date(2026, 2, 28),  date(2026, 3, 19),  "Q3", 24.0, 1.1, 1.6, 2.1, 30.0, 95.0),
        _make_fund_row(date(2026, 5, 31),  date(2026, 7, 20),  "Q4", 25.0, 1.2, 1.7, 2.2, 31.0, 99.0),
        _make_fund_row(date(2026, 5, 31),  date(2026, 7, 20),  "FY", 95.0, 4.4, 6.2, 8.5, 31.0, 99.0),
        _make_fund_row(date(2026, 9, 30),  date(2026, 10, 28), "Q1", 23.0, 0.9, 1.4, 1.9, 34.0, 93.0),
    ]
    snaps = build_point_in_time_snapshots(rows)
    latest = snaps.sort_values("effective_date").iloc[-1]
    assert latest["basis"] == "FY"
    assert latest["source_report_date"] == date(2026, 5, 31)


def test_financials_exemption_and_dupont_identities():
    """
    1. Financials must have NULL for EV/EBITDA, EV/EBIT, EV/Rev, P/FCF, FCF Yield, ROIC,
       ROCE, Gross/Operating Margin, Liquidity ratios, F-Score, Z-Score, and M-Score.
    2. Non-Financials must populate those metrics and satisfy exact 3-factor and 5-factor
       DuPont identities within floating-point precision.
    """
    # --- Financials check ---
    fin_fy1 = _make_fund_row(
        date(2024, 12, 31), date(2025, 2, 20), "FY",
        revenue=500.0, net_income=100.0, operating_income=0.0, ebitda=0.0,
        equity=800.0, assets=8000.0, debt=2000.0, cash=900.0, shares=100.0, is_financial=True,
    )
    fin_fy2 = _make_fund_row(
        date(2025, 12, 31), date(2026, 2, 20), "FY",
        revenue=550.0, net_income=120.0, operating_income=0.0, ebitda=0.0,
        equity=900.0, assets=8500.0, debt=2100.0, cash=950.0, shares=100.0, is_financial=True,
    )
    fin_prices = pd.DataFrame([{"date": date(2026, 3, 1), "close": 25.0}])
    fin_ratios = compute_ratios_for_symbol("JPM", "Financials", fin_prices, [fin_fy1, fin_fy2])
    assert len(fin_ratios) == 1
    fr = fin_ratios[0]
    assert fr["pe_ratio"] is not None and fr["pb_ratio"] is not None and fr["roe"] is not None
    for forbidden in ("ev_ebitda", "ev_ebit", "ev_revenue", "p_fcf", "fcf_yield"):
        assert fr[forbidden] is None, f"Financials must keep {forbidden} NULL"

    fin_metrics = build_metrics_for_symbol(
        "JPM", "Financials", [fin_fy1, fin_fy2], [(date(2026, 2, 20), 25.0)]
    )
    fm = fin_metrics[-1]
    assert fm["roe_avg"] is not None and fm["roa"] is not None and fm["equity_ratio"] is not None
    for forbidden in (
        "gross_margin", "operating_margin", "roic", "roce",
        "current_ratio", "quick_ratio", "cash_ratio", "ocf_ratio",
        "interest_coverage", "dso", "doh", "fcf_ttm", "fcff_ttm",
        "piotroski_f_score", "altman_z_score", "beneish_m_score",
    ):
        assert fm[forbidden] is None, f"Financials must keep {forbidden} NULL"

    # --- Non-Financials check + exact 3-factor & 5-factor DuPont ---
    nf_fy1 = _make_fund_row(
        date(2024, 12, 31), date(2025, 2, 20), "FY",
        revenue=1000.0, net_income=120.0, operating_income=170.0, ebitda=220.0,
        equity=500.0, assets=1000.0, debt=200.0, cash=100.0, shares=100.0, is_financial=False,
    )
    nf_fy2 = _make_fund_row(
        date(2025, 12, 31), date(2026, 2, 20), "FY",
        revenue=1200.0, net_income=150.0, operating_income=210.0, ebitda=270.0,
        equity=600.0, assets=1200.0, debt=220.0, cash=130.0, shares=100.0, is_financial=False,
    )
    nf_ratios = compute_ratios_for_symbol("NVDA", "Information Technology", fin_prices, [nf_fy1, nf_fy2])
    nr = nf_ratios[0]
    for required in ("pe_ratio", "pb_ratio", "ev_ebitda", "ev_ebit", "ev_revenue", "p_fcf", "fcf_yield"):
        assert nr[required] is not None, f"Non-Financials should populate {required}"

    nf_metrics = build_metrics_for_symbol(
        "NVDA", "Information Technology", [nf_fy1, nf_fy2], [(date(2026, 2, 20), 25.0)]
    )
    nm = nf_metrics[-1]
    assert nm["roic"] is not None and nm["current_ratio"] is not None and nm["altman_z_score"] is not None

    # Exact 3-factor DuPont: ROE = Net Margin * Asset Turnover * Financial Leverage
    dupont_3 = nm["net_profit_margin"] * nm["asset_turnover"] * nm["financial_leverage"]
    assert math.isclose(nm["roe_avg"], dupont_3, abs_tol=1e-12)

    # Exact 5-factor DuPont: ROE = Tax Burden * Interest Burden * Op Margin * Asset Turnover * Fin Lev
    dupont_5 = (
        nm["tax_burden"]
        * nm["interest_burden"]
        * nm["operating_margin"]
        * nm["asset_turnover"]
        * nm["financial_leverage"]
    )
    assert math.isclose(nm["roe_avg"], dupont_5, abs_tol=1e-12)
