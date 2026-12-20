import type { BenchmarkPayload, DailySeriesPoint, SymbolBundle } from "@/lib/types";

export type OptStrategyId = "CURRENT" | "MIN_VAR" | "MAX_SHARPE" | "RISK_PARITY";
export type OptPriceBasis = "ADJ" | "CLOSE";
export type OptTimeRange = "1Y" | "3Y" | "5Y" | "ALL";

export interface StrategySnapshot {
  id: OptStrategyId;
  label: string;
  weights: number[];
  annReturn: number;
  annVol: number;
  sharpe: number | null;
  divRatio: number | null;
  effectiveN: number;
  maxWeight: number;
  riskShares: number[];
  maxRiskShare: number;
}

export interface StressRegimeSpec {
  id: string;
  name: string;
  start: string;
  end: string;
}

export interface StressRegimeResult {
  id: string;
  name: string;
  start: string;
  end: string;
  nDays: number;
  coveredCount: number;
  totalCount: number;
  currReturn: number | null;
  currMaxDd: number | null;
  optReturn: number | null;
  optMaxDd: number | null;
  spyReturn: number | null;
  spyMaxDd: number | null;
  optVsCurr: number | null;
  optVsSpy: number | null;
}

export interface PortfolioOptimizationResult {
  symbols: string[];
  nDays: number;
  startDate: string | null;
  endDate: string | null;
  effectiveMaxWeight: number;
  shrinkageApplied: boolean;
  rfAnnual: number;
  assetAnnVols: number[];
  assetAnnMeans: number[];
  strategies: Record<OptStrategyId, StrategySnapshot>;
  stressByStrategy: Record<Exclude<OptStrategyId, "CURRENT">, StressRegimeResult[]>;
}

export const STRESS_REGIMES: StressRegimeSpec[] = [
  { id: "covid2020", name: "COVID-19 Crash", start: "2020-02-19", end: "2020-03-23" },
  { id: "bear2022", name: "2022 Rate-Hike Bear", start: "2022-01-03", end: "2022-10-12" },
  { id: "aug2024", name: "Aug 2024 Vol Shock", start: "2024-07-16", end: "2024-08-05" },
  { id: "spring2025", name: "Spring 2025 Selloff", start: "2025-02-19", end: "2025-04-08" },
  { id: "fall2026", name: "Q4 2026 Pullback", start: "2026-10-06", end: "2026-12-15" },
];

function resolvePx(pt: DailySeriesPoint, basis: OptPriceBasis): number | null {
  const raw = basis === "ADJ" ? (pt.adjClose ?? pt.close) : pt.close;
  return raw !== null && Number.isFinite(raw) && raw > 0 ? raw : null;
}

function subtractYearsIso(isoDate: string, years: number): string {
  const ms = Date.parse(isoDate);
  if (!Number.isFinite(ms)) return "2020-01-01";
  return new Date(ms - Math.round(years * 365.25) * 86400000).toISOString().slice(0, 10);
}

/**
 * Exact Euclidean projection onto the capped simplex:
 * { w : 0 <= w_i <= maxW, sum_i w_i = 1 }
 */
export function projectBoxedSimplex(v: number[], maxW: number): number[] {
  const n = v.length;
  if (n === 0) return [];
  const cap = Math.min(1, Math.max(maxW, 1 / n + 1e-9));

  let lo = Math.min(...v) - cap - 1;
  let hi = Math.max(...v) + 1;

  for (let iter = 0; iter < 60; iter++) {
    const mid = 0.5 * (lo + hi);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const val = v[i] - mid;
      sum += val <= 0 ? 0 : val >= cap ? cap : val;
    }
    if (sum > 1) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const tau = 0.5 * (lo + hi);
  const out = new Array<number>(n);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const val = v[i] - tau;
    out[i] = val <= 0 ? 0 : val >= cap ? cap : val;
    total += out[i];
  }
  if (total > 1e-12) {
    for (let i = 0; i < n; i++) out[i] /= total;
  } else {
    for (let i = 0; i < n; i++) out[i] = 1 / n;
  }
  return out;
}

function matVec(cov: number[][], w: number[]): number[] {
  const n = w.length;
  const out = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    let s = 0;
    const row = cov[i];
    for (let j = 0; j < n; j++) s += row[j] * w[j];
    out[i] = s;
  }
  return out;
}

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function optimizeMinVariance(cov: number[][], maxW: number): number[] {
  const n = cov.length;
  if (n <= 1) return [1];

  // Inverse-volatility start
  let w = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const v = Math.max(cov[i][i], 1e-8);
    w[i] = 1 / Math.sqrt(v);
  }
  w = projectBoxedSimplex(w, maxW);

  let trace = 0;
  for (let i = 0; i < n; i++) trace += Math.max(cov[i][i], 0);
  const baseStep = trace > 1e-12 ? 0.5 / trace : 1.0;

  for (let iter = 0; iter < 400; iter++) {
    const sw = matVec(cov, w);
    const curObj = 0.5 * dot(w, sw);
    let step = baseStep;
    let accepted = false;
    for (let ls = 0; ls < 12; ls++) {
      const cand = new Array<number>(n);
      for (let i = 0; i < n; i++) cand[i] = w[i] - step * sw[i];
      const proj = projectBoxedSimplex(cand, maxW);
      const nextObj = 0.5 * dot(proj, matVec(cov, proj));
      if (nextObj <= curObj + 1e-14) {
        w = proj;
        accepted = true;
        break;
      }
      step *= 0.5;
    }
    if (!accepted) break;
  }
  return w;
}

function optimizeMaxSharpe(
  mu: number[],
  cov: number[][],
  rfAnnual: number,
  maxW: number,
  seedWeights: number[][]
): number[] {
  const n = mu.length;
  if (n <= 1) return [1];

  const sharpeOf = (w: number[]): number => {
    const v = dot(w, matVec(cov, w));
    if (v <= 1e-14) return -1e9;
    return (dot(w, mu) - rfAnnual) / Math.sqrt(v);
  };

  let bestW = projectBoxedSimplex(new Array<number>(n).fill(1 / n), maxW);
  let bestS = sharpeOf(bestW);

  const starts: number[][] = [bestW, ...seedWeights.map((s) => projectBoxedSimplex(s, maxW))];
  // Add top-excess-return concentrated feasible start
  const ranked = mu
    .map((m, idx) => ({ idx, ex: m - rfAnnual }))
    .sort((a, b) => b.ex - a.ex);
  const topStart = new Array<number>(n).fill(0);
  let rem = 1;
  for (const r of ranked) {
    if (rem <= 1e-9) break;
    const alloc = Math.min(maxW, rem);
    topStart[r.idx] = alloc;
    rem -= alloc;
  }
  starts.push(projectBoxedSimplex(topStart, maxW));

  for (const init of starts) {
    let w = [...init];
    let curS = sharpeOf(w);
    if (curS > bestS) {
      bestS = curS;
      bestW = [...w];
    }

    for (let iter = 0; iter < 250; iter++) {
      const sw = matVec(cov, w);
      const v = dot(w, sw);
      if (v <= 1e-14) break;
      const sigma = Math.sqrt(v);
      const excess = dot(w, mu) - rfAnnual;
      // Gradient of Sharpe = (mu - rf)/sigma - (excess / sigma^3) * (Sigma * w)
      const grad = new Array<number>(n);
      let gNorm = 0;
      for (let i = 0; i < n; i++) {
        grad[i] = (mu[i] - rfAnnual) / sigma - (excess / (v * sigma)) * sw[i];
        gNorm += grad[i] * grad[i];
      }
      gNorm = Math.sqrt(gNorm);
      if (gNorm < 1e-10) break;

      let step = 0.25 / gNorm;
      let improved = false;
      for (let ls = 0; ls < 14; ls++) {
        const cand = new Array<number>(n);
        for (let i = 0; i < n; i++) cand[i] = w[i] + step * grad[i];
        const proj = projectBoxedSimplex(cand, maxW);
        const nextS = sharpeOf(proj);
        if (nextS > curS + 1e-9) {
          w = proj;
          curS = nextS;
          improved = true;
          break;
        }
        step *= 0.5;
      }
      if (!improved) break;
    }

    if (curS > bestS) {
      bestS = curS;
      bestW = [...w];
    }
  }

  return bestW;
}

function optimizeRiskParity(cov: number[][], maxW: number): number[] {
  const n = cov.length;
  if (n <= 1) return [1];

  // Start from inverse volatility
  let w = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    w[i] = 1 / Math.sqrt(Math.max(cov[i][i], 1e-8));
  }
  w = projectBoxedSimplex(w, maxW);

  const target = 1 / n;
  for (let iter = 0; iter < 300; iter++) {
    const sw = matVec(cov, w);
    const portVar = dot(w, sw);
    if (portVar <= 1e-14) break;

    let maxErr = 0;
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      const rc = (w[i] * sw[i]) / portVar;
      maxErr = Math.max(maxErr, Math.abs(rc - target));
      const mrc = Math.max(sw[i], 1e-10);
      // Multiplicative fixed-point step with damping
      const ratio = Math.sqrt((target * portVar) / Math.max(w[i] * mrc, 1e-14));
      next[i] = w[i] * (0.5 + 0.5 * Math.min(2.0, Math.max(0.25, ratio)));
    }
    w = projectBoxedSimplex(next, maxW);
    if (maxErr < 1e-5) break;
  }
  return w;
}

function buildStrategySnapshot(
  id: OptStrategyId,
  label: string,
  weights: number[],
  mu: number[],
  cov: number[][],
  assetVols: number[],
  rfAnnual: number
): StrategySnapshot {
  const sw = matVec(cov, weights);
  const portVar = Math.max(0, dot(weights, sw));
  const annVol = Math.sqrt(portVar);
  const annReturn = dot(weights, mu);
  const sharpe = annVol > 1e-10 ? (annReturn - rfAnnual) / annVol : null;

  let weightedVol = 0;
  let sumSqW = 0;
  let maxW = 0;
  const riskShares = new Array<number>(weights.length).fill(0);
  let maxRiskShare = 0;

  for (let i = 0; i < weights.length; i++) {
    weightedVol += weights[i] * assetVols[i];
    sumSqW += weights[i] * weights[i];
    if (weights[i] > maxW) maxW = weights[i];
    const rc = portVar > 1e-14 ? (weights[i] * sw[i]) / portVar : 0;
    riskShares[i] = rc;
    if (rc > maxRiskShare) maxRiskShare = rc;
  }

  return {
    id,
    label,
    weights,
    annReturn,
    annVol,
    sharpe,
    divRatio: annVol > 1e-10 ? weightedVol / annVol : null,
    effectiveN: sumSqW > 1e-12 ? 1 / sumSqW : weights.length,
    maxWeight: maxW,
    riskShares,
    maxRiskShare,
  };
}

function simulateRegimeBasket(
  symbols: string[],
  weights: number[],
  pxMaps: Map<string, Map<string, number>>,
  start: string,
  end: string
): { totalRet: number | null; maxDd: number | null; covered: number; nDays: number } {
  // Include only symbols with at least 2 price points inside [start, end]
  const activeIdx: number[] = [];
  const activeDateSets: Set<string>[] = [];

  for (let i = 0; i < symbols.length; i++) {
    const mp = pxMaps.get(symbols[i]);
    if (!mp) continue;
    const s = new Set<string>();
    for (const dt of mp.keys()) {
      if (dt >= start && dt <= end) s.add(dt);
    }
    if (s.size >= 5) {
      activeIdx.push(i);
      activeDateSets.push(s);
    }
  }

  if (activeIdx.length === 0) {
    return { totalRet: null, maxDd: null, covered: 0, nDays: 0 };
  }

  let common = Array.from(activeDateSets[0]);
  for (let k = 1; k < activeDateSets.length; k++) {
    const setK = activeDateSets[k];
    common = common.filter((d) => setK.has(d));
  }
  common.sort();
  if (common.length < 3) {
    return { totalRet: null, maxDd: null, covered: activeIdx.length, nDays: common.length };
  }

  let wSum = 0;
  for (const idx of activeIdx) wSum += Math.max(0, weights[idx]);
  const vals = activeIdx.map((idx) =>
    wSum > 1e-12 ? (Math.max(0, weights[idx]) / wSum) * 100 : 100 / activeIdx.length
  );

  let peak = 100;
  let maxDd = 0;
  let portVal = 100;

  for (let t = 1; t < common.length; t++) {
    const prevDt = common[t - 1];
    const currDt = common[t];
    let nextVal = 0;
    for (let k = 0; k < activeIdx.length; k++) {
      const mp = pxMaps.get(symbols[activeIdx[k]])!;
      const r = mp.get(currDt)! / mp.get(prevDt)! - 1;
      vals[k] = vals[k] * (1 + r);
      nextVal += vals[k];
    }
    portVal = nextVal;
    if (portVal > peak) peak = portVal;
    const dd = peak > 0 ? portVal / peak - 1 : 0;
    if (dd < maxDd) maxDd = dd;
  }

  return {
    totalRet: portVal / 100 - 1,
    maxDd,
    covered: activeIdx.length,
    nDays: common.length - 1,
  };
}

function simulateSpyRegime(
  spyMap: Map<string, number>,
  start: string,
  end: string
): { totalRet: number | null; maxDd: number | null } {
  const dates: string[] = [];
  for (const dt of spyMap.keys()) {
    if (dt >= start && dt <= end) dates.push(dt);
  }
  dates.sort();
  if (dates.length < 3) return { totalRet: null, maxDd: null };

  const p0 = spyMap.get(dates[0])!;
  let peak = p0;
  let maxDd = 0;
  for (const dt of dates) {
    const p = spyMap.get(dt)!;
    if (p > peak) peak = p;
    const dd = peak > 0 ? p / peak - 1 : 0;
    if (dd < maxDd) maxDd = dd;
  }
  const pEnd = spyMap.get(dates[dates.length - 1])!;
  return { totalRet: p0 > 0 ? pEnd / p0 - 1 : null, maxDd };
}

export function computePortfolioOptimization(params: {
  symbols: string[];
  currentWeights: number[];
  bundles: Record<string, SymbolBundle>;
  benchmark: BenchmarkPayload | null;
  basis: OptPriceBasis;
  range: OptTimeRange;
  rfAnnual: number;
  maxWeight: number;
  useShrinkage: boolean;
}): PortfolioOptimizationResult | null {
  const { symbols, currentWeights, bundles, benchmark, basis, range, rfAnnual, maxWeight, useShrinkage } =
    params;

  // Build full-history price maps for loaded symbols
  const activeSyms: string[] = [];
  const activeCurrW: number[] = [];
  const fullPxMaps = new Map<string, Map<string, number>>();

  for (let i = 0; i < symbols.length; i++) {
    const s = symbols[i];
    const b = bundles[s];
    if (!b || b.dailySeries.length < 25) continue;
    const mp = new Map<string, number>();
    for (const pt of b.dailySeries) {
      const px = resolvePx(pt, basis);
      if (px !== null) mp.set(pt.date, px);
    }
    if (mp.size >= 25) {
      activeSyms.push(s);
      activeCurrW.push(Math.max(0, currentWeights[i] ?? 0));
      fullPxMaps.set(s, mp);
    }
  }

  const n = activeSyms.length;
  if (n < 2) return null;

  const wSum = activeCurrW.reduce((a, b) => a + b, 0);
  const normCurrW =
    wSum > 1e-12 ? activeCurrW.map((w) => w / wSum) : new Array<number>(n).fill(1 / n);

  // Common overlapping dates within selected range
  let commonDates = Array.from(fullPxMaps.get(activeSyms[0])!.keys());
  for (let i = 1; i < n; i++) {
    const mp = fullPxMaps.get(activeSyms[i])!;
    commonDates = commonDates.filter((d) => mp.has(d));
  }
  commonDates.sort();
  if (commonDates.length < 25) return null;

  const latestDt = commonDates[commonDates.length - 1];
  const cutoff =
    range === "1Y"
      ? subtractYearsIso(latestDt, 1)
      : range === "3Y"
        ? subtractYearsIso(latestDt, 3)
        : range === "5Y"
          ? subtractYearsIso(latestDt, 5)
          : null;
  const dates = cutoff ? commonDates.filter((d) => d >= cutoff) : commonDates;
  if (dates.length < 25) return null;

  const nRets = dates.length - 1;
  const retMatrix: number[][] = activeSyms.map(() => new Array<number>(nRets));
  const dailyMeans = new Array<number>(n).fill(0);

  for (let i = 0; i < n; i++) {
    const mp = fullPxMaps.get(activeSyms[i])!;
    let sum = 0;
    for (let t = 0; t < nRets; t++) {
      const r = mp.get(dates[t + 1])! / mp.get(dates[t])! - 1;
      retMatrix[i][t] = r;
      sum += r;
    }
    dailyMeans[i] = sum / nRets;
  }

  // Annualized mean vector & sample covariance matrix
  const mu = dailyMeans.map((m) => m * 252);
  const cov: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      let s = 0;
      const ri = retMatrix[i];
      const rj = retMatrix[j];
      const mi = dailyMeans[i];
      const mj = dailyMeans[j];
      for (let t = 0; t < nRets; t++) {
        s += (ri[t] - mi) * (rj[t] - mj);
      }
      const c = (s / Math.max(1, nRets - 1)) * 252;
      cov[i][j] = c;
      cov[j][i] = c;
    }
  }

  // Optional 15% diagonal shrinkage for estimation stability
  const lambda = useShrinkage ? 0.15 : 0.0;
  const optCov: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? cov[i][j] : (1 - lambda) * cov[i][j]))
  );

  const assetAnnVols = cov.map((row, i) => Math.sqrt(Math.max(0, row[i])));
  const effMaxW = Math.min(1, Math.max(maxWeight, Math.ceil((100 / n) * 10) / 1000 + 1e-6));

  const wMinVar = optimizeMinVariance(optCov, effMaxW);
  const wRiskParity = optimizeRiskParity(optCov, effMaxW);
  const wMaxSharpe = optimizeMaxSharpe(mu, optCov, rfAnnual, effMaxW, [
    normCurrW,
    wMinVar,
    wRiskParity,
  ]);

  // Evaluate all strategies on the true sample covariance so comparisons are apples-to-apples
  const strategies: Record<OptStrategyId, StrategySnapshot> = {
    CURRENT: buildStrategySnapshot("CURRENT", "CURRENT", normCurrW, mu, cov, assetAnnVols, rfAnnual),
    MIN_VAR: buildStrategySnapshot("MIN_VAR", "MIN-VAR", wMinVar, mu, cov, assetAnnVols, rfAnnual),
    MAX_SHARPE: buildStrategySnapshot(
      "MAX_SHARPE",
      "MAX SHARPE",
      wMaxSharpe,
      mu,
      cov,
      assetAnnVols,
      rfAnnual
    ),
    RISK_PARITY: buildStrategySnapshot(
      "RISK_PARITY",
      "RISK PARITY",
      wRiskParity,
      mu,
      cov,
      assetAnnVols,
      rfAnnual
    ),
  };

  // Historical Stress-Test Regimes across full available history (2020-2026)
  const spyMap = new Map<string, number>();
  for (const bp of benchmark?.points ?? []) {
    const px = basis === "ADJ" ? bp.adjClose : bp.close;
    if (Number.isFinite(px) && px > 0) spyMap.set(bp.date, px);
  }

  const spyByRegime = new Map<string, { totalRet: number | null; maxDd: number | null }>();
  const currByRegime = new Map<
    string,
    { totalRet: number | null; maxDd: number | null; covered: number; nDays: number }
  >();
  for (const reg of STRESS_REGIMES) {
    spyByRegime.set(reg.id, simulateSpyRegime(spyMap, reg.start, reg.end));
    currByRegime.set(reg.id, simulateRegimeBasket(activeSyms, normCurrW, fullPxMaps, reg.start, reg.end));
  }

  const buildStressList = (optW: number[]): StressRegimeResult[] =>
    STRESS_REGIMES.map((reg) => {
      const curr = currByRegime.get(reg.id)!;
      const opt = simulateRegimeBasket(activeSyms, optW, fullPxMaps, reg.start, reg.end);
      const spy = spyByRegime.get(reg.id)!;
      return {
        id: reg.id,
        name: reg.name,
        start: reg.start,
        end: reg.end,
        nDays: opt.nDays,
        coveredCount: opt.covered,
        totalCount: n,
        currReturn: curr.totalRet,
        currMaxDd: curr.maxDd,
        optReturn: opt.totalRet,
        optMaxDd: opt.maxDd,
        spyReturn: spy.totalRet,
        spyMaxDd: spy.maxDd,
        optVsCurr:
          opt.totalRet !== null && curr.totalRet !== null ? opt.totalRet - curr.totalRet : null,
        optVsSpy:
          opt.totalRet !== null && spy.totalRet !== null ? opt.totalRet - spy.totalRet : null,
      };
    });

  return {
    symbols: activeSyms,
    nDays: nRets,
    startDate: dates[0],
    endDate: dates[dates.length - 1],
    effectiveMaxWeight: effMaxW,
    shrinkageApplied: useShrinkage,
    rfAnnual,
    assetAnnVols,
    assetAnnMeans: mu,
    strategies,
    stressByStrategy: {
      MIN_VAR: buildStressList(wMinVar),
      MAX_SHARPE: buildStressList(wMaxSharpe),
      RISK_PARITY: buildStressList(wRiskParity),
    },
  };
}
