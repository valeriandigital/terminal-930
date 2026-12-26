// Order of the Indicators dialog: the well-known indicators first, and search results by how well
// they match. Pure, so the rules are unit-tested without the DOM (test/indicator-search.test.mjs).

/** The indicators most people look for, in display order. */
export const POPULAR = ['rsi', 'sma', 'ema', 'macd', 'bb', 'vwap', 'vpvr', 'stochrsi', 'supertrend', 'atr', 'ichimoku', 'volume', 'stoch', 'adx'];

// What people type in any language, where the shown name or short name doesn't say it.
const ALIASES = {
  rsi: ['relative strength index'],
  sma: ['ma', 'moving average', 'simple moving average'],
  ema: ['ma', 'moving average', 'exponential moving average'],
  macd: ['moving average convergence divergence'],
  bb: ['bollinger bands', 'bbands'],
  vwap: ['volume weighted average price'],
  vpvr: ['volume profile', 'vrvp'],
  stochrsi: ['stochastic rsi'],
  supertrend: ['super trend'],
  atr: ['average true range'],
  ichimoku: ['ichimoku cloud'],
  volume: ['volume'],
  stoch: ['stochastic oscillator'],
  adx: ['average directional index', 'dmi'],
  psar: ['parabolic sar'],
};

const norm = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[\s\-_/.,:;()·]+/g, ' ').trim();
const popularity = (type) => { const i = POPULAR.indexOf(type); return i < 0 ? POPULAR.length : i; };

/** How well one normalized search text matches: 0 is the name itself, Infinity is no match. */
function tier(q, names, description) {
  if (names.includes(q)) return 0;
  if (names.some((n) => n.startsWith(q))) return 1;
  if (names.some((n) => n.includes(` ${q}`))) return 2;
  if (names.some((n) => n.includes(q))) return 3;
  // In a description, letters inside a word count from 4 on: "rsi" is not a match for "conversion".
  // Scripts without spaces between words (Chinese, Japanese) match anywhere.
  if (` ${description}`.includes(` ${q}`) || (/[^\u0000-\u024f]/.test(q) && description.includes(q))) return 4;
  return q.length > 3 && description.includes(q) ? 5 : Infinity;
}

/** Match of an entry { type?, name, short?, description? } with the search text; lower is better. */
export function matchTier(query, entry) {
  const q = norm(query);
  if (!q) return 0;
  const names = [entry.type, entry.short, entry.name, ...(ALIASES[entry.type] || [])].map(norm).filter(Boolean);
  const description = norm(entry.description);
  const whole = tier(q, names, description);
  if (whole < Infinity || !q.includes(' ')) return whole;
  // Several words in another order, such as "rsi stochastic": every one has to match.
  return q.split(' ').every((word) => tier(word, names, description) < Infinity) ? 6 : Infinity;
}

/**
 * The entries that match, best first. Equal matches go by popularity, then keep the given order.
 * Without a search text every entry stays, popular ones first.
 */
export function rankIndicators(query, entries) {
  return entries.map((entry, i) => ({ entry, i, tier: matchTier(query, entry), pop: popularity(entry.type) }))
    .filter((x) => x.tier < Infinity)
    .sort((a, b) => a.tier - b.tier || a.pop - b.pop || a.i - b.i)
    .map((x) => x.entry);
}
