// Token radar model: one frozen snapshot in, one ranked pre-token board out.
//
// Board = the 40 watchlist rows + every strict early pre-token protocol (same exclusion spirit as
// the watchlist rule: no CEX / Bridge / Canonical Bridge / Liquid Staking / Liquid Restaking /
// Restaked BTC, no versioned names like "... V2", no wrapped/staked/staking words, no
// exchange-prefixed names), giving ~198 rows. Live-token protocols are never ranked.
//
// implied_value = TVL x comp x growth x maturity x breadth x crowding, where:
//   comp      = category median mcap/TVL of live-token protocols, shrunk toward the global median
//               by n/(n+4) (sample size), clamped to [0.02, 2.5]; the anchor the market pays per
//               TVL dollar in this category. No live comps in a category -> the global median.
//   growth    = 1 + 0.35 x tanh(change_7d / 25)  (null change -> 0 -> 1.0): momentum helps, one
//               week cannot dominate.
//   maturity  = ramps 0.75 -> 1.15 over 730 days (surviving without a token is a signal), holds
//               to 1460 days, then decays linearly to 0.90 by 2190 days (tokenless forever is not).
//               Age null -> neutral 1.0.
//   breadth   = 1 + 0.03 x log2(chain_count), capped at 1.15: more chains, more farm surface.
//   crowding  = 1 / sqrt(1 + rivals_above_it) within its own category, bounded [0.70, 1.05]:
//               the category TVL leader keeps value, the 15th similar vault gets diluted.
// Every number derives from snapshot fields; no protocol name is special-cased anywhere.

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

export const MODEL = {
  comp_shrink: 8,          // n/(n+8) shrink toward the global median mcap/TVL: single-sample
  // category medians (Risk Curators, Prediction Market) move the multiple far less than the
  // raw median would; a category must earn a high comp with several live comparables.
  comp_min: 0.02,           // clamps for the category comp multiple
  comp_max: 1.5,
  growth_weight: 0.35,       // 1 + w * tanh(change_7d / 25)
  growth_scale: 25,
  maturity_ramp_days: 730,  // 0.75 -> 1.15
  maturity_hold_days: 1460, // holds 1.15, then decays
  maturity_floor: 0.9,
  breadth_unit: 0.03,        // 1 + 0.03 * log2(chains), cap 1.15
  breadth_cap: 1.15,
  crowd_damp: 0.7,          // lower/upper bound on the crowding multiple
  crowd_ceil: 1.05,
  community_share: 0.05,     // assumed community allocation share of implied value (stated)
  wage_usd_per_hour: 25,     // value of farm labour, for the EV/hour proxy
} as const;

export const MODEL_VERSION = 'radar-2';

export interface CompEntry {
  category: string;
  multiple: number;   // shrunk, clamped — what the model actually uses
  median: number;     // raw category median mcap/TVL of live comps
  n: number;          // live comparables in category
}

export interface Breakdown {
  comp_multiple: number;
  comp_n: number;
  comp_median: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  breadth_multiplier: number;
  crowding_multiplier: number;
  rivals_above: number;
  category_rivals: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: null;
  listed_at: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  confidence: number;
  tags: string[];
  reasons: string[];
  farm_steps: string[];
  farm_capital_usd: number;
  farm_hours: number;
  ev_per_hour: number;
  breakdown: Breakdown;
}

export interface RadarRow extends BoardRow {}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  change_7d: number | null;
  multiple: number; // mcap / TVL — the market's own price per TVL dollar
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: typeof MODEL;
  comp_table: CompEntry[];
  global_comp: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
  summary: {
    protocols_scanned: number;
    total_implied_top10: number;
    categories: number;
    median_confidence: number;
  };
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const round = (n: number, d = 4): number => Math.round(n * 10 ** d) / 10 ** d;
const median = (xs: number[]): number => (xs.length === 0 ? 0 : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!);

const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const EXCLUDED_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** The strict early rule: watchlist spirit applied below the floor too. */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !EXCLUDED_CATEGORIES.has(p.category ?? '') &&
    !VERSIONED.test(p.name) &&
    !WRAPPED_WORD.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** ---- comp table: what the market pays per TVL dollar, per category, from live tokens ---- */
export function compTable(snapshot: Snapshot): { table: CompEntry[]; global: number; byCat: Map<string, CompEntry> } {
  const live = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0 && p.category !== 'CEX');
  const ratios = live.map((p) => p.mcap_usd! / p.tvl_usd);
  const global = median(ratios);
  const groups = new Map<string, number[]>();
  for (const p of live) {
    const c = p.category ?? 'Uncategorised';
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c)!.push(p.mcap_usd! / p.tvl_usd);
  }
  const table: CompEntry[] = [];
  const byCat = new Map<string, CompEntry>();
  for (const [category, xs] of [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const n = xs.length;
    const med = median(xs);
    const w = n / (n + MODEL.comp_shrink);
    const shrunk = Math.min(MODEL.comp_max, Math.max(MODEL.comp_min, global + w * (med - global)));
    const entry: CompEntry = { category, multiple: round(shrunk), median: round(med), n };
    table.push(entry);
    byCat.set(category, entry);
  }
  return { table, global: round(global), byCat };
}

function compFor(category: string | null, byCat: Map<string, CompEntry>, global: number): CompEntry {
  if (category === null) return { category: 'Uncategorised', multiple: Math.min(MODEL.comp_max, Math.max(MODEL.comp_min, global)), median: global, n: 0 };
  return byCat.get(category) ?? { category, multiple: Math.min(MODEL.comp_max, Math.max(MODEL.comp_min, global)), median: global, n: 0 };
}

/** ---- the five multipliers ---- */
export function growthAdjustment(change7d: number | null): number {
  if (change7d === null) return 1;
  return 1 + MODEL.growth_weight * Math.tanh(change7d / MODEL.growth_scale);
}

export function maturityAdjustment(age: number | null): number {
  if (age === null) return 1;
  if (age <= MODEL.maturity_ramp_days) return 0.75 + (0.4 * age) / MODEL.maturity_ramp_days;
  if (age <= MODEL.maturity_hold_days) return 1.15;
  const decayDays = 730; // 1460 -> 2190 decays 1.15 -> 0.90
  return Math.max(MODEL.maturity_floor, 1.15 - (0.25 * Math.min(age - MODEL.maturity_hold_days, decayDays)) / decayDays);
}

export function breadthAdjustment(chainCount: number): number {
  if (chainCount <= 1) return 1;
  return Math.min(MODEL.breadth_cap, 1 + MODEL.breadth_unit * Math.log2(chainCount));
}

export function crowdingAdjustment(rivalsAbove: number): number {
  return Math.min(MODEL.crowd_ceil, Math.max(MODEL.crowd_damp, 1 / Math.sqrt(1 + rivalsAbove)));
}

/** ---- confidence, tags, reasons ---- */
function confidenceOf(p: SnapshotProtocol, compN: number): number {
  let c = 10;
  if (p.listed_at !== null) c += 18;                                       // age known
  if (p.change_7d !== null) c += 14;                                       // momentum known
  c += Math.round(18 * Math.min(1, compN / 6));                            // comp sample depth
  c += Math.round(40 * Math.min(1, Math.log10(Math.max(p.tvl_usd, 1) / 5e6) / 3)); // size, 5M -> 5B
  return Math.max(5, Math.min(100, c));
}

function tagsOf(p: SnapshotProtocol, age: number | null, rivalsAbove: number, categoryRivals: number, catTvlShare: number): string[] {
  const tags: string[] = [];
  if (p.change_7d !== null && p.change_7d >= 15) tags.push('momentum');
  if (age !== null && age < 365) tags.push('early');
  if (categoryRivals >= 2 && catTvlShare >= 0.5) tags.push('dominant');
  if (categoryRivals >= 8) tags.push('crowded');
  if (p.chains.length >= 5) tags.push('multi-chain');
  if (p.tvl_usd >= 1e9 && (p.change_7d === null || p.change_7d <= 5)) tags.push('quiet giant');
  return tags.slice(0, 3);
}

function reasonsOf(p: SnapshotProtocol, comp: CompEntry, growthMult: number, matMult: number, breadthMult: number, crowdMult: number, age: number | null, rivalsAbove: number): string[] {
  const rs: string[] = [];
  rs.push(`TVL $${fmtM(p.tvl_usd)} x category comp ${comp.multiple.toFixed(2)} (${comp.n} live comparable${comp.n === 1 ? '' : 's'}, median ${comp.median.toFixed(2)})${comp.n === 0 ? ' falls back to the global median' : ''}.`);
  if (p.change_7d !== null) rs.push(`7d TVL ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% -> growth x${growthMult.toFixed(2)}.`);
  else rs.push('No 7d change reported: growth neutral (x1.00), confidence docked.');
  if (age !== null) rs.push(`Age ${age}d${age <= 730 ? ` -> maturity ramps to x${matMult.toFixed(2)}` : age <= 1460 ? ' -> maturity at peak x1.15' : ` -> maturity decayed to x${matMult.toFixed(2)}`}.`);
  if (breadthMult > 1.005) rs.push(`Live on ${p.chains.length} chains -> breadth x${breadthMult.toFixed(2)}.`);
  if (rivalsAbove > 0) rs.push(`${rivalsAbove} bigger pre-token rival${rivalsAbove === 1 ? '' : 's'} in ${p.category ?? 'its category'} dilute it: crowding x${crowdMult.toFixed(2)}.`);
  else if (p.category !== null) rs.push(`Category TVL leader in ${p.category}: crowding x${crowdMult.toFixed(2)}.`);
  return rs.slice(0, 4);
}

const fmtM = (usd: number): string => (usd >= 1e9 ? `${(usd / 1e9).toFixed(1)}B` : `${(usd / 1e6).toFixed(1)}M`);

/** ---- farm plans: category playbooks, capital sized by TVL tier, windows by age ---- */
function farmCapital(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5e9) return 500;
  if (p.tvl_usd >= 1e9) return 300;
  if (p.tvl_usd >= 100e6) return 150;
  if (p.tvl_usd >= 20e6) return 80;
  return 40;
}

function farmHours(p: SnapshotProtocol): number {
  const c = (p.category ?? '').toLowerCase();
  if (/(curator|allocator|derivative|cdp|basis|leveraged|interest rate|collateral)/.test(c)) return 20;
  if (/(chain|payment|card)/.test(c)) return 8;
  return 12;
}

function holdDays(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's playbook pair: the primary deposit action and a category-specific second move. */
function playbook(p: SnapshotProtocol, cap: number, chain: string): [string, string] {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (/(lend|cdp manager|uncollateralized)/.test(c)) return [`Supply $${cap} of USDC as lender on ${n} at ${chain} and leave it working`, `Borrow $${Math.round(cap / 3)} against the deposit once to register a borrow-side action`];
  if (/cdp/.test(c)) return [`Open a $${cap} position: deposit ETH or BTC, mint the protocol's stable/debt asset, hold the minted side`, `Make one small repay-and-redraw cycle so the debt shows activity`];
  if (/dex/.test(c)) return [`Provide $${cap} of liquidity to ${n}'s deepest stable/bluechip pool on ${chain}`, `Route two swaps of $${Math.round(cap / 5)} each through ${n} itself so volume is attributed to the wallet`];
  if (/yield/.test(c)) return [`Deposit $${cap} of stables into ${n}'s highest-TVL vault on ${chain}`, `Compound once: harvest and re-deposit the accrued yield`];
  if (/(risk curator|onchain capital allocator)/.test(c)) return [`Deposit $${cap} of the curator-listed asset into a ${n} vault on ${chain} and keep the shares`, `Check the vault's curator page and align the deposit with the currently winning curator`];
  if (/(cross chain|canonical bridge|anchor btc|decentralized btc|stablecoin wrapper)/.test(c)) return [`Route $${cap} of USDC through ${n} to ${chain} and keep the funds on the far side for the window`, `Bridge back a small $${Math.round(cap / 4)} amount so both directions of usage are recorded`];
  if (/restak|liquid stak|staking pool/.test(c)) return [`Stake $${cap} of the chain's native or LST asset through ${n} and hold the receipt token`, `Use the receipt once in ${n}'s own paired lending or LP if it offers one`];
  if (/(perp|derivative|synthetic|interest rate|basis|options|prediction)/.test(c)) return [`Post $${cap} of USDC as margin on ${n} and run one small hedged position`, `Roll the position once during the window so trading volume registers`];
  if (/rwa/.test(c)) return [`Mint or buy $${cap} of ${n}'s tokenized yield asset on ${chain} and hold it`, `Complete any KYC/whitelist step early in the window, not at the end`];
  if (/(insurance|otc|launchpad|governance|index|payments|card|reserve|dod|ai|nft|privacy|farm$|collateral markets|liquidity manager|algo|dual-token|chain$)/.test(c)) return [`Open the core position: hold $${cap} of the protocol's main asset or service usage on ${chain}`, `Make one small second interaction (a vote, a locker period, a policy, a route) the same week`];
  return [`Deposit $${cap} of USDC into ${n} on ${chain} and keep the position open`, `Make one small second deposit so the wallet is not one-and-done`];
}

function farmSteps(p: SnapshotProtocol, age: number | null, rank: number): string[] {
  const cap = farmCapital(p);
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const hold = holdDays(age);
  const [primary, second] = playbook(p, cap, chain);
  const gas = cap >= 300 ? 12 : cap >= 150 ? 8 : 4;
  const steps = [
    `Spin up a fresh wallet that holds only farming funds and no other assets; fund it with $${cap + gas} on ${chain}. Cost: $${gas} gas and transfer fees. Time: 10 minutes.`,
    `${primary}. Cost: $${cap} of capital, about $${Math.max(2, Math.round(gas / 4))} of gas. Time: 15 minutes.`,
    `${second}. Cost: about $${Math.max(2, Math.round(cap / 25))} plus gas. Time: 10 minutes.`,
    `Track eligibility from day one: bookmark ${p.name}'s own points/rewards page, and record every deposit, transaction hash and date in a farm log. Cost: nothing. Time: 10 minutes a week.`,
    `Hold the whole position for the ${hold}-day window (sized from the protocol's ${age === null ? 'unknown, default 45-day' : `${age}-day`} age: younger protocols snapshot longer) and keep interacting weekly. Cost: gas, about $2 a week. Time: ${hold} days, minutes a week.`,
    `Exit with care: stagger withdrawals instead of emptying the wallet in one transaction, confirm no points period is mid-flight, and never farm with funds you cannot lock. Cost: about $${gas} of withdrawal gas. Time: 20 minutes.`,
  ];
  if (rank <= 10) {
    steps.splice(4, 0, `Because this ranks #${rank}, consider a second account with $${Math.round(cap / 2)} to test whether the drop weights wallets or addresses. Cost: $${Math.round(cap / 2)}. Time: 15 minutes.`);
  }
  return steps.map((s) => (s.length > 600 ? `${s.slice(0, 596)}...` : s)).filter((s) => s.length >= 20);
}

/** ---- board construction ---- */
export function buildBoard(snapshot: Snapshot): BoardRow[] {
  const { byCat, global } = compTable(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    // strict rule, floor or not: the watchlist is the floor, never a ceiling
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  // category TVL shares and rival counts for crowding
  const catTvl = new Map<string, { total: number; members: string[] }>();
  for (const p of chosen.values()) {
    const c = p.category ?? 'Uncategorised';
    if (!catTvl.has(c)) catTvl.set(c, { total: 0, members: [] });
    const e = catTvl.get(c)!;
    e.total += p.tvl_usd;
    e.members.push(p.slug);
  }
  const rivalsAbove = new Map<string, number>();
  for (const [, e] of catTvl) {
    const sorted = [...e.members].sort((a, b) => index.get(b)!.tvl_usd - index.get(a)!.tvl_usd);
    sorted.forEach((slug, i) => rivalsAbove.set(slug, i));
  }

  const scored = [...chosen.values()].map((p) => {
    const comp = compFor(p.category, byCat, global);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const g = growthAdjustment(p.change_7d);
    const m = maturityAdjustment(age);
    const b = breadthAdjustment(p.chains.length);
    const rAbove = rivalsAbove.get(p.slug) ?? 0;
    const c = crowdingAdjustment(rAbove);
    const implied = Math.max(1, Math.round(p.tvl_usd * comp.multiple * g * m * b * c));
    return { p, comp, age, g, m, b, c, rAbove, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));

  const watch = new Set(snapshot.watchlist);
  return scored.map((s, i) => {
    const cat = s.p.category ?? 'Uncategorised';
    const catE = catTvl.get(cat)!;
    const share = catE.total > 0 ? s.p.tvl_usd / catE.total : 0;
    const capital = farmCapital(s.p);
    const hours = farmHours(s.p);
    const ev = (s.implied * MODEL.community_share) / (capital + hours * MODEL.wage_usd_per_hour);
    const row: BoardRow = {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: null,
      listed_at: s.p.listed_at,
      token_status: 'pre-token',
      watchlist: watch.has(s.p.slug),
      age_days: s.age,
      implied_value_usd: s.implied,
      confidence: confidenceOf(s.p, s.comp.n),
      tags: tagsOf(s.p, s.age, s.rAbove, catE.members.length - 1, share),
      reasons: reasonsOf(s.p, s.comp, s.g, s.m, s.b, s.c, s.age, s.rAbove),
      farm_steps: farmSteps(s.p, s.age, i + 1),
      farm_capital_usd: capital,
      farm_hours: hours,
      ev_per_hour: round(ev, 2),
      breakdown: {
        comp_multiple: s.comp.multiple,
        comp_n: s.comp.n,
        comp_median: s.comp.median,
        growth_multiplier: round(s.g),
        maturity_multiplier: round(s.m),
        breadth_multiplier: round(s.b),
        crowding_multiplier: round(s.c),
        rivals_above: s.rAbove,
        category_rivals: catE.members.length - 1,
      },
    };
    return row;
  });
}

/** The live comp set: top tokens by market cap, excluded from the ranking by construction. */
export function liveRows(snapshot: Snapshot, count = 30): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, count)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      change_7d: p.change_7d,
      multiple: p.tvl_usd > 0 ? round(p.mcap_usd! / p.tvl_usd) : 0,
    }));
}

export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot);
  const { table, global } = compTable(snapshot);
  const live = liveRows(snapshot);
  const confidences = board.map((r) => r.confidence).sort((a, b) => a - b);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: MODEL,
    comp_table: table,
    global_comp: global,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    rows: board,
    live,
    summary: {
      protocols_scanned: snapshot.protocols.length,
      total_implied_top10: board.slice(0, 10).reduce((s, r) => s + r.implied_value_usd, 0),
      categories: new Set(board.map((r) => r.category ?? 'Uncategorised')).size,
      median_confidence: confidences[Math.floor(confidences.length / 2)] ?? 0,
    },
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols) || o.protocols.length === 0) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  const slugs = new Set(protocols.map((p) => p.slug));
  if (slugs.size !== protocols.length) throw new SnapshotError('snapshot.json has duplicate protocol slugs');
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board has ${board.length} rows, outside 100..4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const slugs = new Map<string, number>();
  for (const r of board) {
    if (!known.has(r.slug)) return `${r.slug} is not a snapshot protocol`;
    if (slugs.has(r.slug)) return `${r.slug} appears twice`;
    slugs.set(r.slug, r.rank);
  }
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return `all ${board.length} rows share implied value ${board[0]!.implied_value_usd}`;
  for (const r of board) {
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (r.confidence < 0 || r.confidence > 100) return `${r.slug} has confidence ${r.confidence}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
