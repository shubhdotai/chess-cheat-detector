// Cheating-likelihood model — faithful port of the Python scorer.
// Combines: meaningful engine-match streaks, evidence-weighted match rate,
// near-best/ACPL consistency, and an opponent-relative timing boost (capped).

export interface MoveRec {
  color: 'w' | 'b';
  matched: boolean;        // played move == engine top choice
  nearBest: boolean;       // matched OR cpl <= NEAR_BEST_CP
  good: boolean;           // cpl <= GOOD_MOVE_CP
  cpl: number;             // centipawn loss
  time: number | null;     // seconds spent on the move
  evalBefore: number;      // eval before move, mover POV
  evalAfter: number;       // eval after move, mover POV
  sharpness: number;       // cp gap between best and 2nd-best
  legal: number;           // legal move count
  forced: boolean;
  clearlyWinning: boolean;
}

export interface PlayerScore {
  n: number;
  matchRate: number;
  weightedMatchRate: number;
  meaningfulMatchRate: number;
  nMeaningful: number;
  meaningfulWeight: number;
  rawStreak: number;
  streak: number;
  sMatch: number;
  sStreak: number;
  sQuality: number;
  base: number;
  acpl: number | null;
  nearBestRate: number | null;
  cv: number | null;
  corr: number | null;
  meanTime: number | null;
  timingBoost: number;
  timingEvidence: number;
  likelihood: number;
  matched: number;
}

// --- tunable scoring knobs (mirror the Python source) ------------------------
const FORCED_LEGAL_MAX = 2;
const TRIVIAL_WIN_CP = 1200;
const MIN_MEANINGFUL_SAMPLE = 8;
const GOOD_MOVE_CP = 60;

type Pt = [number, number];

const clamp = (x: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;

function stdev(a: number[]): number {
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1));
}

// returns null on degenerate input (mirrors Python's StatisticsError handling)
function correlation(xs: number[], ys: number[]): number | null {
  if (xs.length !== ys.length || xs.length < 2) return null;
  const mx = mean(xs), my = mean(ys);
  const dx = xs.map((x) => x - mx);
  const dy = ys.map((y) => y - my);
  const denom = Math.sqrt(
    dx.reduce((s, x) => s + x * x, 0) * dy.reduce((s, y) => s + y * y, 0)
  );
  if (denom === 0) return null;
  return dx.reduce((s, x, i) => s + x * dy[i], 0) / denom;
}

function longestStreak(bools: boolean[]): number {
  let best = 0, run = 0;
  for (const b of bools) { run = b ? run + 1 : 0; best = Math.max(best, run); }
  return best;
}

// linear interpolation over monotonic (x, y) points
function interp(x: number, pts: Pt[]): number {
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    if (x <= x1) {
      if (x1 === x0) return y1;
      return y0 + ((x - x0) / (x1 - x0)) * (y1 - y0);
    }
  }
  return pts[pts.length - 1][1];
}

// How much a move counts as cheating evidence.
export function evidenceWeight(r: MoveRec): number {
  if (r.legal <= FORCED_LEGAL_MAX) return 0.10;
  if (r.forced) return 0.20;
  if (r.clearlyWinning && r.cpl <= GOOD_MOVE_CP)
    return r.evalBefore >= TRIVIAL_WIN_CP ? 0.35 : 0.55;
  return 1.0;
}

function weightedRate(rs: MoveRec[], pred: (r: MoveRec) => boolean): number {
  const total = rs.reduce((s, r) => s + evidenceWeight(r), 0);
  if (total <= 0) return 0;
  return rs.filter(pred).reduce((s, r) => s + evidenceWeight(r), 0) / total;
}

const meaningfulMoves = (rs: MoveRec[]) => rs.filter((r) => evidenceWeight(r) >= 0.60);

function streakScore(streak: number): number {
  // >2 meaningful exact matches = 20%, >3 = 50%, >4 = 70%, >5 = 90%.
  if (streak <= 2) return interp(streak, [[0, 0.0], [1, 0.03], [2, 0.08]]);
  if (streak === 3) return 0.20;
  if (streak === 4) return 0.50;
  if (streak === 5) return 0.70;
  return Math.min(0.93, 0.90 + 0.01 * (streak - 6));
}

function matchScore(rate: number): number {
  return interp(rate, [
    [0.0, 0.0], [0.30, 0.06], [0.40, 0.20], [0.50, 0.42],
    [0.60, 0.65], [0.70, 0.90], [0.80, 0.96], [1.0, 0.99],
  ]);
}

function qualityScore(rs: MoveRec[]): [number, number | null, number] {
  const meaningful = meaningfulMoves(rs);
  if (meaningful.length === 0) return [0, null, 0];

  const acpl = mean(meaningful.map((r) => r.cpl));
  const nearBestRate = weightedRate(meaningful, (r) => r.nearBest);
  const goodRate = weightedRate(meaningful, (r) => r.good);

  const acplScore = interp(acpl, [
    [0, 1.0], [10, 0.95], [20, 0.78], [35, 0.45], [60, 0.18], [100, 0.04], [180, 0.0],
  ]);
  const nearBestScore = interp(nearBestRate, [
    [0.40, 0.0], [0.55, 0.18], [0.70, 0.42], [0.82, 0.70], [0.92, 0.92], [1.0, 1.0],
  ]);
  const goodScore = interp(goodRate, [
    [0.50, 0.0], [0.70, 0.25], [0.85, 0.55], [0.95, 0.85], [1.0, 1.0],
  ]);
  return [0.45 * acplScore + 0.40 * nearBestScore + 0.15 * goodScore, acpl, nearBestRate];
}

interface Timing {
  mean: number | null;
  cv: number | null;
  corr: number | null;
}

function timingProfile(rs: MoveRec[]): Timing {
  const times = rs.filter((r) => r.time !== null && (r.time as number) >= 0)
                  .map((r) => r.time as number);
  if (times.length < 5) return { mean: null, cv: null, corr: null };

  const m = mean(times);
  const cv = m ? stdev(times) / m : 0;
  const paired = rs.filter((r) => r.time !== null);
  const corr = paired.length >= 5
    ? correlation(paired.map((r) => r.time as number), paired.map((r) => r.sharpness))
    : null;
  return { mean: m, cv, corr };
}

function timingBoost(p: Timing, opp: Timing, baseProb: number): [number, number] {
  if (p.cv === null) return [0, 0];

  const uniform = clamp((0.55 - p.cv) / 0.45);
  let flatComplexity = 0.35;
  if (p.corr !== null) flatComplexity = clamp((0.25 - p.corr) / 0.55);

  let contrast = 0, meanGap = 0;
  if (opp.cv !== null) {
    contrast = clamp((opp.cv - p.cv) / 0.55);
    if (p.mean && opp.mean) meanGap = clamp(Math.abs(Math.log(p.mean / opp.mean)) / 1.0);
  }

  const timingEvidence = clamp(
    0.45 * uniform + 0.25 * contrast + 0.15 * meanGap + 0.15 * flatComplexity
  );

  // Supports engine evidence, never creates a standalone accusation.
  const supportGate = clamp((baseProb - 0.25) / 0.55);
  const saturationGate = clamp((0.95 - baseProb) / 0.50);
  const boost = 10.0 * timingEvidence * supportGate * saturationGate;
  return [boost, timingEvidence];
}

export function scorePlayer(rs: MoveRec[], opponentRs: MoveRec[] = []): PlayerScore | null {
  const n = rs.length;
  if (n === 0) return null;

  const matched = rs.filter((r) => r.matched);
  const meaningful = meaningfulMoves(rs);
  const meaningfulWeight = rs.reduce((s, r) => s + evidenceWeight(r), 0);

  const matchRate = matched.length / n;
  const weightedMatchRate = weightedRate(rs, (r) => r.matched);
  const meaningfulMatchRate = meaningful.length
    ? meaningful.filter((r) => r.matched).length / meaningful.length
    : matchRate;

  const rawStreak = longestStreak(rs.map((r) => r.matched));
  const meaningfulStreak = longestStreak(meaningful.map((r) => r.matched));

  const sMatch = matchScore(weightedMatchRate);
  const sStreak = streakScore(meaningfulStreak);
  const [sQuality, acpl, nearBestRate] = qualityScore(rs);

  const primary = Math.max(sMatch, sStreak);
  let base = primary + (1 - primary) * 0.10 * sQuality;

  if (meaningful.length < MIN_MEANINGFUL_SAMPLE) {
    base *= interp(meaningful.length, [
      [0, 0.35], [3, 0.50], [5, 0.65], [MIN_MEANINGFUL_SAMPLE, 1.0],
    ]);
  }

  const timing = timingProfile(rs);
  const oppTiming = timingProfile(opponentRs);
  const [boost, timingEvidence] = timingBoost(timing, oppTiming, base);

  const likelihood = clamp(base * 100 + boost, 0, 99);
  return {
    n, matchRate, weightedMatchRate, meaningfulMatchRate,
    nMeaningful: meaningful.length, meaningfulWeight,
    rawStreak, streak: meaningfulStreak,
    sMatch, sStreak, sQuality, base, acpl, nearBestRate,
    cv: timing.cv, corr: timing.corr, meanTime: timing.mean,
    timingBoost: boost, timingEvidence,
    likelihood, matched: matched.length,
  };
}

export function band(p: number): 'LOW' | 'SOME' | 'ELEVATED' | 'HIGH' {
  return p >= 80 ? 'HIGH' : p >= 55 ? 'ELEVATED' : p >= 30 ? 'SOME' : 'LOW';
}
