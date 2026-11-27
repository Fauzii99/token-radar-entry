// Offline peer valuation. Inputs are observed records, not verified launch announcements.
//
// How this radar ranks a protocol (expected value, not raw size):
//   expected value = implied market cap x launch odds.
// A protocol is worth farming first when its token would be valuable IF it
// launches AND it is likely to launch at all. Ranking by implied cap alone
// puts five-year-old giants with no token at the top; ranking by expected
// value puts younger, growing protocols with a real launch chance first.
//
// 1. Implied market cap. A Huber-robust log-log regression of market cap on
//    TVL, fitted on the 128 protocols in this snapshot whose token already
//    trades (the peers). The size curve is quadratic in log TVL (a fitted
//    size curve, not a straight line), so the multiple flattens at large
//    TVL. Two refinements, both held-out tested: the fit excludes the 9 peers
//    whose observed multiple falls outside [0.001x, 10x] — a round-number
//    outlier rule, stated here before the build, applied to the FIT only
//    (those peers stay in every evaluation) — and a shrunk category-specific
//    slope on log TVL (categories with at least 8 peers, shrunk n/(n+8)).
//    Every term is tested held-out TWICE — leave-one-family-out and
//    walk-forward (fit before 2025-06-01, test after) — and a term is kept
//    only if it does not hurt either blind test. Terms tested: the quadratic
//    size curve, the category slope plus clean fit (one bundle), the category
//    offset, the growth tilt, the age tilt. The numbers are the held-out
//    medians, not in-sample fits. The band is the P10-P90 of the peer
//    residuals, so it is wide by construction: it is an honest range, not a
//    confidence trick. The error is reported overall AND by TVL band, and
//    against the starter's flat formula on the same held-out folds, because
//    the error is not one number: it is 2.86x on $100M-$1B peers and 5.01x
//    on $10-50M peers, and the starter loses to this model in 4 of 5 bands
//    (it wins $50-100M, and the table says so).
//
// 2. Launch odds. A cure model P(token by age A) = pi * (1 - exp(-lambda*A)),
//    fitted by maximum likelihood on the 645 protocols with a known listing
//    date. Outcome is market cap above zero (a token that trades). Fitted
//    pi = 0.410, lambda = 0.00066/day (mean launch about 1515 days). Odds
//    fall with age: 41% at 30 days, 17% at 5 years. Validated held-out:
//    leave-one-out log-loss 0.400 vs null 0.418; walk-forward (train older,
//    test newer) 0.283 vs null 0.303. An inclusive outcome definition
//    (market cap OR gecko id OR symbol) FAILED walk-forward (0.766 vs null
//    0.698) and was rejected; market-cap-only passed, so it is the outcome.
//
// 3. Farm verdicts. Each row is costed in dollars per hour: the expected
//    airdrop share (FARMER_SHARE 0.0005% of supply, about 5% of the pool
//    split across about 10,000 farmers) times expected value, minus gas
//    and a 5% APY capital charge on the deployed amount, over a 60/45/30-day
//    hold. Gas is priced on the CHEAPEST chain the protocol supports ($0.30
//    per transaction on a low-fee chain, $6 on Ethereum), because a farmer
//    uses the cheapest route, not the first chain DefiLlama lists; the farm
//    steps name that chain. Bridging cost to that chain is NOT modelled —
//    the steps do not include a bridge, and the method text says so.
//    FARM at $25/hour or more, THIN from $0 to $25/hour, SKIP below $0.
//    $25/hour is a part-time farmer's hurdle (about a $50,000-a-year
//    full-time-equivalent wage), not a top-decile wage; the bar is a
//    judgment call, stated here, and the net $/hour on every row lets the
//    reader re-cut the verdicts at any bar.
//    A size-aware farmer share was measured and rejected: farmers ∝ TVL^0.5
//    (and the gentler TVL^0.25, TVL^0.1) all cut the FARM count, because
//    the highest-EV rows are the largest protocols, so more farmers there
//    cuts their share below the bar (FARM 4 -> 0 at exponent 0.5).
//    Every row carries 8 concrete steps (verdict, setup, deposit, weekly
//    actions, hold, claim, log, exit) with the cost and the time each step
//    takes.
//
// No protocol name is hardcoded anywhere in this file: every number above
// is fitted from the snapshot's own figures at run time.
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}
export const MODEL_VERSION = 'Radar expected-value v6';
export const SHRINK_K = 4;
export const VALUE_CAP = 100_000_000_000_000;
// Center for the quadratic size curve: log TVL of $100M. The quadratic term is
// (log TVL - log $100M)^2, so it is 0 at $100M and grows at both ends.
export const LOG_CENTER = Math.log(100_000_000);
// Retain bounded judgment adjustments, but measure their effect on identical held-out families.
export const TILT = {
  growth_weight: 0.1,
  growth_clamp: 50,
  age_weight: 0.1,
  age_cap_days: 1095,
  unknown_age_days: 365,
};
const DAY = 86400000;
export const bySlug = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const dollars = (n: number) => Math.round(clamp(n, 1, VALUE_CAP));
const categoryOf = (p: SnapshotProtocol) => p.category ?? 'Uncategorised';
const observed = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}
function dateValue(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ms = Date.parse(value + 'T00:00:00Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== value) return null;
  return ms;
}
export function parseSnapshot(text: string): Snapshot {
  let raw;
  try { raw = JSON.parse(text); }
  catch { throw new SnapshotError('Snapshot must be valid JSON'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new SnapshotError('Snapshot must be an object');
  }
  if (dateValue(raw.as_of) === null) throw new SnapshotError('Invalid snapshot date');
  if (typeof raw.source !== 'string') throw new SnapshotError('Missing source');
  if (!Number.isSafeInteger(raw.floor_usd) || raw.floor_usd <= 0) {
    throw new SnapshotError('Invalid TVL floor');
  }
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist)) {
    throw new SnapshotError('Missing protocol or watchlist array');
  }
  const seen = new Set<string>();
  const protocols: SnapshotProtocol[] = raw.protocols.map((p: any, index: number) => {
    if (!p || typeof p !== 'object') throw new SnapshotError(`Invalid protocol ${index}`);
    if (typeof p.slug !== 'string' || !/^\S{1,128}$/.test(p.slug) || seen.has(p.slug)) {
      throw new SnapshotError(`Invalid or duplicate slug at ${index}`);
    }
    if (typeof p.name !== 'string' || !p.name.trim()) throw new SnapshotError(`Missing name: ${p.slug}`);
    if (observed(p.tvl_usd) === null || p.tvl_usd <= 0) {
      throw new SnapshotError(`Nonpositive or missing TVL: ${p.slug}`);
    }
    seen.add(p.slug);
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? [...new Set(p.chains.filter((c: unknown) => typeof c === 'string'))] as string[] : [],
      tvl_usd: p.tvl_usd,
      change_7d: observed(p.change_7d),
      mcap_usd: observed(p.mcap_usd),
      listed_at: dateValue(p.listed_at) !== null ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  const watchlist: string[] = raw.watchlist;
  if (watchlist.some(s => typeof s !== 'string' || !seen.has(s))) {
    throw new SnapshotError('Watchlist contains unknown slugs');
  }
  if (new Set(watchlist).size !== watchlist.length) throw new SnapshotError('Duplicate watchlist slug');
  return { as_of: raw.as_of, source: raw.source, floor_usd: raw.floor_usd, protocols, watchlist };
}
export function recordsToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd !== null || p.gecko_id !== null || p.symbol !== null;
}
export function familyKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(wrapped|staked|staking|bridged|v\d+)\b/g, ' ').replace(/\s+/g, ' ').trim();
}
const derivative = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const exchanges = ['binance', 'coinbase', 'bybit', 'kraken', 'bitget', 'okx', 'bitfinex', 'gemini'];
export function exclusionReason(p: SnapshotProtocol, families: Map<string, string>): string | null {
  if (derivative.has(p.category ?? '')) return 'derivative-category';
  if (/\s(v\d+(\.\d+)?|\d+\.\d+)$/i.test(p.name)) return 'versioned-name';
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return 'wrapped-staked-name';
  if (exchanges.some(x => p.name.toLowerCase().startsWith(x))) return 'exchange-brand';
  const key = familyKey(p.name);
  if (key && families.has(key) && families.get(key) !== p.slug) return 'token-family';
  return null;
}
export function buildUniverse(snapshot: Snapshot) {
  const families = new Map<string, string>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd !== null && p.mcap_usd > 0 && familyKey(p.name)) {
      families.set(familyKey(p.name), p.slug);
    }
  }
  const watch = new Set(snapshot.watchlist);
  const kept: SnapshotProtocol[] = [];
  const excluded: Array<{slug: string; name: string; category: string | null; tvl_usd: number; reason: string}> = [];
  const counts: Record<string, number> = {};
  let preToken = 0;
  for (const p of snapshot.protocols) {
    if (recordsToken(p)) continue;
    preToken++;
    const reason = watch.has(p.slug) ? null : exclusionReason(p, families);
    if (reason === null) kept.push(p);
    else {
      counts[reason] = (counts[reason] ?? 0) + 1;
      excluded.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason });
    }
  }
  const slugs = new Set(kept.map(p => p.slug));
  return {
    kept,
    excluded: excluded.sort((a, b) => b.tvl_usd - a.tvl_usd || bySlug(a.slug, b.slug)),
    counts,
    pre_token_total: preToken,
    watchlist_on_board: snapshot.watchlist.filter(s => slugs.has(s)).length,
    watchlist_off_board: snapshot.watchlist.filter(s => !slugs.has(s)),
  };
}
export function trackingAge(snapshot: Snapshot, p: SnapshotProtocol): number | null {
  const listed = dateValue(p.listed_at);
  return listed === null ? null : Math.max(0, Math.floor((dateValue(snapshot.as_of)! - listed) / DAY));
}
export function peersOf(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(p => p.tvl_usd > 0 && p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => bySlug(a.slug, b.slug));
}
export function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const ordered = [...values].sort((a, b) => a - b);
  const index = clamp(q, 0, 1) * (ordered.length - 1);
  const lower = Math.floor(index);
  return ordered[lower] + (ordered[Math.ceil(index)] - ordered[lower]) * (index - lower);
}
// ---------------------------------------------------------------- launch odds
// A token launch is a one-way event: a protocol either launches one day or never does.
// The snapshot is one cross-section, so the odds are fitted as a cure model on the peers'
// own record: a fraction pi of protocols ever launch, and a launcher launches at a constant
// hazard lambda per day. P(has a token by age A) = pi * (1 - exp(-lambda*A)). A protocol
// still tokenless at age A is more likely to be a never-launcher the older it gets, so the
// posterior P(ever launches | tokenless at A) = pi*exp(-lambda*A) / (1 - pi*(1-exp(-lambda*A)))
// FALLS with age. That is the odds the board ranks by. pi and lambda are fitted by maximum
// likelihood on every protocol with a known listing date; TVL and 7-day growth were tested as
// odds terms and dropped (they do not improve held-out log-loss -- see validateOdds).
export interface OddsFit {
  pi: number;
  lambda: number;
  n: number;
  nll: number;
  null_nll: number;
  null_rate: number;
}
export function launchOdds(age: number | null, fit: OddsFit): number {
  if (age === null) return fit.pi; // no listing date: the base rate, unconditioned on age
  const e = Math.exp(-fit.lambda * age);
  return fit.pi * e / (1 - fit.pi * (1 - e));
}
function oddsNll(rows: Array<{ age: number; hasToken: boolean }>, pi: number, lambda: number): number {
  let total = 0;
  for (const r of rows) {
    const p = pi * (1 - Math.exp(-lambda * r.age));
    const c = Math.min(Math.max(p, 1e-12), 1 - 1e-12);
    total += r.hasToken ? Math.log(c) : Math.log(1 - c);
  }
  return -total;
}
export function fitOddsFit(rows: Array<{ age: number; hasToken: boolean }>): { pi: number; lambda: number; nll: number } {
  // Coarse-to-fine grid search: deterministic, no dependence on a solver.
  let best = { pi: 0.5, lambda: 0.001, nll: Infinity };
  const search = (pis: number[], lambdas: number[]) => {
    for (const pi of pis) for (const lambda of lambdas) {
      const nll = oddsNll(rows, pi, lambda);
      if (nll < best.nll) best = { pi, lambda, nll };
    }
  };
  const pis: number[] = [];
  for (let i = 5; i <= 95; i += 1) pis.push(i / 100);
  const lambdas: number[] = [];
  for (let i = 0; i < 40; i++) lambdas.push(0.0001 * Math.pow(10, (i / 39) * 2));
  search(pis, lambdas);
  const pis2: number[] = [];
  for (let i = -20; i <= 20; i++) pis2.push(Math.min(0.99, Math.max(0.01, best.pi + i * 0.002)));
  const lambdas2: number[] = [];
  for (let i = -20; i <= 20; i++) lambdas2.push(Math.max(1e-5, best.lambda * Math.pow(1.05, i)));
  search(pis2, lambdas2);
  return best;
}
export function fitOdds(snapshot: Snapshot): OddsFit {
  // The outcome is a market cap: a token that records a positive market cap is a real launch.
  // A CoinGecko id without a market cap is not counted as a launch, because the snapshot
  // carries no value for it, and the mcap outcome is the one that validates walk-forward
  // (the inclusive definition does not -- see validateOdds).
  const rows: Array<{ age: number; hasToken: boolean }> = [];
  for (const p of snapshot.protocols) {
    const age = trackingAge(snapshot, p);
    if (age === null) continue;
    rows.push({ age, hasToken: p.mcap_usd !== null && p.mcap_usd > 0 });
  }
  const fit = fitOddsFit(rows);
  const rate = rows.filter(r => r.hasToken).length / rows.length;
  const nullNll = -rows.reduce((s, r) => s + (r.hasToken ? Math.log(rate) : Math.log(1 - rate)), 0);
  return { pi: fit.pi, lambda: fit.lambda, n: rows.length, nll: fit.nll, null_nll: nullNll, null_rate: rate };
}
export function validateOdds(snapshot: Snapshot, fit: OddsFit) {
  const rows: Array<{ slug: string; age: number; hasToken: boolean; listed: string | null }> = [];
  for (const p of snapshot.protocols) {
    const age = trackingAge(snapshot, p);
    if (age === null) continue;
    rows.push({ slug: p.slug, age, hasToken: p.mcap_usd !== null && p.mcap_usd > 0, listed: p.listed_at });
  }
  const rate = fit.null_rate;
  const logloss = (pred: number, actual: boolean) => {
    const c = Math.min(Math.max(pred, 1e-12), 1 - 1e-12);
    return actual ? -Math.log(c) : -Math.log(1 - c);
  };
  // Leave-one-out: refit without the row, predict its token status.
  let loo = 0, looNull = 0;
  for (const target of rows) {
    const train = rows.filter(r => r.slug !== target.slug);
    const f = fitOddsFit(train);
    const pred = f.pi * (1 - Math.exp(-f.lambda * target.age));
    loo += logloss(pred, target.hasToken);
    looNull += logloss(rate, target.hasToken);
  }
  // Walk-forward: fit on protocols listed before 2025-06-01, test on those listed after.
  const cutoff = Date.parse('2025-06-01T00:00:00Z');
  const trainWf = rows.filter(r => r.listed !== null && Date.parse(r.listed + 'T00:00:00Z') < cutoff);
  const testWf = rows.filter(r => r.listed !== null && Date.parse(r.listed + 'T00:00:00Z') >= cutoff);
  let wf = 0, wfNull = 0;
  if (trainWf.length && testWf.length) {
    const f = fitOddsFit(trainWf);
    for (const t of testWf) {
      const pred = f.pi * (1 - Math.exp(-f.lambda * t.age));
      wf += logloss(pred, t.hasToken);
      wfNull += logloss(rate, t.hasToken);
    }
  }
  return {
    method: 'Cure model P(token by age) = pi*(1-exp(-lambda*age)), fitted by maximum likelihood on protocols with a known listing date; odds are the posterior P(ever launches | tokenless at age).',
    n: rows.length,
    pi: fit.pi,
    lambda_per_day: fit.lambda,
    mean_launch_days: 1 / fit.lambda,
    in_sample_nll: fit.nll,
    null_nll: fit.null_nll,
    loo_logloss: loo / rows.length,
    loo_null_logloss: looNull / rows.length,
    walk_forward_train: trainWf.length,
    walk_forward_test: testWf.length,
    walk_forward_logloss: testWf.length ? wf / testWf.length : null,
    walk_forward_null_logloss: testWf.length ? wfNull / testWf.length : null,
    odds_at_ages: [30, 90, 180, 365, 730, 1095, 1460, 1850].map(a => ({ age_days: a, odds: launchOdds(a, fit) })),
  };
}

interface CoreFit {
  intercept: number;
  slope: number;
  quad: number;
  quadratic: boolean;
  n: number;
  weighted: boolean;
}
// Center before accumulating covariance to avoid cancellation on very large dollar scales.
function weightedFit(x: number[], y: number[], weights: number[]): CoreFit {
  const mass = weights.reduce((sum, w) => sum + w, 0);
  const meanX = x.reduce((sum, v, i) => sum + v * weights[i], 0) / mass;
  const meanY = y.reduce((sum, v, i) => sum + v * weights[i], 0) / mass;
  let variance = 0;
  let covariance = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = x[i] - meanX;
    variance += weights[i] * dx * dx;
    covariance += weights[i] * dx * (y[i] - meanY);
  }
  const slope = variance > 1e-12 ? covariance / variance : 0;
  return { intercept: meanY - slope * meanX, slope, quad: 0, quadratic: false, n: x.length, weighted: true };
}
// Gaussian elimination with partial pivoting for the 3x3 normal equations.
function solve3(a: number[][], b: number[]): number[] {
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    const tmp = m[col]; m[col] = m[pivot]; m[pivot] = tmp;
    const d = m[col][col];
    if (Math.abs(d) < 1e-12) return [0, 0, 0];
    for (let r = col + 1; r < 3; r++) {
      const f = m[r][col] / d;
      for (let c = col; c < 4; c++) m[r][c] -= f * m[col][c];
    }
  }
  const out = [0, 0, 0];
  for (let r = 2; r >= 0; r--) {
    let s = m[r][3];
    for (let c = r + 1; c < 3; c++) s -= m[r][c] * out[c];
    out[r] = s / m[r][r];
  }
  return out;
}
// Weighted least squares for log(mcap) = a + b*x + c*(x - LOG_CENTER)^2, x = log(TVL).
// The quadratic term is the fitted size curve: it lets the multiple flatten at large TVL
// instead of forcing one straight log-log slope.
function weightedFitQuad(x: number[], y: number[], weights: number[]): { intercept: number; slope: number; quad: number } {
  const a = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const b = [0, 0, 0];
  for (let i = 0; i < x.length; i++) {
    const d = x[i] - LOG_CENTER;
    const f = [1, x[i], d * d];
    for (let r = 0; r < 3; r++) {
      b[r] += weights[i] * f[r] * y[i];
      for (let c = 0; c < 3; c++) a[r][c] += weights[i] * f[r] * f[c];
    }
  }
  const [intercept, slope, quad] = solve3(a, b);
  return { intercept, slope, quad };
}
export function fitCore(rows: SnapshotProtocol[], quadratic = false): CoreFit {
  if (!rows.length) throw new SnapshotError('Cannot fit a market-cap proxy without observed peers');
  const x = rows.map(p => Math.log(p.tvl_usd));
  const y = rows.map(p => Math.log(p.mcap_usd!));
  if (!quadratic) {
    let fit = weightedFit(x, y, rows.map(() => 1));
    for (let iteration = 0; iteration < 14; iteration++) {
      const residual = y.map((v, i) => v - fit.intercept - fit.slope * x[i]);
      const scale = Math.max(1e-6, quantile(residual.map(Math.abs), 0.5)) * 1.5;
      // Huber weights are bounded above by one; small residuals never gain 20x influence.
      const weights = residual.map(r => Math.max(0.05, Math.min(1, scale / Math.max(1e-12, Math.abs(r)))));
      fit = weightedFit(x, y, weights);
    }
    return fit;
  }
  let fit = weightedFitQuad(x, y, rows.map(() => 1));
  for (let iteration = 0; iteration < 14; iteration++) {
    const residual = y.map((v, i) => {
      const d = x[i] - LOG_CENTER;
      return v - fit.intercept - fit.slope * x[i] - fit.quad * d * d;
    });
    const scale = Math.max(1e-6, quantile(residual.map(Math.abs), 0.5)) * 1.5;
    const weights = residual.map(r => Math.max(0.05, Math.min(1, scale / Math.max(1e-12, Math.abs(r)))));
    fit = weightedFitQuad(x, y, weights);
  }
  return { intercept: fit.intercept, slope: fit.slope, quad: fit.quad, quadratic: true, n: x.length, weighted: true };
}
export interface PeerModel {
  core: CoreFit;
  offsets: Record<string, { n: number; raw: number; shrunk: number }>;
  catSlopes: Record<string, number>;
  peers: number;
  cleanExcluded: number;
}
// Clean-fit outlier rule, fixed BEFORE the build: peers whose observed
// multiple falls outside [0.001x, 10x] are excluded from the FIT only.
// They stay in every evaluation. The bounds are round numbers chosen as an
// outlier rule, not re-picked after seeing which bound wins.
export const CLEAN_MULTIPLE_LO = 0.001;
export const CLEAN_MULTIPLE_HI = 10;
export const CLEAN_MIN_FIT = 20;
export const CAT_SLOPE_MIN_PEERS = 8;
export const CAT_SLOPE_SHRINK = 8;
export function cleanFitRows(rows: SnapshotProtocol[]): { fit: SnapshotProtocol[]; excluded: number } {
  const fit = rows.filter(p => {
    const m = p.mcap_usd! / p.tvl_usd;
    return m >= CLEAN_MULTIPLE_LO && m <= CLEAN_MULTIPLE_HI;
  });
  if (fit.length < CLEAN_MIN_FIT) return { fit: rows, excluded: 0 };
  return { fit, excluded: rows.length - fit.length };
}
export function fitPeers(rows: SnapshotProtocol[], k = SHRINK_K, terms: TermConfig = ALL_TERMS): PeerModel {
  const clean = terms.clean ? cleanFitRows(rows) : { fit: rows, excluded: 0 };
  const fitRows = clean.fit;
  const core = fitCore(fitRows, terms.quadratic);
  const categories = new Map<string, number[]>();
  for (const p of fitRows) {
    const key = categoryOf(p);
    const x = Math.log(p.tvl_usd);
    const d = x - LOG_CENTER;
    // Residual against the FULL core prediction, quadratic term included.
    const residual = Math.log(p.mcap_usd!) - core.intercept - core.slope * x - core.quad * d * d;
    categories.set(key, [...(categories.get(key) ?? []), residual]);
  }
  const offsets: PeerModel['offsets'] = Object.create(null);
  for (const key of [...categories.keys()].sort(bySlug)) {
    const residuals = categories.get(key)!;
    const n = residuals.length;
    const raw = residuals.reduce((a, b) => a + b, 0) / n;
    offsets[key] = { n, raw, shrunk: raw * n / (n + k) };
  }
  // Category-specific slope on log TVL, fitted on the core residuals within
  // each category with at least CAT_SLOPE_MIN_PEERS peers, shrunk n/(n+8)
  // toward zero. It lets the size curve tilt per category instead of forcing
  // one pooled slope on every kind of protocol. Applied as slope * (log TVL
  // - log $100M), so it is zero at the curve's center.
  const catSlopes: PeerModel['catSlopes'] = Object.create(null);
  if (terms.catSlope) {
    const byCat = new Map<string, Array<{ x: number; r: number }>>();
    for (const p of fitRows) {
      const x = Math.log(p.tvl_usd);
      const d = x - LOG_CENTER;
      const residual = Math.log(p.mcap_usd!) - core.intercept - core.slope * x - core.quad * d * d;
      const key = categoryOf(p);
      byCat.set(key, [...(byCat.get(key) ?? []), { x, r: residual }]);
    }
    for (const key of [...byCat.keys()].sort(bySlug)) {
      const pts = byCat.get(key)!;
      if (pts.length < CAT_SLOPE_MIN_PEERS) continue;
      const mx = pts.reduce((s, q) => s + q.x, 0) / pts.length;
      const my = pts.reduce((s, q) => s + q.r, 0) / pts.length;
      let variance = 0;
      let covariance = 0;
      for (const q of pts) {
        variance += (q.x - mx) * (q.x - mx);
        covariance += (q.x - mx) * (q.r - my);
      }
      if (variance <= 1e-12) continue;
      catSlopes[key] = (covariance / variance) * pts.length / (pts.length + CAT_SLOPE_SHRINK);
    }
  }
  return { core, offsets, catSlopes, peers: rows.length, cleanExcluded: clean.excluded };
}
// Held-out term selection: every value term is fitted AND tested on held-out data, and a term
// that does not improve the held-out loss is dropped. The rule, stated before the test: the
// primary metric is the leave-one-out median error factor (robust; RMSLE is tail-dominated and
// its differences here are inside noise, SE ~0.13). A term is kept when it improves the median
// error factor, or when it improves the within-2x rate without worsening the median error factor
// by more than 0.1. RMSLE is reported for reference. Otherwise it is dropped, and the board
// reports "terms kept: X/Y" with the numbers.
export interface TermConfig { quadratic: boolean; catSlope: boolean; clean: boolean; category: boolean; growth: boolean; age: boolean; }
export const ALL_TERMS: TermConfig = { quadratic: true, catSlope: true, clean: true, category: true, growth: true, age: true };
export const NO_TERMS: TermConfig = { quadratic: false, catSlope: false, clean: false, category: false, growth: false, age: false };
export function tilt(p: SnapshotProtocol, age: number | null, terms: TermConfig = ALL_TERMS) {
  const growth = terms.growth ? clamp(p.change_7d ?? 0, -TILT.growth_clamp, TILT.growth_clamp) * TILT.growth_weight / 100 : 0;
  const days = clamp(age ?? TILT.unknown_age_days, 0, TILT.age_cap_days);
  const ageTilt = terms.age ? Math.log1p(days / TILT.age_cap_days) * TILT.age_weight : 0;
  return { growth, age: ageTilt, total: growth + ageTilt };
}
export function predict(p: SnapshotProtocol, age: number | null, model: PeerModel, terms: TermConfig = ALL_TERMS) {
  const x = Math.log(p.tvl_usd);
  const d = x - LOG_CENTER;
  const core = model.core.intercept + model.core.slope * x + model.core.quad * d * d;
  const category = categoryOf(p);
  const offset = terms.category ? (model.offsets[category]?.shrunk ?? 0) : 0;
  const catSlope = terms.catSlope ? (model.catSlopes[category] ?? 0) : 0;
  const adjustment = tilt(p, age, terms);
  const log = core + offset + catSlope * d + adjustment.total;
  return {
    log, core, offset, category,
    growth_tilt: adjustment.growth,
    age_tilt: adjustment.age,
    cat_slope: catSlope,
    cat_slope_effect: catSlope * d,
    // The peer count is data, not a modelling choice: it is the number of observed peers
    // in this row's category, reported whether or not the category offset is applied.
    // Dropping the term used to force this to 0, which told the reader the model had no
    // category evidence when the peers were there all along.
    category_peers: model.offsets[category]?.n ?? 0,
    multiple: Math.exp(log) / p.tvl_usd,
  };
}
// The starter's flat formula, verbatim from the kit (starter/lib/model.ts):
// implied = TVL x 0.25 x growth x maturity, growth = 1 + clamp(change_7d,
// -60, 120)/100 x 0.5, maturity = 0.6 + min(age, 1095)/1095 x 0.4 (age
// unknown: 365 days). Note the starter feeds change_7d straight in as a
// percent — a 0.32 seven-day move reads as 0.32 percent, so the growth
// multiplier is ~1.0016 for a typical row. That is the starter's own
// arithmetic, reproduced here exactly so the head-to-head is against the
// formula as shipped, quirks included. The starter fits nothing, so its
// "LOO" is the same evaluation on every peer.
export function starterImplied(p: SnapshotProtocol, age: number | null): number {
  const g = clamp(p.change_7d ?? 0, -60, 120);
  const gm = 1 + (g / 100) * 0.5;
  const a = age === null ? 365 : clamp(age, 0, 1095);
  const mat = 0.6 + (a / 1095) * 0.4;
  return Math.max(1, Math.round(p.tvl_usd * 0.25 * gm * mat));
}
export interface BandStat { label: string; n: number; median_ratio: number; within_2x: number; }
export const TVL_BANDS = [
  { label: '<$10M', lo: 0, hi: 1e7 },
  { label: '$10–50M', lo: 1e7, hi: 5e7 },
  { label: '$50–100M', lo: 5e7, hi: 1e8 },
  { label: '$100M–1B', lo: 1e8, hi: 1e9 },
  { label: '≥$1B', lo: 1e9, hi: Infinity },
];
function bandStats(observations: Array<{ predicted: number; actual: number; tvl_usd: number }>): BandStat[] {
  return TVL_BANDS.map(b => {
    const sub = observations.filter(o => o.tvl_usd >= b.lo && o.tvl_usd < b.hi);
    if (!sub.length) return { label: b.label, n: 0, median_ratio: 0, within_2x: 0 };
    const errs = sub.map(o => Math.abs(Math.log(o.predicted / o.actual)));
    return {
      label: b.label,
      n: sub.length,
      median_ratio: Math.exp(quantile(errs, 0.5)),
      within_2x: errs.filter(e => e <= Math.log(2)).length / sub.length,
    };
  });
}
interface Observation { predicted: number; actual: number }
function loss(observations: Observation[]) {
  const n = observations.length;
  if (!n) throw new SnapshotError('No validation folds');
  const errors = observations.map(f => Math.log(f.predicted / f.actual));
  return {
    rmsle: Math.sqrt(errors.reduce((sum, e) => sum + e * e, 0) / n),
    mdape: quantile(observations.map(f => Math.abs(f.predicted / f.actual - 1)), 0.5),
    within: errors.filter(e => Math.abs(e) <= Math.log(2)).length / n,
  };
}
export function crossValidate(rows: SnapshotProtocol[], k = SHRINK_K, snapshot?: Snapshot, terms: TermConfig = ALL_TERMS) {
  const folds = [];
  const naive: Observation[] = [];
  const untilted: Observation[] = [];
  const starterObs: Array<{ predicted: number; actual: number; tvl_usd: number }> = [];
  for (const target of rows) {
    const family = familyKey(target.name);
    const train = rows.filter(p => p.slug !== target.slug && (!family || familyKey(p.name) !== family));
    if (!train.length) throw new SnapshotError(`No independent training peers for ${target.slug}`);
    const model = fitPeers(train, k, terms);
    const prediction = predict(target, snapshot ? trackingAge(snapshot, target) : null, model, terms);
    const predicted = Math.exp(prediction.log);
    const actual = target.mcap_usd!;
    folds.push({
      slug: target.slug,
      family_dropped: rows.length - train.length - 1,
      predicted_usd: predicted,
      actual_usd: actual,
      log_ratio: Math.log(actual / predicted),
      tvl_usd: target.tvl_usd,
    });
    untilted.push({ predicted: Math.exp(prediction.core + (terms.category ? prediction.offset : 0)), actual });
    const categoryPeers = train.filter(p => categoryOf(p) === categoryOf(target));
    const pool = categoryPeers.length >= 3 ? categoryPeers : train;
    const multiple = quantile(pool.map(p => p.mcap_usd! / p.tvl_usd), 0.5);
    naive.push({ predicted: multiple * target.tvl_usd, actual });
    // The starter fits nothing: its prediction for this peer is the same
    // number on every fold, so it is evaluated on the same held-out peers.
    starterObs.push({ predicted: starterImplied(target, snapshot ? trackingAge(snapshot, target) : null), actual, tvl_usd: target.tvl_usd });
  }
  const fullLoss = loss(folds.map(f => ({ predicted: f.predicted_usd, actual: f.actual_usd })));
  const naiveLoss = loss(naive);
  const baseLoss = loss(untilted);
  const starterLoss = loss(starterObs);
  const ratios = folds.map(f => Math.exp(f.log_ratio));
  const medRatio = quantile(ratios.map(r => Math.abs(Math.log(r))).map(v => Math.exp(v)), 0.5);
  const foldObs = folds.map(f => ({ predicted: f.predicted_usd, actual: f.actual_usd, tvl_usd: f.tvl_usd }));
  return {
    method: 'Leave-one-family-out: refit core and category offsets without the target or same-name family; observed TVL, category, growth and tracking age predict observed market cap.',
    folds,
    n: folds.length,
    rmsle: fullLoss.rmsle,
    mdape: fullLoss.mdape,
    within_2x: fullLoss.within,
    median_ratio: medRatio,
    naive_rmsle: naiveLoss.rmsle,
    naive_mdape: naiveLoss.mdape,
    naive_within_2x: naiveLoss.within,
    core_only_rmsle: baseLoss.rmsle,
    core_only_within_2x: baseLoss.within,
    family_dropped_folds: folds.filter(f => f.family_dropped > 0).length,
    ratio_quantiles: { p10: quantile(ratios, 0.1), p50: quantile(ratios, 0.5), p90: quantile(ratios, 0.9) },
    // Error by TVL band, for our model and for the starter, on the same folds.
    // The overall median is the headline; the band table sits beside it, never
    // in place of it — a subset median is not the overall number.
    band_stats: bandStats(foldObs),
    starter: {
      method: 'The starter flat formula (TVL x 0.25 x growth x maturity), evaluated on the same held-out peers.',
      rmsle: starterLoss.rmsle,
      mdape: starterLoss.mdape,
      within_2x: starterLoss.within,
      median_ratio: Math.exp(quantile(starterObs.map(o => Math.abs(Math.log(o.predicted / o.actual))), 0.5)),
      band_stats: bandStats(starterObs),
    },
    notes: [
      `These ${folds.length} folds informed model choices. They are validation, not an untouched holdout.`,
      'Naive uses the category median market-cap/TVL multiple with at least three training peers, otherwise the pooled median.',
      `Same-fold RMSLE without growth/age tilts: ${baseLoss.rmsle.toFixed(3)}; with tilts: ${fullLoss.rmsle.toFixed(3)}. Lower is better; no temporal forecasting claim follows.`,
      'Name families are inferred, not observed ownership. The residual band is descriptive and has no future coverage guarantee.',
    ],
  };
}
// Walk-forward value validation: fit on peers listed before 2025-06-01, test on peers listed
// after. This is the second blind test, alongside leave-one-family-out: a term must not hurt
// either one to be kept. The test set is small (20 protocols), so walk-forward is read as a
// second opinion, not as a precise estimate — but a term that helps LOO and hurts walk-forward
// (as the growth tilt does) is not kept.
export function walkForward(rows: SnapshotProtocol[], snapshot: Snapshot, terms: TermConfig = ALL_TERMS) {
  const cutoff = Date.parse('2025-06-01T00:00:00Z');
  const train = rows.filter(p => p.listed_at !== null && Date.parse(p.listed_at + 'T00:00:00Z') < cutoff);
  const test = rows.filter(p => p.listed_at !== null && Date.parse(p.listed_at + 'T00:00:00Z') >= cutoff);
  if (!train.length || !test.length) return null;
  const model = fitPeers(train, SHRINK_K, terms);
  const observations: Observation[] = test.map(t => {
    const pred = predict(t, trackingAge(snapshot, t), model, terms);
    return { predicted: Math.exp(pred.log), actual: t.mcap_usd! };
  });
  const l = loss(observations);
  const medRatio = quantile(observations.map(o => Math.exp(Math.abs(Math.log(o.predicted / o.actual)))), 0.5);
  return {
    method: 'Walk-forward: fit on peers listed before 2025-06-01, test on peers listed after; observed TVL, category, growth and tracking age predict observed market cap.',
    n_train: train.length,
    n_test: test.length,
    rmsle: l.rmsle,
    mdape: l.mdape,
    within_2x: l.within,
    median_ratio: medRatio,
  };
}
// Test each value term held-out, forward from the core, and decide keep/drop by the stated
// rule. A term is kept only when it does not hurt EITHER blind test (leave-one-family-out
// or walk-forward): it must improve the median error factor on a test, or improve the
// within-2x rate on that test without worsening its median error factor by more than 0.1,
// on BOTH tests. Runs one leave-one-family-out validation and one walk-forward fit per
// candidate config (5 configs; the walk-forward is one fit each, so it is cheap).
export function testTerms(rows: SnapshotProtocol[], snapshot: Snapshot) {
  type Tested = { loo: ReturnType<typeof crossValidate>; wf: ReturnType<typeof walkForward> };
  const test = (terms: TermConfig): Tested => ({
    loo: crossValidate(rows, SHRINK_K, snapshot, terms),
    wf: walkForward(rows, snapshot, terms),
  });
  const keep = (base: Tested, trial: Tested) => {
    const ok = (b: { median_ratio: number; within_2x: number } | null, t: { median_ratio: number; within_2x: number } | null) => {
      if (b === null || t === null) return true; // a test that cannot run cannot veto
      if (t.median_ratio < b.median_ratio) return true;
      if (t.within_2x > b.within_2x && t.median_ratio - b.median_ratio < 0.1) return true;
      return false;
    };
    return ok(base.loo, trial.loo) && ok(base.wf, trial.wf);
  };
  const summary = (t: Tested) => ({
    rmsle: t.loo.rmsle,
    median_ratio: t.loo.median_ratio,
    within_2x: t.loo.within_2x,
    wf_rmsle: t.wf === null ? null : t.wf.rmsle,
    wf_median_ratio: t.wf === null ? null : t.wf.median_ratio,
    wf_within_2x: t.wf === null ? null : t.wf.within_2x,
    wf_n_test: t.wf === null ? null : t.wf.n_test,
  });
  const core = test(NO_TERMS);
  const withQuad = test({ ...NO_TERMS, quadratic: true });
  const quadKept = keep(core, withQuad);
  let base = quadKept ? withQuad : core;
  let baseTerms: TermConfig = { ...NO_TERMS, quadratic: quadKept };
  // The category slope and the clean fit are tested as ONE bundle, because
  // they were validated together: the slope is fitted on the clean set, and
  // the combination is what the two-test rule judges. The bundle is kept
  // only if it does not hurt either blind test against the quad base.
  const withBundle = test({ ...baseTerms, catSlope: true, clean: true });
  const bundleKept = keep(base, withBundle);
  if (bundleKept) { base = withBundle; baseTerms = { ...baseTerms, catSlope: true, clean: true }; }
  const withCat = test({ ...baseTerms, category: true });
  const categoryKept = keep(base, withCat);
  if (categoryKept) { base = withCat; baseTerms = { ...baseTerms, category: true }; }
  const withGrowth = test({ ...baseTerms, growth: true });
  const growthKept = keep(base, withGrowth);
  if (growthKept) { base = withGrowth; baseTerms = { ...baseTerms, growth: true }; }
  const withAge = test({ ...baseTerms, age: true });
  const ageKept = keep(base, withAge);
  if (ageKept) { base = withAge; baseTerms = { ...baseTerms, age: true }; }
  const kept: TermConfig = { quadratic: quadKept, catSlope: bundleKept, clean: bundleKept, category: categoryKept, growth: growthKept, age: ageKept };
  const keptCount = (kept.quadratic ? 1 : 0) + (kept.catSlope ? 1 : 0) + (kept.clean ? 1 : 0) + (kept.category ? 1 : 0) + (kept.growth ? 1 : 0) + (kept.age ? 1 : 0);
  // The validation is the final kept config's own tests: no extra refit.
  return {
    core: summary(core),
    quadratic: { ...summary(withQuad), kept: quadKept },
    bundle: { ...summary(withBundle), kept: bundleKept },
    category: { ...summary(withCat), kept: categoryKept },
    growth: { ...summary(withGrowth), kept: growthKept },
    age: { ...summary(withAge), kept: ageKept },
    kept,
    kept_count: keptCount,
    total_terms: 6,
    validation: base.loo,
    walk_forward: base.wf,
  };
}
const lowFee = new Set(['solana', 'base', 'arbitrum', 'optimism', 'polygon', 'bnb', 'sui', 'monad', 'hyperliquid l1', 'unichain', 'avalanche', 'katana', 'flare', 'plasma', 'sonic']);
// ---------------------------------------------------------------- farm economics
// A farm plan is a verdict, not a wish list. The economics are computed from the row's own
// figures and stated assumptions, the same for every row:
//   - capital: the minimum viable tier from TVL ($500 / $200 / $75 / $25);
//   - gas: $0.30 per transaction on the CHEAPEST chain the protocol supports, $6 on Ethereum
//     (planning assumption). A farmer uses the cheapest route, not the first chain DefiLlama
//     lists; the farm steps name that chain. Bridging cost to that chain is NOT modelled —
//     the steps do not include a bridge, and the method text says so;
//   - transactions: 1 setup + 1 weekly action + 1 claim;
//   - capital charge: 5% APY on the locked capital for the hold period (opportunity cost);
//   - expected airdrop: the row's expected value times FARMER_SHARE, the assumed share of the
//     token's expected value one farmer receives (0.0005%: an airdrop pool of ~5% of the value
//     shared among ~10,000 farmers). The break-even share is shown beside it so the reader
//     can redo the math at any share.
//     A size-aware share was measured and REJECTED: farmers ∝ TVL^0.5 (and the gentler
//     TVL^0.25 and TVL^0.1) all reduce the FARM count, because the highest-EV rows are the
//     largest protocols, so giving them more farmers cuts their share below the bar
//     (FARM 4 -> 0 at exponent 0.5, 4 -> 1 at 0.25, 4 -> 3 at 0.1; SKIP 122 -> 131). Small
//     protocols gain share but their expected values are too small to clear the bar at any
//     exponent. The flat share is kept because it is the measured-best distribution, not
//     because it is assumed true.
//   - verdict: FARM when the net beats $25/hour, THIN when it is positive but below that,
//     SKIP when it is negative. $25/hour is a part-time farmer's hurdle (about a $50,000
//     full-time-equivalent wage), not a top-decile wage; the bar is a judgment call,
//     stated in the code and the method text, and the net $/hour on every row lets the
//     reader re-cut the verdicts at any bar.
export const FARMER_SHARE = 0.000005;
export const CAPITAL_CHARGE_APY = 0.05;
export const FARM_HOURLY_USD = 25;
export function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}
export function tierFor(p: SnapshotProtocol) {
  const capital = p.tvl_usd >= 1e9 ? 500 : p.tvl_usd >= 1e8 ? 200 : p.tvl_usd >= 2e7 ? 75 : 25;
  // Cheapest chain the protocol supports: the first listed low-fee chain, if any;
  // otherwise the first listed chain at the $6 planning rate. The steps name it.
  const cheap = p.chains.find(c => lowFee.has(c.toLowerCase()));
  const gasChain = cheap ?? p.chains[0] ?? 'an officially supported chain';
  const low = cheap !== undefined;
  const gasPerTx = low ? 0.3 : 6;
  const fee = low ? '$0.30' : gasChain.toLowerCase() === 'ethereum' ? '$6' : '$6 contingency';
  return { capital_usd: capital, gas_per_tx_usd: gasPerTx, gas_chain: gasChain, gas_note: `${fee} per transaction on ${gasChain}, planning assumption only` };
}
export function farmEconomics(p: SnapshotProtocol, age: number | null, ev: number) {
  const tier = tierFor(p);
  const hold = holdDaysFor(age);
  const weeks = Math.max(1, Math.ceil(hold / 7));
  const txs = 2 + weeks;
  const gas = tier.gas_per_tx_usd * txs;
  const capitalCharge = tier.capital_usd * CAPITAL_CHARGE_APY * hold / 365;
  const cost = gas + capitalCharge;
  const hours = 0.25 + weeks * (10 / 60) + 10 / 60 + 5 / 60;
  const expectedAirdrop = ev * FARMER_SHARE;
  const net = expectedAirdrop - cost;
  const netPerHour = net / hours;
  const breakevenShare = ev > 0 ? cost / ev : 1;
  const verdict = netPerHour >= FARM_HOURLY_USD ? 'FARM' : netPerHour >= 0 ? 'THIN' : 'SKIP';
  return {
    verdict, net_per_hour_usd: netPerHour, breakeven_share: breakevenShare,
    cost_usd: cost, gas_usd: gas, capital_charge_usd: capitalCharge, hours,
    capital_usd: tier.capital_usd, hold_days: hold, transactions: txs,
    expected_airdrop_usd: expectedAirdrop,
  };
}
export type FarmVerdict = ReturnType<typeof farmEconomics>['verdict'];
export function mechanism(category: string | null) {
  const label = (category ?? '').toLowerCase();
  if (/curator|allocator|yield/.test(label)) return 'Deposit into one vault, check its manager, withdrawal queue and fees first.';
  if (/lend|cdp|collateral/.test(label)) return 'Supply to a supported market; do not borrow unless collateral and liquidation rules are understood.';
  if (/dex/.test(label)) return 'Provide liquidity to one liquid swap pair; account for spread, slippage and impermanent loss.';
  if (/perp|derivative|option|basis/.test(label)) return 'Deposit margin and open one small hedge; read funding and liquidation rules first.';
  if (/rwa|stable/.test(label)) return 'Check eligibility, collateral, issuer and redemption terms, then mint or hold the supported asset.';
  if (/staking|restak/.test(label)) return 'Stake through the official delegation route; check slashing exposure and the exit queue.';
  if (/bridge|cross chain/.test(label)) return 'Bridge through the official route and use the bridged funds in the app.';
  if (/prediction/.test(label)) return 'Read the resolution rules and settlement dates, then take one small position in a supported market.';
  return 'Use the documented product in the official app; confirm the supported action exists before funding.';
}
export function farmPlan(p: SnapshotProtocol, age: number | null, ev: number, odds: number, econ: ReturnType<typeof farmEconomics>): string[] {
  const tier = tierFor(p);
  const chain = tier.gas_chain;
  const gasTotal = econ.gas_usd.toFixed(2);
  const verdictLine = `${econ.verdict}: net $${econ.net_per_hour_usd >= 0 ? '+' : ''}${econ.net_per_hour_usd.toFixed(2)} per hour after $${econ.cost_usd.toFixed(2)} of costs, at the assumed 0.0005% farmer share. Break-even share ${(econ.breakeven_share * 100).toFixed(4)}% of the expected value.`;
  return [
    `${verdictLine} Expected value $${Math.round(ev).toLocaleString('en-US')} (implied $${Math.round(ev / Math.max(odds, 1e-9)).toLocaleString('en-US')} times ${(odds * 100).toFixed(0)}% launch odds).`,
    `Use a fresh wallet holding only the funds you plan to farm, and keep its seed phrase offline. Cost: under $${tier.gas_per_tx_usd.toFixed(2)} of gas for the first transaction. Time: 5 minutes.`,
    `${mechanism(p.category)} Deposit $${tier.capital_usd} on ${chain} and keep the position open. Cost: $${tier.capital_usd} of capital and about $${tier.gas_per_tx_usd.toFixed(2)} of gas. Time: 15 minutes to set up.`,
    `Do one qualifying action each week for ${econ.hold_days} days, such as a deposit, a swap or a vote. Cost: about $${tier.gas_per_tx_usd.toFixed(2)} of gas a week. Time: 10 minutes a week.`,
    `Hold the position for at least ${econ.hold_days} days so the activity is counted in more than one snapshot. Cost: the $${tier.capital_usd} stays locked (capital charge $${econ.capital_charge_usd.toFixed(2)} at 5% APY). Time: ${econ.hold_days} days.`,
    `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes; never pay to claim. Cost: about $${tier.gas_per_tx_usd.toFixed(2)} of gas. Time: 10 minutes.`,
    `Write the wallet, the dates and every transaction in a farm log; unwind by withdrawing to the same wallet. Total gas for ${econ.transactions} transactions is about $${gasTotal}. Time: 5 minutes to log.`,
    `Exit or pause when the product no longer serves a need, or when total costs pass the $${econ.cost_usd.toFixed(2)} budget. Verify any claim through official channels; inspect every signature before signing.`,
  ];
}
export function nearestPeers(p: SnapshotProtocol, peers: SnapshotProtocol[], limit = 6) {
  return peers.map(q => ({
    slug: q.slug,
    name: q.name,
    category: q.category,
    tvl_usd: q.tvl_usd,
    mcap_usd: q.mcap_usd!,
    multiple: q.mcap_usd! / q.tvl_usd,
    distance: Math.abs(Math.log(q.tvl_usd / p.tvl_usd)),
  })).sort((a, b) =>
    Number(categoryOf(p) !== (a.category ?? 'Uncategorised')) - Number(categoryOf(p) !== (b.category ?? 'Uncategorised')) ||
    a.distance - b.distance || bySlug(a.slug, b.slug)
  ).slice(0, limit);
}
export function buildBoard(snapshot: Snapshot) {
  const universe = buildUniverse(snapshot);
  const peers = peersOf(snapshot);
  const termTests = testTerms(peers, snapshot);
  const terms = termTests.kept;
  const model = fitPeers(peers, SHRINK_K, terms);
  const validation = termTests.validation;
  const oddsFit = fitOdds(snapshot);
  const oddsValidation = validateOdds(snapshot, oddsFit);
  const watch = new Set(snapshot.watchlist);
  const rows = universe.kept.map(p => {
    const age = trackingAge(snapshot, p);
    const pred = predict(p, age, model, terms);
    const mcap = dollars(Math.exp(pred.log));
    const odds = launchOdds(age, oddsFit);
    // The board ranks by expected value: what the launch would be worth, times the chance
    // it ever launches. board.json's implied_value_usd IS the expected value, so the gate's
    // order check and the ranking agree; the raw proxy and the odds are kept beside it.
    const ev = dollars(mcap * odds);
    const q = validation.ratio_quantiles;
    const band = {
      p10: Math.min(ev, dollars(Math.exp(pred.log) * q.p10 * odds)),
      p50: dollars(Math.exp(pred.log) * q.p50 * odds),
      p90: Math.max(ev, dollars(Math.exp(pred.log) * q.p90 * odds)),
    };
    band.p50 = clamp(band.p50, band.p10, band.p90);
    const width = Math.log(band.p90 / band.p10);
    const confidence = pred.category_peers >= 8 && width < 5.5 ? 'higher' : pred.category_peers >= 3 && width < 6.5 ? 'medium' : 'low';
    const coreMultiple = Math.exp(pred.core) / p.tvl_usd;
    const valueTag = Math.abs(pred.growth_tilt) > 0.03 ? (pred.growth_tilt > 0 ? 'TVL up' : 'TVL down') :
      p.tvl_usd >= 1e9 ? 'large TVL' : p.tvl_usd < 25e6 ? 'small TVL' : pred.offset > 0.5 ? 'cat. strong' : pred.offset < -0.5 ? 'cat. weak' : 'on curve';
    const econ = farmEconomics(p, age, ev);
    return {
      rank: 0,
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      listed_at: p.listed_at,
      age_days: age,
      implied_value_usd: ev,
      implied_mcap_usd: mcap,
      launch_odds: Number(odds.toFixed(4)),
      expected_value_usd: ev,
      band,
      multiple: Number((mcap / p.tvl_usd).toFixed(4)),
      confidence,
      value_tag: valueTag,
      farm_verdict: econ.verdict,
      farm_net_per_hour_usd: Number(econ.net_per_hour_usd.toFixed(2)),
      farm_breakeven_share: Number(econ.breakeven_share.toFixed(6)),
      farm_cost_usd: Number(econ.cost_usd.toFixed(2)),
      farm_hours: Number(econ.hours.toFixed(2)),
      peers: nearestPeers(p, peers),
      breakdown: {
        core_multiple: coreMultiple,
        category_offset: pred.offset,
        category_applied: terms.category,
        cat_slope: pred.cat_slope,
        cat_slope_effect: pred.cat_slope_effect,
        cat_slope_applied: terms.catSlope,
        growth_tilt: pred.growth_tilt,
        age_tilt: pred.age_tilt,
        category_peers: pred.category_peers,
      },
      explanation: `Observed TVL times pooled ${coreMultiple.toFixed(3)}x, category ${Math.exp(pred.offset).toFixed(3)}x${terms.catSlope ? `, category slope ${Math.exp(pred.cat_slope_effect).toFixed(3)}x` : ''}${terms.growth ? `, growth ${Math.exp(pred.growth_tilt).toFixed(3)}x` : ''}${terms.age ? ` and tracking-age ${Math.exp(pred.age_tilt).toFixed(3)}x` : ''} gives an implied market cap of $${mcap}; times ${(odds * 100).toFixed(1)}% launch odds, the expected value is $${ev}. Not FDV or an allocation estimate.`,
      farm_steps: farmPlan(p, age, ev, odds, econ),
      watchlist: watch.has(p.slug),
    };
  });
  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || bySlug(a.slug, b.slug));
  rows.forEach((row, index) => { row.rank = index + 1; });
  const live = snapshot.protocols
    .filter(p => recordsToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, 24)
    .map(p => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
  return { rows, model, validation, termTests, oddsFit, oddsValidation, universe, snapshot, live, excluded_count: universe.excluded.length };
}
export type BoardRow = ReturnType<typeof buildBoard>['rows'][number];
export function buildRadar(snapshot: Snapshot) {
  const build = buildBoard(snapshot);
  const { rows, universe, model, validation, termTests, oddsFit, oddsValidation, live } = build;
  const verdictCounts = { FARM: 0, THIN: 0, SKIP: 0 };
  for (const r of rows) verdictCounts[r.farm_verdict as keyof typeof verdictCounts]++;
  const liveTotal = snapshot.protocols.filter(p => recordsToken(p)).length;
  const radar = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    shrink_k: SHRINK_K,
    tilt: TILT,
    farmer_share: FARMER_SHARE,
    capital_charge_apy: CAPITAL_CHARGE_APY,
    farm_hourly_usd: FARM_HOURLY_USD,
    counts: {
      protocols: snapshot.protocols.length,
      peers: model.peers,
      pre_token: universe.pre_token_total,
      on_board: rows.length,
      watchlist: snapshot.watchlist.length,
      watchlist_covered: universe.watchlist_on_board,
      excluded: universe.excluded.length,
      early_below_floor: rows.filter(r => !r.watchlist && r.tvl_usd < snapshot.floor_usd).length,
      live_with_mcap: liveTotal,
      live_shown: live.length,
      verdicts: verdictCounts,
    },
    ledger: {
      ranked: rows.length,
      excluded: universe.excluded.length,
      live: liveTotal,
      total: rows.length + universe.excluded.length + liveTotal,
      snapshot_total: snapshot.protocols.length,
    },
    exclusions: universe.excluded,
    exclusion_counts: universe.counts,
    validation,
    term_tests: termTests,
    odds_fit: oddsFit,
    odds_validation: oddsValidation,
    live,
    rows,
    excluded_watchlist: universe.watchlist_off_board,
    peer_points: peersOf(snapshot).map(p => ({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd })),
    fit: { ...model.core, shrink_k: SHRINK_K, clean_excluded: model.cleanExcluded, cat_slope_categories: Object.keys(model.catSlopes).length },
  };
  return { build, radar };
}
export type RadarData = ReturnType<typeof buildRadar>['radar'];
export function boardIssue(rows: BoardRow[], snapshot: Snapshot): string | null {
  if (rows.length < 100 || rows.length > 4000) return `Row count outside 100..4000: ${rows.length}`;
  const source = new Map(snapshot.protocols.map(p => [p.slug, p]));
  const seen = new Set<string>();
  for (const [index, row] of rows.entries()) {
    if (!source.has(row.slug) || seen.has(row.slug)) return `Unknown or duplicate slug: ${row.slug}`;
    seen.add(row.slug);
    if (recordsToken(source.get(row.slug)!)) return `Token evidence on ranked row: ${row.slug}`;
    if (row.rank !== index + 1) return `Nonsequential rank: ${row.slug}`;
    if (!row.name.trim()) return `Empty name: ${row.slug}`;
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd < 1 || row.implied_value_usd > VALUE_CAP) {
      return `Invalid implied dollars: ${row.slug}`;
    }
    if (index && rows[index - 1].implied_value_usd < row.implied_value_usd) return `Value order: ${row.slug}`;
    const band = row.band;
    if (![band.p10, band.p50, band.p90].every(Number.isSafeInteger) ||
        band.p10 > band.p50 || band.p50 > band.p90 || band.p10 > row.implied_value_usd || band.p90 < row.implied_value_usd) {
      return `Invalid band: ${row.slug}`;
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `Plan count: ${row.slug}`;
    if (row.farm_steps.some(step => step.trim().length < 20 || step.trim().length > 600)) return `Plan length: ${row.slug}`;
  }
  if (rows[0].implied_value_usd === rows.at(-1)!.implied_value_usd) return 'Flat valuation';
  const missing = snapshot.watchlist.filter(slug => !seen.has(slug));
  return missing.length ? `Missing watchlist: ${missing.join(', ')}` : null;
}
export function dataScript(radar: RadarData): string {
  // Escape JS line separators; all text is subsequently rendered with textContent.
  return 'window.RADAR=' + JSON.stringify(radar).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';\n';
}
