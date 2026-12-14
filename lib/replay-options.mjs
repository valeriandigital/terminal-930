// Historical option-chain view for Market Replay.
// Contract metadata is cached by underlying/day. Minute bars are loaded progressively to the
// Replay clock and reused when moving backward/forward. Open interest stays unavailable because
// the contracts API does not provide an as-of historical OI snapshot.

import { alpacaRequest, alpacaSymbol, nyOffset } from './history-sources.mjs';
import { analyzeChain, pickExpiry, yahooExpiresAt } from './options.mjs';

const DAY = 86400;
const MINUTE = 60;
const SINCE = Date.UTC(2024, 1, 1) / 1000;
const CONTRACT_WINDOW_DAYS = 70;
const MAX_CONTRACTS = 100;
const PREFETCH = 60 * 60; // one provider request covers about an hour of Replay, still sliced at the current clock
const CONTRACT_CACHE_MAX = 20;
const BARS_CACHE_MAX = 4;

const contractCache = new Map(); // underlying|date -> { center, rows }
const contractJobs = new Map();
const barsCache = new Map(); // underlying|date|expiry -> { open, bars, through }
const barsJobs = new Map(); // one progressive writer per expiry

const isoDay = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const addDays = (day, n) => isoDay(dayStart(day) + n * DAY);
const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
  return value;
}

export function clearReplayOptionsCache() {
  contractCache.clear();
  contractJobs.clear();
  barsCache.clear();
  barsJobs.clear();
}

export function replayOptionTime({ date, at = null } = {}) {
  const base = dayStart(date);
  if (!Number.isFinite(base)) return null;
  if (Number.isFinite(at) && at > 0) return Math.floor(at);
  const off = nyOffset(base + 12 * 3600);
  return Math.floor(base + 16 * 3600 - off);
}

function replaySession(date) {
  const base = dayStart(date);
  const off = nyOffset(base + 12 * 3600);
  return { open: base + 9.5 * 3600 - off, close: base + 16 * 3600 - off };
}

async function paged(url, keys, field, { fetchFn = fetch, signal } = {}) {
  const out = [];
  let page = null;
  for (let i = 0; i < 50; i++) {
    const u = new URL(url);
    if (page) u.searchParams.set('page_token', page);
    const r = await alpacaRequest(u.toString(), keys, { fetchFn, signal });
    if (!r.ok) throw Object.assign(new Error(`Alpaca: HTTP ${r.status}`), { status: r.status });
    const j = await r.json();
    out.push(...(j[field] || []));
    page = j.next_page_token;
    if (!page) break;
  }
  return out;
}

async function fetchContracts(underlying, replayDate, spot, keys, { fetchFn = fetch, signal } = {}) {
  const base = new URL('https://paper-api.alpaca.markets/v2/options/contracts');
  base.searchParams.set('underlying_symbols', underlying);
  base.searchParams.set('strike_price_gte', String(Math.max(0.01, spot * 0.5)));
  base.searchParams.set('strike_price_lte', String(spot * 1.5));
  base.searchParams.set('expiration_date_gte', replayDate);
  base.searchParams.set('expiration_date_lte', addDays(replayDate, CONTRACT_WINDOW_DAYS));
  base.searchParams.set('limit', '10000');

  // If the whole requested expiry window is already past, every useful contract is inactive
  // today, so avoid the guaranteed-empty active request. Recent replay dates still need both.
  const today = new Date().toISOString().slice(0, 10);
  const statuses = addDays(replayDate, CONTRACT_WINDOW_DAYS) < today ? ['inactive'] : ['active', 'inactive'];
  const all = [];
  for (const status of statuses) {
    const u = new URL(base);
    u.searchParams.set('status', status);
    try {
      all.push(...await paged(u, keys, 'option_contracts', { fetchFn, signal }));
    } catch (e) {
      if (e.status !== 404 && e.status !== 422) throw e;
    }
  }

  const bySymbol = new Map();
  for (const x of all) if (x?.symbol) bySymbol.set(x.symbol, x);
  return [...bySymbol.values()];
}

async function contracts(underlying, replayDate, spot, keys, opts) {
  const key = `${underlying}|${replayDate}`;
  for (;;) {
    const hit = contractCache.get(key);
    // The fetched range is ±50%; reuse it while spot stays comfortably inside that range.
    if (hit && spot >= hit.center * 0.7 && spot <= hit.center * 1.3) {
      contractCache.delete(key);
      contractCache.set(key, hit);
      return hit.rows;
    }

    const pending = contractJobs.get(key);
    if (pending) {
      await pending;
      continue; // re-check: the pending range may have been for a very different spot
    }

    const job = fetchContracts(underlying, replayDate, spot, keys, opts)
      .then((rows) => remember(contractCache, key, { center: spot, rows }, CONTRACT_CACHE_MAX).rows)
      .finally(() => contractJobs.delete(key));
    contractJobs.set(key, job);
    await job;
  }
}

export function replayExpiries(rows, now) {
  const by = new Map();
  for (const x of rows || []) {
    const t = dayStart(x.expiration_date);
    if (!Number.isFinite(t)) continue;
    const at = yahooExpiresAt(t);
    if (at * 1000 <= now) continue;
    by.set(t, { t, at });
  }
  return [...by.values()].sort((a, b) => a.t - b.t);
}

export function replayContractsNearSpot(rows, expiry, spot, limit = MAX_CONTRACTS) {
  const same = (rows || []).filter((x) => dayStart(x.expiration_date) === expiry && num(x.strike_price) > 0);
  const byStrike = new Map();
  for (const x of same) {
    const strike = Number(x.strike_price);
    if (!byStrike.has(strike)) byStrike.set(strike, []);
    byStrike.get(strike).push(x);
  }

  const strikes = [...byStrike.keys()].sort((a, b) => Math.abs(a - spot) - Math.abs(b - spot));
  const out = [];
  for (const strike of strikes) {
    for (const x of byStrike.get(strike).sort((a, b) => String(a.type).localeCompare(String(b.type)))) {
      if (out.length >= limit) break;
      out.push(x);
    }
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Historical 1-minute option bars. Alpaca timestamps a bar at its start, so it only becomes
 * knowable one minute later; t below is the completed-bar time used by Replay.
 */
async function fetchOptionBars(symbols, start, end, keys, { fetchFn = fetch, signal } = {}) {
  const out = new Map(symbols.map((s) => [s, []]));
  if (!symbols.length || end <= start) return out;

  const q = new URLSearchParams({
    symbols: symbols.join(','),
    timeframe: '1Min',
    start: new Date(start * 1000).toISOString(),
    end: new Date((end - 1) * 1000).toISOString(),
    limit: '10000',
    sort: 'asc',
  });
  let page = null;
  for (let i = 0; i < 100; i++) {
    if (page) q.set('page_token', page); else q.delete('page_token');
    const r = await alpacaRequest(`https://data.alpaca.markets/v1beta1/options/bars?${q}`, keys, { fetchFn, signal });
    if (r.status === 404 || r.status === 422) break;
    if (!r.ok) throw Object.assign(new Error(`Alpaca options: HTTP ${r.status}`), { status: r.status });
    const j = await r.json();
    for (const [symbol, bars] of Object.entries(j.bars || {})) {
      if (!out.has(symbol)) continue;
      for (const b of bars || []) {
        const startAt = Math.floor(Date.parse(b.t) / 1000);
        const close = num(b.c);
        if (!Number.isFinite(startAt) || close == null) continue;
        out.get(symbol).push({ t: startAt + MINUTE, c: close, v: num(b.v) || 0 });
      }
    }
    page = j.next_page_token;
    if (!page) break;
  }
  return out;
}

function appendBars(target, incoming) {
  let volume = target.at(-1)?.cv || 0;
  let last = target.at(-1)?.t || -Infinity;
  for (const b of incoming || []) {
    if (b.t <= last) continue;
    volume += b.v;
    target.push({ ...b, cv: volume });
    last = b.t;
  }
}

/** Latest completed option bar and cumulative session volume at the Replay clock. */
function stateAt(bars, at) {
  let lo = 0, hi = bars.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (bars[mid].t <= at) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  const b = best >= 0 ? bars[best] : null;
  return b ? { last: b.c, volume: b.cv, traded: b.t } : { last: null, volume: 0, traded: null };
}

function statesAt(cache, symbols, at) {
  const out = new Map();
  for (const symbol of symbols) out.set(symbol, stateAt(cache.bars.get(symbol) || [], at));
  return out;
}

function barsEntry(key, open) {
  let entry = barsCache.get(key);
  if (!entry) {
    entry = { open, bars: new Map(), through: new Map() };
    remember(barsCache, key, entry, BARS_CACHE_MAX);
  } else {
    barsCache.delete(key);
    barsCache.set(key, entry);
  }
  return entry;
}

async function fillBars(entry, symbols, target, keys, opts) {
  const groups = new Map(); // already-loaded boundary -> symbols that need exactly that suffix
  for (const symbol of symbols) {
    const from = entry.through.get(symbol) ?? entry.open;
    if (from >= target) continue;
    if (!groups.has(from)) groups.set(from, []);
    groups.get(from).push(symbol);
  }

  for (const [from, list] of groups) {
    const got = await fetchOptionBars(list, from, target, keys, opts);
    for (const symbol of list) {
      let bars = entry.bars.get(symbol);
      if (!bars) { bars = []; entry.bars.set(symbol, bars); }
      appendBars(bars, got.get(symbol));
      // Remember an empty range too, otherwise illiquid contracts would be requested every step.
      entry.through.set(symbol, target);
    }
  }
}

async function replayBars(underlying, date, expiry, contracts, at, keys, opts) {
  const { open, close } = replaySession(date);
  const target = Math.min(Math.max(at, open), close);
  // Fixed chunks from the session open: 09:30→10:30, 10:30→11:30, etc. Future bars stay
  // server-side and statesAt() still exposes strictly nothing past target.
  const elapsed = Math.max(0, target - open);
  const loadTo = elapsed === 0 ? open : Math.min(close, open + Math.ceil(elapsed / PREFETCH) * PREFETCH);
  const key = `${underlying}|${date}|${expiry}`;
  const entry = barsEntry(key, open);
  const symbols = contracts.map((x) => x.symbol);

  for (;;) {
    const complete = symbols.every((s) => (entry.through.get(s) ?? open) >= loadTo);
    if (complete) return { entry, symbols };

    const pending = barsJobs.get(key);
    if (pending) {
      await pending;
      continue; // it may have loaded a different strike set or a shorter horizon
    }

    const job = fillBars(entry, symbols, loadTo, keys, opts).finally(() => barsJobs.delete(key));
    barsJobs.set(key, job);
    await job;
  }
}

export function replayChainRows(rows, states) {
  const by = new Map();
  for (const x of rows || []) {
    const strike = num(x.strike_price);
    const type = x.type === 'call' ? 'call' : x.type === 'put' ? 'put' : null;
    if (!(strike > 0) || !type || !x.symbol) continue;
    if (!by.has(strike)) by.set(strike, { strike, call: null, put: null });
    const s = states.get(x.symbol) || {};
    by.get(strike)[type] = {
      symbol: x.symbol,
      last: num(s.last),
      bid: null,
      ask: null,
      change: null,
      volume: num(s.volume) || 0,
      oi: null,
      ivQuoted: null,
      traded: num(s.traded),
    };
  }
  return [...by.values()].sort((a, b) => a.strike - b.strike);
}

export async function replayOptionsChain({
  underlying, symbol = `YAHOO:${underlying}`, date, at = null, spot, expiry = null, keys,
}, { fetchFn = fetch, signal } = {}) {
  const nowSec = replayOptionTime({ date, at });
  if (!underlying || !date || !(spot > 0) || !keys || !Number.isFinite(nowSec)) {
    throw Object.assign(new Error('bad replay options request'), { status: 400 });
  }
  if (nowSec < SINCE) return { symbol, none: 'Historical option data is available from February 2024.' };

  const providerUnderlying = alpacaSymbol(underlying);
  if (!providerUnderlying) return { symbol, none: `${underlying} has no Alpaca option history.` };

  const listed = await contracts(providerUnderlying, date, spot, keys, { fetchFn, signal });
  const expiries = replayExpiries(listed, nowSec * 1000);
  if (!expiries.length) return { symbol, none: `${underlying} has no listed options at this replay point.` };

  const want = pickExpiry(expiries, expiry, nowSec * 1000);
  const chosen = replayContractsNearSpot(listed, want, spot);
  if (!chosen.length) return { symbol, none: `${underlying} has no contracts for this expiry.` };

  const loaded = await replayBars(providerUnderlying, date, want, chosen, nowSec, keys, { fetchFn, signal });
  const chain = {
    source: 'alpaca-replay',
    replay: true,
    replayAt: nowSec,
    symbol,
    delayed: false,
    underlying: { symbol: underlying, name: underlying, price: spot, currency: 'USD', change: null },
    expiries,
    expiry: want,
    expiresAt: yahooExpiresAt(want),
    multiplier: 100,
    unit: 'shares',
    rows: replayChainRows(chosen, statesAt(loaded.entry, loaded.symbols, nowSec)),
    updated: nowSec * 1000,
  };
  return analyzeChain(chain, { now: nowSec * 1000 });
}
