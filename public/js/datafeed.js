// Market data. Everything runs in the browser; the server is optional (see env.js).
//  BINANCE   crypto spot          — direct from the browser; every trade over WebSocket
//  BINANCEF  crypto perpetuals    — Binance USDⓈ-M futures, same as above
//  COINBASE  crypto spot (USD)    — direct from the browser; every trade over WebSocket
//  BYBIT, BYBITF, OKX, OKXF  Bybit and OKX spot and perpetuals — see crypto-exchanges.js
//  BITSTAMP  Bitstamp spot (BTC/USD back to 2011), see crypto-exchanges.js
//  YAHOO     stocks, ETFs, funds, indices, forex, futures, bonds — Yahoo through the optional
//            server, or Twelve Data (visitor's free key) + Yahoo's live stream on a static site
//  CRYPTOCAP crypto market cap and dominance (TOTAL, BTC.D…), daily, from CoinMarketCap through
//            the server — see cryptocap.js
//  FORMULA   a formula of other symbols (GC=F/SI=F), computed from their feeds — see formula.js

import { apiUrl, dataMode, settings } from './env.js';
import { historyReady, cryptoOlder, cryptoWindow, yahooOlder, prefetchHistory, prefetchReplayHistory } from './history.js';
import { YahooDirectStream } from './yahoo-direct.js';
import { tdBars, tdSearch, tdQuotes } from './twelvedata.js';
import { store } from './util.js';
import { t } from './i18n.js';
import { retryHistory } from './history-retry.js';
import { tfById, basePlan, aggregateUtc, groupBars, utcBucket, sessionStart, overnightStart, multiBase, multiKey, groupMulti, skipsWeekends, replayWindowBars } from './timeframes.js';
import { EXCHANGE_SOURCES, isExchangeSource, ExchangeFeed, exchangeMarket, exchangeList, streamExchangeQuotes } from './crypto-exchanges.js';
import { CryptocapFeed, streamCryptocapQuotes } from './cryptocap.js';
import { VciFeed, searchVci, vciUniverse, streamVciQuotes } from './vci.js';
import { isFormula, formulaOf, formulaLabel, formulaQuote } from './formula.js';
import { FormulaFeed } from './formula-feed.js';

// Any timeframe works (see timeframes.js); these are the ones the app has always had.
export const TIMEFRAMES = ['1m', '5m', '15m', '30m', '1h', '2h', '4h', '1D', '1W', '1M'].map(tfById);
export { tfById };

export const SOURCES = {
  BINANCE: { name: 'Binance', crypto: true },
  BINANCEF: { name: 'Binance Futures', crypto: true, suffix: '.P' },
  COINBASE: { name: 'Coinbase', crypto: true },
  ...EXCHANGE_SOURCES,
  CRYPTOCAP: { name: 'CoinMarketCap', crypto: false },
  VCI: { name: 'Vietcap', crypto: false },
  YAHOO: { name: 'Yahoo Finance', crypto: false },
  FORMULA: { get name() { return t('formula.source'); }, crypto: false }, // follows the UI language
};

export function parseSymbol(full) {
  const i = full.indexOf(':');
  if (i < 0) return { source: 'YAHOO', ticker: full };
  return { source: full.slice(0, i).toUpperCase(), ticker: full.slice(i + 1) };
}

/** Ticker as shown to people, e.g. BTCUSDT.P for a perpetual. */
export function displayTicker(full) {
  if (isFormula(full)) return formulaLabel(full, displayTicker);
  const { source, ticker } = parseSymbol(full);
  return ticker + (SOURCES[source]?.suffix || '');
}

export const sourceName = (full) => SOURCES[parseSymbol(full).source]?.name || 'Yahoo Finance';
export const isCryptoSymbol = (full) => {
  if (!isFormula(full)) return !!SOURCES[parseSymbol(full).source]?.crypto;
  try { return formulaOf(full).legs.every((leg) => !!SOURCES[parseSymbol(leg).source]?.crypto); } catch { return false; }
};

/** Seconds to add to UTC so intraday crypto bars show in the viewer's local time. */
const localOffset = () => -new Date().getTimezoneOffset() * 60;

function decimalsFromTick(tick) {
  const s = String(tick).replace(/0+$/, '');
  const dot = s.indexOf('.');
  return dot < 0 ? 0 : s.length - dot - 1;
}

async function getJson(url, init) {
  const r = await fetch(url, init);
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const err = new Error(body?.error || body?.msg || body?.message || `HTTP ${r.status}`);
    err.status = r.status;
    const wait = Number(r.headers?.get?.('Retry-After')); // seconds (when the server lets us read it)
    if (wait > 0) err.retryAfter = wait;
    throw err;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Binance spot and USDⓈ-M futures
// ---------------------------------------------------------------------------

/** "BTC / USDT", or "BTC / USDT perpetual" for Binance futures (in the UI language). */
const pairName = (src, base, quote) => (SOURCES[src]?.suffix ? t('feed.perpName', { base, quote }) : `${base} / ${quote}`);

const BINANCE = {
  BINANCE: {
    rest: ['https://data-api.binance.vision', 'https://api.binance.com'],
    ws: ['wss://data-stream.binance.vision', 'wss://stream.binance.com:9443'],
    klines: '/api/v3/klines', ticker24: '/api/v3/ticker/24hr', limit: 1000,
  },
  BINANCEF: {
    rest: ['https://fapi.binance.com'],
    ws: ['wss://fstream.binance.com/market'], // futures market streams moved under /market (#63)
    // Futures klines weigh 5 up to 1000 a page and 10 above (spot: 2 at any size).
    klines: '/fapi/v1/klines', ticker24: '/fapi/v1/ticker/24hr', limit: 1000,
  },
};
const restIndex = { BINANCE: 0, BINANCEF: 0 };
// Binance answers too many requests with 429 and, if they keep coming, 418: the IP is banned for
// minutes to days. After either, no more requests to that market until it says (or a while).
const backoffUntil = { BINANCE: 0, BINANCEF: 0 };

async function binanceGet(src, path, signal) {
  if (Date.now() < backoffUntil[src]) {
    throw Object.assign(new Error(t('feed.backoff', { source: SOURCES[src].name })), { status: 429 });
  }
  const hosts = BINANCE[src].rest;
  let lastErr;
  for (let k = 0; k < hosts.length; k++) {
    const idx = (restIndex[src] + k) % hosts.length;
    try {
      const timeout = AbortSignal.timeout(15000);
      const body = await getJson(hosts[idx] + path, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (path.startsWith(BINANCE[src].klines) && !Array.isArray(body)) throw new Error('Invalid klines response');
      restIndex[src] = idx;
      return body;
    } catch (e) {
      if (signal?.aborted) throw signal.reason;
      lastErr = e.status ? e : Object.assign(new Error(t('feed.unreachable', { source: SOURCES[src].name })), { code: 'network' });
      if ([400, 418, 429].includes(e.status)) break; // invalid symbol or exchange-wide throttling
    }
  }
  if (lastErr.status === 429 || lastErr.status === 418) {
    const wait = lastErr.retryAfter > 0 ? lastErr.retryAfter * 1000 : lastErr.status === 418 ? 120000 : 30000;
    backoffUntil[src] = Math.max(backoffUntil[src], Date.now() + wait);
  }
  throw lastErr;
}

let futuresInfo = null;
const futuresExchangeInfo = () => (futuresInfo ||= binanceGet('BINANCEF', '/fapi/v1/exchangeInfo').catch((e) => { futuresInfo = null; throw e; }));

/**
 * Crypto timeframes the exchange doesn't have are grouped from a smaller interval, on a UTC grid
 * that restarts each day like the exchange's own bars. Feeds use this for live trades too.
 */
function cryptoBucketOf(feed) {
  return feed.tf.daily ? null : (t) => utcBucket(t - feed.shift, feed.tf) + feed.shift;
}

class BinanceFeed {
  constructor(src, ticker, tf) {
    this.src = src;
    this.cfg = BINANCE[src];
    this.ticker = ticker.toUpperCase();
    this.tf = tf;
    // e.g. 10m from 5m klines: enough pages of them for about as many bars as a native interval.
    this.plan = basePlan(tf, 'binance');
    this.interval = this.plan.native;
    this.baseMs = this.plan.base.sec * 1000;
    this.pages = this.plan.agg ? Math.min(6, this.plan.factor) : 1;
    this.shift = tf.daily ? 0 : localOffset();
    this.canLoadMore = true;
    this.ws = null;
    this.closed = false;
    this.recent = new Map(); // grouped timeframes: base klines (UTC) of the newest bar, by open time
    this.liveStart = -Infinity; // ...and that bar's start (UTC)
    this.seeded = false;
    this.seedTimer = null;
    this.bucketOf = cryptoBucketOf(this);
  }

  rawBar(k) {
    return { time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4], volume: +k[5] };
  }

  /** UTC klines → chart bars (grouped when the timeframe isn't native, in the viewer's time). */
  toChart(raw) {
    const bars = this.plan.agg ? aggregateUtc(raw, this.tf) : raw;
    return bars.map((b) => ({ ...b, utcTime: b.time, time: b.time + this.shift }));
  }

  /**
   * `pages` pages of klines ending at endMs (now if null), oldest first. Two at a time, each pair
   * continuing before the oldest kline so far, and none after a short page (the start of the
   * history): Binance meters requests by weight and answers bursts with bans (see binanceGet).
   * The newest page comes first on its own: the exchange's "now", not this computer's clock
   * (which may be off), sets where the older pages end.
   */
  async fetchRaw(endMs, request = null) {
    const limit = this.cfg.limit;
    const span = limit * this.baseMs;
    const pages = []; // newest first
    let end = endMs; // null: up to now
    for (let k = 0; k < this.pages;) {
      const n = end == null ? 1 : Math.min(2, this.pages - k);
      let batch;
      try {
        batch = await Promise.all(Array.from({ length: n }, (_, j) => {
          const get = () => binanceGet(this.src,
            `${this.cfg.klines}?symbol=${this.ticker}&interval=${this.interval}&limit=${limit}${end == null ? '' : `&endTime=${end - j * span}`}`, request?.signal);
          return request ? retryHistory(get, request) : get();
        }));
      } catch (e) {
        if (!pages.length) throw e;
        break; // keep what came; scrolling back continues from there (after any back-off)
      }
      pages.push(...batch);
      k += n;
      const last = batch[n - 1];
      if (last.length < limit) { this.canLoadMore = false; break; }
      end = last[0][0] - 1;
    }
    const seen = new Set();
    return pages.reverse().flat().map((k) => this.rawBar(k)).filter((b) => (seen.has(b.time) ? false : seen.add(b.time)));
  }

  /**
   * Grouped timeframes: remember the klines (oldest first) of the newest bar, to keep building it
   * live from the kline stream. A late update of an older kline is ignored.
   */
  remember(raw) {
    if (!this.plan.agg) return;
    for (const b of raw) {
      const start = utcBucket(b.time, this.tf);
      if (start < this.liveStart) continue;
      if (start > this.liveStart) { this.liveStart = start; this.recent.clear(); }
      const have = this.recent.get(b.time);
      if (!have || b.volume >= have.volume) this.recent.set(b.time, b); // a kline's volume only grows
    }
  }

  /** The newest grouped bar, from the remembered klines. */
  liveBar() {
    const parts = [...this.recent.values()].sort((a, b) => a.time - b.time);
    if (!parts.length) return null;
    return { ...groupBars(parts, () => this.liveStart)[0], utcTime: this.liveStart, time: this.liveStart + this.shift };
  }

  async symbolInfo(signal) {
    if (this.src === 'BINANCE') return (await binanceGet('BINANCE', `/api/v3/exchangeInfo?symbol=${this.ticker}`, signal)).symbols?.[0];
    return (await futuresExchangeInfo()).symbols?.find((s) => s.symbol === this.ticker);
  }

  async loadInitial(request = null) {
    const [s, raw] = await Promise.all([
      this.symbolInfo(request?.signal).catch(() => null),
      this.fetchRaw(null, request),
    ]);
    const tick = s?.filters?.find((f) => f.filterType === 'PRICE_FILTER')?.tickSize || '0.01';
    this.remember(raw);
    this.seeded = true;
    this.history = await historyReady();
    if (this.history && this.plan.base.sec < 3600) prefetchHistory(`${this.src}:${this.ticker}`, this.tf.id);
    return {
      meta: {
        symbol: this.ticker,
        name: s?.baseAsset ? pairName(this.src, s.baseAsset, s.quoteAsset) : this.ticker,
        exchange: SOURCES[this.src].name,
        currency: s?.quoteAsset || '',
        type: 'crypto',
        precision: Math.min(decimalsFromTick(tick), 8),
        tzOffset: this.shift,
      },
      bars: this.toChart(raw),
    };
  }

  /**
   * Older bars. Of a chart under an hour, before this month (or to reach a replay's date: from, chart
   * time), they come from downloaded history (js/history.js): Binance's archive, a month at a time,
   * kept on this computer, so scrolling back through it doesn't wait on the API. This month isn't in
   * the archive until it ends: it comes from the API, 1000 klines a page, as does anything the download
   * fails on. A download that would be big isn't started: pendingAsk says how big (the chart asks the
   * user); for the last 31 days it isn't asked, the API just pages them.
   */
  async loadOlder(firstTime, { from = null, ...request } = {}) {
    if (!this.canLoadMore) return [];
    this.pendingAsk = null;
    const firstUtc = firstTime - this.shift;
    const now = new Date();
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) / 1000;
    const recent = firstUtc > now / 1000 - 31 * 86400;
    if (this.history && this.plan.base.sec < 3600 && (from != null || firstUtc <= monthStart)) {
      try {
        const r = await cryptoOlder(`${this.src}:${this.ticker}`, this.tf.id, firstUtc, {
          count: Math.min(20000, 1500 * (this.plan.factor || 1)), from: from != null ? from - this.shift : null, signal: request.signal,
        });
        if (r.error) throw Object.assign(new Error(r.error), { code: r.errorCode || 'network' });
        const bars = r.bars.filter((b) => b.time < firstUtc);
        if (bars.length || (!recent && (r.ask || r.done))) {
          this.pendingAsk = r.ask;
          if (r.done && !bars.length) this.canLoadMore = false;
          return this.olderChart(bars, firstTime);
        }
      } catch (e) {
        if (request.signal?.aborted) throw e;
        console.warn('Downloaded history failed, using the API:', e.message);
      }
    }
    // The first bar starts a full bar, so the klines before it make whole bars.
    const raw = await this.fetchRaw(firstUtc * 1000 - 1, request.signal ? request : null);
    return this.toChart(raw).filter((b) => b.time < firstTime);
  }

  /** A historical window, shared by ordinary charts and Replay. Archive for small intervals,
   *  direct date-range REST requests for hourly intraday bars (and serverless charts). */
  async loadWindow(from, count = 5000, request = null) {
    const ordinary = !!request;
    if (this.tf.daily || (!request && (!this.history || this.plan.base.sec >= 3600))) return null;
    request ||= {};
    this.pendingAsk = null;
    const start = from - this.shift;
    const baseCount = Math.min(50000, count * (this.plan.factor || 1));
    let raw, more;
    if (this.history && this.plan.base.sec < 3600) {
      try {
        const r = await cryptoWindow(`${this.src}:${this.ticker}`, this.tf.id, start, baseCount, request.signal);
        this.pendingAsk = r.ask;
        if (ordinary && r.error) throw Object.assign(new Error(r.error), { code: r.errorCode || 'network' });
        raw = r.bars;
        more = r.more;
      } catch (e) {
        // Match loadOlder's existing archive → REST fallback, but do not bypass rate limits.
        if (!ordinary || request.signal?.aborted || [418, 429].includes(e.status) || /HTTP (418|429)\b/.test(e.message)) throw e;
        console.warn('Downloaded history failed, using the API:', e.message);
      }
    }
    if (!raw) {
      raw = [];
      let cursor = Math.floor(start * 1000);
      // A forward page has an explicit, bounded end: futures may otherwise return the newest
      // klines in a long range instead of the ones immediately after startTime.
      const now = Date.now();
      while (raw.length < baseCount && cursor <= now) {
        const limit = Math.min(this.cfg.limit, baseCount - raw.length);
        const end = Math.min(now, cursor + limit * this.baseMs - 1);
        const rows = await retryHistory(() => binanceGet(this.src,
          `${this.cfg.klines}?symbol=${this.ticker}&interval=${this.interval}&startTime=${cursor}&endTime=${end}&limit=${limit}`, request.signal), request);
        if (!Array.isArray(rows)) throw Object.assign(new Error('Invalid Binance history response'), { code: 'network' });
        raw.push(...rows.map((k) => this.rawBar(k)));
        // A short page may cover a period before listing, not the end of the market's history.
        cursor = end + 1;
        if (!rows.length && end < now) break;
      }
      more = cursor <= now;
    }
    const out = this.toChart(raw);
    if (this.plan.agg && more && out.length > 1) out.pop(); // a possibly incomplete group comes with the next window
    return { bars: out, more };
  }

  /** Older base bars → chart bars; a grouped bar the batch only partly covers is left for the next one. */
  olderChart(raw, firstTime) {
    const out = this.toChart(raw).filter((b) => b.time < firstTime);
    if (this.plan.agg && raw.length && out.length && utcBucket(raw[0].time, this.tf) < raw[0].time) out.shift();
    return out;
  }

  /**
   * The kline stream gives the official bar every ~2 s; the trade stream moves the price on every
   * trade. Grouped timeframes (10m from 5m klines) rebuild their newest bar from its klines.
   */
  subscribe({ bars, tick, status }) {
    let host = 0, retry = 0;
    const sym = this.ticker.toLowerCase();
    const emitLive = () => { const b = this.liveBar(); if (b) bars([b]); };
    // After a reconnect, klines may have been missed: fetch the newest bar's klines again first.
    // Until that works the grouped bar gets no official updates, so a failure is retried (2 s,
    // 4 s … up to a minute) while this connection lasts.
    let seedTry = 0;
    const seed = async (ws) => {
      clearTimeout(this.seedTimer);
      try {
        const startMs = utcBucket(Math.floor(Date.now() / 1000), this.tf) * 1000;
        const rows = await binanceGet(this.src, `${this.cfg.klines}?symbol=${this.ticker}&interval=${this.interval}&startTime=${startMs}&limit=1000`);
        if (this.closed || ws !== this.ws) return;
        this.remember(rows.map((k) => this.rawBar(k)));
        this.seeded = true;
        emitLive();
      } catch {
        if (this.closed || this.seeded || ws !== this.ws) return;
        this.seedTimer = setTimeout(() => seed(ws), Math.min(2000 * 2 ** seedTry++, 60000));
      }
    };
    const connect = () => {
      if (this.closed) return;
      status('connecting');
      const ws = new WebSocket(`${this.cfg.ws[host]}/stream?streams=${sym}@kline_${this.interval}/${sym}@aggTrade`);
      this.ws = ws;
      ws.onopen = () => {
        retry = 0;
        status('live');
        if (this.plan.agg && !this.seeded) { seedTry = 0; seed(ws); }
      };
      ws.onmessage = (ev) => {
        const d = JSON.parse(ev.data).data;
        if (!d) return;
        if (d.e === 'aggTrade') tick({ time: Math.floor(d.T / 1000) + this.shift, utcTime: Math.floor(d.T / 1000), price: +d.p, volume: +d.q });
        else if (d.k) {
          const k = d.k;
          const raw = { time: Math.floor(k.t / 1000), open: +k.o, high: +k.h, low: +k.l, close: +k.c, volume: +k.v };
          if (!this.plan.agg) { bars([{ ...raw, utcTime: raw.time, time: raw.time + this.shift }]); return; }
          this.remember([raw]);
          if (this.seeded) emitLive();
        }
      };
      ws.onclose = () => {
        clearTimeout(this.seedTimer);
        if (this.closed) return;
        this.seeded = false;
        status('reconnecting');
        host = (host + 1) % this.cfg.ws.length;
        setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
      };
      ws.onerror = () => ws.close();
    };
    connect();
  }

  close() {
    this.closed = true;
    clearTimeout(this.seedTimer);
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Coinbase
// ---------------------------------------------------------------------------

const COINBASE_REST = 'https://api.exchange.coinbase.com';
const COINBASE_WS = 'wss://ws-feed.exchange.coinbase.com';
// Coinbase serves 1m/5m/15m/1h/6h/1D candles; other timeframes are built from these (timeframes.js).
class CoinbaseFeed {
  constructor(ticker, tf) {
    this.ticker = ticker.toUpperCase();
    this.tf = tf;
    const plan = basePlan(tf, 'coinbase');
    this.gran = plan.native;
    this.agg = plan.agg;
    this.shift = tf.daily ? 0 : localOffset();
    this.canLoadMore = true;
    this.closed = false;
    this.ws = null;
    this.timer = null;
    // Enough 300-candle pages to show a useful number of (possibly grouped) bars.
    this.pages = Math.max(1, Math.min(6, plan.factor));
    this.bucketOf = cryptoBucketOf(this);
  }

  async page(endSec, signal) {
    const start = endSec - this.gran * 300;
    const iso = (s) => new Date(s * 1000).toISOString();
    const timeout = AbortSignal.timeout(15000);
    const rows = await getJson(`${COINBASE_REST}/products/${this.ticker}/candles?granularity=${this.gran}&start=${iso(start)}&end=${iso(endSec)}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    return rows.map((r) => ({ time: r[0], low: r[1], high: r[2], open: r[3], close: r[4], volume: r[5] })).sort((a, b) => a.time - b.time);
  }

  async fetchBack(endSec, pages, request = null) {
    let all = [], end = endSec;
    for (let p = 0; p < pages; p++) {
      const rows = await (request ? retryHistory(() => this.page(end, request.signal), request) : this.page(end));
      if (!rows.length) { this.canLoadMore = false; break; }
      all = rows.concat(all);
      end = rows[0].time - 1;
    }
    const seen = new Set();
    return all.filter((b) => (seen.has(b.time) ? false : seen.add(b.time)));
  }

  /** UTC candles → chart bars; a grouped first bar missing its start is dropped (timeframes.js). */
  toChart(raw) {
    const bars = this.agg ? aggregateUtc(raw, this.tf) : raw;
    return bars.map((b) => ({ ...b, utcTime: b.time, time: b.time + this.shift }));
  }

  async loadInitial(request = null) {
    const [product, raw] = await Promise.all([
      getJson(`${COINBASE_REST}/products/${this.ticker}`),
      this.fetchBack(Math.floor(Date.now() / 1000), this.pages, request),
    ]);
    return {
      meta: {
        symbol: this.ticker,
        name: product.display_name ? product.display_name.replace('-', ' / ') : this.ticker,
        exchange: 'Coinbase',
        currency: product.quote_currency || '',
        type: 'crypto',
        precision: Math.min(decimalsFromTick(product.quote_increment || '0.01'), 8),
        tzOffset: this.shift,
      },
      bars: this.toChart(raw),
    };
  }

  async loadOlder(firstTime, request = null) {
    if (!this.canLoadMore) return [];
    const raw = await this.fetchBack(firstTime - this.shift - 1, this.pages, request);
    return this.toChart(raw).filter((b) => b.time < firstTime);
  }

  subscribe({ bars, tick, status }) {
    let retry = 0;
    const connect = () => {
      if (this.closed) return;
      status('connecting');
      const ws = new WebSocket(COINBASE_WS);
      this.ws = ws;
      ws.onopen = () => {
        retry = 0;
        ws.send(JSON.stringify({ type: 'subscribe', product_ids: [this.ticker], channels: ['matches'] }));
        status('live');
      };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'match' || m.type === 'last_match') {
          tick({ time: Math.floor(Date.parse(m.time) / 1000) + this.shift, utcTime: Math.floor(Date.parse(m.time) / 1000), price: +m.price, volume: +m.size });
        }
      };
      ws.onclose = () => {
        if (this.closed) return;
        status('reconnecting');
        setTimeout(connect, Math.min(1000 * 2 ** retry++, 15000));
      };
      ws.onerror = () => ws.close();
    };
    connect();
    // Re-sync with the official candles once a minute.
    const poll = async () => {
      if (this.closed) return;
      try { bars(this.toChart(await this.page(Math.floor(Date.now() / 1000)))); } catch { /* keep streaming */ }
      if (!this.closed) this.timer = setTimeout(poll, 60000);
    };
    this.timer = setTimeout(poll, 60000);
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// Stocks, ETFs, funds, indices, forex, futures ("YAHOO:" symbols)
//  server mode: Yahoo through the optional server.
//  static mode: history from Twelve Data (visitor's key), live prices from Yahoo's stream directly.
// ---------------------------------------------------------------------------

/**
 * One live-price connection per page for all Yahoo symbols (charts, watchlist, markets and
 * alerts share it): Server-Sent Events from the server, or Yahoo's WebSocket directly.
 */
class YahooLive {
  constructor() {
    this.subs = new Map(); // symbol -> Set(callback)
    this.es = null;
    this.key = '';
    this.timer = null;
    this.direct = new YahooDirectStream((t) => this.dispatch(t));
  }

  dispatch(t) {
    const set = this.subs.get(t.s);
    if (set) for (const cb of set) cb(t);
  }

  subscribe(symbol, cb) {
    if (!this.subs.has(symbol)) this.subs.set(symbol, new Set());
    this.subs.get(symbol).add(cb);
    this.schedule();
    return () => {
      const set = this.subs.get(symbol);
      if (!set) return;
      set.delete(cb);
      if (!set.size) this.subs.delete(symbol);
      this.schedule();
    };
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.reopen(), 200);
  }

  async reopen() {
    if ((await dataMode()) !== 'server') {
      this.direct.setSymbols([...this.subs.keys()]);
      return;
    }
    const key = [...this.subs.keys()].sort().join(',');
    if (key === this.key && this.es) return;
    this.key = key;
    this.es?.close();
    this.es = null;
    if (!key) return;
    this.es = new EventSource(apiUrl(`api/yahoo/stream?symbols=${encodeURIComponent(key)}`));
    this.es.onmessage = (e) => {
      let t;
      try { t = JSON.parse(e.data); } catch { return; }
      this.dispatch(t);
    };
  }
}

// Names of every US stock and ETF from the bundled lists, for the watchlist and chart titles (static mode).
let namesPromise = null;
export function usNames() {
  namesPromise ||= Promise.all(['us-stocks', 'us-etfs'].map((id) => getJson(`data/${id}.json`).catch(() => [])))
    .then((lists) => new Map(lists.flat().map((r) => [r.s, r.n])));
  return namesPromise;
}

export const yahooLive = new YahooLive();

const PRE_MARKET = 0, REGULAR_SESSION = 1, AFTER_HOURS = 2; // Yahoo marketHours; others = overnight

/** Extended hours: on intraday charts, pre-market, after-hours and overnight trades build candles too. */
export const extendedHours = {
  get on() { return store.get('extHours', true); },
  set on(v) { store.set('extHours', !!v); },
};

/**
 * 24/5 (off unless chosen): with extended hours, US stocks also show the overnight session (20:00-4:00
 * New York) as candles, from the server's Alpaca history (needs the user's key; the chart answer's
 * meta.overnight says when a chart can have it).
 */
export const overnightHours = {
  get on() { return store.get('overnight', false); },
  set on(v) { store.set('overnight', !!v); },
};

// Hot chart data is deliberately memory-only. It avoids re-fetching and re-parsing a chart the
// user just scanned, but it is never authoritative: a cache hit reconnects live data immediately.
const YAHOO_INITIAL_CACHE_MAX_BARS = 500000;
const yahooInitialCache = new Map();
const yahooInitialPending = new Map();
let yahooInitialCacheBars = 0;

function cloneYahooInitial(data) {
  return {
    ...data,
    meta: { ...(data?.meta || {}) },
    bars: (data?.bars || []).map((b) => ({ ...b })),
  };
}

function yahooInitialKey(feed) {
  return `${feed.ticker}|${feed.tf.id}|${feed.ext ? 1 : 0}|${feed.night ? 1 : 0}`;
}

function trimYahooInitialCache() {
  while (yahooInitialCacheBars > YAHOO_INITIAL_CACHE_MAX_BARS && yahooInitialCache.size) {
    const [key, entry] = yahooInitialCache.entries().next().value;
    yahooInitialCache.delete(key);
    yahooInitialCacheBars -= entry.bars;
  }
}

function yahooInitialGet(key) {
  const entry = yahooInitialCache.get(key);
  if (!entry) return null;
  yahooInitialCache.delete(key);
  yahooInitialCache.set(key, entry);
  return cloneYahooInitial(entry.data);
}

function yahooInitialPut(key, data) {
  const copy = cloneYahooInitial(data);
  const bars = copy.bars.length;
  if (bars > YAHOO_INITIAL_CACHE_MAX_BARS) return;

  const old = yahooInitialCache.get(key);
  if (old) {
    yahooInitialCache.delete(key);
    yahooInitialCacheBars -= old.bars;
  }
  yahooInitialCache.set(key, { data: copy, bars });
  yahooInitialCacheBars += bars;
  trimYahooInitialCache();
}

function yahooInitialFetch(key, load) {
  let pending = yahooInitialPending.get(key);
  if (!pending) {
    pending = load().then((fresh) => {
      yahooInitialPut(key, fresh);
      return fresh;
    }).finally(() => yahooInitialPending.delete(key));
    yahooInitialPending.set(key, pending);
  }
  return pending;
}

async function yahooInitialLoad(key, load) {
  const hit = yahooInitialGet(key);
  if (hit) return { data: hit, cached: true };

  const fresh = await yahooInitialFetch(key, load);
  return { data: yahooInitialGet(key) || cloneYahooInitial(fresh), cached: false };
}

function yahooInitialRefresh(key, fresh) {
  const entry = key && yahooInitialCache.get(key);
  const bars = fresh?.bars;
  if (!entry || !bars?.length) return;

  const first = bars[0].time;
  let cut = entry.data.bars.findIndex((b) => b.time >= first);
  if (cut < 0) cut = entry.data.bars.length;
  const refreshed = bars.map((b) => ({ ...b }));
  if (key.split('|')[1] === '1D') {
    const times = new Set(refreshed.map((b) => b.time));
    const last = refreshed[refreshed.length - 1].time;
    refreshed.push(...entry.data.bars.slice(cut).filter((b) => b.time <= last && !times.has(b.time)));
    refreshed.sort((a, b) => a.time - b.time);
  }
  const merged = entry.data.bars.slice(0, cut).concat(refreshed);

  yahooInitialCacheBars += merged.length - entry.bars;
  entry.data = {
    ...entry.data,
    meta: { ...(entry.data.meta || {}), ...(fresh.meta || {}) },
    bars: merged,
  };
  entry.bars = merged.length;
  yahooInitialCache.delete(key);
  yahooInitialCache.set(key, entry);
  trimYahooInitialCache();
}

/**
 * What a live trade's % change is measured from: the close before the trade's own session. The polled
 * quote (server.mjs sparkQuote) is about the last regular session until the next one has traded, so a
 * pre-market, overnight or first trade of a newer day is measured from that session's close; a trade
 * of the same day (the session itself, after-hours) from the close before it.
 */
export function yahooChangeBase(base, trade) {
  if (!Number.isFinite(base?.lastClose) || !Number.isFinite(base.sessionTime)) return base?.prevClose ?? null;
  const day = (t) => Math.floor((t + (base.tzOffset || 0)) / 86400);
  const overnight = trade.m !== PRE_MARKET && trade.m !== REGULAR_SESSION && trade.m !== AFTER_HOURS;
  const newer = Number.isFinite(trade.t) && day(trade.t / 1000) > day(base.sessionTime);
  return newer || (overnight && Number.isFinite(trade.m)) ? base.lastClose : base.prevClose ?? null;
}

class YahooFeed {
  constructor(ticker, tf, { replay = null } = {}) {
    this.ticker = ticker;
    this.tf = tf;
    this.replay = replay;
    // Daily and longer bars are always the regular session (that's what the exchange reports).
    this.ext = !tf.daily && extendedHours.on;
    this.night = this.ext && overnightHours.on; // 24/5: asked for; kept only if the server has the overnight bars
    this.canLoadMore = false; // server mode already loads the deepest history Yahoo allows
    this.timer = null;
    this.quietTimer = null;
    this.unsub = null;
    this.tzOffset = 0;
    this.sessionOpen = null; // seconds after midnight (exchange time) the session opens: see bucketOf
    this.dayVolume = null;
    this.closed = false;
    this.server = false;
    this.historyController = new AbortController();
  }

  url(live) {
    const p = new URLSearchParams({ symbol: this.ticker, tf: this.tf.id });
    if (live) p.set('live', '1');
    if (this.ext) p.set('prepost', '1');
    if (this.night) p.set('overnight', '1');
    return apiUrl(`api/yahoo/chart?${p}`);
  }

  // X-Wickline marks the chart request as this page's own (server.mjs trustedRequest): only then the server adds
  // the overnight bars, which may download from Alpaca with the user's key. Not to another server (apiBase):
  // a custom header there needs a CORS preflight, which the server refuses.
  chartInit() {
    return settings.apiBase.trim() ? undefined : { headers: { 'X-Wickline': '1' } };
  }

  async loadInitial() {
    this.server = (await dataMode()) === 'server';
    // Twelve Data history (static site) is regular-session only, so extended-hours candles
    // wouldn't connect to it: show those trades as the price line instead.
    if (!this.server) this.ext = this.night = false;

    this.cachedInitial = false;
    this.initialCacheKey = null;
    let res;
    const history = this.server && !this.tf.daily && await historyReady();

    if (history && Number.isFinite(this.replay?.clock)) {
      // Replay asks directly for the historical window it needs and skips the normal latest-chart
      // load/prefetch path. The server reuses known screener/Yahoo metadata when it has it.
      this.history = true;
      this.canLoadMore = true;
      const r = await yahooOlder(`YAHOO:${this.ticker}`, this.tf.id, null, {
        prepost: this.ext,
        overnight: this.night,
        utcFrom: this.replay.clock - 300 * this.tf.sec,
        count: replayWindowBars(this.tf),
        forward: true,
        signal: this.historyController.signal,
      });
      this.pendingAsk = r.ask;
      this.alpacaHint = r.hint === 'alpaca';
      res = { bars: r.bars || [], meta: r.meta || {}, more: r.more ?? false };
    } else if (this.server) {
      this.initialCacheKey = yahooInitialKey(this);
      const initial = await yahooInitialLoad(this.initialCacheKey, () => getJson(this.url(false), this.chartInit()));
      res = initial.data;
      this.cachedInitial = initial.cached;
    } else {
      res = await tdBars(this.ticker, this.tf);
    }

    this.night = this.night && res.meta?.overnight === true; // no key, not a US stock: overnight trades stay a price line
    // Official bars that can come after newer ones (chart-view applyBars): the overnight ones, and a
    // day Yahoo sent without a close at first (issue #113).
    this.lateBars = this.night || (this.server && !!this.tf.daily);
    if (!this.server) {
      this.canLoadMore = res.full;
      const name = (await usNames()).get(this.ticker);
      if (name) res.meta.name = name; // company name for US stocks and ETFs
    }
    this.tzOffset = res.meta?.tzOffset || 0;
    this.sessionOpen = Number.isFinite(res.meta?.sessionOpen) ? res.meta.sessionOpen : null;

    // Live intraday charts quietly warm recent history. Replay already loaded its exact old window above.
    if (history) {
      this.history = true;
      this.canLoadMore = true;
      if (!this.replay) prefetchHistory(`YAHOO:${this.ticker}`, this.tf.id, this.ext, this.night);
    }
    return res;
  }

  /**
   * The bar a live trade starts when it's the first of a new session: that session's grid (from
   * its open), not the last session's carried on, which for sizes that don't divide a day (25m,
   * 7m, 5h) would land between the official bars. Null: the chart's own rule (same session).
   */
  bucketOf(t, lastTime) {
    if (this.tf.daily || this.sessionOpen == null || lastTime == null) return null;
    const start = (this.night ? overnightStart(t) : null) ?? sessionStart(t, this.sessionOpen); // 24/5: the night from 20:00
    if (lastTime >= start) return null;
    return start + Math.floor((t - start) / this.tf.sec) * this.tf.sec;
  }

  /** A replay far back: chart bars from `from` on (see BinanceFeed.loadWindow). */
  /**
   * Minute bars for precise Replay Trading execution. This reads the same local history store as
   * the visible chart; coarse chart timeframes remain presentation only.
   */
  get replayExecutionKey() { return `YAHOO:${this.ticker}|${this.ext ? 1 : 0}|${this.night ? 1 : 0}`; }

  async loadReplayExecution(utcFrom, count = 10000) {
    if (!this.server || !(await historyReady()) || !Number.isFinite(utcFrom)) return null;
    const r = await yahooOlder(`YAHOO:${this.ticker}`, '1m', null, {
      prepost: this.ext,
      overnight: this.night,
      utcFrom,
      count: Math.min(50000, Math.max(1, count)),
      forward: true,
    });
    return { bars: r.bars || [], more: r.more ?? false };
  }

  async loadWindow(from, count = null) {
    if (!this.server || !this.history) return null;
    count ??= replayWindowBars(this.tf);
    this.pendingAsk = null;
    const r = await yahooOlder(`YAHOO:${this.ticker}`, this.tf.id, null, {
      prepost: this.ext, overnight: this.night, from, count, forward: true, signal: this.historyController.signal,
    });
    this.pendingAsk = r.ask;
    this.alpacaHint = r.hint === 'alpaca'; // only Yahoo's short history: a free Alpaca key would give years more
    if (r.error && r.errorCode !== 'alpaca-auth') throw Object.assign(new Error(r.error), { code: r.errorCode || 'network' });
    return { bars: r.bars, more: r.more };
  }

  async loadOlder(firstTime, { from = null } = {}) {
    this.pendingAsk = null;
    if (this.server) {
      if (!this.history || !this.canLoadMore) return [];
      const r = await yahooOlder(`YAHOO:${this.ticker}`, this.tf.id, firstTime, {
        prepost: this.ext, overnight: this.night, from, signal: this.historyController.signal,
      });
      this.pendingAsk = r.ask;
      this.alpacaHint = r.hint === 'alpaca'; // only Yahoo's short history: a free Alpaca key would give years more
      if (r.error && r.errorCode !== 'alpaca-auth') throw Object.assign(new Error(r.error), { code: r.errorCode || 'network' });
      if (!r.bars.length && !r.ask && (!r.error || r.errorCode === 'alpaca-auth')) this.canLoadMore = false; // a failed month: try again later
      return r.bars.filter((b) => b.time < firstTime);
    }
    if (!this.canLoadMore) return [];
    const res = await tdBars(this.ticker, this.tf, { before: firstTime, open: this.sessionOpen });
    this.canLoadMore = res.full;
    return res.bars.filter((b) => b.time < firstTime);
  }

  subscribe({ bars, tick, status, extended }) {
    let streaming = false;
    const quiet = (ms = 90000) => {
      clearTimeout(this.quietTimer);
      this.quietTimer = setTimeout(() => { streaming = false; if (!this.closed) status('polling'); }, ms);
    };
    this.unsub = yahooLive.subscribe(this.ticker, (t) => {
      if (this.closed) return;
      if (!streaming) { streaming = true; status('live'); }
      quiet();
      // Candles: the regular session, plus pre-market and after-hours when extended hours are on
      // (both have full history). Overnight trades have candle history only from Alpaca (24/5, with
      // the user's key); otherwise they're shown as a price line instead of candles that wouldn't
      // connect to the history.
      const night = t.m !== REGULAR_SESSION && t.m !== PRE_MARKET && t.m !== AFTER_HOURS;
      const candle = t.m === REGULAR_SESSION || (this.ext && (t.m === PRE_MARKET || t.m === AFTER_HOURS)) || (this.night && night);
      if (!candle) {
        extended?.({ price: t.p, session: t.m, time: t.t });
        return;
      }
      extended?.(null);
      let volume = 0;
      if (t.v != null) {
        if (this.dayVolume != null && t.v >= this.dayVolume) volume = t.v - this.dayVolume;
        this.dayVolume = t.v;
      }
      tick({ time: Math.floor(t.t / 1000) + this.tzOffset, utcTime: Math.floor(t.t / 1000), price: t.p, volume });
    });

    // Re-sync with official bars now and then. On a static site this spends the visitor's
    // Twelve Data credits, so it's rare and only while the market is trading.
    const every = this.server ? (this.tf.daily ? 60000 : 20000) : 5 * 60000;
    const poll = async () => {
      if (this.closed) return;
      try {
        if (this.server) {
          const res = await getJson(this.url(true), this.chartInit());
          if (this.closed) return;
          yahooInitialRefresh(this.initialCacheKey, res);
          if (!streaming) status('polling');
          bars(res.bars);
        } else if (streaming) {
          // Grouped timeframes rebuild today's bars, so they ask from the day's start (exchange time).
          const since = Math.floor((Date.now() / 1000 + this.tzOffset) / 86400) * 86400;
          const res = await tdBars(this.ticker, this.tf, { outputsize: 5, since, open: this.sessionOpen });
          if (!this.closed) bars(res.bars);
        }
      } catch {
        if (!this.closed && !streaming) status('error');
      }
      if (!this.closed) this.timer = setTimeout(poll, every);
    };
    status('connecting');
    // A cached chart is only a fast seed. Refresh its official tail immediately while the live
    // stream is already connected; a cold chart keeps the normal polling cadence.
    this.timer = setTimeout(poll, this.cachedInitial ? 0 : every);
    quiet(8000); // market closed? say so after a few seconds without trades
  }

  close() {
    this.closed = true;
    if (!this.historyController.signal.aborted) this.historyController.abort(new Error('Yahoo feed closed'));
    clearTimeout(this.timer);
    clearTimeout(this.quietTimer);
    this.unsub?.();
  }
}

/**
 * Warms exactly one normal Yahoo chart in the same RAM cache used by loadInitial().
 * It opens no live stream and writes nothing to disk. A real load arriving meanwhile awaits
 * the same request instead of issuing another one.
 */
export async function prefetchYahooChart(full, tf) {
  const { source, ticker } = parseSymbol(full);
  if (source !== 'YAHOO' || !tf || (await dataMode()) !== 'server') return null;
  const feed = new YahooFeed(ticker, tf);
  const key = yahooInitialKey(feed);
  const hit = yahooInitialGet(key);
  if (hit) return hit;
  const fresh = await yahooInitialFetch(key, () => getJson(feed.url(false)));
  return yahooInitialGet(key) || cloneYahooInitial(fresh);
}

/**
 * Warms exactly one next chart while scanning in Replay. Daily Replay uses the normal Yahoo RAM
 * cache; intraday Replay warms the same downloaded-history window the real chart will read.
 */
export async function prefetchReplayChart(full, tf, replay, signal = null) {
  const { source } = parseSymbol(full);
  if (source !== 'YAHOO' || !tf || !Number.isFinite(replay?.clock)) return null;
  if (tf.daily) return prefetchYahooChart(full, tf);
  if (!(await historyReady())) return null;
  return prefetchReplayHistory(
    full, tf.id, replay.clock - 300 * tf.sec, replayWindowBars(tf),
    extendedHours.on, extendedHours.on && overnightHours.on, signal,
  );
}

/**
 * Several days, weeks or months (2D, 3D, 2W, 3M …): the 1D, 1W or 1M feed of the same symbol,
 * with its bars grouped (see groupMulti). Live trades pass straight through; the chart starts a
 * new bar where bucketOf says a new group begins. The oldest group is left out while older bars
 * can still load, as it may be missing its first days; it comes back whole with them.
 */
class MultiFeed {
  constructor(inner, tf) {
    this.inner = inner;
    this.tf = tf;
    this.base = []; // the inner feed's bars, oldest first
    this.tradingDays = false;
  }

  get canLoadMore() { return this.inner.canLoadMore; }
  get pendingAsk() { return this.inner.pendingAsk; }
  get alpacaHint() { return this.inner.alpacaHint; }
  get server() { return this.inner.server; }
  get shift() { return this.inner.shift; }

  grouped() {
    const out = groupMulti(this.base, this.tf, this.tradingDays);
    if (this.inner.canLoadMore && out.length > 1) out.shift();
    return out;
  }

  async loadInitial() {
    const res = await this.inner.loadInitial();
    this.base = res.bars || [];
    this.tradingDays = skipsWeekends(this.base);
    return { ...res, bars: this.grouped() };
  }

  async loadOlder(firstTime, opts) {
    if (!this.base.length) return [];
    const older = (await this.inner.loadOlder(this.base[0].time, opts)).filter((b) => b.time < this.base[0].time);
    this.base = older.concat(this.base);
    return this.grouped().filter((b) => b.time < firstTime);
  }

  get loadWindow() {
    if (!this.inner.loadWindow) return undefined;
    return async (from, count = 5000) => {
      const w = await this.inner.loadWindow(from, count);
      if (!w?.bars.length) return w;
      this.base = w.bars;
      const out = groupMulti(this.base, this.tf, this.tradingDays);
      if (out.length > 1) out.shift(); // the window may start mid-group
      return { ...w, bars: out };
    };
  }

  /** Same group as the last bar: that bar. Else a new bar, at the start of t's day, week or month. */
  bucketOf(t, lastTime) {
    if (lastTime == null || multiKey(t, this.tf, this.tradingDays) === multiKey(lastTime, this.tf, this.tradingDays)) return lastTime;
    const day = Math.floor(t / 86400);
    if (this.tf.unit === 'W') return (day - ((day + 3) % 7)) * 86400;
    if (this.tf.unit === 'M') { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; }
    return day * 86400;
  }

  /** Updated 1D/1W/1M bars → the groups they belong to, rebuilt from all their bars. */
  merge(updates) {
    let first = Infinity;
    for (const b of updates) {
      let i = this.base.length - 1;
      while (i >= 0 && this.base[i].time > b.time) i--;
      if (i >= 0 && this.base[i].time === b.time) this.base[i] = b;
      else this.base.splice(i + 1, 0, b);
      first = Math.min(first, b.time);
    }
    if (first === Infinity) return [];
    const key = multiKey(first, this.tf, this.tradingDays);
    let i = this.base.length;
    while (i > 0 && multiKey(this.base[i - 1].time, this.tf, this.tradingDays) >= key) i--;
    return groupMulti(this.base.slice(i), this.tf, this.tradingDays);
  }

  subscribe(cb) {
    this.inner.subscribe({ ...cb, bars: (b) => { const out = this.merge(b || []); if (out.length) cb.bars(out); } });
  }

  close() { this.inner.close(); }
}

export function createFeed(symbol, tf, opts = {}) {
  const base = multiBase(tf);
  if (base) return new MultiFeed(createFeed(symbol, base, opts), tf);
  // A formula of several days is the daily formula grouped, so every leg shares one grid.
  if (isFormula(symbol)) return new FormulaFeed(symbol, tf, {
    createFeed: (leg, legTf) => createFeed(leg, legTf, opts),
    legName: displayTicker,
  });
  const { source, ticker } = parseSymbol(symbol);
  if (source === 'BINANCE' || source === 'BINANCEF') return new BinanceFeed(source, ticker, tf);
  if (source === 'COINBASE') return new CoinbaseFeed(ticker, tf);
  if (isExchangeSource(source)) return new ExchangeFeed(source, ticker, tf);
  if (source === 'CRYPTOCAP') return new CryptocapFeed(ticker, tf);
  if (source === 'VCI') return new VciFeed(ticker, tf);
  return new YahooFeed(ticker, tf, opts);
}

// ---------------------------------------------------------------------------
// Symbol search
// ---------------------------------------------------------------------------

const PREFERRED_QUOTES = { USDT: 3, USD: 3, USDC: 2, FDUSD: 2, BTC: 1, ETH: 1, EUR: 1 };
const QUOTES = ['FDUSD', 'USDT', 'USDC', 'BTC', 'ETH', 'EUR', 'BNB', 'TRY', 'BRL', 'JPY'];
const quoteOf = (sym) => QUOTES.find((q) => sym.endsWith(q) && sym.length > q.length) || '';

const lists = {};
function cachedList(key, load) {
  if (!lists[key]) lists[key] = load().catch((e) => { lists[key] = null; throw e; });
  return lists[key];
}

const binanceList = (src) => cachedList(src, async () => {
  const rows = await binanceGet(src, src === 'BINANCE' ? '/api/v3/ticker/24hr?type=MINI' : '/fapi/v1/ticker/24hr');
  return rows.filter((r) => Number(r.count) > 0).map((r) => {
    const quote = quoteOf(r.symbol);
    return { ticker: r.symbol, base: quote ? r.symbol.slice(0, -quote.length) : r.symbol, quote, rank: Number(r.count) };
  });
});

const coinbaseList = () => cachedList('COINBASE', async () => {
  const rows = await getJson(`${COINBASE_REST}/products`);
  return rows.filter((p) => p.status === 'online' && !p.trading_disabled).map((p) => ({
    ticker: p.id, base: p.base_currency, quote: p.quote_currency, rank: PREFERRED_QUOTES[p.quote_currency] || 0,
  }));
});

/** Warms the crypto symbol lists (called when the search opens). */
export function warmSymbolLists() {
  binanceList('BINANCE').catch(() => {});
  binanceList('BINANCEF').catch(() => {});
  coinbaseList().catch(() => {});
  for (const src of Object.keys(EXCHANGE_SOURCES)) exchangeList(src).catch(() => {});
}

async function searchList(src, list, q, limit) {
  const Q = q.toUpperCase().replace(/[\s/_]/g, '').replace(/-/g, src === 'COINBASE' ? '-' : '');
  const plain = Q.replace(/-/g, '');
  const scored = [];
  for (const s of await list) {
    const t = s.ticker.replace(/-/g, '');
    let rank;
    if (t === plain || s.base === plain) rank = 0;
    else if (t === `${plain}USDT` || t === `${plain}USD`) rank = 0.5;
    else if (t.startsWith(plain)) rank = 1;
    else if (t.includes(plain)) rank = 2;
    else continue;
    scored.push({ s, rank, pref: PREFERRED_QUOTES[s.quote] || 0 });
  }
  scored.sort((a, b) => a.rank - b.rank || b.pref - a.pref || b.s.rank - a.s.rank);
  return scored.slice(0, limit).map(({ s }) => ({
    full: `${src}:${s.ticker}`,
    ticker: s.ticker + (SOURCES[src].suffix || ''),
    name: pairName(src, s.base, s.quote || '?'),
    exchange: SOURCES[src].name,
    type: SOURCES[src].suffix ? 'Crypto perpetual' : 'Crypto',
    category: 'crypto',
  }));
}

export async function searchCrypto(query, limit = 6) {
  if (!query.trim()) return [];
  const settled = await Promise.allSettled([
    searchList('BINANCE', binanceList('BINANCE'), query, limit),
    searchList('BINANCEF', binanceList('BINANCEF'), query, limit),
    searchList('COINBASE', coinbaseList(), query, limit),
    ...Object.keys(EXCHANGE_SOURCES).map((src) => searchList(src, exchangeList(src), query, Math.min(limit, 4))),
  ]);
  return settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []));
}

const YAHOO_CATEGORY = {
  EQUITY: 'stocks', ETF: 'funds', MUTUALFUND: 'funds', INDEX: 'indices', FUTURE: 'futures',
  CURRENCY: 'forex', CRYPTOCURRENCY: 'crypto',
};

export async function searchYahoo(query) {
  if ((await dataMode()) !== 'server') return tdSearch(query); // static site: Twelve Data search (no key needed)
  const rows = await getJson(apiUrl(`api/yahoo/search?q=${encodeURIComponent(query)}`));
  return rows.map((r) => ({
    full: `YAHOO:${r.symbol}`,
    ticker: r.symbol,
    name: r.name,
    exchange: r.exchange,
    type: r.type,
    category: YAHOO_CATEGORY[r.quoteType] || 'other',
    ...(r.alias ? { alias: true } : {}), // XAUUSD -> gold futures (lib/search-aliases.mjs): ranked as an exact match
  }));
}

// ---------------------------------------------------------------------------
// Full market lists for the Markets panel
// ---------------------------------------------------------------------------

/**
 * Every instrument of a market, with last price and change:
 *  us-stocks (all US-listed stocks), us-etfs, binance, binancef, coinbase, bybit, bybitf, okx, okxf, bitstamp.
 * Returns [{ full, ticker, name, price, change, rank, sector }]; rank = popularity (higher first).
 */
export async function loadUniverse(id) {
  const pct = (last, open) => (open ? ((last - open) / open) * 100 : null);
  // US lists: live with prices from the server, or the names-only lists shipped with the site
  // (largest first; prices then fill in from the live stream).
  const usList = async (name) => getJson((await dataMode()) === 'server' ? apiUrl(`api/universe/${name}`) : `data/${name}.json`);
  switch (id) {
    case 'us-stocks':
      return (await usList('us-stocks')).map((r, i, a) => ({
        full: `YAHOO:${r.s}`, ticker: r.s, name: r.n, price: r.p, change: r.c, rank: r.m ?? a.length - i, sector: r.sec,
      }));
    case 'us-etfs':
      return (await usList('us-etfs')).map((r) => ({
        full: `YAHOO:${r.s}`, ticker: r.s, name: r.n, price: r.p, change: r.c, rank: 0,
      }));
    case 'binance':
    case 'binancef': {
      const src = id === 'binance' ? 'BINANCE' : 'BINANCEF';
      const rows = await binanceGet(src, src === 'BINANCE' ? '/api/v3/ticker/24hr?type=MINI' : '/fapi/v1/ticker/24hr');
      return rows.filter((r) => Number(r.count) > 0).map((r) => {
        const quote = quoteOf(r.symbol);
        const base = quote ? r.symbol.slice(0, -quote.length) : r.symbol;
        return {
          full: `${src}:${r.symbol}`,
          ticker: r.symbol + (SOURCES[src].suffix || ''),
          name: pairName(src, base, quote || '?'),
          price: +r.lastPrice,
          change: src === 'BINANCEF' ? +r.priceChangePercent : pct(+r.lastPrice, +r.openPrice),
          rank: Number(r.count),
          sector: quote || t('feed.otherSector'),
        };
      });
    }
    case 'coinbase': {
      const [products, stats] = await Promise.all([getJson(`${COINBASE_REST}/products`), getJson(`${COINBASE_REST}/products/stats`)]);
      return products.filter((p) => p.status === 'online' && !p.trading_disabled).map((p) => {
        const s = stats[p.id]?.stats_24hour || {};
        const last = +s.last;
        return {
          full: `COINBASE:${p.id}`, ticker: p.id, name: `${p.base_currency} / ${p.quote_currency}`,
          price: Number.isFinite(last) ? last : null, change: pct(last, +s.open),
          rank: (+s.volume || 0) * (last || 0) * (p.quote_currency === 'USD' ? 1 : 0.5), sector: p.quote_currency,
        };
      });
    }
    case 'bybit': case 'bybitf': case 'okx': case 'okxf': case 'bitstamp': {
      const src = id.toUpperCase();
      return (await exchangeMarket(src)).map((r) => ({
        full: `${src}:${r.ticker}`, ticker: r.ticker + (SOURCES[src].suffix || ''), name: pairName(src, r.base, r.quote),
        price: r.price, change: r.change, rank: r.rank, sector: r.quote || t('feed.otherSector'),
      }));
    }
    case 'vietnam':
      return vciUniverse();
    default:
      throw new Error(`Unknown market ${id}`);
  }
}

// ---------------------------------------------------------------------------
// Live quotes for lists (watchlist, markets, alerts)
// ---------------------------------------------------------------------------

/**
 * Streams last price + daily (or 24h for crypto) change for a list of symbols.
 * onQuote(fullSymbol, { price, change, precision })
 * useCredits: on a static site, may spend the visitor's Twelve Data credits on quotes
 * (watchlist and alerts yes; the Markets browser no).
 */
export class QuoteStream {
  constructor(onQuote, { useCredits = false } = {}) {
    this.userQuote = onQuote;
    // Every source reports through this; a formula's legs are computed into its own quote (route).
    this.onQuote = (full, q) => this.route(full, q);
    this.formulas = new Map(); // a leg's full symbol -> [{ entry, i }] of the formulas using it
    this.direct = new Set(); // the symbols asked for
    this.last = new Map(); // full symbol -> its last quote (a formula's legs keep theirs across restarts)
    this.useCredits = useCredits;
    this.sockets = [];
    this.timers = [];
    this.unsubs = [];
    this.symbols = [];
    this.gen = 0;
    this.yahooBase = new Map(); // ticker -> { prevClose, lastClose, sessionTime, tzOffset, precision, lastTickAt }
  }

  setSymbols(symbols) {
    const next = [...new Set(symbols)];
    if (next.join('|') === this.symbols.join('|')) return;
    this.symbols = next;
    this.restart();
  }

  stop() { this.symbols = []; this.restart(); }

  restart() {
    const gen = ++this.gen;
    for (const ws of this.sockets) { try { ws.close(); } catch { /* ignore */ } }
    this.sockets = [];
    this.timers.forEach(clearTimeout);
    this.timers = [];
    this.unsubs.forEach((u) => u());
    this.unsubs = [];

    // A formula streams its legs' quotes (each leg once, shared with the list's own symbols).
    this.formulas = new Map();
    const wanted = new Set();
    for (const s of this.symbols) {
      if (!isFormula(s)) { wanted.add(s); continue; }
      let f;
      try { f = formulaOf(s); } catch { continue; }
      // A leg's last quote counts right away: a streamed price isn't sent again by the next poll.
      const entry = { full: s, ast: f.ast, quotes: f.legs.map((leg) => this.last.get(leg) || null) };
      f.legs.forEach((leg, i) => {
        if (!this.formulas.has(leg)) this.formulas.set(leg, []);
        this.formulas.get(leg).push({ entry, i });
        wanted.add(leg);
      });
      const fq = formulaQuote(entry.ast, entry.quotes);
      if (fq) queueMicrotask(() => { if (gen === this.gen) this.userQuote(s, fq); });
    }
    for (const k of this.last.keys()) if (!wanted.has(k)) this.last.delete(k);
    this.direct = new Set(this.symbols);
    const by = {};
    for (const s of wanted) {
      const { source, ticker } = parseSymbol(s);
      if (!(by[source] ||= []).includes(ticker)) by[source].push(ticker);
    }
    for (const src of ['BINANCE', 'BINANCEF']) if (by[src]) this.startBinance(src, by[src], gen);
    if (by.COINBASE) this.startCoinbase(by.COINBASE, gen);
    for (const src of Object.keys(EXCHANGE_SOURCES)) if (by[src]) streamExchangeQuotes(this, src, by[src], gen);
    if (by.CRYPTOCAP) streamCryptocapQuotes(this, by.CRYPTOCAP, gen);
    if (by.VCI) streamVciQuotes(this, by.VCI, gen);
    // VCI quotes come from its own price board above, so its symbols are not sent to Yahoo.
    const yahoo = Object.entries(by).filter(([k]) => !SOURCES[k]?.crypto && k !== 'CRYPTOCAP' && k !== 'VCI').flatMap(([, v]) => v);
    if (yahoo.length) this.startYahoo(yahoo, gen);
  }

  emit(full, price, open) {
    this.onQuote(full, { price, change: open ? ((price - open) / open) * 100 : null });
  }

  /** A source's quote: to the listener (unless it's only a formula's leg), and into the formulas using it. */
  route(full, q) {
    const deps = this.formulas.get(full);
    this.last.set(full, q);
    if (!deps || this.direct.has(full)) this.userQuote(full, q);
    if (!deps) return;
    for (const { entry, i } of deps) {
      entry.quotes[i] = q;
      const fq = formulaQuote(entry.ast, entry.quotes);
      if (fq) this.userQuote(entry.full, fq);
    }
  }

  startBinance(src, tickers, gen) {
    const cfg = BINANCE[src];
    const snapshot = src === 'BINANCE'
      ? binanceGet(src, `${cfg.ticker24}?type=MINI&symbols=${encodeURIComponent(JSON.stringify(tickers))}`)
      : Promise.all(tickers.map((t) => binanceGet(src, `${cfg.ticker24}?symbol=${t}`).catch(() => null)));
    snapshot.then((rows) => {
      if (gen !== this.gen) return;
      for (const r of rows || []) if (r) this.emit(`${src}:${r.symbol}`, +r.lastPrice, +r.openPrice);
    }).catch(() => {});
    const open = (host) => {
      if (gen !== this.gen) return;
      const streams = tickers.map((t) => `${t.toLowerCase()}@miniTicker`).join('/');
      const ws = new WebSocket(`${cfg.ws[host]}/stream?streams=${streams}`);
      this.sockets.push(ws);
      ws.onmessage = (ev) => {
        const d = JSON.parse(ev.data).data;
        if (d) this.emit(`${src}:${d.s}`, +d.c, +d.o);
      };
      ws.onclose = () => { if (gen === this.gen) this.timers.push(setTimeout(() => open((host + 1) % cfg.ws.length), 3000)); };
      ws.onerror = () => ws.close();
    };
    open(0);
  }

  startCoinbase(tickers, gen) {
    for (const t of tickers) {
      getJson(`${COINBASE_REST}/products/${t}/stats`).then((s) => {
        if (gen === this.gen) this.emit(`COINBASE:${t}`, +s.last, +s.open);
      }).catch(() => {});
    }
    const open = () => {
      if (gen !== this.gen) return;
      const ws = new WebSocket(COINBASE_WS);
      this.sockets.push(ws);
      ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe', product_ids: tickers, channels: ['ticker'] }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === 'ticker') this.emit(`COINBASE:${m.product_id}`, +m.price, +m.open_24h);
      };
      ws.onclose = () => { if (gen === this.gen) this.timers.push(setTimeout(open, 3000)); };
      ws.onerror = () => ws.close();
    };
    open();
  }

  startYahoo(tickers, gen) {
    // Live ticks move the price; a slow poll supplies the previous close for the % change.
    for (const ticker of tickers) {
      this.unsubs.push(yahooLive.subscribe(ticker, (t) => {
        if (gen !== this.gen) return;
        const base = this.yahooBase.get(ticker) || {};
        base.lastTickAt = Date.now();
        this.yahooBase.set(ticker, base);
        const from = yahooChangeBase(base, t);
        const change = from ? ((t.p - from) / from) * 100
          : Number.isFinite(t.cp) ? t.cp : null; // the stream's own % change (static site)
        this.onQuote(`YAHOO:${ticker}`, { price: t.p, change, precision: base.precision });
      }));
    }
    const apply = (rows) => {
      for (const r of rows) {
        const base = this.yahooBase.get(r.symbol) || {};
        Object.assign(base, { prevClose: r.prevClose, lastClose: r.lastClose, sessionTime: r.sessionTime, tzOffset: r.tzOffset, precision: r.precision ?? base.precision });
        this.yahooBase.set(r.symbol, base);
        // Don't overwrite a fresher streamed price with the polled one.
        if (!base.lastTickAt || Date.now() - base.lastTickAt > 60000) {
          this.onQuote(`YAHOO:${r.symbol}`, { price: r.price, change: r.change, precision: r.precision, name: r.name });
        }
      }
    };
    const poll = async () => {
      if (gen !== this.gen) return;
      let every = 60000;
      try {
        if ((await dataMode()) === 'server') {
          apply(await getJson(apiUrl(`api/yahoo/quotes?symbols=${encodeURIComponent(tickers.join(','))}`)));
        } else {
          // Static site: prices come from the live stream; the visitor's Twelve Data key, if
          // they added one, also fills in quotes while markets are closed (every 10 minutes).
          every = 10 * 60000;
          if (this.useCredits) {
            const rows = await tdQuotes(tickers);
            if (gen !== this.gen) return;
            apply(rows);
          }
        }
      } catch { /* keep last values */ }
      if (gen === this.gen) this.timers.push(setTimeout(poll, every));
    };
    poll();
  }
}
