import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import { sql } from "@/lib/db";
import type {
  BenchmarkPayload,
  BeneficialOwnershipRow,
  BenchmarkPoint,
  DailySeriesPoint,
  FilingRow,
  FundamentalStatementRow,
  InsiderTransactionRow,
  MacroHistoryPayload,
  MacroLatestEntry,
  MacroRatePoint,
  MacroSnapshot,
  MetricHistoryRow,
  ScreenerPayload,
  ScreenerRow,
  SegmentDimension,
  SegmentRow,
  SymbolBundle,
} from "@/lib/types";

function toNum(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export async function getValidSymbols(): Promise<string[]> {
  "use cache";
  cacheLife("hours");
  cacheTag("market-data");

  const rows = await sql`
    SELECT symbol
    FROM companies
    ORDER BY symbol ASC;
  `;
  return rows.map((r) => String(r.symbol));
}

export async function getScreenerData(): Promise<ScreenerPayload> {
  "use cache";
  cacheLife("hours");
  cacheTag("market-data");

  const [rawRows, macroLatestRaw] = await Promise.all([
    sql`
    WITH patched AS (
      SELECT DISTINCT symbol
      FROM fundamentals
      WHERE cardinality(patched_fields) > 0
    ),
    ins_anchor AS (
      SELECT MAX(filing_date) AS max_dt
      FROM insider_transactions
    ),
    ins90 AS (
      SELECT
        it.symbol,
        COUNT(DISTINCT UPPER(TRIM(it.insider_name))) FILTER (WHERE it.transaction_code = 'P')::int AS insider_buyers_90d,
        SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'P') AS insider_buy_90d,
        SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'S' AND NOT it.is_10b5_1) AS insider_disc_sell_90d,
        SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'S' AND it.is_10b5_1) AS insider_plan_sell_90d,
        COALESCE(SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'P'), 0)
          - COALESCE(SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'S'), 0) AS insider_net_90d,
        COALESCE(SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'P' AND NOT it.is_10b5_1), 0)
          - COALESCE(SUM(COALESCE(it.transaction_value, 0)) FILTER (WHERE it.transaction_code = 'S' AND NOT it.is_10b5_1), 0) AS insider_net_ex10b5_90d
      FROM insider_transactions it
      CROSS JOIN ins_anchor a
      WHERE a.max_dt IS NOT NULL
        AND it.transaction_code IN ('P', 'S')
        AND COALESCE(it.transaction_date, it.filing_date) >= (a.max_dt - INTERVAL '90 days')
        AND COALESCE(it.transaction_date, it.filing_date) <= a.max_dt
      GROUP BY it.symbol
    ),
    own_filings AS (
      SELECT DISTINCT ON (bo.symbol, bo.accession_number)
        bo.symbol,
        bo.accession_number,
        bo.schedule_type,
        bo.filing_date,
        bo.event_date,
        COALESCE(bo.reporting_person_cik, UPPER(TRIM(bo.reporting_person_name))) AS entity_key,
        bo.percent_of_class
      FROM beneficial_ownership bo
      ORDER BY
        bo.symbol,
        bo.accession_number,
        bo.percent_of_class DESC NULLS LAST,
        bo.shares_owned DESC NULLS LAST,
        bo.reporting_person_index ASC
    ),
    own_latest AS (
      SELECT DISTINCT ON (symbol, entity_key)
        symbol,
        schedule_type,
        percent_of_class
      FROM own_filings
      ORDER BY
        symbol,
        entity_key,
        filing_date DESC,
        COALESCE(event_date, filing_date) DESC,
        accession_number DESC
    ),
    own_agg AS (
      SELECT
        symbol,
        COUNT(*) FILTER (WHERE schedule_type = '13D' AND COALESCE(percent_of_class, 0) > 0)::int AS active_13d_count,
        COUNT(*) FILTER (WHERE COALESCE(percent_of_class, 0) >= 5.0)::int AS owners_5pct_count,
        SUM(percent_of_class) FILTER (WHERE COALESCE(percent_of_class, 0) >= 5.0) AS owners_5pct_total_pct
      FROM own_latest
      GROUP BY symbol
    )
    SELECT
      c.symbol,
      COALESCE(c.company_name, c.symbol) AS company_name,
      COALESCE(c.sector, 'Unknown') AS sector,
      TO_CHAR(lr.calc_date, 'YYYY-MM-DD') AS calc_date,
      TO_CHAR(lr.source_report_date, 'YYYY-MM-DD') AS source_report_date,
      COALESCE(lr.basis, 'TTM') AS basis,
      lr.price,
      lr.market_cap,
      lr.pe_ratio,
      lr.pb_ratio,
      lr.roe,
      lr.ev_ebitda,
      lr.ev_ebit,
      lr.ev_revenue,
      lr.p_fcf,
      lr.fcf_yield,
      lr.debt_to_equity,
      fm.net_profit_margin,
      fm.gross_margin,
      fm.operating_margin,
      fm.pretax_margin,
      fm.sga_margin,
      fm.rd_margin,
      fm.roa,
      fm.operating_roa,
      fm.roe_avg,
      fm.roce_common,
      fm.roic_pretax,
      fm.roic,
      fm.roce,
      fm.tax_burden,
      fm.interest_burden,
      fm.debt_to_assets,
      fm.debt_to_capital,
      fm.equity_ratio,
      fm.financial_leverage,
      fm.current_ratio,
      fm.quick_ratio,
      fm.cash_ratio,
      fm.ocf_ratio,
      fm.interest_coverage,
      fm.asset_turnover,
      fm.cash_turnover,
      fm.receivables_turnover,
      fm.dso,
      fm.inventory_turnover,
      fm.doh,
      fm.working_capital_turnover,
      fm.fixed_asset_turnover,
      fm.bvps,
      fm.fcf_ttm,
      fm.fcff_ttm,
      fm.fcf_margin,
      fm.capex_to_ocf,
      fm.dividend_payout_ratio,
      fm.retention_rate,
      fm.sustainable_growth_rate,
      fm.piotroski_f_score,
      fm.altman_z_score,
      fm.beneish_m_score,
      (pt.symbol IS NOT NULL) AS has_patched_fields,
      COALESCE(ins.insider_buyers_90d, 0) AS insider_buyers_90d,
      ins.insider_buy_90d,
      ins.insider_disc_sell_90d,
      ins.insider_plan_sell_90d,
      ins.insider_net_90d,
      ins.insider_net_ex10b5_90d,
      COALESCE(own.active_13d_count, 0) AS active_13d_count,
      COALESCE(own.owners_5pct_count, 0) AS owners_5pct_count,
      own.owners_5pct_total_pct,
      mom.ret_12m_1m,
      mom.ret_3m,
      mom.ret_1y,
      mom.high_52w,
      mom.low_52w
    FROM companies c
    CROSS JOIN LATERAL (
      SELECT
        fr.calc_date,
        fr.source_report_date,
        fr.basis,
        fr.price,
        fr.market_cap,
        fr.pe_ratio,
        fr.pb_ratio,
        fr.roe,
        fr.ev_ebitda,
        fr.ev_ebit,
        fr.ev_revenue,
        fr.p_fcf,
        fr.fcf_yield,
        fr.debt_to_equity
      FROM fundamental_ratios fr
      WHERE fr.symbol = c.symbol
      ORDER BY fr.calc_date DESC
      LIMIT 1
    ) lr
    LEFT JOIN fundamental_metrics fm
      ON fm.symbol = c.symbol
     AND fm.report_date = lr.source_report_date
    LEFT JOIN patched pt ON pt.symbol = c.symbol
    LEFT JOIN ins90 ins ON ins.symbol = c.symbol
    LEFT JOIN own_agg own ON own.symbol = c.symbol
    LEFT JOIN LATERAL (
      SELECT
        CASE WHEN p_1m > 0 AND p_12m > 0 THEN (p_1m / p_12m) - 1.0 ELSE NULL END AS ret_12m_1m,
        CASE WHEN p_now > 0 AND p_3m > 0 THEN (p_now / p_3m) - 1.0 ELSE NULL END AS ret_3m,
        CASE WHEN p_now > 0 AND p_12m > 0 THEN (p_now / p_12m) - 1.0 ELSE NULL END AS ret_1y,
        high_52w,
        low_52w
      FROM (
        SELECT
          MAX(CASE WHEN rn = 1 THEN adj_close END) AS p_now,
          MAX(CASE WHEN rn = 22 THEN adj_close END) AS p_1m,
          MAX(CASE WHEN rn = 64 THEN adj_close END) AS p_3m,
          MAX(CASE WHEN rn = 253 THEN adj_close END) AS p_12m,
          MAX(CASE WHEN rn <= 252 THEN COALESCE(high, close) END) AS high_52w,
          MIN(CASE WHEN rn <= 252 THEN COALESCE(low, close) END) AS low_52w
        FROM (
          SELECT
            p.close,
            p.adj_close,
            p.high,
            p.low,
            ROW_NUMBER() OVER (ORDER BY p.date DESC) AS rn
          FROM prices p
          WHERE p.symbol = c.symbol
            AND p.date >= (lr.calc_date - INTERVAL '390 days')
            AND p.date <= lr.calc_date
        ) pw
      ) pa
    ) mom ON TRUE
    ORDER BY lr.market_cap DESC NULLS LAST, c.symbol ASC;
  `,
    sql`
    SELECT DISTINCT ON (m.series_id)
      m.series_id,
      TO_CHAR(m.obs_date, 'YYYY-MM-DD') AS obs_date_str,
      m.value
    FROM macro_rates m
    ORDER BY m.series_id, m.obs_date DESC;
  `,
  ]);

  const rows: ScreenerRow[] = rawRows.map((r) => {
    const sector = String(r.sector ?? "Unknown");
    return {
      symbol: String(r.symbol),
      companyName: String(r.company_name ?? r.symbol),
      sector,
      isFinancial: sector.trim().toLowerCase() === "financials",
      calcDate: String(r.calc_date),
      sourceReportDate: String(r.source_report_date),
      basis: r.basis === "FY" ? "FY" : "TTM",
      price: toNum(r.price),
      marketCap: toNum(r.market_cap),
      peRatio: toNum(r.pe_ratio),
      pbRatio: toNum(r.pb_ratio),
      roe: toNum(r.roe),
      evEbitda: toNum(r.ev_ebitda),
      evEbit: toNum(r.ev_ebit),
      evRevenue: toNum(r.ev_revenue),
      pFcf: toNum(r.p_fcf),
      fcfYield: toNum(r.fcf_yield),
      debtToEquity: toNum(r.debt_to_equity),
      netProfitMargin: toNum(r.net_profit_margin),
      grossMargin: toNum(r.gross_margin),
      operatingMargin: toNum(r.operating_margin),
      pretaxMargin: toNum(r.pretax_margin),
      sgaMargin: toNum(r.sga_margin),
      rdMargin: toNum(r.rd_margin),
      roa: toNum(r.roa),
      operatingRoa: toNum(r.operating_roa),
      roeAvg: toNum(r.roe_avg),
      roceCommon: toNum(r.roce_common),
      roicPretax: toNum(r.roic_pretax),
      roic: toNum(r.roic),
      roce: toNum(r.roce),
      taxBurden: toNum(r.tax_burden),
      interestBurden: toNum(r.interest_burden),
      debtToAssets: toNum(r.debt_to_assets),
      debtToCapital: toNum(r.debt_to_capital),
      equityRatio: toNum(r.equity_ratio),
      financialLeverage: toNum(r.financial_leverage),
      currentRatio: toNum(r.current_ratio),
      quickRatio: toNum(r.quick_ratio),
      cashRatio: toNum(r.cash_ratio),
      ocfRatio: toNum(r.ocf_ratio),
      interestCoverage: toNum(r.interest_coverage),
      assetTurnover: toNum(r.asset_turnover),
      cashTurnover: toNum(r.cash_turnover),
      receivablesTurnover: toNum(r.receivables_turnover),
      dso: toNum(r.dso),
      inventoryTurnover: toNum(r.inventory_turnover),
      doh: toNum(r.doh),
      workingCapitalTurnover: toNum(r.working_capital_turnover),
      fixedAssetTurnover: toNum(r.fixed_asset_turnover),
      bvps: toNum(r.bvps),
      fcfTtm: toNum(r.fcf_ttm),
      fcffTtm: toNum(r.fcff_ttm),
      fcfMargin: toNum(r.fcf_margin),
      capexToOcf: toNum(r.capex_to_ocf),
      dividendPayoutRatio: toNum(r.dividend_payout_ratio),
      retentionRate: toNum(r.retention_rate),
      sustainableGrowthRate: toNum(r.sustainable_growth_rate),
      piotroskiFScore: toNum(r.piotroski_f_score),
      altmanZScore: toNum(r.altman_z_score),
      beneishMScore: toNum(r.beneish_m_score),
      hasPatchedFields: Boolean(r.has_patched_fields),
      insiderBuyers90d: Number(r.insider_buyers_90d ?? 0),
      insiderBuy90d: toNum(r.insider_buy_90d),
      insiderDiscSell90d: toNum(r.insider_disc_sell_90d),
      insiderPlanSell90d: toNum(r.insider_plan_sell_90d),
      insiderNet90d: toNum(r.insider_net_90d),
      insiderNetEx10b590d: toNum(r.insider_net_ex10b5_90d),
      hasActive13d: Number(r.active_13d_count ?? 0) > 0,
      active13dCount: Number(r.active_13d_count ?? 0),
      owners5PctCount: Number(r.owners_5pct_count ?? 0),
      owners5PctTotalPct: toNum(r.owners_5pct_total_pct),
      ret12m1m: toNum(r.ret_12m_1m),
      ret3m: toNum(r.ret_3m),
      ret1y: toNum(r.ret_1y),
      high52w: toNum(r.high_52w),
      low52w: toNum(r.low_52w),
    };
  });

  const sectors = Array.from(new Set(rows.map((r) => r.sector))).sort();
  const latestCalcDate = rows.reduce<string | null>(
    (max, r) => (max === null || r.calcDate > max ? r.calcDate : max),
    null
  );


  const latestMacro: Record<string, MacroLatestEntry> = {};
  let macroAsOf: string | null = null;
  for (const mr of macroLatestRaw) {
    const val = toNum(mr.value);
    const dt = mr.obs_date_str ? String(mr.obs_date_str) : null;
    const sid = mr.series_id ? String(mr.series_id) : null;
    if (sid && dt && val !== null) {
      latestMacro[sid] = { value: val, date: dt };
      if (macroAsOf === null || dt > macroAsOf) macroAsOf = dt;
    }
  }
  const macroSnapshot: MacroSnapshot = {
    latest: latestMacro,
    asOfDate: macroAsOf,
  };

  return {
    rows,
    sectors,
    latestCalcDate,
    macroSnapshot,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getSymbolBundle(rawSymbol: string): Promise<SymbolBundle | null> {
  "use cache";
  const sym = rawSymbol.trim().toUpperCase();
  cacheLife("hours");
  cacheTag("market-data", `symbol-${sym}`);

  const compRows = await sql`
    SELECT symbol, COALESCE(company_name, symbol) AS company_name, COALESCE(sector, 'Unknown') AS sector, cik
    FROM companies
    WHERE symbol = ${sym}
    LIMIT 1;
  `;

  if (compRows.length === 0) {
    return null;
  }

  const c = compRows[0];
  const sector = String(c.sector ?? "Unknown");

  const [dailyRaw, fundRaw, metricRaw, segmentRaw, filingRaw, insiderRaw, ownershipRaw] = await Promise.all([
    sql`
      SELECT
        TO_CHAR(p.date, 'YYYY-MM-DD') AS date,
        p.open, p.high, p.low, p.close, p.adj_close, p.volume,
        fr.market_cap, fr.pe_ratio, fr.pb_ratio, fr.roe,
        fr.ev_ebitda, fr.ev_ebit, fr.ev_revenue, fr.p_fcf, fr.fcf_yield,
        fr.debt_to_equity,
        TO_CHAR(fr.source_report_date, 'YYYY-MM-DD') AS source_report_date,
        fr.basis
      FROM prices p
      LEFT JOIN fundamental_ratios fr
        ON fr.symbol = p.symbol AND fr.calc_date = p.date
      WHERE p.symbol = ${sym}
      ORDER BY p.date ASC;
    `,
    sql`
      SELECT
        TO_CHAR(report_date, 'YYYY-MM-DD') AS report_date,
        TO_CHAR(filing_date, 'YYYY-MM-DD') AS filing_date,
        period,
        revenue, cost_of_revenue, gross_profit, operating_income,
        pretax_income, income_tax_expense, interest_expense,
        depreciation_amortization, sga_expense, rd_expense,
        net_income, ebitda, eps, weighted_avg_shares,
        total_assets, current_assets, total_liabilities, current_liabilities,
        shareholders_equity, total_debt, cash_and_equivalents,
        short_term_investments, accounts_receivable, inventory, net_ppe,
        operating_cash_flow, capital_expenditure,
        common_dividends, preferred_dividends, patched_fields
      FROM fundamentals
      WHERE symbol = ${sym}
      ORDER BY report_date DESC, period ASC;
    `,
    sql`
      SELECT
        TO_CHAR(report_date, 'YYYY-MM-DD') AS report_date,
        TO_CHAR(filing_date, 'YYYY-MM-DD') AS filing_date,
        period, basis,
        net_profit_margin, gross_margin, operating_margin, pretax_margin, sga_margin, rd_margin,
        roa, operating_roa, roe_avg, roce_common, roic_pretax, roic, roce,
        tax_burden, interest_burden,
        debt_to_assets, debt_to_capital, equity_ratio, financial_leverage,
        current_ratio, quick_ratio, cash_ratio, ocf_ratio, interest_coverage,
        asset_turnover, cash_turnover, receivables_turnover, dso,
        inventory_turnover, doh, working_capital_turnover, fixed_asset_turnover,
        bvps, fcf_ttm, fcff_ttm, fcf_margin, capex_to_ocf,
        dividend_payout_ratio, retention_rate, sustainable_growth_rate,
        piotroski_f_score, altman_z_score, beneish_m_score
      FROM fundamental_metrics
      WHERE symbol = ${sym}
      ORDER BY report_date DESC;
    `,
    sql`
      SELECT
        TO_CHAR(report_date, 'YYYY-MM-DD') AS report_date,
        TO_CHAR(filing_date, 'YYYY-MM-DD') AS filing_date,
        fiscal_year,
        dimension_type,
        member_key,
        segment_name,
        revenue,
        profit,
        profit_metric,
        is_reconciling,
        reconciled,
        recon_diff_pct
      FROM company_segments
      WHERE symbol = ${sym}
      ORDER BY dimension_type ASC, report_date DESC, is_reconciling ASC, revenue DESC NULLS LAST;
    `,
    sql`
      SELECT
        accession_number,
        cik,
        form,
        TO_CHAR(filing_date, 'YYYY-MM-DD') AS filing_date,
        TO_CHAR(report_date, 'YYYY-MM-DD') AS report_date,
        TO_CHAR(acceptance_datetime AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS acceptance_datetime,
        items,
        primary_document,
        primary_doc_description,
        is_xbrl
      FROM company_filings
      WHERE symbol = ${sym}
      ORDER BY filing_date DESC, accession_number DESC;
    `,
    sql`
      SELECT
        accession_number,
        transaction_index,
        cik,
        form,
        TO_CHAR(filing_date, 'YYYY-MM-DD') AS filing_date,
        TO_CHAR(transaction_date, 'YYYY-MM-DD') AS transaction_date,
        insider_name,
        insider_cik,
        insider_title,
        is_director,
        is_officer,
        is_ten_percent_owner,
        security_title,
        transaction_code,
        acquired_disposed,
        shares,
        price_per_share,
        transaction_value,
        shares_after,
        ownership_type,
        is_10b5_1,
        is_10b5_1_source,
        primary_document
      FROM insider_transactions
      WHERE symbol = ${sym}
      ORDER BY filing_date DESC, transaction_date DESC NULLS LAST, transaction_index ASC;
    `,
    sql`
      SELECT
        bo.accession_number,
        bo.reporting_person_index,
        bo.cik,
        bo.form,
        bo.schedule_type,
        bo.is_amendment,
        TO_CHAR(bo.filing_date, 'YYYY-MM-DD') AS filing_date_str,
        TO_CHAR(bo.event_date, 'YYYY-MM-DD') AS event_date_str,
        bo.file_number,
        bo.securities_class,
        bo.rule_designation,
        bo.reporting_person_name,
        bo.reporting_person_cik,
        bo.reporting_person_types,
        bo.citizenship,
        bo.shares_owned,
        bo.percent_of_class,
        bo.sole_voting_power,
        bo.shared_voting_power,
        bo.sole_dispositive_power,
        bo.shared_dispositive_power,
        bo.purpose_summary,
        bo.primary_document
      FROM beneficial_ownership bo
      WHERE bo.symbol = ${sym}
      ORDER BY
        bo.filing_date DESC,
        bo.event_date DESC NULLS LAST,
        bo.accession_number DESC,
        bo.reporting_person_index ASC;
    `,
  ]);

  const dailySeries: DailySeriesPoint[] = dailyRaw.map((r) => ({
    date: String(r.date_str),
    open: toNum(r.open),
    high: toNum(r.high),
    low: toNum(r.low),
    close: toNum(r.close),
    adjClose: toNum(r.adj_close),
    volume: toNum(r.volume),
    marketCap: toNum(r.market_cap),
    peRatio: toNum(r.pe_ratio),
    pbRatio: toNum(r.pb_ratio),
    roe: toNum(r.roe),
    evEbitda: toNum(r.ev_ebitda),
    evEbit: toNum(r.ev_ebit),
    evRevenue: toNum(r.ev_revenue),
    pFcf: toNum(r.p_fcf),
    fcfYield: toNum(r.fcf_yield),
    debtToEquity: toNum(r.debt_to_equity),
    sourceReportDate: r.source_report_date ? String(r.source_report_date) : null,
    basis: r.basis === "FY" ? "FY" : r.basis === "TTM" ? "TTM" : null,
  }));

  const fundamentals: FundamentalStatementRow[] = fundRaw.map((r) => ({
    reportDate: String(r.report_date),
    filingDate: r.filing_date ? String(r.filing_date) : null,
    period: String(r.period),
    revenue: toNum(r.revenue),
    costOfRevenue: toNum(r.cost_of_revenue),
    grossProfit: toNum(r.gross_profit),
    operatingIncome: toNum(r.operating_income),
    pretaxIncome: toNum(r.pretax_income),
    incomeTaxExpense: toNum(r.income_tax_expense),
    interestExpense: toNum(r.interest_expense),
    depreciationAmortization: toNum(r.depreciation_amortization),
    sgaExpense: toNum(r.sga_expense),
    rdExpense: toNum(r.rd_expense),
    netIncome: toNum(r.net_income),
    ebitda: toNum(r.ebitda),
    eps: toNum(r.eps),
    weightedAvgShares: toNum(r.weighted_avg_shares),
    totalAssets: toNum(r.total_assets),
    currentAssets: toNum(r.current_assets),
    totalLiabilities: toNum(r.total_liabilities),
    currentLiabilities: toNum(r.current_liabilities),
    shareholdersEquity: toNum(r.shareholders_equity),
    totalDebt: toNum(r.total_debt),
    cashAndEquivalents: toNum(r.cash_and_equivalents),
    shortTermInvestments: toNum(r.short_term_investments),
    accountsReceivable: toNum(r.accounts_receivable),
    inventory: toNum(r.inventory),
    netPpe: toNum(r.net_ppe),
    operatingCashFlow: toNum(r.operating_cash_flow),
    capitalExpenditure: toNum(r.capital_expenditure),
    commonDividends: toNum(r.common_dividends),
    preferredDividends: toNum(r.preferred_dividends),
    patchedFields: Array.isArray(r.patched_fields) ? r.patched_fields.map(String) : [],
  }));

  const metrics: MetricHistoryRow[] = metricRaw.map((r) => ({
    reportDate: String(r.report_date),
    filingDate: String(r.filing_date),
    period: String(r.period),
    basis: r.basis === "FY" ? "FY" : "TTM",
    netProfitMargin: toNum(r.net_profit_margin),
    grossMargin: toNum(r.gross_margin),
    operatingMargin: toNum(r.operating_margin),
    pretaxMargin: toNum(r.pretax_margin),
    sgaMargin: toNum(r.sga_margin),
    rdMargin: toNum(r.rd_margin),
    roa: toNum(r.roa),
    operatingRoa: toNum(r.operating_roa),
    roeAvg: toNum(r.roe_avg),
    roceCommon: toNum(r.roce_common),
    roicPretax: toNum(r.roic_pretax),
    roic: toNum(r.roic),
    roce: toNum(r.roce),
    taxBurden: toNum(r.tax_burden),
    interestBurden: toNum(r.interest_burden),
    debtToAssets: toNum(r.debt_to_assets),
    debtToCapital: toNum(r.debt_to_capital),
    equityRatio: toNum(r.equity_ratio),
    financialLeverage: toNum(r.financial_leverage),
    currentRatio: toNum(r.current_ratio),
    quickRatio: toNum(r.quick_ratio),
    cashRatio: toNum(r.cash_ratio),
    ocfRatio: toNum(r.ocf_ratio),
    interestCoverage: toNum(r.interest_coverage),
    assetTurnover: toNum(r.asset_turnover),
    cashTurnover: toNum(r.cash_turnover),
    receivablesTurnover: toNum(r.receivables_turnover),
    dso: toNum(r.dso),
    inventoryTurnover: toNum(r.inventory_turnover),
    doh: toNum(r.doh),
    workingCapitalTurnover: toNum(r.working_capital_turnover),
    fixedAssetTurnover: toNum(r.fixed_asset_turnover),
    bvps: toNum(r.bvps),
    fcfTtm: toNum(r.fcf_ttm),
    fcffTtm: toNum(r.fcff_ttm),
    fcfMargin: toNum(r.fcf_margin),
    capexToOcf: toNum(r.capex_to_ocf),
    dividendPayoutRatio: toNum(r.dividend_payout_ratio),
    retentionRate: toNum(r.retention_rate),
    sustainableGrowthRate: toNum(r.sustainable_growth_rate),
    piotroskiFScore: toNum(r.piotroski_f_score),
    altmanZScore: toNum(r.altman_z_score),
    beneishMScore: toNum(r.beneish_m_score),
  }));

  const segments: SegmentRow[] = segmentRaw.map((r) => {
    const dim = String(r.dimension_type);
    const dimensionType: SegmentDimension =
      dim === "product" || dim === "geography" ? dim : "operating_segment";
    return {
      reportDate: String(r.report_date),
      filingDate: String(r.filing_date),
      fiscalYear: Number(r.fiscal_year),
      dimensionType,
      memberKey: String(r.member_key),
      segmentName: String(r.segment_name),
      revenue: toNum(r.revenue),
      profit: toNum(r.profit),
      profitMetric: r.profit_metric ? String(r.profit_metric) : null,
      isReconciling: Boolean(r.is_reconciling),
      reconciled: Boolean(r.reconciled),
      reconDiffPct: toNum(r.recon_diff_pct),
    };
  });

  const filings: FilingRow[] = filingRaw.map((r) => ({
    accessionNumber: String(r.accession_number),
    cik: String(r.cik),
    form: String(r.form),
    filingDate: String(r.filing_date),
    reportDate: r.report_date ? String(r.report_date) : null,
    acceptanceDatetime: r.acceptance_datetime ? String(r.acceptance_datetime) : null,
    items: Array.isArray(r.items) ? r.items.map(String) : [],
    primaryDocument: r.primary_document ? String(r.primary_document) : null,
    primaryDocDescription: r.primary_doc_description ? String(r.primary_doc_description) : null,
    isXbrl: Boolean(r.is_xbrl),
  }));

  const insiders: InsiderTransactionRow[] = insiderRaw.map((r) => ({
    accessionNumber: String(r.accession_number),
    transactionIndex: Number(r.transaction_index),
    cik: String(r.cik),
    form: String(r.form),
    filingDate: String(r.filing_date),
    transactionDate: r.transaction_date ? String(r.transaction_date) : null,
    insiderName: String(r.insider_name),
    insiderCik: r.insider_cik ? String(r.insider_cik) : null,
    insiderTitle: r.insider_title ? String(r.insider_title) : null,
    isDirector: Boolean(r.is_director),
    isOfficer: Boolean(r.is_officer),
    isTenPercentOwner: Boolean(r.is_ten_percent_owner),
    securityTitle: r.security_title ? String(r.security_title) : null,
    transactionCode: String(r.transaction_code),
    acquiredDisposed: r.acquired_disposed ? String(r.acquired_disposed) : null,
    shares: toNum(r.shares),
    pricePerShare: toNum(r.price_per_share),
    transactionValue: toNum(r.transaction_value),
    sharesAfter: toNum(r.shares_after),
    ownershipType: r.ownership_type ? String(r.ownership_type) : null,
    is10b51: Boolean(r.is_10b5_1),
    is10b51Source: r.is_10b5_1_source ? String(r.is_10b5_1_source) : null,
    primaryDocument: r.primary_document ? String(r.primary_document) : null,
  }));

  const ownership: BeneficialOwnershipRow[] = ownershipRaw.map((r) => ({
    accessionNumber: String(r.accession_number),
    reportingPersonIndex: Number(r.reporting_person_index),
    cik: String(r.cik),
    form: String(r.form),
    scheduleType: String(r.schedule_type) === "13D" ? "13D" : "13G",
    isAmendment: Boolean(r.is_amendment),
    filingDate: String(r.filing_date_str),
    eventDate: r.event_date_str ? String(r.event_date_str) : null,
    fileNumber: r.file_number ? String(r.file_number) : null,
    securitiesClass: r.securities_class ? String(r.securities_class) : null,
    ruleDesignation: r.rule_designation ? String(r.rule_designation) : null,
    reportingPersonName: String(r.reporting_person_name),
    reportingPersonCik: r.reporting_person_cik ? String(r.reporting_person_cik) : null,
    reportingPersonTypes: r.reporting_person_types ? String(r.reporting_person_types) : null,
    citizenship: r.citizenship ? String(r.citizenship) : null,
    sharesOwned: toNum(r.shares_owned),
    percentOfClass: toNum(r.percent_of_class),
    soleVotingPower: toNum(r.sole_voting_power),
    sharedVotingPower: toNum(r.shared_voting_power),
    soleDispositivePower: toNum(r.sole_dispositive_power),
    sharedDispositivePower: toNum(r.shared_dispositive_power),
    purposeSummary: r.purpose_summary ? String(r.purpose_summary) : null,
    primaryDocument: r.primary_document ? String(r.primary_document) : null,
  }));

  return {
    company: {
      symbol: String(c.symbol),
      companyName: String(c.company_name),
      sector,
      cik: c.cik ? String(c.cik) : null,
      isFinancial: sector.trim().toLowerCase() === "financials",
    },
    dailySeries,
    fundamentals,
    metrics,
    segments,
    filings,
    insiders,
    ownership,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getMacroRatesHistory(): Promise<MacroHistoryPayload> {
  "use cache";
  cacheLife("hours");
  cacheTag("market-data", "macro-rates");

  const raw = await sql`
    SELECT
      m.series_id,
      TO_CHAR(m.obs_date, 'YYYY-MM-DD') AS obs_date_str,
      m.value
    FROM macro_rates m
    ORDER BY m.series_id ASC, m.obs_date ASC;
  `;

  const series: Record<string, MacroRatePoint[]> = {};
  let asOfDate: string | null = null;

  for (const r of raw) {
    const sid = String(r.series_id);
    const dt = String(r.obs_date_str);
    const val = toNum(r.value);
    if (val === null) continue;
    if (!series[sid]) series[sid] = [];
    series[sid].push({ date: dt, value: val });
    if (asOfDate === null || dt > asOfDate) asOfDate = dt;
  }

  return {
    series,
    asOfDate,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getBenchmarkSeries(symbol = "SPY"): Promise<BenchmarkPayload> {
  "use cache";
  cacheLife("hours");
  cacheTag("market-data");

  const sym = symbol.trim().toUpperCase() || "SPY";
  const raw = await sql`
    SELECT
      TO_CHAR(bp.date, 'YYYY-MM-DD') AS date_str,
      bp.close,
      bp.adj_close
    FROM benchmark_prices bp
    WHERE bp.symbol = ${sym}
    ORDER BY bp.date ASC;
  `;

  const points: BenchmarkPoint[] = [];
  for (const r of raw) {
    const close = toNum(r.close);
    const adjClose = toNum(r.adj_close) ?? close;
    if (r.date_str && close !== null && adjClose !== null) {
      points.push({
        date: String(r.date),
        close,
        adjClose,
      });
    }
  }

  return {
    symbol: sym,
    points,
    asOfDate: points.length > 0 ? points[points.length - 1].date : null,
    fetchedAt: new Date().toISOString(),
  };
}
