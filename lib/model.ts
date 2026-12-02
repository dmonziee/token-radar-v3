// Token Radar v3 — the model library.
//
// The radar ranks pre-token protocols by an implied value: what a token
// would be worth if the protocol's record stayed as it is. The value
// comes only from the snapshot's own figures — TVL, seven-day growth,
// how long the protocol has run, how many chains it spans, and the
// category it sits in — never from a hand-kept list of names, so the
// same code finds future pre-token protocols it has never seen.
//
// The model (fitted on the traded set at build time):
//   * Ridge on y = log10(mcap) - log10(tvl), with one-hot dummies for
//     every category that has at least 5 traded rows, plus three shared
//     slopes (growth, age, breadth), no separate intercept, lambda 100,
//     penalty on every column, solved by Gaussian elimination.
//   * A shrunk category median: (n * catMedian + 10 * global) / (n + 10)
//     for categories with n >= 5, else the global median.
//   * The global median of mcap/tvl over the traded set.
//   * Blend in log space: 0.8 ridge + 0.15 category median + 0.05
//     global; the implied value is max(1, round(10 ^ blend)).
//
// Model selection was done on 5-fold cross-validation repeated 20
// times: this blend's median out-of-fold error is 0.6141 in log10
// (mean 0.6152), against 0.6952 for the v2 baseline, winning 20 of 20
// repeats. The fit at build time uses the full traded set.
//
// Two honest readings from the fitted slopes, stated in the model
// card: the age slope is negative, so older protocols trade at lower
// multiples of TVL, and the breadth slope is slightly negative too.

export const MODEL_VERSION = 'radar-dmonziee-3';

export const MODEL_CV = {
  median: 0.6141,
  mean: 0.6152,
  repeats: 20,
  baseline: 0.6952,
  baseline_wins: '20/20',
};

export const BLEND_WEIGHTS = { ridge: 0.8, cat_median: 0.15, global: 0.05 };
export const RIDGE_LAMBDA = 100;
export const CATEGORY_MIN_ROWS = 5;
export const MEDIAN_SHRINKAGE = 10;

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

export interface ModelBreakdown {
  ridge_pred: number;
  cat_median_pred: number;
  global_pred: number;
  weights: { ridge: number; cat_median: number; global: number };
  slopes: { growth: number; age: number; breadth: number };
  dummy_category: string | null;
  dummy_multiple: number | null;
  category_multiple: number;
  global_multiple: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  model: ModelBreakdown;
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
}

export interface ExcludedRow {
  slug: string;
  name: string;
  category: string | null;
  reason: string;
  has_token: boolean;
}

export interface FittedModel {
  version: string;
  lambda: number;
  weights: { ridge: number; cat_median: number; global: number };
  cv: { median: number; mean: number; repeats: number; baseline: number; baseline_wins: string };
  slopes: { growth: number; age: number; breadth: number };
  dummy_categories: string[];
  dummy_multiples: Record<string, number>;
  category_multiples: Record<string, number>;
  global_multiple: number;
  traded_count: number;
}

export interface RadarData {
  model_version: string;
  as_of: string;
  source: string;
  floor_usd: number;
  model: FittedModel;
  coverage: { covered: number; total: number };
  rows: BoardRow[];
  live: LiveRow[];
  excluded: ExcludedRow[];
}

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) fail(`snapshot field ${field} must be a non-empty string`);
  return value;
}

function asFiniteNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`snapshot field ${field} must be a finite number`);
  return value;
}

function asNullableNumber(value: unknown, field: string): number | null {
  if (value === null) return null;
  return asFiniteNumber(value, field);
}

function asNullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') fail(`snapshot field ${field} must be a string or null`);
  return value;
}

function asStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) fail(`snapshot field ${field} must be an array`);
  for (const item of value) {
    if (typeof item !== 'string') fail(`snapshot field ${field} must hold only strings`);
  }
  return value as string[];
}

export function parseSnapshot(raw: unknown): Snapshot {
  if (!isRecord(raw)) fail('snapshot must be a JSON object');
  const as_of = asNonEmptyString(raw.as_of, 'as_of');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(as_of)) fail('snapshot as_of must be YYYY-MM-DD');
  const source = asNonEmptyString(raw.source, 'source');
  const floor_usd = asFiniteNumber(raw.floor_usd, 'floor_usd');
  if (!Array.isArray(raw.protocols)) fail('snapshot protocols must be an array');
  if (!Array.isArray(raw.watchlist)) fail('snapshot watchlist must be an array');
  const watchlist = asStringArray(raw.watchlist, 'watchlist');
  const seen = new Set<string>();
  const protocols: SnapshotProtocol[] = raw.protocols.map((entry, index) => {
    if (!isRecord(entry)) fail(`protocol at index ${index} must be an object`);
    const protocol: SnapshotProtocol = {
      slug: asNonEmptyString(entry.slug, `protocols[${index}].slug`),
      name: asNonEmptyString(entry.name, `protocols[${index}].name`),
      category: asNullableString(entry.category, `protocols[${index}].category`),
      chains: asStringArray(entry.chains, `protocols[${index}].chains`),
      tvl_usd: asFiniteNumber(entry.tvl_usd, `protocols[${index}].tvl_usd`),
      change_7d: asNullableNumber(entry.change_7d, `protocols[${index}].change_7d`),
      mcap_usd: asNullableNumber(entry.mcap_usd, `protocols[${index}].mcap_usd`),
      listed_at: asNullableString(entry.listed_at, `protocols[${index}].listed_at`),
      gecko_id: asNullableString(entry.gecko_id, `protocols[${index}].gecko_id`),
      symbol: asNullableString(entry.symbol, `protocols[${index}].symbol`),
    };
    if (protocol.tvl_usd < 0) fail(`protocol ${protocol.slug} has a negative TVL`);
    // A market cap may be negative in the snapshot itself (autofinance
    // carries -1): it is data, not a parse error. The traded set only
    // takes mcap_usd > 0, and pre-token checks look at the token fields,
    // so a negative value never reaches a valuation.
    if (protocol.listed_at !== null && !/^\d{4}-\d{2}-\d{2}$/.test(protocol.listed_at)) {
      fail(`protocol ${protocol.slug} has a listed_at that is not YYYY-MM-DD`);
    }
    if (seen.has(protocol.slug)) fail(`duplicate protocol slug in snapshot: ${protocol.slug}`);
    seen.add(protocol.slug);
    return protocol;
  });
  for (const slug of watchlist) {
    if (!seen.has(slug)) fail(`watchlist names a slug the snapshot does not hold: ${slug}`);
  }
  return { as_of, source, floor_usd, protocols, watchlist };
}

// ---------------------------------------------------------------------------
// Rankability: which protocols are still waiting on a token of their own.
// ---------------------------------------------------------------------------

export const EXCLUDED_CATEGORIES = [
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
];

export const EXCHANGE_NAMES = [
  'Binance',
  'Coinbase',
  'Bybit',
  'Kraken',
  'Bitget',
  'OKX',
  'Bitfinex',
  'Gemini',
];

const VERSION_TAIL = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

export function isPreToken(protocol: SnapshotProtocol): boolean {
  return !protocol.mcap_usd && !protocol.gecko_id && !protocol.symbol;
}

export function exclusionReason(protocol: SnapshotProtocol): string | null {
  if (protocol.category !== null && EXCLUDED_CATEGORIES.includes(protocol.category)) {
    return `category is ${protocol.category}, a wrapped, staked or bridged product of a token that already trades`;
  }
  const wrapped = WRAPPED_WORD.exec(protocol.name);
  if (wrapped) {
    return `name carries the whole word "${wrapped[0].toLowerCase()}", a wrapped or staked product of another protocol`;
  }
  for (const exchange of EXCHANGE_NAMES) {
    if (protocol.name.startsWith(exchange)) {
      return `name begins with the exchange name ${exchange}`;
    }
  }
  if (VERSION_TAIL.test(protocol.name)) {
    return 'name ends in a version marker (a space followed by V2, v2, 2.0 or the like)';
  }
  return null;
}

export function isRankable(protocol: SnapshotProtocol): boolean {
  return isPreToken(protocol) && exclusionReason(protocol) === null;
}

// ---------------------------------------------------------------------------
// Features and the ridge fit.
// ---------------------------------------------------------------------------

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function dayNumber(dateText: string): number {
  return Date.parse(`${dateText}T00:00:00Z`) / 86400000;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  return Math.max(0, Math.round(dayNumber(asOf) - dayNumber(listedAt)));
}

function ageYears(asOf: string, listedAt: string | null): number {
  const days = ageDays(asOf, listedAt);
  if (days === null) return 0;
  return Math.min(days / 365, 3);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) fail('median of an empty set');
  if (n % 2 === 1) return sorted[(n - 1) / 2];
  return (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

function solveLinear(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const rows = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    }
    if (Math.abs(rows[pivot][col]) < 1e-12) fail('ridge system is singular');
    if (pivot !== col) {
      const tmp = rows[col];
      rows[col] = rows[pivot];
      rows[pivot] = tmp;
    }
    const divisor = rows[col][col];
    for (let r = col + 1; r < n; r += 1) {
      const factor = rows[r][col] / divisor;
      if (factor === 0) continue;
      for (let c = col; c <= n; c += 1) rows[r][c] -= factor * rows[col][c];
    }
  }
  const out = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = rows[r][n];
    for (let c = r + 1; c < n; c += 1) sum -= rows[r][c] * out[c];
    out[r] = sum / rows[r][r];
  }
  return out;
}

interface FitWork {
  model: FittedModel;
  features: (protocol: SnapshotProtocol) => number[];
  predictParts: (protocol: SnapshotProtocol) => {
    ridgePred: number;
    catMedianPred: number;
    globalPred: number;
    dummyCategory: string | null;
    dummyMultiple: number | null;
    categoryMultiple: number;
  };
}

function fitModel(snapshot: Snapshot): FitWork {
  const traded = snapshot.protocols.filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0);
  if (traded.length < 10) fail(`traded set has only ${traded.length} protocols, too few to fit`);
  const counts = new Map<string, number>();
  for (const p of traded) {
    if (p.category === null) continue;
    counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
  }
  const dummyCategories = [...counts.entries()]
    .filter(([, n]) => n >= CATEGORY_MIN_ROWS)
    .map(([category]) => category)
    .sort();
  const dummyIndex = new Map(dummyCategories.map((category, i) => [category, i]));
  const slopeCount = 3;
  const width = dummyCategories.length + slopeCount;

  const features = (protocol: SnapshotProtocol): number[] => {
    const row = new Array<number>(width).fill(0);
    if (protocol.category !== null) {
      const at = dummyIndex.get(protocol.category);
      if (at !== undefined) row[at] = 1;
    }
    const growth = protocol.change_7d === null ? 0 : clamp(protocol.change_7d, -30, 50) / 100;
    row[dummyCategories.length] = growth;
    row[dummyCategories.length + 1] = ageYears(snapshot.as_of, protocol.listed_at);
    row[dummyCategories.length + 2] = Math.min(protocol.chains.length - 1, 10);
    return row;
  };

  // Ridge: beta = (X'X + lambda I)^-1 X'y, penalty on every column.
  const normal = Array.from({ length: width }, () => new Array<number>(width).fill(0));
  const rhs = new Array<number>(width).fill(0);
  for (const p of traded) {
    const x = features(p);
    const y = Math.log10(p.mcap_usd as number) - Math.log10(p.tvl_usd);
    for (let r = 0; r < width; r += 1) {
      rhs[r] += x[r] * y;
      for (let c = 0; c < width; c += 1) normal[r][c] += x[r] * x[c];
    }
  }
  for (let i = 0; i < width; i += 1) normal[i][i] += RIDGE_LAMBDA;
  const beta = solveLinear(normal, rhs);

  const globalMultiple = median(traded.map((p) => (p.mcap_usd as number) / p.tvl_usd));
  const categoryMultiples: Record<string, number> = {};
  for (const category of dummyCategories) {
    const members = traded.filter((p) => p.category === category);
    const catMedian = median(members.map((p) => (p.mcap_usd as number) / p.tvl_usd));
    categoryMultiples[category] =
      (members.length * catMedian + MEDIAN_SHRINKAGE * globalMultiple) / (members.length + MEDIAN_SHRINKAGE);
  }
  const dummyMultiples: Record<string, number> = {};
  for (const category of dummyCategories) {
    dummyMultiples[category] = 10 ** beta[dummyIndex.get(category) as number];
  }
  const round4 = (value: number): number => Math.round(value * 10000) / 10000;
  const model: FittedModel = {
    version: MODEL_VERSION,
    lambda: RIDGE_LAMBDA,
    weights: { ...BLEND_WEIGHTS },
    cv: { ...MODEL_CV },
    slopes: {
      growth: round4(beta[dummyCategories.length]),
      age: round4(beta[dummyCategories.length + 1]),
      breadth: round4(beta[dummyCategories.length + 2]),
    },
    dummy_categories: dummyCategories,
    dummy_multiples: dummyMultiples,
    category_multiples: categoryMultiples,
    global_multiple: globalMultiple,
    traded_count: traded.length,
  };

  const predictParts = (protocol: SnapshotProtocol) => {
    const x = features(protocol);
    let logMcap = Math.log10(protocol.tvl_usd);
    for (let i = 0; i < width; i += 1) logMcap += x[i] * beta[i];
    const ridgePred = 10 ** logMcap;
    const categoryMultiple =
      protocol.category !== null && categoryMultiples[protocol.category] !== undefined
        ? categoryMultiples[protocol.category]
        : globalMultiple;
    const catMedianPred = protocol.tvl_usd * categoryMultiple;
    const globalPred = protocol.tvl_usd * globalMultiple;
    const dummyCategory =
      protocol.category !== null && dummyIndex.has(protocol.category) ? protocol.category : null;
    const dummyMultiple = dummyCategory === null ? null : dummyMultiples[dummyCategory];
    return { ridgePred, catMedianPred, globalPred, dummyCategory, dummyMultiple, categoryMultiple };
  };

  return { model, features, predictParts };
}

export function predictImplied(
  fit: FitWork,
  protocol: SnapshotProtocol,
): { implied: number; breakdown: ModelBreakdown } {
  const parts = fit.predictParts(protocol);
  const blend =
    BLEND_WEIGHTS.ridge * Math.log10(parts.ridgePred) +
    BLEND_WEIGHTS.cat_median * Math.log10(parts.catMedianPred) +
    BLEND_WEIGHTS.global * Math.log10(parts.globalPred);
  const implied = Math.max(1, Math.round(10 ** blend));
  const breakdown: ModelBreakdown = {
    ridge_pred: Math.round(parts.ridgePred),
    cat_median_pred: Math.round(parts.catMedianPred),
    global_pred: Math.round(parts.globalPred),
    weights: { ...BLEND_WEIGHTS },
    slopes: { ...fit.model.slopes },
    dummy_category: parts.dummyCategory,
    dummy_multiple:
      parts.dummyMultiple === null ? null : Math.round(parts.dummyMultiple * 1000) / 1000,
    category_multiple: Math.round(parts.categoryMultiple * 10000) / 10000,
    global_multiple: Math.round(fit.model.global_multiple * 10000) / 10000,
  };
  return { implied, breakdown };
}

// ---------------------------------------------------------------------------
// Farm plans: what the reader does to farm the protocol.
// ---------------------------------------------------------------------------

function tvlTier(tvl: number): { label: string; stake: string } {
  if (tvl >= 1000000000) return { label: 'mega', stake: 'a protocol holding over $1B in TVL' };
  if (tvl >= 250000000) return { label: 'large', stake: 'a large protocol holding hundreds of millions in TVL' };
  if (tvl >= 50000000) return { label: 'mid', stake: 'a mid-size protocol holding tens of millions in TVL' };
  return { label: 'early', stake: 'an early protocol holding under $50M in TVL' };
}

const CATEGORY_ACTION: Record<string, string> = {
  Lending: 'Supply collateral such as ETH or a stablecoin to the lending market, then borrow a small amount of stablecoin against it so the position earns on both sides',
  Dexs: 'Provide liquidity to the busiest pool on the chain and keep the LP position open through the week so it collects fees and any pool points',
  Yield: 'Deposit into the highest-TVL vault and leave the position to auto-compound instead of moving it every day',
  'Yield Aggregator': 'Deposit into the highest-TVL vault and leave the position to auto-compound instead of moving it every day',
  RWA: 'Buy or mint the tokenised real-world asset position the protocol offers and hold it in the same wallet you use for the rest of the plan',
  CDP: 'Open a collateralised debt position by locking collateral and minting the protocol stablecoin, keeping the collateral ratio well above the liquidation line',
  Derivatives: 'Open a small perpetuals position with low leverage and hold it for the week rather than scalping it open and closed',
  Restaking: 'Restake liquid staking tokens through the protocol and keep the restaked position open for the full week',
  'Liquidity Manager': 'Deposit into the managed liquidity vault and let the manager rebalance the range for you',
  'Leveraged Farming': 'Open one small leveraged farming position with low leverage and check the health factor before the week ends',
};

function categoryAction(protocol: SnapshotProtocol): string {
  if (protocol.category !== null && CATEGORY_ACTION[protocol.category] !== undefined) {
    return CATEGORY_ACTION[protocol.category];
  }
  return 'Deposit a small test amount into the protocol\'s main product first, confirm the position shows up, then scale to the amount you planned';
}

function fitStep(step: string): string {
  const trimmed = step.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= 600) return trimmed;
  const cut = trimmed.slice(0, 597);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > 200 ? lastSpace : 597)}...`;
}

export function farmSteps(protocol: SnapshotProtocol): string[] {
  const chain = protocol.chains[0] ?? 'its main chain';
  const tier = tvlTier(protocol.tvl_usd);
  const category = protocol.category ?? 'DeFi';
  const steps = [
    `Open ${protocol.name} on ${chain} with a fresh wallet, fund it with about $20 in the chain's gas token plus the amount you plan to farm with, and connect it on the protocol's own site. Cost: roughly $5-$25 in gas on ${chain}. Time: about 15 minutes.`,
    `${categoryAction(protocol)}. ${protocol.name} is ${tier.stake}, so a position of $100-$500 is a sensible size for a first farm. Cost: the deposit itself plus roughly $2-$10 in gas. Time: about 10 minutes.`,
    `Return to ${protocol.name} twice during the week: check the position is still earning, claim or compound any points or rewards it shows, and top the position up only if the ${category} market on ${chain} still looks healthy. Cost: roughly $2-$10 in gas per visit. Time: about 10 minutes per visit.`,
    `Watch the protocol's own announcements for a points snapshot, a season end or a token plan, and keep a note of the wallet, the chain (${chain}) and the dates you farmed, so a later claim asks for nothing you did not write down. Cost: nothing but the note. Time: about 5 minutes a week.`,
    `Before the week ends, decide the exit: either leave the position open for the next week if ${protocol.name} is still paying out, or withdraw back to your wallet and keep the gas for the next farm. Cost: roughly $2-$10 in gas to withdraw. Time: about 10 minutes. Never share a seed phrase with any site that asks for one.`,
  ];
  const fitted = steps.map(fitStep);
  for (const step of fitted) {
    if (step.length < 20 || step.length > 600) fail(`farm step for ${protocol.slug} is ${step.length} characters`);
  }
  return fitted;
}

// ---------------------------------------------------------------------------
// Board building and validation.
// ---------------------------------------------------------------------------

export function buildRadar(snapshot: Snapshot): RadarData {
  const fit = fitModel(snapshot);
  const ranked = snapshot.protocols
    .filter(isRankable)
    .map((protocol) => {
      const { implied, breakdown } = predictImplied(fit, protocol);
      const row: BoardRow = {
        rank: 0,
        slug: protocol.slug,
        name: protocol.name,
        category: protocol.category,
        chains: [...protocol.chains],
        tvl_usd: protocol.tvl_usd,
        change_7d: protocol.change_7d,
        listed_at: protocol.listed_at,
        age_days: ageDays(snapshot.as_of, protocol.listed_at),
        implied_value_usd: implied,
        model: breakdown,
        farm_steps: farmSteps(protocol),
      };
      return row;
    })
    .sort((a, b) => {
      if (b.implied_value_usd !== a.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
      if (b.tvl_usd !== a.tvl_usd) return b.tvl_usd - a.tvl_usd;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });
  ranked.forEach((row, index) => {
    row.rank = index + 1;
  });

  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const covered = snapshot.watchlist.filter((slug) => ranked.some((row) => row.slug === slug)).length;

  const live: LiveRow[] = snapshot.protocols
    .filter((p) => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0 && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd as number) - (a.mcap_usd as number))
    .slice(0, 12)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: [...p.chains],
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      change_7d: p.change_7d,
    }));

  const excluded: ExcludedRow[] = snapshot.protocols
    .filter((p) => !isRankable(p))
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      reason: isPreToken(p)
        ? (exclusionReason(p) as string)
        : 'records a token already (a market cap, a CoinGecko id or a symbol), so it is not waiting on a launch',
      has_token: !isPreToken(p),
    }))
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));

  void bySlug;
  return {
    model_version: MODEL_VERSION,
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model: fit.model,
    coverage: { covered, total: snapshot.watchlist.length },
    rows: ranked,
    live,
    excluded,
  };
}

export function validateBoard(rows: BoardRow[], watchlist: string[]): void {
  if (rows.length < 100) fail(`board has only ${rows.length} rows, at least 100 are required`);
  if (rows.length > 4000) fail(`board has ${rows.length} rows, at most 4000 are allowed`);
  const seen = new Set<string>();
  let previous: number | null = null;
  let allSame = rows.length > 1;
  let firstValue: number | null = null;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (row.rank !== i + 1) fail(`board rank at position ${i} is ${row.rank}, expected ${i + 1}`);
    if (seen.has(row.slug)) fail(`duplicate slug on the board: ${row.slug}`);
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) {
      fail(`row ${row.slug} has an implied value that is not a positive whole number`);
    }
    if (row.implied_value_usd > 100000000000000) fail(`row ${row.slug} has an implied value over the cap`);
    if (previous !== null && row.implied_value_usd > previous) {
      fail(`implied value rises from rank ${i} to rank ${i + 1}`);
    }
    previous = row.implied_value_usd;
    if (firstValue === null) firstValue = row.implied_value_usd;
    else if (row.implied_value_usd !== firstValue) allSame = false;
    if (!Array.isArray(row.farm_steps) || row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      fail(`row ${row.slug} has ${row.farm_steps.length} farm steps, 3 to 12 are required`);
    }
    for (const step of row.farm_steps) {
      const trimmed = step.trim();
      if (trimmed.length < 20 || trimmed.length > 600) {
        fail(`row ${row.slug} has a farm step of ${trimmed.length} characters`);
      }
    }
  }
  if (allSame) fail('every row has the same implied value, so the board ranks nothing');
  const missing = watchlist.filter((slug) => !seen.has(slug));
  if (missing.length > 0) fail(`watchlist slugs missing from the board: ${missing.join(', ')}`);
}
