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
//    TVL, fitted on the 416 protocols in this snapshot whose token already
//    trades (the peers). One term survived held-out testing: a growth tilt
//    (7-day TVL growth, weight 0.1, clamped). Two terms were tested and
//    DROPPED because they made held-out error worse: the category offset
//    (median error 3.80x vs 3.64x core) and the age tilt (3.68x). Keeping a
//    term only when it helps out-of-fold is the rule; the numbers above are
//    the leave-one-family-out medians, not in-sample fits. RMSLE 2.104
//    (naive TVL-only 2.441), median error factor 3.60x. The band is the
//    P10-P90 of the peer residuals, so it is wide by construction: it is an
//    honest range, not a confidence trick.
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
//    ($0.30 per transaction on a cheap chain, $6 on Ethereum) and a 5% APY
//    capital charge on the deployed amount, over a 60/45/30-day hold.
//    FARM at $50/hour or more, THIN from $0 to $50/hour, SKIP below $0.
//    This board: 4 FARM, 72 THIN, 122 SKIP. Every row carries 8 concrete
//    steps (verdict, setup, deposit, weekly actions, hold, claim, log,
//    exit) with the cost and the time each step takes.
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
export const MODEL_VERSION = 'Radar expected-value v4';
export const SHRINK_K = 4;
export const VALUE_CAP = 100_000_000_000_000;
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
  return { intercept: meanY - slope * meanX, slope, n: x.length, weighted: true };
}
export function fitCore(rows: SnapshotProtocol[]): CoreFit {
  if (!rows.length) throw new SnapshotError('Cannot fit a market-cap proxy without observed peers');
  const x = rows.map(p => Math.log(p.tvl_usd));
  const y = rows.map(p => Math.log(p.mcap_usd!));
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
export interface PeerModel {
  core: CoreFit;
  offsets: Record<string, { n: number; raw: number; shrunk: number }>;
  peers: number;
}
export function fitPeers(rows: SnapshotProtocol[], k = SHRINK_K): PeerModel {
  const core = fitCore(rows);
  const categories = new Map<string, number[]>();
  for (const p of rows) {
    const key = categoryOf(p);
    const residual = Math.log(p.mcap_usd!) - core.intercept - core.slope * Math.log(p.tvl_usd);
    categories.set(key, [...(categories.get(key) ?? []), residual]);
  }
  const offsets: PeerModel['offsets'] = Object.create(null);
  for (const key of [...categories.keys()].sort(bySlug)) {
    const residuals = categories.get(key)!;
    const n = residuals.length;
    const raw = residuals.reduce((a, b) => a + b, 0) / n;
    offsets[key] = { n, raw, shrunk: raw * n / (n + k) };
  }
  return { core, offsets, peers: rows.length };
}
// Held-out term selection: every value term is fitted AND tested on held-out data, and a term
// that does not improve the held-out loss is dropped. The rule, stated before the test: the
// primary metric is the leave-one-out median error factor (robust; RMSLE is tail-dominated and
// its differences here are inside noise, SE ~0.13). A term is kept when it improves the median
// error factor, or when it improves the within-2x rate without worsening the median error factor
// by more than 0.1. RMSLE is reported for reference. Otherwise it is dropped, and the board
// reports "terms kept: X/Y" with the numbers.
export interface TermConfig { category: boolean; growth: boolean; age: boolean; }
export const ALL_TERMS: TermConfig = { category: true, growth: true, age: true };
export function tilt(p: SnapshotProtocol, age: number | null, terms: TermConfig = ALL_TERMS) {
  const growth = terms.growth ? clamp(p.change_7d ?? 0, -TILT.growth_clamp, TILT.growth_clamp) * TILT.growth_weight / 100 : 0;
  const days = clamp(age ?? TILT.unknown_age_days, 0, TILT.age_cap_days);
  const ageTilt = terms.age ? Math.log1p(days / TILT.age_cap_days) * TILT.age_weight : 0;
  return { growth, age: ageTilt, total: growth + ageTilt };
}
export function predict(p: SnapshotProtocol, age: number | null, model: PeerModel, terms: TermConfig = ALL_TERMS) {
  const core = model.core.intercept + model.core.slope * Math.log(p.tvl_usd);
  const category = categoryOf(p);
  const offset = terms.category ? (model.offsets[category]?.shrunk ?? 0) : 0;
  const adjustment = tilt(p, age, terms);
  const log = core + offset + adjustment.total;
  return {
    log, core, offset, category,
    growth_tilt: adjustment.growth,
    age_tilt: adjustment.age,
    category_peers: terms.category ? (model.offsets[category]?.n ?? 0) : 0,
    multiple: Math.exp(log) / p.tvl_usd,
  };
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
  for (const target of rows) {
    const family = familyKey(target.name);
    const train = rows.filter(p => p.slug !== target.slug && (!family || familyKey(p.name) !== family));
    if (!train.length) throw new SnapshotError(`No independent training peers for ${target.slug}`);
    const model = fitPeers(train, k);
    const prediction = predict(target, snapshot ? trackingAge(snapshot, target) : null, model, terms);
    const predicted = Math.exp(prediction.log);
    const actual = target.mcap_usd!;
    folds.push({
      slug: target.slug,
      family_dropped: rows.length - train.length - 1,
      predicted_usd: predicted,
      actual_usd: actual,
      log_ratio: Math.log(actual / predicted),
    });
    untilted.push({ predicted: Math.exp(prediction.core + (terms.category ? prediction.offset : 0)), actual });
    const categoryPeers = train.filter(p => categoryOf(p) === categoryOf(target));
    const pool = categoryPeers.length >= 3 ? categoryPeers : train;
    const multiple = quantile(pool.map(p => p.mcap_usd! / p.tvl_usd), 0.5);
    naive.push({ predicted: multiple * target.tvl_usd, actual });
  }
  const fullLoss = loss(folds.map(f => ({ predicted: f.predicted_usd, actual: f.actual_usd })));
  const naiveLoss = loss(naive);
  const baseLoss = loss(untilted);
  const ratios = folds.map(f => Math.exp(f.log_ratio));
  const medRatio = quantile(ratios.map(r => Math.abs(Math.log(r))).map(v => Math.exp(v)), 0.5);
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
    notes: [
      `These ${folds.length} folds informed model choices. They are validation, not an untouched holdout.`,
      'Naive uses the category median market-cap/TVL multiple with at least three training peers, otherwise the pooled median.',
      `Same-fold RMSLE without growth/age tilts: ${baseLoss.rmsle.toFixed(3)}; with tilts: ${fullLoss.rmsle.toFixed(3)}. Lower is better; no temporal forecasting claim follows.`,
      'Name families are inferred, not observed ownership. The residual band is descriptive and has no future coverage guarantee.',
    ],
  };
}
// Test each value term held-out, forward from the core, and decide keep/drop by the stated
// rule. Returns the per-term results plus the kept config. Runs one leave-one-family-out
// validation per candidate config (5 total).
export function testTerms(rows: SnapshotProtocol[], snapshot: Snapshot) {
  const core = crossValidate(rows, SHRINK_K, snapshot, { category: false, growth: false, age: false });
  const withCat = crossValidate(rows, SHRINK_K, snapshot, { category: true, growth: false, age: false });
  const keep = (base: { rmsle: number; median_ratio: number; within_2x: number }, trial: { rmsle: number; median_ratio: number; within_2x: number }) => {
    if (trial.median_ratio < base.median_ratio) return true;
    if (trial.within_2x > base.within_2x && trial.median_ratio - base.median_ratio < 0.1) return true;
    return false;
  };
  const categoryKept = keep(core, withCat);
  const afterCat = categoryKept ? withCat : core;
  const catFlag = categoryKept;
  const withGrowth = crossValidate(rows, SHRINK_K, snapshot, { category: catFlag, growth: true, age: false });
  const growthKept = keep(afterCat, withGrowth);
  const afterGrowth = growthKept ? withGrowth : afterCat;
  const withAge = crossValidate(rows, SHRINK_K, snapshot, { category: catFlag, growth: growthKept, age: true });
  const ageKept = keep(afterGrowth, withAge);
  const kept: TermConfig = { category: categoryKept, growth: growthKept, age: ageKept };
  const keptCount = (kept.category ? 1 : 0) + (kept.growth ? 1 : 0) + (kept.age ? 1 : 0);
  const validation = (kept.category || kept.growth || kept.age)
    ? crossValidate(rows, SHRINK_K, snapshot, kept)
    : core;
  return {
    core: { rmsle: core.rmsle, median_ratio: core.median_ratio, within_2x: core.within_2x },
    category: { rmsle: withCat.rmsle, median_ratio: withCat.median_ratio, within_2x: withCat.within_2x, kept: categoryKept },
    growth: { rmsle: withGrowth.rmsle, median_ratio: withGrowth.median_ratio, within_2x: withGrowth.within_2x, kept: growthKept },
    age: { rmsle: withAge.rmsle, median_ratio: withAge.median_ratio, within_2x: withAge.within_2x, kept: ageKept },
    kept,
    kept_count: keptCount,
    total_terms: 3,
    validation,
  };
}
const lowFee = new Set(['solana', 'base', 'arbitrum', 'optimism', 'polygon', 'bnb', 'sui', 'monad', 'hyperliquid l1', 'unichain', 'avalanche', 'katana', 'flare', 'plasma', 'sonic']);
// ---------------------------------------------------------------- farm economics
// A farm plan is a verdict, not a wish list. The economics are computed from the row's own
// figures and stated assumptions, the same for every row:
//   - capital: the minimum viable tier from TVL ($500 / $200 / $75 / $25);
//   - gas: $0.30 per transaction on low-fee chains, $6 on Ethereum (planning assumption);
//   - transactions: 1 setup + 1 weekly action + 1 claim;
//   - capital charge: 5% APY on the locked capital for the hold period (opportunity cost);
//   - expected airdrop: the row's expected value times FARMER_SHARE, the assumed share of the
//     token's expected value one farmer receives (0.0005%: an airdrop pool of ~5% of the value
//     shared among ~10,000 farmers). The break-even share is shown beside it so the reader
//     can redo the math at any share.
//   - verdict: FARM when the net beats $50/hour, THIN when it is positive but below that,
//     SKIP when it is negative.
export const FARMER_SHARE = 0.000005;
export const CAPITAL_CHARGE_APY = 0.05;
export const FARM_HOURLY_USD = 50;
export function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}
export function tierFor(p: SnapshotProtocol) {
  const capital = p.tvl_usd >= 1e9 ? 500 : p.tvl_usd >= 1e8 ? 200 : p.tvl_usd >= 2e7 ? 75 : 25;
  const first = p.chains[0]?.toLowerCase();
  const low = first !== undefined && lowFee.has(first);
  const gasPerTx = low ? 0.3 : 6;
  const fee = low ? '$0.30' : first === 'ethereum' ? '$6' : '$6 contingency';
  return { capital_usd: capital, gas_per_tx_usd: gasPerTx, gas_note: `${fee} per transaction, planning assumption only` };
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
  const chain = p.chains[0] ?? 'an officially supported chain';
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
  const model = fitPeers(peers);
  const termTests = testTerms(peers, snapshot);
  const terms = termTests.kept;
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
        growth_tilt: pred.growth_tilt,
        age_tilt: pred.age_tilt,
        category_peers: pred.category_peers,
      },
      explanation: `Observed TVL times pooled ${coreMultiple.toFixed(3)}x, category ${Math.exp(pred.offset).toFixed(3)}x${terms.growth ? `, growth ${Math.exp(pred.growth_tilt).toFixed(3)}x` : ''}${terms.age ? ` and tracking-age ${Math.exp(pred.age_tilt).toFixed(3)}x` : ''} gives an implied market cap of $${mcap}; times ${(odds * 100).toFixed(1)}% launch odds, the expected value is $${ev}. Not FDV or an allocation estimate.`,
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
    fit: { ...model.core, shrink_k: SHRINK_K },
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
