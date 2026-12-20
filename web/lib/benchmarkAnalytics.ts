import type { BenchmarkPoint } from "@/lib/types";

export interface SimpleReturnPoint {
  date: string;
  ret: number;
}

export interface BenchmarkRelativeMetrics {
  n: number;
  beta: number | null;
  corr: number | null;
  rSquared: number | null;
  alphaAnnual: number | null;
  activeReturnAnnual: number | null;
  trackingError: number | null;
  informationRatio: number | null;
  treynorRatio: number | null;
  upCapture: number | null;
  downCapture: number | null;
  benchCagr: number | null;
  benchAnnVol: number | null;
}

export function extractBenchmarkReturns(
  points: BenchmarkPoint[] | undefined,
  cutoffDate: string | null,
  basis: "ADJ" | "CLOSE"
): { prices: { date: string; price: number }[]; returns: SimpleReturnPoint[] } {
  const prices: { date: string; price: number }[] = [];
  for (const pt of points ?? []) {
    if (cutoffDate && pt.date < cutoffDate) continue;
    const px = basis === "ADJ" ? pt.adjClose : pt.close;
    if (Number.isFinite(px) && px > 0) {
      prices.push({ date: pt.date, price: px });
    }
  }
  const returns: SimpleReturnPoint[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1].price;
    const curr = prices[i].price;
    if (prev > 0 && curr > 0) {
      returns.push({ date: prices[i].date, ret: curr / prev - 1 });
    }
  }
  return { prices, returns };
}

export function computeBenchmarkMetrics(
  assetReturns: SimpleReturnPoint[],
  benchReturns: SimpleReturnPoint[],
  rfAnnual: number
): BenchmarkRelativeMetrics {
  const benchMap = new Map<string, number>();
  for (const b of benchReturns) {
    benchMap.set(b.date, b.ret);
  }

  const ra: number[] = [];
  const rb: number[] = [];
  for (const a of assetReturns) {
    const bv = benchMap.get(a.date);
    if (bv !== undefined && Number.isFinite(a.ret) && Number.isFinite(bv)) {
      ra.push(a.ret);
      rb.push(bv);
    }
  }

  const n = ra.length;
  if (n < 20) {
    return {
      n,
      beta: null,
      corr: null,
      rSquared: null,
      alphaAnnual: null,
      activeReturnAnnual: null,
      trackingError: null,
      informationRatio: null,
      treynorRatio: null,
      upCapture: null,
      downCapture: null,
      benchCagr: null,
      benchAnnVol: null,
    };
  }

  let sumA = 0;
  let sumB = 0;
  let sumAct = 0;
  for (let i = 0; i < n; i++) {
    sumA += ra[i];
    sumB += rb[i];
    sumAct += ra[i] - rb[i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;
  const meanAct = sumAct / n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  let varAct = 0;

  let upCount = 0;
  let upProdA = 1;
  let upProdB = 1;
  let downCount = 0;
  let downProdA = 1;
  let downProdB = 1;
  let benchTotalProd = 1;

  for (let i = 0; i < n; i++) {
    const da = ra[i] - meanA;
    const db = rb[i] - meanB;
    const dact = ra[i] - rb[i] - meanAct;
    cov += da * db;
    varA += da * da;
    varB += db * db;
    varAct += dact * dact;
    benchTotalProd *= 1 + rb[i];

    if (rb[i] > 0) {
      upCount += 1;
      upProdA *= 1 + ra[i];
      upProdB *= 1 + rb[i];
    } else if (rb[i] < 0) {
      downCount += 1;
      downProdA *= 1 + ra[i];
      downProdB *= 1 + rb[i];
    }
  }

  const corr = varA > 1e-16 && varB > 1e-16 ? cov / Math.sqrt(varA * varB) : null;
  const beta = varB > 1e-16 ? cov / varB : null;
  const rSquared = corr !== null ? corr * corr : null;

  const rfDaily = rfAnnual / 252;
  const alphaAnnual =
    beta !== null ? ((meanA - rfDaily) - beta * (meanB - rfDaily)) * 252 : null;

  const activeReturnAnnual = meanAct * 252;
  const trackingError = Math.sqrt(varAct / (n - 1)) * Math.sqrt(252);
  const informationRatio = trackingError > 1e-10 ? activeReturnAnnual / trackingError : null;

  const treynorRatio =
    beta !== null && Math.abs(beta) > 0.05 ? ((meanA - rfDaily) * 252) / beta : null;

  let upCapture: number | null = null;
  if (upCount >= 5 && upProdA > 0 && upProdB > 1 + 1e-6) {
    const annA = Math.pow(upProdA, 252 / upCount) - 1;
    const annB = Math.pow(upProdB, 252 / upCount) - 1;
    if (Math.abs(annB) > 1e-6) upCapture = annA / annB;
  }

  let downCapture: number | null = null;
  if (downCount >= 5 && downProdA > 0 && downProdB > 0 && downProdB < 1 - 1e-6) {
    const annA = Math.pow(downProdA, 252 / downCount) - 1;
    const annB = Math.pow(downProdB, 252 / downCount) - 1;
    if (Math.abs(annB) > 1e-6) downCapture = annA / annB;
  }

  const benchCagr = benchTotalProd > 0 ? Math.pow(benchTotalProd, 252 / n) - 1 : null;
  const benchAnnVol = Math.sqrt(varB / (n - 1)) * Math.sqrt(252);

  return {
    n,
    beta,
    corr,
    rSquared,
    alphaAnnual,
    activeReturnAnnual,
    trackingError,
    informationRatio,
    treynorRatio,
    upCapture,
    downCapture,
    benchCagr,
    benchAnnVol,
  };
}