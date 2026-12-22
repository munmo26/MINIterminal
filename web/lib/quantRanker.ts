import type { ScreenerRow } from "@/lib/types";

export type QuantScope = "UNIVERSE" | "SECTOR";
export type QuantPresetId = "BALANCED" | "VALUE_QUAL" | "MOMENTUM" | "SMART_MONEY";

export interface QuantWeights {
  value: number;
  quality: number;
  momentum: number;
  ownership: number;
}

export interface QuantPresetMeta {
  id: QuantPresetId;
  label: string;
  shortWeights: string;
  weights: QuantWeights;
}

export const QUANT_PRESETS: QuantPresetMeta[] = [
  {
    id: "BALANCED",
    label: "BALANCED",
    shortWeights: "30V/35Q/25M/10O",
    weights: { value: 0.3, quality: 0.35, momentum: 0.25, ownership: 0.1 },
  },
  {
    id: "VALUE_QUAL",
    label: "VAL+QUAL",
    shortWeights: "45V/45Q/5M/5O",
    weights: { value: 0.45, quality: 0.45, momentum: 0.05, ownership: 0.05 },
  },
  {
    id: "MOMENTUM",
    label: "MOMENTUM",
    shortWeights: "15V/20Q/55M/10O",
    weights: { value: 0.15, quality: 0.2, momentum: 0.55, ownership: 0.1 },
  },
  {
    id: "SMART_MONEY",
    label: "SMART $",
    shortWeights: "20V/25Q/15M/40O",
    weights: { value: 0.2, quality: 0.25, momentum: 0.15, ownership: 0.4 },
  },
];

export interface QuantScoreRow {
  symbol: string;
  composite: number | null;
  rank: number | null;
  grade: "A+" | "A" | "B" | "C" | "D" | null;
  value: number | null;
  quality: number | null;
  momentum: number | null;
  ownership: number | null;
  pos52w: number | null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function percentileMap(
  entries: Array<{ symbol: string; val: number }>,
  higherIsBetter: boolean
): Map<string, number> {
  const out = new Map<string, number>();
  const n = entries.length;
  if (n === 0) return out;
  if (n === 1) {
    out.set(entries[0].symbol, 50);
    return out;
  }

  const sorted = [...entries].sort((a, b) =>
    higherIsBetter ? a.val - b.val : b.val - a.val
  );

  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(sorted[j + 1].val - sorted[i].val) <= 1e-12) {
      j += 1;
    }
    const avgRank = (i + j) / 2;
    const pct = (avgRank / (n - 1)) * 100;
    for (let k = i; k <= j; k++) {
      out.set(sorted[k].symbol, pct);
    }
    i = j + 1;
  }
  return out;
}

function weightedAverage(items: Array<{ score: number | undefined; w: number }>): number | null {
  let num = 0;
  let den = 0;
  for (const it of items) {
    if (it.score !== undefined && Number.isFinite(it.score) && it.w > 0) {
      num += it.score * it.w;
      den += it.w;
    }
  }
  return den > 1e-9 ? num / den : null;
}

function scoreGroup(
  group: ScreenerRow[],
  weights: QuantWeights
): Map<string, QuantScoreRow> {
  const collect = (
    fn: (r: ScreenerRow) => number | null
  ): Array<{ symbol: string; val: number }> => {
    const res: Array<{ symbol: string; val: number }> = [];
    for (const r of group) {
      const v = fn(r);
      if (v !== null && Number.isFinite(v)) {
        res.push({ symbol: r.symbol, val: v });
      }
    }
    return res;
  };

  // Value components
  const pePct = percentileMap(
    collect((r) => (r.peRatio !== null && r.peRatio > 0 && r.peRatio < 500 ? r.peRatio : null)),
    false
  );
  const pbPct = percentileMap(
    collect((r) => (r.pbRatio !== null && r.pbRatio > 0 && r.pbRatio < 200 ? r.pbRatio : null)),
    false
  );
  const evEbitdaPct = percentileMap(
    collect((r) =>
      !r.isFinancial && r.evEbitda !== null && r.evEbitda > 0 && r.evEbitda < 200
        ? r.evEbitda
        : null
    ),
    false
  );
  const fcfYldPct = percentileMap(
    collect((r) => (!r.isFinancial && r.fcfYield !== null ? r.fcfYield : null)),
    true
  );

  // Quality components
  const roePct = percentileMap(
    collect((r) => r.roeAvg ?? r.roe),
    true
  );
  const npmPct = percentileMap(
    collect((r) => r.netProfitMargin),
    true
  );
  const roicPct = percentileMap(
    collect((r) => (!r.isFinancial ? r.roic : null)),
    true
  );
  const fScorePct = percentileMap(
    collect((r) => (!r.isFinancial ? r.piotroskiFScore : null)),
    true
  );
  const dCapPct = percentileMap(
    collect((r) => (!r.isFinancial ? r.debtToCapital : null)),
    false
  );
  const roaPct = percentileMap(
    collect((r) => r.roa),
    true
  );
  const eqRatPct = percentileMap(
    collect((r) => r.equityRatio),
    true
  );

  // Momentum components
  const mom12m1mPct = percentileMap(
    collect((r) => r.ret12m1m),
    true
  );
  const mom3mPct = percentileMap(
    collect((r) => r.ret3m),
    true
  );

  // Ownership / Smart Money discretionary net flow rank (normalized by market cap)
  const insFlowPct = percentileMap(
    collect((r) => {
      if (r.insiderNetEx10b590d === null || r.marketCap === null || r.marketCap <= 0) return null;
      return r.insiderNetEx10b590d / r.marketCap;
    }),
    true
  );

  const out = new Map<string, QuantScoreRow>();

  for (const r of group) {
    const s = r.symbol;

    const valueScore = r.isFinancial
      ? weightedAverage([
          { score: pePct.get(s), w: 0.55 },
          { score: pbPct.get(s), w: 0.45 },
        ])
      : weightedAverage([
          { score: pePct.get(s), w: 0.3 },
          { score: evEbitdaPct.get(s), w: 0.3 },
          { score: fcfYldPct.get(s), w: 0.25 },
          { score: pbPct.get(s), w: 0.15 },
        ]);

    const qualityScore = r.isFinancial
      ? weightedAverage([
          { score: roePct.get(s), w: 0.35 },
          { score: roaPct.get(s), w: 0.25 },
          { score: npmPct.get(s), w: 0.2 },
          { score: eqRatPct.get(s), w: 0.2 },
        ])
      : weightedAverage([
          { score: roicPct.get(s), w: 0.3 },
          { score: roePct.get(s), w: 0.2 },
          { score: npmPct.get(s), w: 0.15 },
          { score: fScorePct.get(s), w: 0.2 },
          { score: dCapPct.get(s), w: 0.15 },
        ]);

    const momentumScore = weightedAverage([
      { score: mom12m1mPct.get(s), w: 0.65 },
      { score: mom3mPct.get(s), w: 0.35 },
    ]);

    // Ownership score: neutral 50 baseline, shifted by Form 4 discretionary buys/sells + 13D activist
    let own = 50;
    if (r.insiderBuyers90d >= 2) own += 26;
    else if (r.insiderBuyers90d === 1) own += 14;
    if (r.hasActive13d) own += 12;

    const flowRank = insFlowPct.get(s);
    if (flowRank !== undefined) {
      own += ((flowRank - 50) / 50) * 15;
    } else if (r.insiderDiscSell90d !== null && r.insiderDiscSell90d > 0 && r.insiderBuyers90d === 0) {
      own -= 12;
    }
    const ownershipScore = clamp(own, 5, 100);

    const composite = weightedAverage([
      { score: valueScore ?? undefined, w: weights.value },
      { score: qualityScore ?? undefined, w: weights.quality },
      { score: momentumScore ?? undefined, w: weights.momentum },
      { score: ownershipScore, w: weights.ownership },
    ]);

    let pos52w: number | null = null;
    if (
      r.price !== null &&
      r.high52w !== null &&
      r.low52w !== null &&
      r.high52w > r.low52w + 1e-6
    ) {
      pos52w = clamp((r.price - r.low52w) / (r.high52w - r.low52w), 0, 1);
    }

    out.set(s, {
      symbol: s,
      composite,
      rank: null,
      grade: null,
      value: valueScore,
      quality: qualityScore,
      momentum: momentumScore,
      ownership: ownershipScore,
      pos52w,
    });
  }

  return out;
}

export function computeQuantScores(
  rows: ScreenerRow[],
  scope: QuantScope,
  presetId: QuantPresetId
): Map<string, QuantScoreRow> {
  const preset = QUANT_PRESETS.find((p) => p.id === presetId) ?? QUANT_PRESETS[0];
  const merged = new Map<string, QuantScoreRow>();

  if (scope === "UNIVERSE") {
    for (const [k, v] of scoreGroup(rows, preset.weights)) {
      merged.set(k, v);
    }
  } else {
    const bySec = new Map<string, ScreenerRow[]>();
    for (const r of rows) {
      const list = bySec.get(r.sector);
      if (list) list.push(r);
      else bySec.set(r.sector, [r]);
    }
    for (const grp of bySec.values()) {
      for (const [k, v] of scoreGroup(grp, preset.weights)) {
        merged.set(k, v);
      }
    }
  }

  // Assign overall rank & letter grade
  const ranked = Array.from(merged.values())
    .filter((x) => x.composite !== null)
    .sort((a, b) => (b.composite ?? -1) - (a.composite ?? -1) || a.symbol.localeCompare(b.symbol));

  ranked.forEach((item, idx) => {
    item.rank = idx + 1;
    const sc = item.composite ?? 0;
    item.grade =
      sc >= 80 ? "A+" : sc >= 68 ? "A" : sc >= 52 ? "B" : sc >= 36 ? "C" : "D";
  });

  return merged;
}
