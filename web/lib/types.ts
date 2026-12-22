export type ModuleId = "SCR" | "PX" | "MET" | "FIN" | "PEER" | "SEG" | "COMP" | "RISK" | "VAL" | "PORT" | "CRV" | "CF" | "GPTR";
export type LayoutMode = "1" | "2H" | "2V" | "4Q";

export interface PaneState {
  id: string;
  module: ModuleId;
  symbol: string;
  linked: boolean;
}

export interface ScreenerRow {
  symbol: string;
  companyName: string;
  sector: string;
  isFinancial: boolean;
  calcDate: string;
  sourceReportDate: string;
  basis: "TTM" | "FY";
  price: number | null;
  marketCap: number | null;
  // Daily valuation multiples
  peRatio: number | null;
  pbRatio: number | null;
  roe: number | null;
  evEbitda: number | null;
  evEbit: number | null;
  evRevenue: number | null;
  pFcf: number | null;
  fcfYield: number | null;
  debtToEquity: number | null;
  // Margins
  netProfitMargin: number | null;
  grossMargin: number | null;
  operatingMargin: number | null;
  pretaxMargin: number | null;
  sgaMargin: number | null;
  rdMargin: number | null;
  // Returns & 5-factor DuPont
  roa: number | null;
  operatingRoa: number | null;
  roeAvg: number | null;
  roceCommon: number | null;
  roicPretax: number | null;
  roic: number | null;
  roce: number | null;
  taxBurden: number | null;
  interestBurden: number | null;
  // Leverage & Liquidity
  debtToAssets: number | null;
  debtToCapital: number | null;
  equityRatio: number | null;
  financialLeverage: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  cashRatio: number | null;
  ocfRatio: number | null;
  interestCoverage: number | null;
  // Efficiency
  assetTurnover: number | null;
  cashTurnover: number | null;
  receivablesTurnover: number | null;
  dso: number | null;
  inventoryTurnover: number | null;
  doh: number | null;
  workingCapitalTurnover: number | null;
  fixedAssetTurnover: number | null;
  // Per-share, Cash Flow & Dividends
  bvps: number | null;
  fcfTtm: number | null;
  fcffTtm: number | null;
  fcfMargin: number | null;
  capexToOcf: number | null;
  dividendPayoutRatio: number | null;
  retentionRate: number | null;
  sustainableGrowthRate: number | null;
  piotroskiFScore: number | null;
  altmanZScore: number | null;
  beneishMScore: number | null;
  hasPatchedFields: boolean;
  // Trailing 90D SEC Form 4 open-market insider signals
  insiderBuyers90d: number;
  insiderBuy90d: number | null;
  insiderDiscSell90d: number | null;
  insiderPlanSell90d: number | null;
  insiderNet90d: number | null;
  insiderNetEx10b590d: number | null;
  // SEC Schedule 13D/13G 5%+ beneficial ownership summary
  hasActive13d: boolean;
  active13dCount: number;
  owners5PctCount: number;
  owners5PctTotalPct: number | null;
  // Price momentum & 52-week trading range (prices.adj_close / high / low)
  ret12m1m: number | null;
  ret3m: number | null;
  ret1y: number | null;
  high52w: number | null;
  low52w: number | null;
}

export interface MacroLatestEntry {
  value: number;
  date: string;
}

export interface MacroSnapshot {
  latest: Record<string, MacroLatestEntry>;
  asOfDate: string | null;
}

export interface MacroRatePoint {
  date: string;
  value: number;
}

export interface MacroHistoryPayload {
  series: Record<string, MacroRatePoint[]>;
  asOfDate: string | null;
  fetchedAt: string;
}

export interface ScreenerPayload {
  rows: ScreenerRow[];
  sectors: string[];
  latestCalcDate: string | null;
  macroSnapshot?: MacroSnapshot;
  fetchedAt: string;
}

export interface DailySeriesPoint {
  date: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  adjClose: number | null;
  volume: number | null;
  marketCap: number | null;
  peRatio: number | null;
  pbRatio: number | null;
  roe: number | null;
  evEbitda: number | null;
  evEbit: number | null;
  evRevenue: number | null;
  pFcf: number | null;
  fcfYield: number | null;
  debtToEquity: number | null;
  sourceReportDate: string | null;
  basis: "TTM" | "FY" | null;
}

export interface FundamentalStatementRow {
  reportDate: string;
  filingDate: string | null;
  period: string;
  revenue: number | null;
  costOfRevenue: number | null;
  grossProfit: number | null;
  operatingIncome: number | null;
  pretaxIncome: number | null;
  incomeTaxExpense: number | null;
  interestExpense: number | null;
  depreciationAmortization: number | null;
  sgaExpense: number | null;
  rdExpense: number | null;
  netIncome: number | null;
  ebitda: number | null;
  eps: number | null;
  weightedAvgShares: number | null;
  totalAssets: number | null;
  currentAssets: number | null;
  totalLiabilities: number | null;
  currentLiabilities: number | null;
  shareholdersEquity: number | null;
  totalDebt: number | null;
  cashAndEquivalents: number | null;
  shortTermInvestments: number | null;
  accountsReceivable: number | null;
  inventory: number | null;
  netPpe: number | null;
  operatingCashFlow: number | null;
  capitalExpenditure: number | null;
  commonDividends: number | null;
  preferredDividends: number | null;
  patchedFields: string[];
}

export interface MetricHistoryRow {
  reportDate: string;
  filingDate: string;
  period: string;
  basis: "TTM" | "FY";
  netProfitMargin: number | null;
  grossMargin: number | null;
  operatingMargin: number | null;
  pretaxMargin: number | null;
  sgaMargin: number | null;
  rdMargin: number | null;
  roa: number | null;
  operatingRoa: number | null;
  roeAvg: number | null;
  roceCommon: number | null;
  roicPretax: number | null;
  roic: number | null;
  roce: number | null;
  taxBurden: number | null;
  interestBurden: number | null;
  debtToAssets: number | null;
  debtToCapital: number | null;
  equityRatio: number | null;
  financialLeverage: number | null;
  currentRatio: number | null;
  quickRatio: number | null;
  cashRatio: number | null;
  ocfRatio: number | null;
  interestCoverage: number | null;
  assetTurnover: number | null;
  cashTurnover: number | null;
  receivablesTurnover: number | null;
  dso: number | null;
  inventoryTurnover: number | null;
  doh: number | null;
  workingCapitalTurnover: number | null;
  fixedAssetTurnover: number | null;
  bvps: number | null;
  fcfTtm: number | null;
  fcffTtm: number | null;
  fcfMargin: number | null;
  capexToOcf: number | null;
  dividendPayoutRatio: number | null;
  retentionRate: number | null;
  sustainableGrowthRate: number | null;
  piotroskiFScore: number | null;
  altmanZScore: number | null;
  beneishMScore: number | null;
}

export type SegmentDimension = "operating_segment" | "product" | "geography";

export interface SegmentRow {
  reportDate: string;
  filingDate: string;
  fiscalYear: number;
  dimensionType: SegmentDimension;
  memberKey: string;
  segmentName: string;
  revenue: number | null;
  profit: number | null;
  profitMetric: string | null;
  isReconciling: boolean;
  reconciled: boolean;
  reconDiffPct: number | null;
}

export interface FilingRow {
  accessionNumber: string;
  cik: string;
  form: string;
  filingDate: string;
  reportDate: string | null;
  acceptanceDatetime: string | null;
  items: string[];
  primaryDocument: string | null;
  primaryDocDescription: string | null;
  isXbrl: boolean;
}

export interface InsiderTransactionRow {
  accessionNumber: string;
  transactionIndex: number;
  cik: string;
  form: string;
  filingDate: string;
  transactionDate: string | null;
  insiderName: string;
  insiderCik: string | null;
  insiderTitle: string | null;
  isDirector: boolean;
  isOfficer: boolean;
  isTenPercentOwner: boolean;
  securityTitle: string | null;
  transactionCode: string;
  acquiredDisposed: string | null;
  shares: number | null;
  pricePerShare: number | null;
  transactionValue: number | null;
  sharesAfter: number | null;
  ownershipType: string | null;
  is10b51: boolean;
  is10b51Source: string | null;
  primaryDocument: string | null;
}

export interface BeneficialOwnershipRow {
  accessionNumber: string;
  reportingPersonIndex: number;
  cik: string;
  form: string;
  scheduleType: "13D" | "13G";
  isAmendment: boolean;
  filingDate: string;
  eventDate: string | null;
  fileNumber: string | null;
  securitiesClass: string | null;
  ruleDesignation: string | null;
  reportingPersonName: string;
  reportingPersonCik: string | null;
  reportingPersonTypes: string | null;
  citizenship: string | null;
  sharesOwned: number | null;
  percentOfClass: number | null;
  soleVotingPower: number | null;
  sharedVotingPower: number | null;
  soleDispositivePower: number | null;
  sharedDispositivePower: number | null;
  purposeSummary: string | null;
  primaryDocument: string | null;
}

export interface SymbolBundle {
  company: {
    symbol: string;
    companyName: string;
    sector: string;
    cik: string | null;
    isFinancial: boolean;
  };
  dailySeries: DailySeriesPoint[];
  fundamentals: FundamentalStatementRow[];
  metrics: MetricHistoryRow[];
  segments: SegmentRow[];
  filings: FilingRow[];
  insiders: InsiderTransactionRow[];
  ownership: BeneficialOwnershipRow[];
  fetchedAt: string;
}

export interface BenchmarkPoint {
  date: string;
  close: number;
  adjClose: number;
}

export interface BenchmarkPayload {
  symbol: string;
  points: BenchmarkPoint[];
  asOfDate: string | null;
  fetchedAt: string;
}
