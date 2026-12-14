// Historical headlines for Market Replay.
// Provider rows are cached by symbol/day; moving the Replay clock only re-slices that immutable
// window. Articles edited after the Replay clock are omitted to avoid leaking later revisions.

import { alpacaRequest, alpacaSymbol, nyOffset } from './history-sources.mjs';
import { rankStories, topics } from './news.mjs';

const DAY = 86400;
const CACHE_MAX = 16;
const cache = new Map(); // symbol|date -> raw provider rows for the fixed replay window
const jobs = new Map();

const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const remember = (key, value) => {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return value;
};

export function clearReplayNewsCache() {
  cache.clear();
  jobs.clear();
}

export function replayNewsTime({ date, at = null } = {}) {
  const base = dayStart(date);
  if (!Number.isFinite(base)) return null;
  if (Number.isFinite(at) && at > 0) return Math.floor(at);
  const off = nyOffset(base + 12 * 3600);
  return Math.floor(base + 16 * 3600 - off);
}

const sec = (value) => {
  const t = Date.parse(value);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
};
const fromAlpacaSymbol = (s) => /^[A-Z]{1,5}\.[A-Z]$/.test(s) ? s.replace('.', '-') : s;

export function shapeReplayNews(rows, now, { symbol = '' } = {}) {
  const seen = new Set();
  const stories = [];
  for (const x of rows || []) {
    const created = sec(x.created_at);
    const updated = sec(x.updated_at);
    if (!x?.headline || !Number.isFinite(created) || created > now || (Number.isFinite(updated) && updated > now)) continue;

    const link = /^https?:\/\//.test(x.url || '') ? x.url : '';
    const id = String(x.id ?? (link || x.headline));
    if (seen.has(id)) continue;
    seen.add(id);

    const tickers = [...new Set((x.symbols || [])
      .map((s) => fromAlpacaSymbol(String(s).toUpperCase())).filter(Boolean))].slice(0, 4);
    if (symbol && !tickers.includes(symbol)) continue;

    const source = x.source || 'Alpaca';
    const story = {
      id,
      title: x.headline,
      link,
      t: created,
      first: created,
      knownAt: Number.isFinite(updated) ? Math.max(created, updated) : created,
      source,
      sources: [{ source, title: x.headline, link }],
      tickers,
      weight: 1,
    };
    story.topics = topics(story);
    stories.push(story);
  }

  const ranked = rankStories(stories, { now });
  if (symbol) ranked.sort((a, b) => b.t - a.t);
  return ranked;
}

async function loadRows(symbol, date, keys, { fetchFn = fetch, signal } = {}) {
  const end = replayNewsTime({ date }); // fixed 16:00 New York boundary for this replay day
  const age = symbol ? 7 * DAY : 36 * 3600;
  const q = new URLSearchParams({
    start: new Date((end - age) * 1000).toISOString(),
    end: new Date(end * 1000).toISOString(),
    sort: 'desc',
    limit: '50',
    include_content: 'false',
  });
  if (symbol) q.set('symbols', alpacaSymbol(symbol) || symbol);

  const out = [];
  let page = null;
  for (let i = 0; i < 8 && out.length < 400; i++) {
    if (page) q.set('page_token', page); else q.delete('page_token');
    const r = await alpacaRequest(`https://data.alpaca.markets/v1beta1/news?${q}`, keys, { fetchFn, signal });
    if (!r.ok) throw Object.assign(new Error(`Alpaca news: HTTP ${r.status}`), { status: r.status });
    const j = await r.json();
    out.push(...(j.news || []));
    page = j.next_page_token;
    if (!page) break;
  }
  return out;
}

async function rowsFor(symbol, date, keys, deps) {
  const key = `${symbol || '*'}|${date}`;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  if (!jobs.has(key)) {
    const job = loadRows(symbol, date, keys, deps)
      .then((rows) => remember(key, rows))
      .finally(() => jobs.delete(key));
    jobs.set(key, job);
  }
  return jobs.get(key);
}

export async function replayNews({ symbol = '', date, at = null, keys }, deps = {}) {
  const now = replayNewsTime({ date, at });
  if (!date || !keys || !Number.isFinite(now)) {
    throw Object.assign(new Error('bad replay news request'), { status: 400 });
  }

  const rows = await rowsFor(symbol, date, keys, deps);
  const stories = shapeReplayNews(rows, now, { symbol });
  return {
    updated: now * 1000,
    replay: true,
    replayAt: now,
    replayDate: date,
    region: symbol ? null : 'us',
    symbol: symbol || null,
    stories: stories.slice(0, 200),
    trending: [],
    quotes: {},
    feeds: { ok: 1, total: 1 },
  };
}
