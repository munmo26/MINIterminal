import argparse
import math
import sys
from datetime import date

from psycopg2.extras import execute_values
from sqlalchemy import text

from src.db import get_engine

DEBT_CARRY_MAX_DAYS = 400
SHARE_CARRY_MAX_DAYS = 400
PREV_YEAR_MIN_DAYS = 320
PREV_YEAR_MAX_DAYS = 410

METRIC_COLS = [
    "symbol", "report_date", "filing_date", "period", "basis",
    "net_profit_margin", "gross_margin", "operating_margin", "pretax_margin", "sga_margin", "rd_margin",
    "roa", "operating_roa", "roe_avg", "roce_common", "roic_pretax", "roic", "roce",
    "tax_burden", "interest_burden",
    "debt_to_assets", "debt_to_capital", "equity_ratio", "financial_leverage",
    "current_ratio", "quick_ratio", "cash_ratio", "ocf_ratio", "interest_coverage",
    "asset_turnover", "cash_turnover", "receivables_turnover", "dso",
    "inventory_turnover", "doh", "working_capital_turnover", "fixed_asset_turnover",
    "bvps", "fcf_ttm", "fcff_ttm", "fcf_margin", "capex_to_ocf",
    "dividend_payout_ratio", "retention_rate", "sustainable_growth_rate",
    "piotroski_f_score", "altman_z_score", "beneish_m_score",
]


def clean_float(val) -> float | None:
    if val is None:
        return None
    f = float(val)
    return f if math.isfinite(f) else None


def safe_div(num: float | None, den: float | None, require_pos_den: bool = True) -> float | None:
    if num is None or den is None:
        return None
    if require_pos_den:
        if den <= 0:
            return None
    elif den == 0:
        return None
    return clean_float(num / den)


def resolve_debt(
    current_val: float | None,
    period: str,
    report_date: date,
    avail_all: list[dict],
) -> float | None:
    if current_val is not None:
        return current_val
    if period not in ("Q1", "Q2", "Q3"):
        return None
    for r in reversed(avail_all):
        if r["report_date"] >= report_date:
            continue
        gap = (report_date - r["report_date"]).days
        if gap > DEBT_CARRY_MAX_DAYS:
            break
        if r["total_debt"] is not None:
            return r["total_debt"]
    return None


def resolve_shares(
    current_val: float | None,
    report_date: date,
    avail_all: list[dict],
) -> float | None:
    if current_val is not None and current_val > 0:
        return current_val
    for r in reversed(avail_all):
        if r["report_date"] >= report_date:
            continue
        gap = (report_date - r["report_date"]).days
        if gap > SHARE_CARRY_MAX_DAYS:
            break
        sh = r["weighted_avg_shares"]
        if sh is not None and sh > 0:
            return sh
    return None


def find_prior_year_row(report_date: date, bs_history: list[dict]) -> dict | None:
    best = None
    best_dist = 9999
    for r in bs_history:
        gap = (report_date - r["report_date"]).days
        if PREV_YEAR_MIN_DAYS <= gap <= PREV_YEAR_MAX_DAYS:
            dist = abs(gap - 365)
            if dist < best_dist:
                best_dist = dist
                best = r
    return best


def avg_positive_stock(
    end_val: float | None,
    prev_row: dict | None,
    field: str,
) -> float | None:
    if end_val is None or end_val <= 0:
        return None
    if prev_row is None:
        return end_val
    prev_val = prev_row.get(field)
    if prev_val is None:
        return end_val
    if prev_val <= 0:
        return None
    return (end_val + prev_val) / 2.0


def build_metrics_for_symbol(
    symbol: str,
    sector: str,
    raw_rows: list[dict],
    price_history: list[tuple[date, float]] | None = None,
) -> list[dict]:
    is_financial = (sector or "").strip().lower() == "financials"

    by_rd: dict[date, list[dict]] = {}
    for r in raw_rows:
        if r["filing_date"] is None or r["report_date"] is None:
            continue
        by_rd.setdefault(r["report_date"], []).append(r)

    sorted_rds = sorted(by_rd.keys())
    all_rows_sorted = sorted(
        [r for r in raw_rows if r["filing_date"] is not None and r["report_date"] is not None],
        key=lambda x: (x["report_date"], 0 if x["period"] == "FY" else 1),
    )

    out_rows: list[dict] = []
    bs_snapshots: list[dict] = []
    ttm_snapshots: list[dict] = []

    def pit_close(as_of: date) -> float | None:
        if not price_history:
            return None
        lo, hi = 0, len(price_history) - 1
        idx = -1
        while lo <= hi:
            mid = (lo + hi) // 2
            if price_history[mid][0] <= as_of:
                idx = mid
                lo = mid + 1
            else:
                hi = mid - 1
        if idx == -1:
            return None
        p_date, p_close = price_history[idx]
        if (as_of - p_date).days > 10:
            return None
        return p_close

    for rd in sorted_rds:
        group = by_rd[rd]
        filing_date = min(r["filing_date"] for r in group)
        q_row = next((r for r in group if r["period"] in ("Q1", "Q2", "Q3", "Q4")), None)
        fy_row = next((r for r in group if r["period"] == "FY"), None)
        period_label = q_row["period"] if q_row is not None else "FY"

        def pick_bs(field: str) -> float | None:
            if q_row is not None and q_row.get(field) is not None:
                return clean_float(q_row[field])
            if fy_row is not None and fy_row.get(field) is not None:
                return clean_float(fy_row[field])
            return None

        avail_all = [
            r for r in all_rows_sorted
            if r["filing_date"] <= filing_date and r["report_date"] <= rd
        ]

        q_by_rd: dict[date, dict] = {}
        for r in avail_all:
            if r["period"] in ("Q1", "Q2", "Q3", "Q4"):
                q_by_rd[r["report_date"]] = r
        q_series = [q_by_rd[k] for k in sorted(q_by_rd.keys())]

        use_ttm = False
        if len(q_series) >= 4 and q_series[-1]["report_date"] == rd:
            win = q_series[-4:]
            gaps_ok = all(
                (win[i]["report_date"] - win[i - 1]["report_date"]).days <= 125
                for i in range(1, 4)
            )
            span = (win[-1]["report_date"] - win[0]["report_date"]).days
            if gaps_ok and 230 <= span <= 390:
                use_ttm = True

        total_assets = pick_bs("total_assets")
        current_assets = None if is_financial else pick_bs("current_assets")
        current_liab = None if is_financial else pick_bs("current_liabilities")
        equity = pick_bs("shareholders_equity")
        cash = pick_bs("cash_and_equivalents")
        st_inv = None if is_financial else pick_bs("short_term_investments")
        ar = None if is_financial else pick_bs("accounts_receivable")
        inv = None if is_financial else pick_bs("inventory")
        net_ppe = pick_bs("net_ppe")
        raw_debt = pick_bs("total_debt")
        raw_shares = pick_bs("weighted_avg_shares")

        debt = None if is_financial else resolve_debt(raw_debt, period_label, rd, avail_all)
        shares = resolve_shares(raw_shares, rd, avail_all)

        invested_capital = (
            clean_float(debt + equity)
            if (not is_financial and debt is not None and equity is not None)
            else None
        )
        capital_employed = (
            clean_float(total_assets - current_liab)
            if (not is_financial and total_assets is not None and current_liab is not None)
            else None
        )
        working_capital = (
            clean_float(current_assets - current_liab)
            if (not is_financial and current_assets is not None and current_liab is not None)
            else None
        )

        bs_snap = {
            "report_date": rd,
            "total_assets": total_assets,
            "shareholders_equity": equity,
            "cash_and_equivalents": cash,
            "accounts_receivable": ar,
            "inventory": inv,
            "net_ppe": net_ppe,
            "invested_capital": invested_capital,
            "capital_employed": capital_employed,
            "working_capital": working_capital,
        }

        if not use_ttm and fy_row is None:
            bs_snapshots.append(bs_snap)
            continue

        def sum_flow(field: str) -> float | None:
            if use_ttm:
                vals = [clean_float(w.get(field)) for w in q_series[-4:]]
                if all(v is not None for v in vals):
                    return clean_float(sum(vals))
                if fy_row is not None and fy_row.get(field) is not None:
                    return clean_float(fy_row.get(field))
                return None
            if fy_row is not None:
                return clean_float(fy_row.get(field))
            return None

        basis = "TTM" if use_ttm else "FY"
        rev_ttm = sum_flow("revenue")
        cogs_ttm = None if is_financial else sum_flow("cost_of_revenue")
        gp_ttm = None if is_financial else sum_flow("gross_profit")
        ebit_ttm = None if is_financial else sum_flow("operating_income")
        ebt_ttm = sum_flow("pretax_income")
        tax_ttm = sum_flow("income_tax_expense")
        int_ttm = None if is_financial else sum_flow("interest_expense")
        sga_ttm = None if is_financial else sum_flow("sga_expense")
        rd_ttm = None if is_financial else sum_flow("rd_expense")
        ni_ttm = sum_flow("net_income")
        ocf_ttm = sum_flow("operating_cash_flow")
        capex_ttm = sum_flow("capital_expenditure")
        cdiv_ttm = sum_flow("common_dividends")
        pdiv_ttm = sum_flow("preferred_dividends")

        prev_1y = find_prior_year_row(rd, bs_snapshots)
        avg_assets = avg_positive_stock(total_assets, prev_1y, "total_assets")
        avg_equity = avg_positive_stock(equity, prev_1y, "shareholders_equity")
        avg_cash = avg_positive_stock(cash, prev_1y, "cash_and_equivalents")
        avg_ar = avg_positive_stock(ar, prev_1y, "accounts_receivable")
        avg_inv = avg_positive_stock(inv, prev_1y, "inventory")
        avg_ppe = avg_positive_stock(net_ppe, prev_1y, "net_ppe")
        avg_ic = avg_positive_stock(invested_capital, prev_1y, "invested_capital")
        avg_ce = avg_positive_stock(capital_employed, prev_1y, "capital_employed")
        avg_wc = avg_positive_stock(working_capital, prev_1y, "working_capital")

        etr = None
        if ebt_ttm is not None and ebt_ttm > 0 and tax_ttm is not None:
            etr = max(0.0, min(0.50, tax_ttm / ebt_ttm))

        # 1. Margins
        net_profit_margin = safe_div(ni_ttm, rev_ttm)
        gross_margin = None if is_financial else safe_div(gp_ttm, rev_ttm)
        operating_margin = None if is_financial else safe_div(ebit_ttm, rev_ttm)
        pretax_margin = safe_div(ebt_ttm, rev_ttm)
        sga_margin = None if (is_financial or sga_ttm is None or sga_ttm < 0) else safe_div(sga_ttm, rev_ttm)
        rd_margin = None if (is_financial or rd_ttm is None or rd_ttm < 0) else safe_div(rd_ttm, rev_ttm)

        # 2. Returns & 5-Factor DuPont
        roa = safe_div(ni_ttm, avg_assets)
        operating_roa = None if is_financial else safe_div(ebit_ttm, avg_assets)
        roe_avg = safe_div(ni_ttm, avg_equity)
        ni_common = (
            clean_float(ni_ttm - max(pdiv_ttm or 0.0, 0.0))
            if ni_ttm is not None
            else None
        )
        roce_common = safe_div(ni_common, avg_equity)
        roic_pretax = None if is_financial else safe_div(ebit_ttm, avg_ic)
        roic = (
            None
            if (is_financial or ebit_ttm is None or etr is None)
            else safe_div(ebit_ttm * (1.0 - etr), avg_ic)
        )
        roce = None if is_financial else safe_div(ebit_ttm, avg_ce)
        tax_burden = safe_div(ni_ttm, ebt_ttm)
        interest_burden = None if is_financial else safe_div(ebt_ttm, ebit_ttm)

        # 3. Leverage & Capital Structure
        debt_to_assets = None if is_financial else safe_div(debt, total_assets)
        debt_to_capital = (
            None
            if (is_financial or debt is None or equity is None or equity <= 0)
            else safe_div(debt, debt + equity)
        )
        equity_ratio = safe_div(equity, total_assets)
        financial_leverage = safe_div(avg_assets, avg_equity)

        # 4. Liquidity & Interest Coverage
        if is_financial:
            current_ratio = None
            quick_ratio = None
            cash_ratio = None
            ocf_ratio = None
            interest_coverage = None
        else:
            current_ratio = safe_div(current_assets, current_liab)
            cash_plus_st = (
                clean_float(cash + max(st_inv or 0.0, 0.0))
                if cash is not None
                else None
            )
            cash_ratio = safe_div(cash_plus_st, current_liab)
            quick_ratio = (
                safe_div(cash_plus_st + ar, current_liab)
                if (cash_plus_st is not None and ar is not None)
                else None
            )
            ocf_ratio = safe_div(ocf_ttm, current_liab)
            interest_coverage = safe_div(ebit_ttm, int_ttm)

        # 5. Efficiency & Activity
        asset_turnover = safe_div(rev_ttm, avg_assets) if (rev_ttm is not None and rev_ttm > 0) else None
        cash_turnover = (
            None
            if (is_financial or rev_ttm is None or rev_ttm <= 0)
            else safe_div(rev_ttm, avg_cash)
        )
        if is_financial:
            receivables_turnover = None
            dso = None
            inventory_turnover = None
            doh = None
            working_capital_turnover = None
            fixed_asset_turnover = None
        else:
            receivables_turnover = safe_div(rev_ttm, avg_ar) if (rev_ttm is not None and rev_ttm > 0) else None
            dso = safe_div(365.0, receivables_turnover)
            inventory_turnover = safe_div(cogs_ttm, avg_inv) if (cogs_ttm is not None and cogs_ttm > 0) else None
            doh = safe_div(365.0, inventory_turnover)
            working_capital_turnover = safe_div(rev_ttm, avg_wc) if (rev_ttm is not None and rev_ttm > 0) else None
            fixed_asset_turnover = safe_div(rev_ttm, avg_ppe) if (rev_ttm is not None and rev_ttm > 0) else None

        # 6. Per-Share, Cash Flow & Dividends
        bvps = safe_div(equity, shares)
        if not is_financial and ocf_ttm is not None and capex_ttm is not None:
            fcf_ttm = clean_float(ocf_ttm - abs(capex_ttm))
            fcf_margin = safe_div(fcf_ttm, rev_ttm)
            capex_to_ocf = safe_div(abs(capex_ttm), ocf_ttm)
            if int_ttm is not None and etr is not None:
                fcff_ttm = clean_float(ocf_ttm + max(int_ttm, 0.0) * (1.0 - etr) - abs(capex_ttm))
            else:
                fcff_ttm = None
        else:
            fcf_ttm = None
            fcff_ttm = None
            fcf_margin = None
            capex_to_ocf = None

        if cdiv_ttm is not None and cdiv_ttm >= 0 and ni_common is not None and ni_common > 0:
            dividend_payout_ratio = clean_float(cdiv_ttm / ni_common)
            retention_rate = clean_float(1.0 - dividend_payout_ratio)
            sustainable_growth_rate = (
                clean_float(retention_rate * roe_avg)
                if roe_avg is not None
                else None
            )
        else:
            dividend_payout_ratio = None
            retention_rate = None
            sustainable_growth_rate = None

        # 7. Quality & Distress Scores (Non-Financials Only; strict non-null inputs)
        retained_earnings = pick_bs("retained_earnings")
        total_liab = pick_bs("total_liabilities")
        da_ttm = None if is_financial else sum_flow("depreciation_amortization")
        prev_ttm = find_prior_year_row(rd, ttm_snapshots)

        piotroski_f_score: int | None = None
        altman_z_score: float | None = None
        beneish_m_score: float | None = None

        if not is_financial:
            # A. Piotroski F-Score (0-9): requires all 9 signals to be computable
            if (
                prev_ttm is not None
                and roa is not None
                and prev_ttm["roa"] is not None
                and ocf_ttm is not None
                and ni_ttm is not None
                and debt_to_assets is not None
                and prev_ttm["debt_to_assets"] is not None
                and current_ratio is not None
                and prev_ttm["current_ratio"] is not None
                and shares is not None
                and prev_ttm["shares"] is not None
                and gross_margin is not None
                and prev_ttm["gross_margin"] is not None
                and asset_turnover is not None
                and prev_ttm["asset_turnover"] is not None
            ):
                f_pts = 0
                if roa > 0:
                    f_pts += 1
                if ocf_ttm > 0:
                    f_pts += 1
                if roa > prev_ttm["roa"]:
                    f_pts += 1
                if ocf_ttm > ni_ttm:
                    f_pts += 1
                if debt_to_assets < prev_ttm["debt_to_assets"] or (
                    debt_to_assets == 0.0 and prev_ttm["debt_to_assets"] == 0.0
                ):
                    f_pts += 1
                if current_ratio > prev_ttm["current_ratio"]:
                    f_pts += 1
                if shares <= prev_ttm["shares"]:
                    f_pts += 1
                if gross_margin > prev_ttm["gross_margin"]:
                    f_pts += 1
                if asset_turnover > prev_ttm["asset_turnover"]:
                    f_pts += 1
                piotroski_f_score = f_pts

            # B. Altman Z-Score (Original 5-factor public non-financial model, PIT market cap at filing_date)
            px_pit = pit_close(filing_date) if filing_date is not None else None
            mcap_pit = (
                clean_float(px_pit * shares)
                if (px_pit is not None and shares is not None and shares > 0)
                else None
            )
            if (
                working_capital is not None
                and retained_earnings is not None
                and ebit_ttm is not None
                and mcap_pit is not None
                and total_liab is not None
                and total_liab > 0
                and rev_ttm is not None
                and total_assets is not None
                and total_assets > 0
            ):
                x1 = working_capital / total_assets
                x2 = retained_earnings / total_assets
                x3 = ebit_ttm / total_assets
                x4 = mcap_pit / total_liab
                x5 = rev_ttm / total_assets
                altman_z_score = clean_float(1.2 * x1 + 1.4 * x2 + 3.3 * x3 + 0.6 * x4 + 1.0 * x5)

            # C. Beneish M-Score (8-variable earnings manipulation model)
            if (
                prev_ttm is not None
                and ar is not None and prev_ttm["ar"] is not None
                and rev_ttm is not None and rev_ttm > 0
                and prev_ttm["rev_ttm"] is not None and prev_ttm["rev_ttm"] > 0
                and gross_margin is not None and gross_margin > 0
                and prev_ttm["gross_margin"] is not None and prev_ttm["gross_margin"] > 0
                and current_assets is not None and prev_ttm["current_assets"] is not None
                and net_ppe is not None and prev_ttm["net_ppe"] is not None
                and total_assets is not None and total_assets > 0
                and prev_ttm["total_assets"] is not None and prev_ttm["total_assets"] > 0
                and da_ttm is not None and da_ttm > 0
                and prev_ttm["da_ttm"] is not None and prev_ttm["da_ttm"] > 0
                and sga_ttm is not None and sga_ttm > 0
                and prev_ttm["sga_ttm"] is not None and prev_ttm["sga_ttm"] > 0
                and total_liab is not None and prev_ttm["total_liab"] is not None
                and ni_ttm is not None and ocf_ttm is not None
            ):
                dsri_num = ar / rev_ttm
                dsri_den = prev_ttm["ar"] / prev_ttm["rev_ttm"]
                aqi_num = 1.0 - (current_assets + net_ppe) / total_assets
                aqi_den = 1.0 - (prev_ttm["current_assets"] + prev_ttm["net_ppe"]) / prev_ttm["total_assets"]
                dep_cur_den = da_ttm + net_ppe
                dep_prev_den = prev_ttm["da_ttm"] + prev_ttm["net_ppe"]
                sgai_num = sga_ttm / rev_ttm
                sgai_den = prev_ttm["sga_ttm"] / prev_ttm["rev_ttm"]
                lvgi_num = total_liab / total_assets
                lvgi_den = prev_ttm["total_liab"] / prev_ttm["total_assets"]

                if (
                    dsri_den > 0
                    and aqi_den > 0 and aqi_num >= 0
                    and dep_cur_den > 0 and dep_prev_den > 0
                    and sgai_den > 0
                    and lvgi_den > 0
                ):
                    dsri = dsri_num / dsri_den
                    gmi = prev_ttm["gross_margin"] / gross_margin
                    aqi = aqi_num / aqi_den
                    sgi = rev_ttm / prev_ttm["rev_ttm"]
                    depi = (prev_ttm["da_ttm"] / dep_prev_den) / (da_ttm / dep_cur_den)
                    sgai = sgai_num / sgai_den
                    lvgi = lvgi_num / lvgi_den
                    tata = (ni_ttm - ocf_ttm) / total_assets
                    beneish_m_score = clean_float(
                        -4.84
                        + 0.920 * dsri
                        + 0.528 * gmi
                        + 0.404 * aqi
                        + 0.892 * sgi
                        + 0.115 * depi
                        - 0.172 * sgai
                        + 4.679 * tata
                        - 0.327 * lvgi
                    )

        ttm_snapshots.append(
            {
                "report_date": rd,
                "roa": roa,
                "debt_to_assets": debt_to_assets,
                "current_ratio": current_ratio,
                "shares": shares,
                "gross_margin": gross_margin,
                "asset_turnover": asset_turnover,
                "ar": ar,
                "rev_ttm": rev_ttm,
                "current_assets": current_assets,
                "net_ppe": net_ppe,
                "total_assets": total_assets,
                "da_ttm": da_ttm,
                "sga_ttm": sga_ttm,
                "total_liab": total_liab,
            }
        )

        out_rows.append(
            {
                "symbol": symbol,
                "report_date": rd,
                "filing_date": filing_date,
                "period": period_label,
                "basis": basis,
                "net_profit_margin": net_profit_margin,
                "gross_margin": gross_margin,
                "operating_margin": operating_margin,
                "pretax_margin": pretax_margin,
                "sga_margin": sga_margin,
                "rd_margin": rd_margin,
                "roa": roa,
                "operating_roa": operating_roa,
                "roe_avg": roe_avg,
                "roce_common": roce_common,
                "roic_pretax": roic_pretax,
                "roic": roic,
                "roce": roce,
                "tax_burden": tax_burden,
                "interest_burden": interest_burden,
                "debt_to_assets": debt_to_assets,
                "debt_to_capital": debt_to_capital,
                "equity_ratio": equity_ratio,
                "financial_leverage": financial_leverage,
                "current_ratio": current_ratio,
                "quick_ratio": quick_ratio,
                "cash_ratio": cash_ratio,
                "ocf_ratio": ocf_ratio,
                "interest_coverage": interest_coverage,
                "asset_turnover": asset_turnover,
                "cash_turnover": cash_turnover,
                "receivables_turnover": receivables_turnover,
                "dso": dso,
                "inventory_turnover": inventory_turnover,
                "doh": doh,
                "working_capital_turnover": working_capital_turnover,
                "fixed_asset_turnover": fixed_asset_turnover,
                "bvps": bvps,
                "fcf_ttm": fcf_ttm,
                "fcff_ttm": fcff_ttm,
                "fcf_margin": fcf_margin,
                "capex_to_ocf": capex_to_ocf,
                "dividend_payout_ratio": dividend_payout_ratio,
                "retention_rate": retention_rate,
                "sustainable_growth_rate": sustainable_growth_rate,
                "piotroski_f_score": piotroski_f_score,
                "altman_z_score": altman_z_score,
                "beneish_m_score": beneish_m_score,
            }
        )

        bs_snapshots.append(bs_snap)

    return out_rows


def upsert_metrics(conn, rows: list[dict]) -> int:
    if not rows:
        return 0
    update_cols = [c for c in METRIC_COLS if c not in ("symbol", "report_date")]
    set_clauses = [f"{c} = EXCLUDED.{c}" for c in update_cols]
    where_clauses = [f"fundamental_metrics.{c} IS DISTINCT FROM EXCLUDED.{c}" for c in update_cols]

    sql = f"""
        INSERT INTO fundamental_metrics ({", ".join(METRIC_COLS)})
        VALUES %s
        ON CONFLICT (symbol, report_date) DO UPDATE SET
            {", ".join(set_clauses)},
            updated_at = NOW()
        WHERE {" OR ".join(where_clauses)}
        RETURNING 1;
    """
    values = [tuple(r.get(c) for c in METRIC_COLS) for r in rows]
    template = "(" + ", ".join(["%s"] * len(METRIC_COLS)) + ")"
    raw_cur = conn.connection.driver_connection.cursor()
    try:
        changed = execute_values(raw_cur, sql, values, template=template, page_size=500, fetch=True)
        return len(changed)
    finally:
        raw_cur.close()


def run(symbols: list[str] | None = None):
    engine = get_engine()
    errors: list[str] = []

    with engine.connect() as conn:
        if symbols:
            comp_rows = conn.execute(
                text("SELECT symbol, COALESCE(sector, '') AS sector FROM companies WHERE symbol = ANY(:s) ORDER BY symbol;"),
                {"s": symbols},
            ).fetchall()
        else:
            comp_rows = conn.execute(
                text("SELECT symbol, COALESCE(sector, '') AS sector FROM companies ORDER BY symbol;")
            ).fetchall()

        target_syms = [r.symbol for r in comp_rows]
        sector_map = {r.symbol: r.sector for r in comp_rows}

        fund_rows = conn.execute(
            text(
                """
                SELECT
                    symbol, report_date, filing_date, period,
                    revenue, cost_of_revenue, gross_profit, operating_income,
                    pretax_income, income_tax_expense, interest_expense,
                    depreciation_amortization, sga_expense, rd_expense, net_income, weighted_avg_shares,
                    total_assets, total_liabilities, current_assets, current_liabilities,
                    shareholders_equity, total_debt, cash_and_equivalents,
                    short_term_investments, accounts_receivable, inventory, net_ppe, retained_earnings,
                    operating_cash_flow, capital_expenditure,
                    common_dividends, preferred_dividends
                FROM fundamentals
                WHERE symbol = ANY(:s)
                ORDER BY symbol, report_date, period;
                """
            ),
            {"s": target_syms},
        ).mappings().all()

    grouped: dict[str, list[dict]] = {s: [] for s in target_syms}
    for fr in fund_rows:
        grouped[fr["symbol"]].append(dict(fr))

    price_map: dict[str, list[tuple[date, float]]] = {}
    with engine.connect() as conn:
        p_rows = conn.execute(
            text(
                """
                SELECT symbol, date, close
                FROM prices
                WHERE symbol = ANY(:s) AND close IS NOT NULL AND close > 0
                ORDER BY symbol, date ASC;
                """
            ),
            {"s": target_syms},
        ).fetchall()
    for p_sym, p_dt, p_cl in p_rows:
        price_map.setdefault(p_sym, []).append((p_dt, float(p_cl)))

    all_metrics: list[dict] = []
    for sym in target_syms:
        try:
            all_metrics.extend(build_metrics_for_symbol(sym, sector_map[sym], grouped[sym], price_map.get(sym)))
        except Exception as exc:
            errors.append(f"{sym}: {exc}")

    dup3_cnt, dup3_err = 0, 0.0
    dup5_cnt, dup5_err = 0, 0.0
    for r in all_metrics:
        if all(r[k] is not None for k in ("roe_avg", "net_profit_margin", "asset_turnover", "financial_leverage")):
            err = abs(r["roe_avg"] - r["net_profit_margin"] * r["asset_turnover"] * r["financial_leverage"])
            dup3_err = max(dup3_err, err)
            dup3_cnt += 1
        if all(r[k] is not None for k in ("roe_avg", "tax_burden", "interest_burden", "operating_margin", "asset_turnover", "financial_leverage")):
            rebuilt = (
                r["tax_burden"]
                * r["interest_burden"]
                * r["operating_margin"]
                * r["asset_turnover"]
                * r["financial_leverage"]
            )
            err = abs(r["roe_avg"] - rebuilt)
            dup5_err = max(dup5_err, err)
            dup5_cnt += 1

    with engine.begin() as conn:
        changed = upsert_metrics(conn, all_metrics)

    with engine.connect() as conn:
        cov = conn.execute(
            text(
                """
                WITH latest AS (
                    SELECT LOWER(TRIM(COALESCE(c.sector, ''))) = 'financials' AS is_fin, lm.*
                    FROM companies c
                    CROSS JOIN LATERAL (
                        SELECT *
                        FROM fundamental_metrics m
                        WHERE m.symbol = c.symbol
                        ORDER BY m.report_date DESC
                        LIMIT 1
                    ) lm
                    WHERE c.symbol = ANY(:s)
                )
                SELECT
                    is_fin,
                    COUNT(*) AS n,
                    COUNT(gross_margin) AS gm,
                    COUNT(operating_margin) AS om,
                    COUNT(pretax_margin) AS pm,
                    COUNT(roic) AS roic,
                    COUNT(roce) AS roce,
                    COUNT(current_ratio) AS cr,
                    COUNT(quick_ratio) AS qr,
                    COUNT(cash_ratio) AS cash_r,
                    COUNT(ocf_ratio) AS ocf_r,
                    COUNT(interest_coverage) AS icov,
                    COUNT(dso) AS dso,
                    COUNT(doh) AS doh,
                    COUNT(working_capital_turnover) AS wct,
                    COUNT(fixed_asset_turnover) AS fat,
                    COUNT(fcf_ttm) AS fcf,
                    COUNT(fcff_ttm) AS fcff,
                    COUNT(dividend_payout_ratio) AS dpr,
                    COUNT(sustainable_growth_rate) AS sgr
                FROM latest
                GROUP BY is_fin
                ORDER BY is_fin;
                """
            ),
            {"s": target_syms},
        ).mappings().all()

    print(
        f"Metrics sync complete -> symbols={len(target_syms)} | rows={len(all_metrics)} | changed={changed}\n"
        f"  3-factor DuPont: {dup3_cnt} rows checked (max_err={dup3_err:.2e})\n"
        f"  5-factor DuPont: {dup5_cnt} rows checked (max_err={dup5_err:.2e})"
    )
    print("\n--- Latest Category-2 Snapshot Coverage (fundamental_metrics) ---")
    for row in cov:
        grp = "Financials" if row["is_fin"] else "Non-Financials"
        print(
            f"  {grp:<15} (n={row['n']:>2}): "
            f"GM={row['gm']} OM={row['om']} PM={row['pm']} ROIC={row['roic']} ROCE={row['roce']} "
            f"CR={row['cr']} QR={row['qr']} CashR={row['cash_r']} OCFR={row['ocf_r']} IntCov={row['icov']} "
            f"DSO={row['dso']} DOH={row['doh']} WCT={row['wct']} FAT={row['fat']} "
            f"FCF={row['fcf']} FCFF={row['fcff']} Payout={row['dpr']} SGR={row['sgr']}"
        )

    if errors:
        print("\nErrors:", errors)
        sys.exit(1)


def main():
    parser = argparse.ArgumentParser(description="Compute PIT quarterly/TTM accounting metrics (Cat 1 + Cat 2).")
    parser.add_argument("--sp100", action="store_true", help="Compute metrics for all companies.")
    parser.add_argument("--symbols", nargs="+", help="Specific ticker symbols.")
    args = parser.parse_args()

    target = list(dict.fromkeys(s.upper() for s in args.symbols)) if args.symbols else None
    run(target)


if __name__ == "__main__":
    main()