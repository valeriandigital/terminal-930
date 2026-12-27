// OPTIONAL Terminal 930 server. The app in public/ is a static site that runs anywhere without it.
// Running this adds keyless stock data: it relays Yahoo Finance (which blocks direct browser
// requests from other sites), the live Yahoo price stream, Yahoo screeners and live Nasdaq lists.
// The app detects it automatically (GET /api/health).
// Needs Node.js 22+ (built-in fetch and WebSocket) and nothing else, unless it goes through a proxy:
// set WICKLINE_PROXY (or HTTPS_PROXY / ALL_PROXY), which uses the undici package (npm install).

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { fetchUsList } from './lib/market-lists.mjs';
import { siteFetch } from './lib/chromium-fetch.mjs';
import { cleanSpikes, fixFxDailyCloses, fixFxIntradayBars, isStaleHistory, spliceFreshTail } from './lib/clean-bars.mjs';
import { technicals, buildRow, insights, dailyActivity, dollarVolume, momentumTechnicals, liveDailyRows, lowMomentum } from './lib/screener.mjs';
import { buildReplayScreener } from './lib/screener-replay.mjs';
import { ReplayScreenerData, replayPoint } from './lib/screener-replay-data.mjs';
import { AdrStore, adr, adrFromRatios } from './lib/adr.mjs';
import { parseFeed, buildNameIndex, buildStories, rankStories, CRYPTO } from './lib/news.mjs';
import { replayNews } from './lib/replay-news.mjs';
import { parseFomc, shapeEcon, shapeEarning, shapeEarnings } from './lib/calendar.mjs';
import { MARKETS, MARKET_ORDER, FX_FALLBACK, usCountries, quoteCapUsd, shapeIntlEarnings, shapeListings, mergeMarkets } from './lib/markets.mjs';
import { HEATMAP_MARKETS, heatmapMarket, marketStocks } from './lib/heatmap-markets.mjs';
import { vciBars, vciGranularity, vciListing, vciMeta, vciQuotes, VCI_TZ_OFFSET, VCI_CHART_HOSTS, VCI_SITE_ORIGIN, fetchVciChartHosts } from './lib/vci.mjs';
import { metalFutures } from './lib/search-aliases.mjs';
import { optionsQuery, optionsBody } from './lib/options.mjs';
import { replayOptionsChain } from './lib/replay-options.mjs';
import { communityFile, isCommunityPath } from './lib/community.mjs';
import { envProxy, onServerProxyChange, setServerProxy } from './lib/proxy.mjs';
import { parseTf, yahooPlan, basePlan, aggregateSessions, sessionStart, overnightStart } from './public/js/timeframes.js';
import { offsetAt } from './lib/tz.mjs';
import { History, ALPACA_NIGHT } from './lib/history.mjs';
import { CryptocapStore } from './lib/cryptocap.mjs';
import { monthOf } from './lib/history-store.mjs';
import { alpacaSymbol, alpacaBars, nyOffset, inUsSession, isUsOvernight, isBinanceProvider, withOvernightBars } from './lib/history-sources.mjs';
import { createMcp, loadMcpEnabled } from './lib/mcp.mjs';
import os from 'node:os';

// The app's version (package.json), reported by /api/health for the desktop app's update notice.
const VERSION = (() => { try { return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version; } catch { return null; } })();

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 5173;
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export const SCRIPT_WORKER_CSP = "default-src 'none'; script-src 'self' 'unsafe-eval'";

// The sites the page itself calls (crypto exchanges, Twelve Data, Yahoo's live stream, the
// community library on GitHub and the desktop app's update check). The rest goes through this server.
export const PAGE_CONNECT_SRC = [
  'https://data-api.binance.vision', 'https://api.binance.com', 'https://fapi.binance.com',
  'wss://data-stream.binance.vision', 'wss://stream.binance.com:9443', 'wss://fstream.binance.com',
  'https://api.exchange.coinbase.com', 'wss://ws-feed.exchange.coinbase.com',
  'https://api.bybit.com', 'https://api.bytick.com', 'wss://stream.bybit.com', 'wss://stream.bytick.com',
  'https://www.okx.com', 'https://aws.okx.com', 'wss://ws.okx.com:8443',
  'https://www.bitstamp.net', 'wss://ws.bitstamp.net',
  'https://api.twelvedata.com', 'wss://streamer.finance.yahoo.com',
  'https://raw.githubusercontent.com', 'https://api.github.com',
];

// The app page: scripts only from the app itself (no inline code, no eval), connections only to
// the sites above. public/index.html has the same policy in a <meta> tag for a static copy of the
// site, which also lets it reach any https: server (Settings → Advanced: Server URL) or a local one.
// The page served from here gets both, and the stricter one wins.
export const PAGE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'", // style="" attributes, and the chart library adds a <style>
  "img-src 'self' data:",
  `connect-src 'self' ${PAGE_CONNECT_SRC.join(' ')}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'", // header only: a <meta> policy can't set it
].join('; ');

// ---------------------------------------------------------------------------
// Yahoo Finance relay
// ---------------------------------------------------------------------------

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const YAHOO_HOSTS = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];
const cache = new Map();

async function yahooGet(pathAndQuery, ttlMs) {
  const cacheable = ttlMs > 0;
  const hit = cacheable ? cache.get(pathAndQuery) : null;
  if (hit && Date.now() - hit.t < ttlMs) return hit.data;

  let lastErr = new Error('Yahoo request failed');
  for (const host of YAHOO_HOSTS) {
    try {
      const r = await fetch(`https://${host}${pathAndQuery}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data) {
        const msg = data?.chart?.error?.description || data?.finance?.error?.description;
        lastErr = new Error(msg || `Yahoo HTTP ${r.status}`);
        lastErr.status = r.status === 404 ? 404 : 502;
        if (r.status === 404) break;
        continue;
      }
      if (cacheable) {
        if (cache.size > 400) cache.clear();
        cache.set(pathAndQuery, { t: Date.now(), data });
      }
      return data;
    } catch (e) {
      lastErr = e;
    }
  }
  // Yahoo rate-limits bursts; serve the last good copy rather than failing.
  if (hit && lastErr.status !== 404) return hit.data;
  throw lastErr;
}

// Vietcap (VCI): Vietnamese candles for HOSE, HNX, UPCOM and the VN indices (lib/vci.mjs maps
// them). Its API only answers requests that look like they come from its own site, which a
// browser page cannot fake, so the app asks this server instead.
const VCI_BASE = VCI_SITE_ORIGIN;
// The chart endpoint is served identically by api.vietcap.com.vn (a different
// CDN pool, see VCI_CHART_HOSTS in lib/vci.mjs). Some networks get 403 from
// trading.'s pool while api. answers fine (and vice versa), so chart requests
// try both hosts before failing.
const VCI_LIST_URL = 'https://ai.vietcap.com.vn/api/get_all_tickers';
const VCI_HEADERS = {
  'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json',
  Origin: VCI_BASE, Referer: `${VCI_BASE}/`,
};
const VCI_TICKER = /^[A-Za-z0-9_.^]{1,20}$/;

async function vciFetch(url, init) {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
  const data = await r.json().catch(() => null);
  if (!r.ok || !data) {
    const err = new Error(`VCI HTTP ${r.status}`);
    err.status = r.status === 400 || r.status === 403 || r.status === 404 ? r.status : 502; // 400/403: that CDN pool refuses this caller (chart tries the other host first)
    throw err;
  }
  return data;
}

/**
 * Candles ending at `to` (unix seconds): VCI ignores `from` and returns `countBack` bars.
 * Tries each chart host in turn: a 400/403/5xx/timeout from one pool (trading.) is
 * often answered fine by the other (api.), so only fail when every host does. Both
 * together stay under the page's 15 seconds (public/js/vci.js).
 */
async function vciChart(symbol, tf, to, count) {
  const timeFrame = vciGranularity(tf);
  if (!timeFrame) {
    const err = new Error('unsupported timeframe');
    err.status = 400;
    throw err;
  }
  const end = Number.isFinite(to) && to > 0 ? Math.floor(to) : Math.floor(Date.now() / 1000);
  const countBack = Math.max(1, Math.min(5000, Math.floor(count) || 1000));
  const body = JSON.stringify({ symbols: [symbol], from: end - countBack * 86400, to: end, timeFrame, countBack }); // VCI ignores `from`: it returns countBack bars
  // Origin/Referer name trading. on both hosts: api. accepts them, and a
  // mismatched pair only adds a variable when a pool starts refusing.
  const chartFetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(6500) });
  return fetchVciChartHosts(chartFetch, VCI_CHART_HOSTS, body, VCI_HEADERS);
}

/** Every listed Vietnamese instrument, cached for six hours (it changes rarely). */
async function vciSymbols() {
  const key = 'vci:list';
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 6 * 3600 * 1000) return hit.data;
  const data = await vciFetch(VCI_LIST_URL, { headers: { 'User-Agent': UA, Accept: 'application/json' } });
  const symbols = vciListing(data);
  if (cache.size > 400) cache.clear();
  cache.set(key, { t: Date.now(), data: { symbols } });
  return { symbols };
}

/** Last price, reference price and percent change for a batch of instruments (one VCI request). */
async function vciBoard(symbols) {
  const payload = await vciFetch(`${VCI_BASE}/api/price/symbols/getList`, {
    method: 'POST', headers: VCI_HEADERS, body: JSON.stringify({ symbols }),
  });
  return { quotes: vciQuotes(payload) };
}

// Bitstamp's ticker for every pair. Its CDN serves a cached copy without the CORS header Bitstamp's
// other endpoints carry, so a page can't read it reliably and asks this server instead (its charts,
// pairs and live trades stay direct, public/js/crypto-exchanges.js). Kept 10 seconds.
async function bitstampTicker() {
  const key = 'bitstamp:ticker';
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < 10000) return hit.data;
  const r = await fetch('https://www.bitstamp.net/api/v2/ticker/', { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) });
  const data = await r.json().catch(() => null);
  if (!r.ok || !Array.isArray(data)) throw Object.assign(new Error(`Bitstamp HTTP ${r.status}`), { status: 502 });
  if (cache.size > 400) cache.clear();
  cache.set(key, { t: Date.now(), data });
  return data;
}

// Timeframe → Yahoo request settings: yahooPlan() in public/js/timeframes.js. Any timeframe works:
// Yahoo's own interval when it has one, else bars grouped by session from a smaller one (2h from
// 60m, 45m from 15m). `spacing` is the base bar length, used to merge Yahoo's irregular "live" points.
const DAY = 86400;

/**
 * Session opens from a chart answer's meta, in chart time (exchange time at today's offset, like
 * the bars): `starts`, each day's open from Yahoo's trading periods (pre-market's when the bars
 * include it), and `open`, today's as seconds after midnight. US option contracts trade from
 * 9:30 New York, though Yahoo gives them whole days.
 */
function sessionOpens(m, off, prepost) {
  const option = m.instrumentType === 'OPTION';
  const at = (p) => {
    if (!p || !Number.isFinite(p.start) || (Number.isFinite(p.end) && p.end <= p.start)) return null;
    if (!option) return p.start + off;
    const g = Number.isFinite(p.gmtoffset) ? p.gmtoffset : off;
    return Math.floor((p.start + g) / DAY) * DAY + 9.5 * 3600 - g + off;
  };
  const tp = m.tradingPeriods;
  const lists = Array.isArray(tp) ? [tp] : tp ? [prepost && !option ? tp.pre : null, tp.regular] : [];
  const byDay = new Map(); // chart day → its earliest open
  for (const list of lists) {
    for (const p of Array.isArray(list) ? list.flat() : []) {
      const s = at(p);
      if (s == null) continue;
      const d = Math.floor(s / DAY);
      if (!(byDay.get(d) <= s)) byDay.set(d, s);
    }
  }
  const cur = m.currentTradingPeriod;
  const today = (prepost && !option ? at(cur?.pre) : null) ?? at(cur?.regular);
  return {
    starts: [...byDay.values()].sort((a, b) => a - b),
    open: today == null ? null : ((today % DAY) + DAY) % DAY,
  };
}

// Grouped chart buckets can start before their first trade. Resolve that start with the
// exchange's historical offset; an unchanged timestamp keeps its exact provider instant.
export function chartBucketUtc(tz, off) {
  return (time, source) => {
    if (time === source.time) return source.utcTime;
    const estimate = source.utcTime + time - source.time;
    const utc = time - offsetAt(tz, estimate, off);
    return time - offsetAt(tz, utc, off);
  };
}

/**
 * The newest daily (or longer) bar's close when Yahoo leaves it empty: from the evening until the
 * next open its row can have the open, high, low and volume of the last session but no close, and the
 * day was then missing from the chart. That session's last price is its close. Null when the last
 * price is not from that bar.
 */
export function pendingClose(m, ts, tfCfg, off = 0) {
  const at = m?.regularMarketTime, price = m?.regularMarketPrice;
  if (!Number.isFinite(at) || !Number.isFinite(price) || at < ts) return null;
  const day = (t) => Math.floor((t + off) / DAY);
  if (tfCfg.interval === '1d' && day(at) !== day(ts)) return null;
  return price;
}

/**
 * Rows of a daily (or longer) answer that still have no close, among the newest 7: Yahoo can leave a
 * finished day without one through the whole next session, and that day was then missing from the
 * chart (issue #113). Each as { i, from, to }: its row and the UTC seconds it covers. The newest row
 * is left out while pendingClose knows its close, or when it has no prices at all (not traded yet).
 */
export function closeGaps(json, tfCfg) {
  const res = json?.chart?.result?.[0];
  const ts = res?.timestamp, q = res?.indicators?.quote?.[0];
  if (!tfCfg.daily || !ts?.length || !q) return [];
  const m = res.meta || {}, last = ts.length - 1;
  const gaps = [];
  for (let i = Math.max(0, last - 6); i <= last; i++) {
    if (q.close?.[i] != null) continue;
    if (i === last && (q.open?.[i] == null || pendingClose(m, ts[i], tfCfg, m.gmtoffset || 0) != null)) continue;
    // 30-minute bars go back 60 days.
    if (Number.isFinite(m.regularMarketTime) && m.regularMarketTime - ts[i] > 55 * DAY) continue;
    const next = ts[i + 1] ?? ts[i] + tfCfg.spacing;
    // A futures day ends at 17:00; its evening trades belong to the next day.
    const future = m.instrumentType === 'FUTURE' && tfCfg.interval === '1d';
    gaps.push({ i, from: ts[i], to: future ? Math.min(next, ts[i] + 17 * 3600) : next });
  }
  return gaps;
}

/** A copy of a daily answer with those rows completed from its 30-minute bars: what Yahoo did send stays. */
export function fillCloses(json, gaps, minutes) {
  const mr = minutes?.chart?.result?.[0], mq = mr?.indicators?.quote?.[0];
  if (!mr?.timestamp || !mq) return json;
  const res = json.chart.result[0], q = res.indicators.quote[0];
  const quote = { ...q };
  for (const k of ['open', 'high', 'low', 'close', 'volume']) quote[k] = [...(q[k] || [])];
  for (const { i, from, to } of gaps) {
    // Yahoo adds a live point outside the asked range, so check every bar's time.
    const at = mr.timestamp.flatMap((t, k) => (t >= from && t < to && [mq.open, mq.high, mq.low, mq.close].every((v) => v?.[k] != null) ? [k] : []));
    if (!at.length) continue; // a holiday
    quote.open[i] ??= mq.open[at[0]];
    quote.high[i] ??= Math.max(...at.map((k) => mq.high[k]));
    quote.low[i] ??= Math.min(...at.map((k) => mq.low[k]));
    quote.volume[i] ??= at.reduce((sum, k) => sum + (mq.volume?.[k] || 0), 0);
    quote.close[i] = Math.min(quote.high[i], Math.max(quote.low[i], mq.close[at[at.length - 1]]));
  }
  return { chart: { ...json.chart, result: [{ ...res, indicators: { ...res.indicators, quote: [quote] } }] } };
}

/** A daily answer with its missing closes filled in. The extra request is made only when one is missing. */
const noMinutes = new Map(); // symbol → when its 30-minute bars failed or were slow: asked again a minute later
async function withCloses(symbol, tfCfg, json) {
  const gaps = closeGaps(json, tfCfg);
  if (!gaps.length || Date.now() - (noMinutes.get(symbol) ?? 0) < 60e3) return json;
  const p = new URLSearchParams({ interval: '30m', includePrePost: 'false', period1: String(gaps[0].from), period2: String(gaps[gaps.length - 1].to) });
  let timer;
  const minutes = await Promise.race([
    yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}?${p}`, 600e3).catch(() => null),
    new Promise((r) => { timer = setTimeout(() => r(null), 4000); }), // slow: show the chart, the next refresh has it
  ]);
  clearTimeout(timer);
  if (minutes) return fillCloses(json, gaps, minutes);
  if (noMinutes.size > 1000) noMinutes.clear();
  noMinutes.set(symbol, Date.now());
  return json;
}

/**
 * A spark answer's quote: the last regular price, its % change on the session before, and what a
 * live trade is measured against. prevClose is the close before the session that price is from;
 * lastClose is that price itself, the base for trades of a newer session (pre-market, overnight),
 * and sessionTime when it was. Only for what trades in daily sessions: futures, forex and crypto
 * carry on over midnight.
 */
export function sparkQuote(symbol, m = {}) {
  const price = m.regularMarketPrice;
  const prev = m.chartPreviousClose ?? m.previousClose;
  const sessions = ['EQUITY', 'ETF', 'INDEX'].includes(m.instrumentType) && Number.isFinite(m.regularMarketTime);
  return {
    symbol,
    name: m.shortName || m.longName || symbol,
    price,
    prevClose: prev ?? null,
    ...(sessions && { lastClose: price, sessionTime: m.regularMarketTime, tzOffset: m.gmtoffset || 0 }),
    change: prev ? ((price - prev) / prev) * 100 : null,
    precision: Number.isInteger(m.priceHint) ? m.priceHint : 2,
    exchange: m.fullExchangeName || m.exchangeName || '',
  };
}

export function normalizeChart(json, tfCfg) {
  const res = json?.chart?.result?.[0];
  if (!res) throw Object.assign(new Error(json?.chart?.error?.description || 'No data'), { status: 404 });

  const m = res.meta || {};
  const ts = res.timestamp || [];
  const q = res.indicators?.quote?.[0] || {};
  const off = m.gmtoffset || 0; // show times in the exchange's local time
  // ...each bar at its own day's offset, so a summer bar is still at 9:30 in winter (lib/tz.mjs).
  const tz = m.exchangeTimezoneName || null;

  let bars = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i];
    const c = q.close?.[i] ?? (tfCfg.daily && i === ts.length - 1 ? pendingClose(m, ts[i], tfCfg, off) : null);
    if (o == null || h == null || l == null || c == null) continue;
    let t = ts[i] + offsetAt(tz, ts[i], off);
    if (tfCfg.daily) t = Math.floor(t / DAY) * DAY;
    bars.push({ time: t, utcTime: ts[i], open: o, high: h, low: l, close: c, volume: q.volume?.[i] ?? 0 });
  }
  bars.sort((a, b) => a.time - b.time);

  // Merge points that are closer together than one bar (Yahoo appends a live/closing point).
  const merged = [];
  for (const b of bars) {
    const prev = merged[merged.length - 1];
    if (prev && b.time - prev.time < tfCfg.spacing) {
      prev.high = Math.max(prev.high, b.high);
      prev.low = Math.min(prev.low, b.low);
      prev.close = b.close;
      prev.volume = Math.max(prev.volume, b.volume);
    } else {
      merged.push({ ...b });
    }
  }
  bars = merged;

  // Yahoo adds a zero-volume "official close" point at the end of a session (e.g. 16:00 for US stocks).
  // Fold it into the session's last real bar instead of showing a flat extra candle.
  if (!tfCfg.daily) {
    bars = bars.filter((b, i) => {
      const prev = bars[i - 1], next = bars[i + 1];
      const isClosePrint = b.volume === 0 && b.open === b.close && b.high === b.low && prev && prev.volume > 0
        && (!next || Math.floor(next.time / DAY) !== Math.floor(b.time / DAY));
      if (!isClosePrint) return true;
      prev.close = b.close;
      prev.high = Math.max(prev.high, b.close);
      prev.low = Math.min(prev.low, b.close);
      return false;
    });
  }

  // Bad prints (mostly pre-market / after-hours) would squash the chart; clip them.
  if (!tfCfg.daily) bars = cleanSpikes(bars);
  // Daily forex bars come with each finished day's close equal to its open: rebuild the closes.
  if (tfCfg.interval === '1d' && m.instrumentType === 'CURRENCY') fixFxDailyCloses(bars);
  // Intraday forex bars are often one price each (dashes, not candles): start each at the previous close.
  if (!tfCfg.daily && m.instrumentType === 'CURRENCY') {
    const step = (parseInt(tfCfg.interval, 10) || 0) * ({ m: 60, h: 3600 }[tfCfg.interval.slice(-1)] || 0);
    fixFxIntradayBars(bars, step ? step * 3 : Infinity);
  }

  // Grouped timeframes restart at each session's open (from Yahoo's trading periods; a day they
  // don't cover starts at its first bar). The chart starts live bars of a new session there too.
  const sess = tfCfg.daily ? null : sessionOpens(m, off, tfCfg.prepost);
  const base = bars; // before grouping: what downloaded history keeps (recordYahoo)
  if (tfCfg.aggregate) {
    const anchor = sess.starts.length ? (t) => sessionStart(t, null, sess.starts) : null;
    bars = aggregateSessions(bars, tfCfg.aggregate, { anchor, utcAt: chartBucketUtc(tz, off) });
  }

  const regular = m.currentTradingPeriod?.regular;
  const regularOffset = Number.isFinite(regular?.gmtoffset) ? regular.gmtoffset : off;
  const regularClock = (t) => Number.isFinite(t) ? ((t + regularOffset) % DAY + DAY) % DAY : null;

  const out = {
    meta: {
      symbol: m.symbol,
      name: m.longName || m.shortName || m.symbol,
      currency: m.currency || '',
      exchange: m.fullExchangeName || m.exchangeName || '',
      type: m.instrumentType || '',
      precision: Number.isInteger(m.priceHint) ? m.priceHint : 2,
      price: m.regularMarketPrice,
      tzOffset: off,
      exchangeTz: tz,
      sessionOpen: sess?.open ?? null, // seconds after midnight, chart time
      regularSessionOpen: regularClock(regular?.start),
      regularSessionClose: regularClock(regular?.end),
    },
    bars,
  };
  // For downloaded history, not sent to the page (not enumerable, so JSON leaves them out).
  Object.defineProperty(out, 'history', { value: { base, tz, off, type: m.instrumentType || '', currency: m.currency || '', starts: sess?.starts || [] } });
  return out;
}

// trusted: the request came from Wickline's own page (trustedRequest). Only then the overnight bars,
// which may download from Alpaca with the user's key, and meta.overnight, which says a key is set.
async function yahooChart(symbol, tf, live, prepost = false, overnight = false, trusted = false) {
  const t = parseTf(tf);
  const cfg = t && yahooPlan(t);
  if (!cfg) throw Object.assign(new Error(`Unsupported timeframe ${tf}`), { status: 400 });
  // prepost: also pre-market and after-hours bars (intraday only; daily bars are the regular session).
  const params = new URLSearchParams({ interval: cfg.interval, includePrePost: prepost && !cfg.daily ? 'true' : 'false' });
  if (live) params.set('range', cfg.live);
  else if (cfg.full) { params.set('period1', '0'); params.set('period2', String(Math.floor(Date.now() / 1000))); }
  else params.set('range', cfg.range);
  // Round period2 so the cache key stays stable for a minute.
  if (params.has('period2')) params.set('period2', String(Math.floor(Date.now() / 60000) * 60));
  // Yahoo keeps an option contract's intraday history only as 1-minute bars (the last 7 days):
  // build other intraday timeframes from those. A contract's symbol (underlying, yymmdd, C/P,
  // strike × 1000: "SPY261204C00690000") goes there straight away, as its own interval is always empty.
  const fromMinutes = !cfg.daily && cfg.interval !== '1m';
  const minutes = async () => {
    const one = new URLSearchParams({ interval: '1m', range: live ? '1d' : '7d', includePrePost: 'false' });
    const size = cfg.aggregate || cfg.spacing;
    const minute = await yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}?${one}`, live ? 8000 : 60000);
    return normalizeChart(minute, { spacing: 60, aggregate: size > 60 ? size : 0 });
  };
  if (fromMinutes && /^[A-Z.]{1,6}\d{6}[CP]\d{8}$/.test(symbol)) return minutes();
  const json = await withCloses(symbol, cfg, await yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}?${params}`, live ? 8000 : 60000));
  const out = normalizeChart(json, { ...cfg, prepost: prepost && !cfg.daily });
  noteYahoo(symbol, cfg, prepost && !cfg.daily, out, live);
  if (fromMinutes && !out.bars.length && out.meta.type === 'OPTION') return { ...out, bars: (await minutes()).bars };
  const done = !live && !cfg.aggregate ? await freshenTail(symbol, cfg, json, out, prepost) : out;
  return cfg.daily || !trusted ? done : withOvernight(symbol, cfg, done, out.history, prepost && overnight);
}

const nightTopUp = new Map(); // Alpaca symbol -> { at, from }: when its overnight bars were last brought up to date, back to where

/**
 * 24/5 (opt-in, with an Alpaca key): a US stock's intraday chart with the overnight session (20:00-4:00
 * New York), which Yahoo has no bars of, from Alpaca's "boats" feed (kept like the rest of its history;
 * the newest 15 minutes come later, as the chart refreshes). meta.overnight: whether the chart has them,
 * set only where it can (a US stock or ETF, and a key), so the page knows when to offer the switch.
 */
async function withOvernight(symbol, cfg, out, h, on) {
  const alp = h && alpacaKeyFor(symbol, h);
  if (!alp) return out;
  out.meta.overnight = !!on;
  const base = cfg.aggregate ? h.base : out.bars;
  if (!on || !base.length) return out;
  const key = { ...alp, interval: ALPACA_NIGHT };
  const from = base[0].utcTime ?? base[0].time - h.off, now = Date.now() / 1000;
  let night = [];
  try {
    // At most once a minute per symbol to Alpaca (the chart refreshes every 20 seconds); else what's kept,
    // unless this chart reaches further back (its older months still have to come).
    const last = nightTopUp.get(alp.symbol);
    const recent = last && Date.now() - last.at < 60e3 && from >= last.from;
    if (!recent) nightTopUp.set(alp.symbol, { at: Date.now(), from });
    const read = (recent ? history.store.range(key, from, now) : history.older(key, { before: now, from, force: true }).then((r) => r.bars)).catch(() => []);
    // A first chart over many months downloads them: after a few seconds it shows without, and they keep coming for the next load.
    let timer;
    night = await Promise.race([read, new Promise((r) => { timer = setTimeout(() => r(null), 3000); })]) ?? [];
    clearTimeout(timer);
  } catch { night = []; }
  if (!night.length) return out;
  const bars = withOvernightBars(base, night, { spacing: cfg.spacing, aggregate: cfg.aggregate || 0, tz: h.tz, off: h.off, starts: h.starts, utcAt: chartBucketUtc(h.tz, h.off) });
  return { ...out, bars };
}

/**
 * Yahoo sometimes answers a long history with an old copy that ends weeks or months back, while the
 * market has traded since (issue #7: MSFT daily ending in 2025). The live refresh then glued this
 * week's bars straight onto it. When the last bar is well behind the latest trade, fetch the recent
 * part on its own (a different request, so a fresh copy) and put it in place of the old tail.
 */
async function freshenTail(symbol, cfg, json, out, prepost) {
  const marketTime = json?.chart?.result?.[0]?.meta?.regularMarketTime;
  const last = out.bars[out.bars.length - 1];
  if (!last) return out;
  const lastUtc = last.time - (out.meta.tzOffset || 0);
  if (!isStaleHistory(lastUtc, marketTime, cfg.spacing)) return out;
  try {
    const p = new URLSearchParams({
      interval: cfg.interval, includePrePost: prepost && !cfg.daily ? 'true' : 'false',
      period1: String(Math.floor(lastUtc - 10 * DAY)), period2: String(Math.floor(Date.now() / 60000) * 60),
    });
    const fresh = normalizeChart(await withCloses(symbol, cfg, await yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}?${p}`, 60000)), { ...cfg, prepost: prepost && !cfg.daily });
    if (!fresh.bars.length || fresh.bars[fresh.bars.length - 1].time <= last.time) return out;
    return { ...out, bars: spliceFreshTail(out.bars, fresh.bars) };
  } catch {
    return out; // the old copy is still better than nothing; the chart refuses to glue across the gap
  }
}

// ---------------------------------------------------------------------------
// Downloaded history (lib/history.mjs): older bars than a chart's first load, kept on this computer.
// Yahoo's intraday history is short (1-minute bars for 30 days, 5- to 30-minute ones for 60, hourly
// for two years), so what charts load is kept, and opening a 1-minute chart fetches all 30 days.
// US stocks with the user's Alpaca key: 1-minute bars since 2016. Crypto: Binance's archive.
// ---------------------------------------------------------------------------

let history = null;
// Crypto market cap and dominance (lib/cryptocap.mjs), kept next to the history when there is a data folder.
let cryptocap = new CryptocapStore();
const yahooInfo = new Map(); // symbol -> exchange/time-zone metadata from its last Yahoo chart
const recorded = new Map(); // series -> when a live answer was last kept

/** Keeps a Yahoo chart answer's bars (not the one still forming), in UTC, in the history store. */
function noteYahoo(symbol, cfg, prepost, out, live) {
  const h = out.history;
  if (!h) return;
  yahooInfo.set(symbol, {
    tz: h.tz, off: h.off, sessionOpen: out.meta.sessionOpen, type: h.type, currency: h.currency,
    meta: { ...out.meta },
  });
  if (yahooInfo.size > 5000) yahooInfo.clear();
  if (!history || cfg.daily || !h.base.length) return;
  const key = { provider: 'yahoo', symbol, interval: cfg.interval + (prepost ? '+ext' : '') };
  const id = `${symbol}|${key.interval}`;
  if (live && Date.now() - (recorded.get(id) || 0) < 10 * 60000) return; // the live refresh: now and then
  recorded.set(id, Date.now());
  if (recorded.size > 5000) recorded.clear();
  const now = Date.now() / 1000;
  const byMonth = new Map();
  for (const b of h.base) {
    const utc = b.time - offsetAt(h.tz, b.time - h.off, h.off);
    if (utc + cfg.spacing > now) continue;
    const ym = monthOf(utc);
    if (!byMonth.has(ym)) byMonth.set(ym, []);
    byMonth.get(ym).push({ ...b, time: utc });
  }
  for (const [ym, bars] of byMonth) history.store.writeMonth(key, ym, bars, { touch: false }).catch(() => {});
}

/** All of Yahoo's 1-minute bars (the last 30 days, 7 days a request) into the store, every 6 hours at most. */
const backfilled = new Map();
async function yahooBackfill(symbol, prepost) {
  const id = `${symbol}|${prepost}`;
  if (Date.now() - (backfilled.get(id) || 0) < 6 * 3600e3) return;
  backfilled.set(id, Date.now());
  const cfg = { interval: '1m', spacing: 60, prepost, daily: false };
  const now = Math.floor(Date.now() / 60000) * 60;
  for (let start = now - 29 * DAY; start < now - 7 * DAY + 60; start += 7 * DAY) { // the last week comes with the chart
    const p = new URLSearchParams({ interval: '1m', includePrePost: prepost ? 'true' : 'false', period1: String(start), period2: String(Math.min(now, start + 7 * DAY)) });
    try {
      noteYahoo(symbol, cfg, prepost, normalizeChart(await yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}?${p}`, 3600e3), cfg), false);
    } catch { /* keep what came */ }
  }
}

/** The Alpaca series for a Yahoo symbol, when there's a key and it's a US stock or ETF; else null. */
function alpacaKeyFor(symbol, info) {
  const sym = history?.settings.alpaca && alpacaSymbol(symbol);
  return sym && info?.currency === 'USD' && /EQUITY|ETF/.test(info.type || '') ? { provider: 'alpaca', symbol: sym, interval: '1m' } : null;
}

/**
 * Older bars for a Yahoo chart, ready to show (exchange time, grouped like its first load): from the
 * user's Alpaca key for US stocks, else what earlier charts kept. before/from: chart time.
 */
function replayListYahooInfo(symbol, prepost) {
  const base = replayScreenerUniverse?.find((x) => x.s === symbol);
  if (!base) return null;
  const now = Date.now() / 1000;
  const off = nyOffset(now);
  const sessionOpen = (prepost ? 4 : 9.5) * 3600;
  return {
    tz: 'America/New_York',
    off,
    sessionOpen,
    type: 'EQUITY',
    currency: 'USD',
    meta: {
      symbol,
      name: base.n || symbol,
      currency: 'USD',
      exchange: '',
      type: 'EQUITY',
      precision: Number.isFinite(base.p) && base.p < 1 ? 4 : 2,
      price: Number.isFinite(base.p) ? base.p : null,
      tzOffset: off,
      exchangeTz: 'America/New_York',
      sessionOpen,
      regularSessionOpen: 9.5 * 3600,
      regularSessionClose: 16 * 3600,
    },
  };
}

async function yahooOlder({ symbol, tf, prepost, overnight = false, before, count, from, utcFrom = null, force, forward = false, signal = null, priority = null }) {
  const t = parseTf(tf);
  const cfg = t && yahooPlan(t);
  if (!cfg || cfg.daily) return { bars: [], done: true, ask: null };
  if (!yahooInfo.has(symbol)) {
    const replayInfo = replayListYahooInfo(symbol, prepost);
    if (replayInfo) yahooInfo.set(symbol, replayInfo);
    else await yahooChart(symbol, tf, true, prepost).catch(() => null);
  }
  const info = yahooInfo.get(symbol);
  if (!info) return { bars: [], done: true, ask: null };
  const toUtc = (c) => c - offsetAt(info.tz, c - info.off, info.off);
  // Stored history's time is UTC, including caches created before utcTime existed.
  const toChart = (b) => ({ ...b, utcTime: b.time, time: b.time + offsetAt(info.tz, b.time, info.off) });
  const utcAt = chartBucketUtc(info.tz, info.off);
  const fromUtc = Number.isFinite(utcFrom) ? utcFrom : from != null ? toUtc(from) : null;
  const chartFrom = Number.isFinite(utcFrom) ? utcFrom + offsetAt(info.tz, utcFrom, info.off) : from;
  const opts = { before: toUtc(before), from: fromUtc, force, signal };
  // forward: bars from the requested instant on (a replay far back plays through these), else the ones before `before`.
  const get = (key, n) => (forward
    ? history.window(key, { from: opts.from, count: n, force, signal, priority })
    : history.older(key, { ...opts, count: n, priority }));
  let bars, r, alpError = null;
  let alp = alpacaKeyFor(symbol, info);
  if (alp) {
    // Minutes of the session the chart shows, grouped from its open (9:30, or 4:00 with extended hours).
    r = await get(alp, Math.ceil(count * (t.sec / 60) * (prepost ? 1.3 : 2.6)));
    if (r.errorCode === 'alpaca-auth') { alpError = r; alp = null; } // the key is refused: what Yahoo kept still shows
  }
  if (alp) {
    // 24/5: the overnight session's minutes too, from their own series (small months: no asking), up to
    // where this answer ends, so the night between two answers isn't left out.
    const night = prepost && overnight && r.bars.length
      ? await history.older({ ...alp, interval: ALPACA_NIGHT }, {
        before: forward ? r.bars[r.bars.length - 1].time + 60 : opts.before,
        from: forward ? opts.from : r.bars[0].time,
        force: true,
        signal,
        priority,
      }).then((x) => x.bars, () => [])
      : [];
    const all = night.length ? [...r.bars, ...night.filter((b) => isUsOvernight(b.time))].sort((a, b) => a.time - b.time) : r.bars;
    const mins = all.filter((b) => inUsSession(b.time, prepost && overnight ? 'overnight' : prepost)).map(toChart);
    const open = (prepost ? 4 : 9.5) * 3600;
    const anchor = (x) => overnightStart(x) ?? sessionStart(x, open); // the night (only with 24/5) from 20:00
    bars = t.sec > 60 ? aggregateSessions(mins, t.sec, { anchor, trimFirst: true, utcAt }) : mins;
  } else {
    const key = { provider: 'yahoo', symbol, interval: cfg.interval + (prepost ? '+ext' : '') };
    r = await get(key, count * (cfg.aggregate ? cfg.aggregate / cfg.spacing : 1));
    if (alpError) r = { ...r, error: alpError.error, errorCode: alpError.errorCode };
    const base = r.bars.map(toChart);
    bars = cfg.aggregate ? aggregateSessions(base, cfg.aggregate, { anchor: info.sessionOpen != null ? (x) => sessionStart(x, info.sessionOpen) : null, trimFirst: true, utcAt }) : base;
  }
  // A US stock or ETF read from what Yahoo keeps because no Alpaca key is set: a free key would give
  // it 1-minute history back to 2016 (the page says so where the history runs out).
  const hint = !alp && !history.settings.alpaca && info.currency === 'USD' && /EQUITY|ETF/.test(info.type || '') && alpacaSymbol(symbol) ? 'alpaca' : null;
  const meta = { ...(info.meta || {}), overnight: !!(prepost && overnight && alp) };
  if (forward) {
    bars = bars.filter((b) => chartFrom == null || b.time >= chartFrom).slice(0, count);
    if (r.more && t.sec > 60 && bars.length > 1) bars.pop(); // the last group may be cut: it comes whole with the next window
    return { bars, more: r.more, ask: r.ask, source: alp ? 'alpaca' : 'yahoo', hint, meta, ...(r.error && { error: r.error, errorCode: r.errorCode }) };
  }
  bars = bars.filter((b) => b.time < before);
  if (from == null && bars.length > count) bars = bars.slice(bars.length - count);
  return { bars, done: r.done, ask: r.ask, source: alp ? 'alpaca' : 'yahoo', hint, meta, ...(r.error && { error: r.error, errorCode: r.errorCode }) };
}

/** A crypto chart's series: Binance or Binance Futures, at the chart's base interval if it's under an hour (else null). */
function cryptoKey(symbol, tf) {
  const [src, ticker] = String(symbol || '').split(':');
  const provider = String(src || '').toLowerCase();
  const t = parseTf(tf);
  if (!isBinanceProvider(provider) || !t || t.daily || !/^[A-Z0-9]{2,30}$/.test(ticker || '')) return null;
  const { native, base } = basePlan(t, 'binance');
  return base.sec < 3600 ? { provider, symbol: ticker, interval: native } : null;
}

/** The series a chart downloads into: crypto, or a US stock with an Alpaca key. */
function downloadKey({ symbol, tf }) {
  const crypto = cryptoKey(symbol, tf);
  if (crypto) return crypto;
  const [src, ticker] = String(symbol || '').split(':');
  if (src !== 'YAHOO') return null;
  return alpacaKeyFor(ticker, yahooInfo.get(ticker));
}

/** Opening a chart: its last months, quietly (and all of Yahoo's 1-minute bars for a 1-minute chart). */
async function historyPrefetch({ symbol, tf, prepost, overnight, utcFrom = null, count = null }, signal = null) {
  const [src, ticker] = String(symbol || '').split(':');
  const t = parseTf(tf);

  // Replay scanning warms exactly the same old-history window a real chart will request.
  if (src === 'YAHOO' && t && !t.daily && Number.isFinite(Number(utcFrom)) && Number(count) > 0) {
    await yahooOlder({
      symbol: ticker, tf: t.id, prepost: !!prepost, overnight: !!overnight,
      before: Date.now() / 1000 + DAY, count: Math.min(50000, Math.max(1, Math.floor(Number(count)))),
      utcFrom: Number(utcFrom), forward: true, signal, priority: { background: true },
    });
    return;
  }

  const key = downloadKey({ symbol, tf });
  if (key) await history.prefetch(key);
  if (key?.provider === 'alpaca' && prepost && overnight) await history.prefetch({ ...key, interval: ALPACA_NIGHT }); // 24/5
  if (src === 'YAHOO' && t && !t.daily && yahooPlan(t).interval === '1m' && history.settings.auto) yahooBackfill(ticker, !!prepost).catch(() => {});
}

/** Whether a key works: a week of AAPL. */
async function testAlpaca({ keyId, secret }) {
  if (!keyId || !secret) return { ok: false, error: 'missing' };
  try {
    const now = Date.now() / 1000;
    const bars = await alpacaBars('AAPL', now - 7 * DAY, now, { keyId: String(keyId).trim(), secret: String(secret).trim() });
    return { ok: bars.length > 0, error: bars.length ? null : 'empty' };
  } catch (e) {
    return { ok: false, error: e.code === 'alpaca-auth' ? 'auth' : e.message };
  }
}

/**
 * History requests come only from Terminal 930's own page: they carry X-Wickline (which a page on another
 * site can't send without a preflight this server refuses), any Origin is this server's, and the Host
 * is an address or localhost, never a name (a DNS-rebinding page can't pretend to be this server).
 */
function trustedRequest(req) {
  if (req.headers['x-wickline'] !== '1') return false;
  const host = String(req.headers.host || '').toLowerCase();
  const hostname = host.replace(/:\d+$/, '');
  if (!(hostname === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || /^\[[0-9a-f:.]+\]$/.test(hostname))) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host.toLowerCase() === host; } catch { return false; }
}

function readJson(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}

/** Like sendJson, without the open CORS header: only Terminal 930's own page reads these. */
function sendPrivate(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function handleHistory(url, req, res) {
  if (!trustedRequest(req)) return sendPrivate(res, 403, { error: 'Forbidden' });
  if (!history) return sendPrivate(res, 404, { error: 'Downloaded history is off on this server' });
  const route = url.pathname.slice('/api/history/'.length);
  const p = url.searchParams;
  const num = (v) => (v == null || v === '' ? null : Number(v));
  try {
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (route === 'settings') {
        if (body.alpaca) {
          const test = await testAlpaca(body.alpaca);
          if (!test.ok) return sendPrivate(res, 200, { ...(await history.status()), alpacaError: test.error });
        }
        await history.updateSettings(body);
        return sendPrivate(res, 200, await history.status());
      }
      if (route === 'prefetch') {
        const controller = new AbortController();
        const onClose = () => {
          if (!res.writableEnded && !controller.signal.aborted) controller.abort(new Error('History prefetch request closed'));
        };
        res.once('close', onClose);
        try {
          await historyPrefetch(body, controller.signal);
          if (controller.signal.aborted || res.destroyed) return;
          return sendPrivate(res, 200, { ok: true });
        } finally {
          res.off('close', onClose);
        }
      }
      if (route === 'download') {
        const key = downloadKey(body);
        if (!key) return sendPrivate(res, 400, { error: 'This chart has no history to download' });
        const from = num(body.from), to = num(body.to); // UTC seconds; no `to`: up to now
        const job = await history.download(key, { from: Number.isFinite(from) ? from : 0, to: Number.isFinite(to) ? to : undefined });
        return sendPrivate(res, 200, { id: job.id });
      }
      if (route === 'cancel') return sendPrivate(res, 200, { ok: history.cancel(Number(body.id)) });
      if (route === 'delete') { await history.remove(body.symbol ? String(body.symbol) : null); return sendPrivate(res, 200, await history.status()); }
      return sendPrivate(res, 404, { error: 'Not found' });
    }
    if (route === 'status') return sendPrivate(res, 200, await history.status());
    const forward = p.get('forward') === '1';
    const before = forward ? (num(p.get('before')) ?? Date.now() / 1000 + 86400) : num(p.get('before'));
    if (!Number.isFinite(before)) return sendPrivate(res, 400, { error: 'before required' });
    const count = Math.min(Math.max(num(p.get('count')) || 1500, 1), 50000);
    const from = num(p.get('from'));
    const utcFrom = num(p.get('utcFrom'));
    if (forward && !Number.isFinite(from) && !Number.isFinite(utcFrom)) return sendPrivate(res, 400, { error: 'from required' });
    if (route === 'bars') { // crypto: the chart's base-interval bars in UTC; the page groups them
      const key = cryptoKey(p.get('symbol'), p.get('tf'));
      if (!key) return sendPrivate(res, 400, { error: 'No downloaded history for this chart' });
      const r = forward ? await history.window(key, { from, count }) : await history.older(key, { before, count, from });
      return sendPrivate(res, 200, { bars: r.bars.map((b) => [b.time, b.open, b.high, b.low, b.close, b.volume]), done: r.done ?? false, more: r.more ?? false, ask: r.ask, ...(r.error && { error: r.error, errorCode: r.errorCode }) });
    }
    if (route === 'older') { // Yahoo charts: ready to show
      const [src, ticker] = String(p.get('symbol') || '').split(':');
      if (src !== 'YAHOO' || !ticker) return sendPrivate(res, 400, { error: 'symbol required' });
      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded && !controller.signal.aborted) controller.abort(new Error('Chart history request closed'));
      };
      res.once('close', onClose);
      try {
        const body = await yahooOlder({
          symbol: ticker, tf: p.get('tf') || '1D', prepost: p.get('prepost') === '1',
          overnight: p.get('overnight') === '1', before, count, from, utcFrom, forward,
          signal: controller.signal,
        });
        if (controller.signal.aborted || res.destroyed) return;
        return sendPrivate(res, 200, body);
      } finally {
        res.off('close', onClose);
      }
    }
    return sendPrivate(res, 404, { error: 'Not found' });
  } catch (e) {
    if (res.destroyed) return;
    return sendPrivate(res, e.status || 502, { error: e.message || String(e), code: e.code || null });
  }
}

/** Last price, previous close and name for many symbols (Yahoo's spark endpoint, 20 per request). */
async function yahooQuotes(symbols) {
  const chunks = [];
  for (let i = 0; i < symbols.length; i += 20) chunks.push(symbols.slice(i, i + 20));
  const results = await Promise.allSettled(chunks.map(async (chunk) => {
    const json = await yahooGet(`/v7/finance/spark?symbols=${encodeURIComponent(chunk.join(','))}&range=1d&interval=1d`, 15000);
    return (json.spark?.result || []).map((r) => sparkQuote(r.symbol, r.response?.[0]?.meta));
  }));
  return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])).filter((q) => Number.isFinite(q.price));
}

const SCREENERS = new Set([
  'day_gainers', 'day_losers', 'most_actives', 'small_cap_gainers', 'undervalued_growth_stocks',
  'growth_technology_stocks', 'undervalued_large_caps', 'aggressive_small_caps', 'most_shorted_stocks',
  'top_mutual_funds', 'portfolio_anchors', 'solid_large_growth_funds', 'conservative_foreign_funds', 'high_yield_bond',
]);

/** Yahoo's predefined stock screens, plus 'trending'. */
async function yahooScreener(id) {
  if (id === 'trending') {
    const json = await yahooGet('/v1/finance/trending/US?count=25', 120000);
    const symbols = (json.finance?.result?.[0]?.quotes || []).map((q) => q.symbol).filter(Boolean);
    return yahooQuotes(symbols);
  }
  if (!SCREENERS.has(id)) throw Object.assign(new Error('Unknown screener'), { status: 400 });
  const json = await yahooGet(`/v1/finance/screener/predefined/saved?scrIds=${id}&count=50`, 120000);
  return (json.finance?.result?.[0]?.quotes || []).map((q) => ({
    symbol: q.symbol,
    name: q.shortName || q.longName || q.symbol,
    price: q.regularMarketPrice,
    change: q.regularMarketChangePercent,
    precision: Number.isInteger(q.priceHint) ? q.priceHint : 2,
    exchange: q.fullExchangeName || '',
  })).filter((q) => q.symbol && Number.isFinite(q.price));
}

async function yahooSearch(q) {
  const params = new URLSearchParams({ q, quotesCount: '25', newsCount: '0', listsCount: '0', enableFuzzyQuery: 'false' });
  const json = await yahooGet(`/v1/finance/search?${params}`, 300000);
  const rows = (json.quotes || [])
    .filter((x) => x.symbol && x.quoteType !== 'OPTION')
    .map((x) => ({
      symbol: x.symbol,
      name: x.shortname || x.longname || x.symbol,
      exchange: x.exchDisp || x.exchange || '',
      type: x.typeDisp || x.quoteType || '',
      quoteType: x.quoteType || '',
    }));
  // XAUUSD and the like: Yahoo's gold / silver futures first.
  const extra = metalFutures(q);
  return [...extra, ...rows.filter((r) => !extra.some((e) => e.symbol === r.symbol))];
}

// ---------------------------------------------------------------------------
// Full market lists: every US-listed stock and ETF (from Nasdaq's public screener)
// ---------------------------------------------------------------------------

const UNIVERSE_TTL = 10 * 60 * 1000;
const universeCache = new Map();

async function loadUniverse(id) {
  const hit = universeCache.get(id);
  if (hit && Date.now() - hit.t < UNIVERSE_TTL) return hit;
  try {
    const rows = await fetchUsList(id);
    const entry = { t: Date.now(), rows, body: gzipSync(JSON.stringify(rows)) };
    universeCache.set(id, entry);
    return entry;
  } catch (e) {
    if (hit) return hit; // serve the last good copy
    throw Object.assign(new Error(`Couldn't load the market list: ${e.message}`), { status: 502 });
  }
}
const universe = async (id) => (await loadUniverse(id)).body;

// ---------------------------------------------------------------------------
// Stock screener (lib/screener.mjs): Yahoo quote data for the largest US stocks (or another
// market's, from the heatmap's lists), plus
// trend metrics (RSI, momentum, moving-average crosses) from a year of daily closes,
// computed in the background and kept for a few hours.
// ---------------------------------------------------------------------------

const SCREENER_SIZE = 3000; // stocks covered, largest by market cap
const TECH_SIZE = 1500; // how many of them get the trend metrics
const TECH_TTL = 6 * 3600 * 1000;
const ADR_TTL = 12 * 3600 * 1000;
const ADR_CONCURRENCY = 4;
const ADR_BATCH_SIZE = 300;
const REPLAY_ADR_CACHE_SIZE = 200;
const QUOTE_FIELDS = [
  'shortName', 'regularMarketPrice', 'regularMarketChangePercent', 'regularMarketVolume', 'regularMarketOpen',
  'regularMarketDayHigh', 'regularMarketDayLow', 'regularMarketTime', 'exchangeTimezoneName', 'gmtOffSetMilliseconds',
  'regularMarketPreviousClose', 'averageDailyVolume10Day', 'averageDailyVolume3Month', 'marketCap', 'fiftyDayAverage',
  'twoHundredDayAverage', 'fiftyTwoWeekHigh', 'fiftyTwoWeekLow', 'fiftyTwoWeekChangePercent', 'trailingPE',
  'earningsTimestamp', 'earningsTimestampStart', 'earningsTimestampEnd', 'isEarningsDateEstimate',
  'averageAnalystRating', 'preMarketChangePercent', 'postMarketChangePercent', 'marketState',
].join(',');

// Yahoo's quote endpoint needs a session cookie and a "crumb" token, fetched the way a browser does.
let yahooSession = null;
async function getYahooSession(force = false) {
  if (!force && yahooSession && Date.now() - yahooSession.t < 6 * 3600 * 1000) return yahooSession;
  const r = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  const cookie = (r.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  if (!cookie) throw new Error('No Yahoo session');
  const c = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: { 'User-Agent': UA, Cookie: cookie }, signal: AbortSignal.timeout(10000),
  });
  const crumb = (await c.text()).trim();
  if (!c.ok || !crumb || crumb.length > 40 || /[<{\s]/.test(crumb)) throw new Error('No Yahoo crumb');
  yahooSession = { cookie, crumb, t: Date.now() };
  return yahooSession;
}

async function yahooQuoteBatch(symbols, retry = true) {
  const sess = await getYahooSession();
  const q = new URLSearchParams({ symbols: symbols.join(','), fields: QUOTE_FIELDS, crumb: sess.crumb });
  const r = await fetch(`https://query1.finance.yahoo.com/v7/finance/quote?${q}`, {
    headers: { 'User-Agent': UA, Cookie: sess.cookie }, signal: AbortSignal.timeout(15000),
  });
  if ((r.status === 401 || r.status === 403) && retry) { await getYahooSession(true); return yahooQuoteBatch(symbols, false); }
  if (!r.ok) throw new Error(`Yahoo quotes HTTP ${r.status}`);
  return (await r.json()).quoteResponse?.result || [];
}

const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
async function mapLimit(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}

async function usScreenerUniverse() {
  const { rows: all } = await loadUniverse('us-stocks');
  return all.filter((r) => r.m > 0 && r.p > 0).sort((a, b) => b.m - a.m).slice(0, SCREENER_SIZE);
}

const quoteCaches = new Map(); // market -> { t, map, ok }
async function screenerQuotes(market, symbols) {
  const hit = quoteCaches.get(market);
  if (hit && Date.now() - hit.t < 60000) return hit;
  const map = new Map();
  await mapLimit(chunks(symbols, 200), 3, async (batch) => {
    try { for (const q of await yahooQuoteBatch(batch)) map.set(q.symbol, q); } catch { /* leave these out */ }
  });
  if (!map.size && hit?.map.size) return { ...hit, ok: false }; // keep last good display, not live strategy data
  const entry = { t: Date.now(), map, ok: map.size > 0 };
  quoteCaches.set(market, entry);
  return entry;
}

const techCache = new Map(); // symbol -> { t, tech }
const techJobs = new Map(); // market -> its running job (each market's metrics fill in on their own)
let adrStore = new AdrStore({ load: fetchAdrRatios, ttl: ADR_TTL });
let adrWarmJob = null;
const replayAdrCache = new Map();
function refreshTechnicals(market, symbols) {
  if (techJobs.has(market)) return;
  const stale = symbols.filter((sym) => !(techCache.get(sym)?.t > Date.now() - TECH_TTL));
  if (!stale.length) return;
  techJobs.set(market, mapLimit(chunks(stale, 20), 2, async (batch) => {
    for (const host of YAHOO_HOSTS) {
      try {
        const r = await fetch(`https://${host}/v7/finance/spark?symbols=${encodeURIComponent(batch.join(','))}&range=1y&interval=1d`, {
          headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000),
        });
        if (!r.ok) continue;
        for (const x of (await r.json()).spark?.result || []) {
          const closes = x.response?.[0]?.indicators?.quote?.[0]?.close || [];
          techCache.set(x.symbol, { t: Date.now(), tech: technicals(closes) });
        }
        return;
      } catch { /* try the other host */ }
    }
  }).finally(() => { techJobs.delete(market); }));
}

const tradingSnapshotCache = new Map();

const dayFormatters = new Map();
function dayInZone(t, zone) {
  try {
    const key = zone || 'UTC';
    let fmt = dayFormatters.get(key);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: key, year: 'numeric', month: '2-digit', day: '2-digit',
      });
      dayFormatters.set(key, fmt);
    }
    const parts = fmt.formatToParts(new Date(t * 1000));
    const get = (type) => parts.find((p) => p.type === type)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return new Date(t * 1000).toISOString().slice(0, 10);
  }
}

async function fetchAdrRatios(symbol, { from = null, to = null } = {}) {
  const q = new URLSearchParams({ interval: '1d', includePrePost: 'false' });
  if (Number.isFinite(from) && Number.isFinite(to)) {
    q.set('period1', String(Math.floor(from)));
    q.set('period2', String(Math.ceil(to)));
  } else {
    q.set('range', '1y');
  }
  // AdrStore is the cache for these bars. Do not put thousands of per-symbol histories in the
  // shared Yahoo cache used by the chart itself.
  const json = await yahooGet(`/v8/finance/chart/${encodeURIComponent(symbol)}?${q}`, 0);
  const result = json?.chart?.result?.[0];
  const quote = result?.indicators?.quote?.[0];
  if (!result || !quote) throw new Error('No ADR history');
  const times = result.timestamp || [];
  const zone = result.meta?.exchangeTimezoneName || null;
  const off = result.meta?.gmtoffset || 0;
  const rows = [];
  for (let i = 0; i < times.length; i++) {
    const high = quote.high?.[i], low = quote.low?.[i];
    if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0) continue;
    const local = times[i] + offsetAt(zone, times[i], off);
    rows.push({ date: new Date(local * 1000).toISOString().slice(0, 10), ratio: high / low, low, open: quote.open?.[i], close: quote.close?.[i], volume: quote.volume?.[i], dv: dollarVolume(quote.close?.[i], quote.volume?.[i]) });
  }
  return rows;
}

function quoteAdrPoint(q) {
  const high = q?.regularMarketDayHigh, low = q?.regularMarketDayLow, t = q?.regularMarketTime;
  if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0 || !Number.isFinite(t)) return null;
  const off = Number.isFinite(q.gmtOffSetMilliseconds) ? q.gmtOffSetMilliseconds / 1000 : null;
  const date = off == null ? dayInZone(t, q.exchangeTimezoneName)
    : new Date((t + off) * 1000).toISOString().slice(0, 10);
  return { date, ratio: high / low, low, open: q.regularMarketOpen, close: q.regularMarketPrice, volume: q.regularMarketVolume, dv: dollarVolume(q.regularMarketPrice, q.regularMarketVolume) };
}

function refreshAdr(symbols) {
  if (adrWarmJob) return;
  // One bounded chunk per screener refresh. Closing the screener therefore stops the warm-up after
  // at most this chunk instead of leaving thousands of Yahoo requests running behind the charts.
  const stale = symbols.filter((symbol) => adrStore.needsRefresh(symbol)).slice(0, ADR_BATCH_SIZE);
  if (!stale.length) return;
  adrWarmJob = mapLimit(stale, ADR_CONCURRENCY, async (symbol) => {
    await adrStore.get(symbol).catch(() => null);
  }).then(() => adrStore.write()).finally(() => { adrWarmJob = null; });
}

async function replayAdrBase(symbol, date) {
  const key = `${symbol}|${date}`;
  const hit = replayAdrCache.get(key);
  if (hit) {
    replayAdrCache.delete(key);
    replayAdrCache.set(key, hit);
    return hit;
  }

  let prior = adrStore.peek(symbol).filter((row) => row.date < date);
  // A recent replay can be covered by the persistent cache, but only after its TTL check: a cache
  // written during yesterday's session must not turn yesterday's partial range into today's H1/L1.
  if (prior.length >= 20 && !adrStore.isFresh(symbol)) {
    await adrStore.get(symbol).catch(() => null);
    prior = adrStore.peek(symbol).filter((row) => row.date < date);
  }
  if (prior.length < 20) {
    const center = Date.parse(`${date}T12:00:00Z`) / 1000;
    prior = (await fetchAdrRatios(symbol, { from: center - 180 * DAY, to: center + 2 * DAY }))
      .filter((row) => row.date < date);
  }
  prior = prior.slice(-20);
  replayAdrCache.set(key, prior);
  if (replayAdrCache.size > REPLAY_ADR_CACHE_SIZE) replayAdrCache.delete(replayAdrCache.keys().next().value);
  return prior;
}

async function replayAdr(symbol, date, includeCurrent = false) {
  const cutoff = Date.parse(`${date}T00:00:00Z`) / 1000 + (includeCurrent ? DAY : 0);
  const cached = replayScreenerData.dailyBefore(symbol, cutoff, 20);
  const value = adr(cached.map((b) => b.high), cached.map((b) => b.low), 20);
  if (Number.isFinite(value)) return value;

  const cutoffDate = includeCurrent
    ? new Date((cutoff) * 1000).toISOString().slice(0, 10)
    : date;
  await adrStore.read();
  return adrFromRatios(await replayAdrBase(symbol, cutoffDate));
}

async function tradingSnapshot(symbol) {
  const hit = tradingSnapshotCache.get(symbol);
  if (hit && Date.now() - hit.t < 60000) return hit.body;

  const [quoteRes, adrRes] = await Promise.allSettled([
    yahooQuoteBatch([symbol]),
    adrStore.get(symbol),
  ]);
  const q = quoteRes.status === 'fulfilled' ? quoteRes.value[0] || {} : {};
  const ratios = adrRes.status === 'fulfilled' ? adrRes.value : adrStore.peek(symbol);
  const adrValue = adrFromRatios(ratios, quoteAdrPoint(q));
  const nowSec = Date.now() / 1000;
  const todayUtc = Math.floor(nowSec / DAY) * DAY;
  const earningsCandidates = [q.earningsTimestampStart, q.earningsTimestampEnd, q.earningsTimestamp]
    .filter((t) => Number.isFinite(t) && t >= todayUtc)
    .sort((a, b) => a - b);
  const earningsT = earningsCandidates[0] ?? null;
  const body = {
    symbol,
    adr: adrValue,
    price: Number.isFinite(q.regularMarketPrice) ? q.regularMarketPrice : null,
    dayLow: Number.isFinite(q.regularMarketDayLow) ? q.regularMarketDayLow : null,
    marketCap: Number.isFinite(q.marketCap) ? q.marketCap : null,
    earnings: earningsT == null ? null : {
      t: earningsT,
      start: Number.isFinite(q.earningsTimestampStart) ? q.earningsTimestampStart : null,
      end: Number.isFinite(q.earningsTimestampEnd) ? q.earningsTimestampEnd : null,
      estimated: typeof q.isEarningsDateEstimate === 'boolean' ? q.isEarningsDateEstimate : null,
    },
  };
  if (!Number.isFinite(body.price) && !Number.isFinite(body.adr) && !Number.isFinite(body.marketCap) && hit) return hit.body;
  tradingSnapshotCache.set(symbol, { t: Date.now(), body });
  if (tradingSnapshotCache.size > 500) tradingSnapshotCache.delete(tradingSnapshotCache.keys().next().value);
  return body;
}

/** The screener's markets: 'us' (Nasdaq's full list), or a stock market of the heatmap (its largest companies). */
const isScreenerMarket = (m) => m === 'us' || (Object.hasOwn(HEATMAP_MARKETS, m) && m !== 'crypto');

const REPLAY_SCREENER_CACHE_SIZE = 32;
const replayScreenerCache = new Map();
const replayScreenerJobs = new Map();
const replayScreenerData = new ReplayScreenerData();
let replayScreenerUniverse = null;
let replayScreenerUniverseJob = null;
let replayScreenerSeq = 0;

function cacheReplayScreener(key, body) {
  if (replayScreenerCache.has(key)) replayScreenerCache.delete(key);
  replayScreenerCache.set(key, body);
  while (replayScreenerCache.size > REPLAY_SCREENER_CACHE_SIZE) {
    replayScreenerCache.delete(replayScreenerCache.keys().next().value);
  }
}

async function stableReplayUniverse() {
  if (replayScreenerUniverse) return replayScreenerUniverse;
  if (!replayScreenerUniverseJob) {
    replayScreenerUniverseJob = usScreenerUniverse()
      .then((rows) => { replayScreenerUniverse = rows; return rows; })
      .finally(() => { replayScreenerUniverseJob = null; });
  }
  return replayScreenerUniverseJob;
}

async function screenerReplay({ mode, date = null, at = null, resolution = '5m' }) {
  const day = mode === 'eod' ? date : dayInZone(at, 'America/New_York');
  const point = mode === 'eod'
    ? { key: `${day}:eod`, at: null, granularity: 'eod' }
    : replayPoint(day, at, resolution);
  const seq = ++replayScreenerSeq;

  const hit = replayScreenerCache.get(point.key);
  if (hit) {
    replayScreenerCache.delete(point.key);
    replayScreenerCache.set(point.key, hit);
    return hit;
  }

  const pending = replayScreenerJobs.get(point.key);
  if (pending) {
    // The newest request for the same bucket owns this shared job. Older callers may have closed,
    // but the work is still exactly what the newest caller needs.
    pending.seq = seq;
    return pending.promise;
  }

  const job = { seq, promise: null };
  job.promise = (async () => {
    if (!history) throw Object.assign(new Error('Downloaded history is required for screener replay'), { status: 409 });
    await history.ready;
    const keys = history.settings.alpaca;
    if (!keys) throw Object.assign(new Error('Alpaca key is required for screener replay'), { status: 409 });

    const universe = await stableReplayUniverse();
    const data = await replayScreenerData.load(universe, keys, day, { mode, at, resolution });

    // Rapid replay stepping can leave several old HTTP handlers waiting on the same day load.
    // Only the newest point should spend CPU rebuilding ~3,000 rows and gzipping the result.
    if (job.seq !== replayScreenerSeq) {
      throw Object.assign(new Error('Superseded replay snapshot'), { code: 'replay-superseded' });
    }

    const built = buildReplayScreener(universe, data.dailyBars, data.point.at ?? data.before, {
      before: data.before,
      intraday: data.intraday,
    });
    const body = gzipSync(JSON.stringify({
      updated: Date.now(),
      market: 'us',
      replay: true,
      source: 'alpaca',
      snapshotAt: data.point.at,
      snapshotDate: day,
      completedDate: built.snapshotDate,
      granularity: data.point.granularity,
      resolution: mode === 'intraday' ? resolution : null,
      fx: null,
      capCur: 'USD',
      limited: false,
      tech: { done: built.rows.length, total: built.rows.length },
      adrBusy: false,
      insights: built.insights,
      rows: built.rows,
    }));
    cacheReplayScreener(point.key, body);
    return body;
  })().finally(() => {
    if (replayScreenerJobs.get(point.key) === job) replayScreenerJobs.delete(point.key);
  });

  replayScreenerJobs.set(point.key, job);
  return job.promise;
}

const screenerCache = new Map(); // market -> { t, body }
async function screener(market = 'us') {
  const hit = screenerCache.get(market);
  if (hit && Date.now() - hit.t < 30000) return hit.body;
  let top, money = {};
  if (market === 'us') {
    top = await usScreenerUniverse();
  } else {
    const list = await marketStocks(market, { getYahooSession, getUsCountries });
    top = list.rows;
    // Prices and caps stay in the market's currency; fx (dollars per unit) lets the size filter work in dollars.
    money = { cur: list.cur, capCur: list.capCur, fx: (await fxRates())[list.capCur] ?? null };
  }
  const symbols = top.map((r) => r.s);
  refreshTechnicals(market, symbols.slice(0, TECH_SIZE));
  if (market === 'us') {
    await adrStore.read();
    refreshAdr(symbols);
  }
  const quotes = await screenerQuotes(market, symbols);
  const now = Date.now() / 1000;
  const rows = top.map((b) => {
    const quote = quotes.map.get(b.s);
    const row = buildRow(b, quote, techCache.get(b.s)?.tech, now);
    if (market === 'us') {
      const current = quoteAdrPoint(quote);
      const series = adrStore.peek(b.s);
      // Never use a cached later session for an earlier regular-session quote.
      row.adr = adrFromRatios((current ? series.filter(b => b.date < current.date) : series).slice(-20), current, 20, 6);
      const visible = quotes.ok ? liveDailyRows(series, current, quote?.regularMarketPreviousClose) : [];
      if (!quotes.ok) row.dv = row.pre = row.av10 = null;
      // All strategy-specific daily metrics share one dated OHLCV history, not a second spark series.
      // Keep ordinary return columns on the existing technical feed until the dated history is ready.
      row.ema9 = row.ema21 = row.ema50 = null;
      if (visible.length) {
        const closes = visible.map(b => b.close);
        if (closes.every(Number.isFinite)) Object.assign(row, momentumTechnicals(closes));
        Object.assign(row, dailyActivity(visible), lowMomentum(visible, current.close));
      }
    } else row.adr = null;
    if (market !== 'us' && b.n) row.n = b.n; // the list's full names (Yahoo's short ones abroad are often cut or in capitals)
    return row;
  });
  const info = insights(rows);
  for (const r of rows) { delete r.sma50; delete r.sma200; delete r.hi52; delete r.lo52; delete r.hi20; delete r.lo20; }
  const techTotal = Math.min(TECH_SIZE, symbols.length);
  const body = gzipSync(JSON.stringify({
    updated: Date.now(),
    market,
    ...money,
    limited: !quotes.ok, // only the basic list data (Yahoo's quote data was unavailable)
    tech: { done: symbols.slice(0, techTotal).filter((sym) => techCache.has(sym)).length, total: techTotal },
    adrBusy: market === 'us' && !!adrWarmJob,
    insights: info,
    rows,
  }));
  screenerCache.set(market, { t: Date.now(), body });
  return body;
}

// ---------------------------------------------------------------------------
// News and calendar (lib/news.mjs, lib/calendar.mjs, lib/markets.mjs): headlines from public RSS
// feeds ranked by how "hot" they are, for the US and other regions, plus economic releases for
// about 60 countries, Fed decisions and earnings in 18 stock markets. Nothing is fetched unless
// the News panel asks for it.
// ---------------------------------------------------------------------------

const NEWS_FEEDS = [
  { id: 'cnbc-top', region: 'us', source: 'CNBC', url: 'https://www.cnbc.com/id/100003114/device/rss/rss.html', weight: 1.1 },
  { id: 'cnbc-markets', region: 'us', source: 'CNBC', url: 'https://www.cnbc.com/id/20910258/device/rss/rss.html', weight: 1.1 },
  { id: 'cnbc-earnings', region: 'us', source: 'CNBC', url: 'https://www.cnbc.com/id/15839135/device/rss/rss.html', weight: 1.1, topic: 'earnings' },
  { id: 'marketwatch', region: 'us', source: 'MarketWatch', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories', weight: 1 },
  { id: 'nasdaq', region: 'us', source: 'Nasdaq', url: 'https://www.nasdaq.com/feed/rssoutbound?category=Markets', weight: 0.8 },
  { id: 'investing', region: 'us', source: 'Investing.com', url: 'https://www.investing.com/rss/news.rss', weight: 1 },
  { id: 'investing-stocks', region: 'us', source: 'Investing.com', url: 'https://www.investing.com/rss/news_25.rss', weight: 1 },
  { id: 'seekingalpha', region: 'us', source: 'Seeking Alpha', url: 'https://seekingalpha.com/market_currents.xml', weight: 0.9, tickerCategories: true },
  { id: 'benzinga', region: 'us', source: 'Benzinga', url: 'https://www.benzinga.com/feed', weight: 0.9 },
  { id: 'coindesk', region: 'us', source: 'CoinDesk', url: 'https://www.coindesk.com/arc/outboundfeeds/rss/', weight: 0.9, topic: 'crypto' },
  { id: 'cointelegraph', region: 'us', source: 'Cointelegraph', url: 'https://cointelegraph.com/rss', weight: 0.8, topic: 'crypto' },
  { id: 'fed', region: 'us', source: 'Federal Reserve', url: 'https://www.federalreserve.gov/feeds/press_all.xml', weight: 1.4, topic: 'economy' },
  // United Kingdom
  { id: 'ft-markets', region: 'gb', source: 'Financial Times', url: 'https://www.ft.com/markets?format=rss', weight: 1.1 },
  { id: 'guardian-business', region: 'gb', source: 'The Guardian', url: 'https://www.theguardian.com/uk/business/rss', weight: 1 },
  { id: 'bbc-business', region: 'gb', source: 'BBC', url: 'https://feeds.bbci.co.uk/news/business/rss.xml', weight: 1 },
  { id: 'cityam', region: 'gb', source: 'City A.M.', url: 'https://www.cityam.com/feed/', weight: 0.9 },
  { id: 'sky-business', region: 'gb', source: 'Sky News', url: 'https://feeds.skynews.com/feeds/rss/business.xml', weight: 0.9 },
  { id: 'thisismoney', region: 'gb', source: 'This is Money', url: 'https://www.thisismoney.co.uk/money/markets/index.rss', weight: 0.8 },
  { id: 'boe', region: 'gb', source: 'Bank of England', url: 'https://www.bankofengland.co.uk/rss/news', weight: 1.2, topic: 'economy' },
  // Europe
  { id: 'ft-europe', region: 'eu', source: 'Financial Times', url: 'https://www.ft.com/europe?format=rss', weight: 1.1 },
  { id: 'cnbc-europe', region: 'eu', source: 'CNBC', url: 'https://www.cnbc.com/id/19794221/device/rss/rss.html', weight: 1.1 },
  { id: 'irishtimes-business', region: 'eu', source: 'The Irish Times', url: 'https://www.irishtimes.com/arc/outboundfeeds/feed-business/?outputType=xml', weight: 0.8 },
  { id: 'euronews-business', region: 'eu', source: 'Euronews', url: 'https://www.euronews.com/rss?level=vertical&name=business', weight: 0.9 },
  { id: 'dw-business', region: 'eu', source: 'DW', url: 'https://rss.dw.com/rdf/rss-en-bus', weight: 0.9 },
  { id: 'ecb', region: 'eu', source: 'European Central Bank', url: 'https://www.ecb.europa.eu/rss/press.html', weight: 1.2, topic: 'economy' },
  // Asia
  { id: 'cnbc-asia', region: 'asia', source: 'CNBC', url: 'https://www.cnbc.com/id/19832390/device/rss/rss.html', weight: 1.1 },
  { id: 'scmp-business', region: 'asia', source: 'SCMP', url: 'https://www.scmp.com/rss/92/feed', weight: 1 },
  { id: 'scmp-markets', region: 'asia', source: 'SCMP', url: 'https://www.scmp.com/rss/12/feed', weight: 1 },
  { id: 'straitstimes-business', region: 'asia', source: 'The Straits Times', url: 'https://www.straitstimes.com/news/business/rss.xml', weight: 0.9 },
  { id: 'japantoday-business', region: 'asia', source: 'Japan Today', url: 'https://japantoday.com/category/business/feed', weight: 0.8 },
  { id: 'boj', region: 'asia', source: 'Bank of Japan', url: 'https://www.boj.or.jp/en/rss/whatsnew.xml', weight: 1, topic: 'economy' },
  // India
  { id: 'et-markets', region: 'in', source: 'The Economic Times', url: 'https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms', weight: 1 },
  { id: 'mint-markets', region: 'in', source: 'Mint', url: 'https://www.livemint.com/rss/markets', weight: 1 },
  { id: 'bs-markets', region: 'in', source: 'Business Standard', url: 'https://www.business-standard.com/rss/markets-106.rss', weight: 1 },
  // Canada
  { id: 'globe-business', region: 'ca', source: 'The Globe and Mail', url: 'https://www.theglobeandmail.com/arc/outboundfeeds/rss/category/business/', weight: 1 },
  { id: 'cbc-business', region: 'ca', source: 'CBC', url: 'https://www.cbc.ca/webfeed/rss/rss-business', weight: 1 },
  { id: 'boc', region: 'ca', source: 'Bank of Canada', url: 'https://www.bankofcanada.ca/content_type/press-releases/feed/', weight: 1.2, topic: 'economy' },
  // Australia
  { id: 'abc-business', region: 'au', source: 'ABC News', url: 'https://www.abc.net.au/news/feed/51892/rss.xml', weight: 1 },
  { id: 'smh-business', region: 'au', source: 'The Sydney Morning Herald', url: 'https://www.smh.com.au/rss/business.xml', weight: 1 },
  { id: 'rba', region: 'au', source: 'Reserve Bank of Australia', url: 'https://www.rba.gov.au/rss/rss-cb-media-releases.xml', weight: 1.2, topic: 'economy' },
  // Worldwide (in "World", next to every region's feeds)
  { id: 'bloomberg-markets', region: 'world', source: 'Bloomberg', url: 'https://feeds.bloomberg.com/markets/news.rss', weight: 1.2 },
  { id: 'bloomberg-economics', region: 'world', source: 'Bloomberg', url: 'https://feeds.bloomberg.com/economics/news.rss', weight: 1.2, topic: 'economy' },
  { id: 'cnbc-world', region: 'world', source: 'CNBC', url: 'https://www.cnbc.com/id/100727362/device/rss/rss.html', weight: 1.1 },
  { id: 'investing-world', region: 'world', source: 'Investing.com', url: 'https://www.investing.com/rss/news_287.rss', weight: 1 },
  { id: 'investing-economy', region: 'world', source: 'Investing.com', url: 'https://www.investing.com/rss/news_14.rss', weight: 1, topic: 'economy' },
  { id: 'fxstreet', region: 'world', source: 'FXStreet', url: 'https://www.fxstreet.com/rss/news', weight: 0.8 },
];

/**
 * News regions: their feeds (above), the stock markets whose companies their headlines are
 * tagged with (lib/markets.mjs), and the country of Yahoo's "trending" list to show.
 */
const NEWS_REGIONS = {
  world: { markets: MARKET_ORDER, trending: 'US' },
  us: { markets: [], trending: 'US' },
  gb: { markets: ['GB'], trending: 'GB' },
  eu: { markets: ['DE', 'FR', 'NL', 'IT', 'ES', 'CH', 'SE'], trending: 'DE' },
  asia: { markets: ['JP', 'HK', 'CN', 'KR', 'TW'], trending: 'HK' },
  in: { markets: ['IN'], trending: 'IN' },
  ca: { markets: ['CA'], trending: 'CA' },
  au: { markets: ['AU'], trending: 'AU' },
};

/** The news region a chart symbol trades in: "HSBA.L" → 'gb', "NVDA" → 'us'. */
const SUFFIX_REGION = { L: 'gb', DE: 'eu', F: 'eu', PA: 'eu', AS: 'eu', MI: 'eu', MC: 'eu', SW: 'eu', ST: 'eu', T: 'asia', HK: 'asia', SS: 'asia',
  SZ: 'asia', KS: 'asia', KQ: 'asia', TW: 'asia', TWO: 'asia', NS: 'in', BO: 'in', TO: 'ca', V: 'ca', AX: 'au' };
const symbolRegion = (symbol) => SUFFIX_REGION[/\.([A-Z]+)$/.exec(symbol)?.[1]] || 'us';
const FEEDS_BY_ID = Object.fromEntries(NEWS_FEEDS.map((f) => [f.id, f]));
const FEED_TTL = 60 * 1000;
const feedCache = new Map(); // id -> { t, items, etag, modified, error }

async function fetchFeed(feed) {
  const hit = feedCache.get(feed.id);
  if (hit && Date.now() - hit.t < FEED_TTL) return hit;
  const headers = { 'User-Agent': UA, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*' };
  if (hit?.etag) headers['If-None-Match'] = hit.etag;
  if (hit?.modified) headers['If-Modified-Since'] = hit.modified;
  try {
    const r = await siteFetch(feed.url, { headers, signal: AbortSignal.timeout(8000) });
    if (r.status === 304 && hit) { hit.t = Date.now(); delete hit.error; return hit; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const entry = { t: Date.now(), items: parseFeed(await r.text(), feed), etag: r.headers.get('etag'), modified: r.headers.get('last-modified') };
    feedCache.set(feed.id, entry);
    return entry;
  } catch (e) {
    // Keep the last good headlines; try again after FEED_TTL.
    const entry = { items: [], ...hit, t: Date.now(), error: e.message };
    feedCache.set(feed.id, entry);
    return entry;
  }
}

// Dollars per unit of each currency, for comparing company sizes across markets.
let fxCache = { t: 0, rates: { ...FX_FALLBACK } };
async function fxRates() {
  if (Date.now() - fxCache.t < 3600 * 1000) return fxCache.rates;
  try {
    const rates = { ...fxCache.rates };
    for (const q of await yahooQuoteBatch(Object.keys(FX_FALLBACK).map((c) => `${c}USD=X`))) {
      if (q.regularMarketPrice > 0) rates[q.symbol.slice(0, 3)] = q.regularMarketPrice;
    }
    fxCache = { t: Date.now(), rates };
  } catch { fxCache.t = Date.now() - 55 * 60 * 1000; } // try again in 5 minutes
  return fxCache.rates;
}

// Company → country of its US listings (Nasdaq's list), to spot foreign companies' lines abroad.
let usCo = { t: 0, map: null };
async function getUsCountries() {
  try {
    const u = await loadUniverse('us-stocks');
    if (usCo.t !== u.t) usCo = { t: u.t, map: usCountries(u.rows) };
  } catch { /* can't tell; keep every listing */ }
  return usCo.map;
}

// Yahoo's stock screener (POST form), largest companies first.
async function yahooScreenerQuery(query, retry = true) {
  const sess = await getYahooSession();
  const r = await fetch(`https://query1.finance.yahoo.com/v1/finance/screener?lang=en-US&region=US&formatted=false&crumb=${encodeURIComponent(sess.crumb)}`, {
    method: 'POST',
    headers: { 'User-Agent': UA, Cookie: sess.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ size: 250, offset: 0, sortField: 'intradaymarketcap', sortType: 'DESC', quoteType: 'EQUITY', query, userId: '', userIdType: 'guid' }),
    signal: AbortSignal.timeout(15000),
  });
  if ((r.status === 401 || r.status === 403) && retry) { await getYahooSession(true); return yahooScreenerQuery(query, false); }
  if (!r.ok) throw new Error(`Yahoo screener HTTP ${r.status}`);
  return (await r.json()).finance?.result?.[0]?.quotes || [];
}
const onExchanges = (ex) => (ex.length > 1
  ? { operator: 'or', operands: ex.map((e) => ({ operator: 'eq', operands: ['exchange', e] })) }
  : { operator: 'eq', operands: ['exchange', ex[0]] });

/** A market's largest companies (its own, not foreign companies' lines there), kept for 12 hours. */
const listingCache = new Map(); // market code -> { t, rows }
async function marketListings(code) {
  const hit = listingCache.get(code);
  if (hit && Date.now() - hit.t < 12 * 3600 * 1000) return hit.rows;
  try {
    const [quotes, fx, us] = await Promise.all([yahooScreenerQuery(onExchanges(MARKETS[code].ex)), fxRates(), getUsCountries()]);
    const rows = shapeListings(quotes, code, { fx, us }).slice(0, 200);
    listingCache.set(code, { t: Date.now(), rows });
    return rows;
  } catch {
    const rows = hit?.rows || [];
    listingCache.set(code, { t: Date.now() - 11 * 3600 * 1000, rows }); // try again in an hour
    return rows;
  }
}

/** The company-name matcher for a news region: US companies plus the region's own. Rebuilt every 10 minutes. */
const nameIndexes = new Map(); // region -> { t, index }
async function getNameIndex(region = 'us') {
  const hit = nameIndexes.get(region);
  if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.index;
  let rows = null;
  try { rows = (await loadUniverse('us-stocks')).rows; } catch { /* tag tickers without US company names */ }
  const markets = NEWS_REGIONS[region]?.markets || [];
  const byCode = {};
  await mapLimit(markets, 4, async (code) => { byCode[code] = await marketListings(code); });
  const local = markets.length ? mergeMarkets(byCode, await getUsCountries()) : [];
  const index = rows || local.length ? buildNameIndex(rows || [], { local }) : hit?.index || null;
  nameIndexes.set(region, { t: rows ? Date.now() : Date.now() - 9 * 60 * 1000, index });
  return index;
}

async function yahooTrending(country = 'US') {
  try {
    const j = await yahooGet(`/v1/finance/trending/${country}?count=25`, 5 * 60 * 1000);
    return (j.finance?.result?.[0]?.quotes || []).map((q) => q.symbol).filter(Boolean);
  } catch { return []; }
}

const cryptoBySymbol = Object.fromEntries(Object.entries(CRYPTO).map(([k, v]) => [v.quote, k]));
const sessionChange = (q, fx) => {
  if (!q) return { c: null, session: null, m: null };
  const m = quoteCapUsd(q, fx) || null;
  if (q.marketState === 'PRE' && Number.isFinite(q.preMarketChangePercent)) return { c: q.preMarketChangePercent, session: 'pre', m };
  return { c: Number.isFinite(q.regularMarketChangePercent) ? q.regularMarketChangePercent : null, session: null, m };
};

// The day's move for each ticker (stocks: Yahoo symbols; crypto: "BTC" etc.), reusing the
// screener's quotes when they're fresh. Returns { TICKER: { full, c, session, m (market cap in dollars) } }.
const moveCache = new Map(); // yahoo symbol -> { t, q }
async function tickerMoves(tickers) {
  const fx = await fxRates();
  const yahoo = (s) => CRYPTO[s]?.quote || s;
  const now = Date.now();
  // A fresh screener quote from any market it has scanned, else a recent one of our own.
  const screened = (s) => { for (const c of quoteCaches.values()) if (now - c.t < 120000 && c.map.has(s)) return c.map.get(s); return null; };
  const fresh = (s) => screened(s) || (now - (moveCache.get(s)?.t || 0) < 60000 && moveCache.get(s).q);
  const missing = [...new Set(tickers.map(yahoo))].filter((s) => !fresh(s));
  await mapLimit(chunks(missing, 150), 2, async (batch) => {
    try { for (const q of await yahooQuoteBatch(batch)) moveCache.set(q.symbol, { t: Date.now(), q }); } catch { /* no move data for these */ }
  });
  const out = {};
  for (const s of tickers) out[s] = { full: CRYPTO[s]?.full || `YAHOO:${s}`, ...sessionChange(fresh(yahoo(s)) || moveCache.get(yahoo(s))?.q, fx) };
  return out;
}

async function yahooSymbolNews(symbol) {
  const q = CRYPTO[symbol]?.quote || symbol;
  const params = new URLSearchParams({ q, quotesCount: '0', newsCount: '25', listsCount: '0' });
  const j = await yahooGet(`/v1/finance/search?${params}`, 60000);
  return (j.news || []).filter((n) => n.title && /^https?:\/\//.test(n.link || '') && n.providerPublishTime).map((n) => ({
    title: n.title, link: n.link, t: n.providerPublishTime, source: n.publisher || 'Yahoo Finance', feed: 'yahoo', cats: [],
    tickers: [...new Set([symbol, ...(n.relatedTickers || []).map((s) => cryptoBySymbol[s] || s)])],
  }));
}

/**
 * Ranked stories from a region's feeds ('world': all of them), or (symbol) the latest news about
 * one stock or coin from every feed.
 * { updated, region, symbol, stories, trending, quotes: { TICKER: { full, c, session } }, feeds: { ok, total } }
 */
const newsCache = new Map(); // region -> { t, body }
async function news(symbol = '', region = 'us') {
  const hit = !symbol && newsCache.get(region);
  if (hit && Date.now() - hit.t < 20000) return hit.body;
  const feeds = symbol || region === 'world' ? NEWS_FEEDS : NEWS_FEEDS.filter((f) => f.region === region);
  const [entries, index, trendingRaw, own] = await Promise.all([
    Promise.all(feeds.map(fetchFeed)), getNameIndex(symbol ? symbolRegion(symbol) : region),
    symbol ? [] : yahooTrending(NEWS_REGIONS[region].trending), symbol ? yahooSymbolNews(symbol).catch(() => []) : [],
  ]);
  const now = Math.floor(Date.now() / 1000);
  const known = (s) => !!CRYPTO[s] || !!index?.tickers.has(s);
  const trending = trendingRaw.map((s) => cryptoBySymbol[s] || s).filter(known).slice(0, 12);
  const items = [...entries.flatMap((e) => e.items), ...own.map((x) => ({ ...x, tickers: x.tickers.filter((s) => s === symbol || known(s)) }))];
  let stories = buildStories(items, { now, index, feeds: FEEDS_BY_ID, maxAgeH: symbol ? 24 * 7 : 36 });
  if (symbol) stories = stories.filter((s) => s.tickers.includes(symbol));
  stories = stories.slice(0, 400);
  const tickers = [...new Set([...stories.flatMap((s) => s.tickers), ...trending])];
  const quotes = await tickerMoves(tickers);
  const moves = Object.fromEntries(Object.entries(quotes).map(([s, q]) => [s, q.c]));
  const caps = Object.fromEntries(Object.entries(quotes).map(([s, q]) => [s, q.m]));
  stories = rankStories(stories, { now, moves, caps, trending: new Set(trending) });
  if (symbol) stories.sort((a, b) => b.t - a.t);
  stories = stories.slice(0, 200);
  const used = new Set([...stories.flatMap((s) => s.tickers), ...trending]);
  const body = {
    updated: Date.now(),
    region: symbol ? null : region,
    symbol: symbol || null,
    stories,
    trending,
    quotes: Object.fromEntries(Object.entries(quotes).filter(([s]) => used.has(s)).map(([s, { m, ...q }]) => [s, q])),
    feeds: { ok: entries.filter((e) => !e.error).length, total: feeds.length },
  };
  if (!symbol) newsCache.set(region, { t: Date.now(), body });
  return body;
}

// Yahoo's calendar data (the same that powers its earnings and economic calendars).
async function yahooCalendar(entityIdType, includeFields, operands, sortField, sortType, offset = 0, retry = true) {
  const sess = await getYahooSession();
  const r = await fetch(`https://query1.finance.yahoo.com/v1/finance/visualization?lang=en-US&region=US&crumb=${encodeURIComponent(sess.crumb)}`, {
    method: 'POST',
    headers: { 'User-Agent': UA, Cookie: sess.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ entityIdType, includeFields, sortField, sortType, offset, size: 250, query: { operator: 'and', operands } }),
    signal: AbortSignal.timeout(15000),
  });
  if ((r.status === 401 || r.status === 403) && retry) { await getYahooSession(true); return yahooCalendar(entityIdType, includeFields, operands, sortField, sortType, offset, false); }
  if (!r.ok) throw new Error(`Yahoo calendar HTTP ${r.status}`);
  const doc = (await r.json()).finance?.result?.[0]?.documents?.[0];
  if (!doc) return [];
  const cols = doc.columns.map((c) => c.id);
  return doc.rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

let fomcCache = { t: 0, events: [] };
async function fomcDecisions() {
  if (Date.now() - fomcCache.t < 24 * 3600 * 1000) return fomcCache.events;
  try {
    const r = await fetch('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const events = parseFomc(await r.text());
    if (events.length) fomcCache = { t: Date.now(), events };
  } catch { fomcCache.t = Date.now() - 23 * 3600 * 1000; } // try again in an hour
  return fomcCache.events;
}

const ECON_FIELDS = ['econ_release', 'country_code', 'startdatetime', 'period', 'after_release_actual', 'consensus_estimate', 'prior_release_actual', 'originally_reported_actual'];
const EARN_FIELDS = ['ticker', 'companyshortname', 'startdatetime', 'startdatetimetype', 'epsestimate', 'epsactual', 'epssurprisepct', 'intradaymarketcap'];

/** Economic releases for every country Yahoo covers (a few hundred a week), page by page. */
async function econReleases(range) {
  const rows = [];
  for (let offset = 0; offset < 1500; offset += 250) {
    const page = await yahooCalendar('economic_event', ECON_FIELDS, range, 'startdatetime', 'ASC', offset);
    rows.push(...page);
    if (page.length < 250) break;
  }
  return rows;
}

/** Earnings in the stock markets outside the US (lib/markets.mjs), $1B+ companies, kept 15 minutes. */
let intlEarnCache = { t: 0, rows: [], byCode: {} };
async function intlEarnings(range) {
  if (Date.now() - intlEarnCache.t < 15 * 60 * 1000) return intlEarnCache.rows;
  const [fx, us] = await Promise.all([fxRates(), getUsCountries()]);
  const byCode = {};
  let ok = 0;
  await mapLimit(MARKET_ORDER, 4, async (code) => {
    try {
      const rows = await yahooCalendar('sp_earnings', EARN_FIELDS, [...range, onExchanges(MARKETS[code].ex)], 'intradaymarketcap', 'DESC');
      byCode[code] = shapeIntlEarnings(rows, code, { fx, us });
      ok++;
    } catch { byCode[code] = intlEarnCache.byCode[code] || []; }
  });
  const rows = mergeMarkets(byCode, us).map(({ k, ...r }) => r);
  intlEarnCache = { t: ok ? Date.now() : Date.now() - 14 * 60 * 1000, rows, byCode };
  return rows;
}

/**
 * { updated, econ: [...releases for every country and Fed decisions], earnings: [...$1B+ companies
 * in the US and 17 other markets, m in dollars] } for the past two days and the next nine. Each
 * item has c: its country ("EU": the euro area).
 */
let calendarCache = null;
async function calendar() {
  if (calendarCache && Date.now() - calendarCache.t < 60000) return calendarCache.body;
  const day = (d) => new Date(Date.now() + d * 86400e3).toISOString().slice(0, 10);
  const range = [{ operator: 'gte', operands: ['startdatetime', day(-2)] }, { operator: 'lte', operands: ['startdatetime', day(9)] }];
  const [econ, earn, fomc, list, intl] = await Promise.allSettled([
    econReleases(range),
    yahooCalendar('sp_earnings', EARN_FIELDS, [...range, { operator: 'eq', operands: ['region', 'us'] }], 'intradaymarketcap', 'DESC'),
    fomcDecisions(),
    loadUniverse('us-stocks'),
    intlEarnings(range),
  ]);
  if (econ.status === 'rejected' && earn.status === 'rejected') throw Object.assign(new Error(`Couldn't load the calendar: ${econ.reason?.message}`), { status: 502 });
  const from = Date.now() / 1000 - 2 * 86400, to = Date.now() / 1000 + 9 * 86400;
  const listed = list.status === 'fulfilled' ? new Set(list.value.rows.map((r) => r.s)) : null;
  const fed = (fomc.value || []).filter((e) => e.t >= from && e.t <= to).map((e) => ({ ...e, c: 'US' }));
  // The Fed's own schedule (with projections and the press conference) replaces Yahoo's line for it.
  const yahooFed = (e) => fomc.value?.length && e.c === 'US' && /fomc|fed funds/i.test(e.name);
  const body = {
    updated: Date.now(),
    econ: [...(econ.value ? shapeEcon(econ.value).filter((e) => !yahooFed(e)) : []), ...fed].sort((a, b) => a.t - b.t),
    earnings: [
      ...(earn.value ? shapeEarnings(earn.value, listed, { minCap: 1e9 }).slice(0, 250).map((e) => ({ ...e, c: 'US' })) : []),
      ...(intl.value || []),
    ].sort((a, b) => a.t - b.t || (b.m || 0) - (a.m || 0)),
  };
  calendarCache = { t: Date.now(), body };
  return body;
}

const symbolEarningsCache = new Map();
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const validIsoDay = (value) => {
  if (typeof value !== 'string' || !value.match(ISO_DAY)) return false;
  const t = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === value;
};

async function symbolEarnings(symbol, from, to) {
  const key = `${symbol}|${from}|${to}`;
  const hit = symbolEarningsCache.get(key);
  if (hit && Date.now() - hit.t < 15 * 60 * 1000) return hit.body;
  const range = [
    { operator: 'gte', operands: ['startdatetime', from] },
    { operator: 'lte', operands: ['startdatetime', to] },
    { operator: 'eq', operands: ['ticker', symbol] },
  ];
  const rows = await yahooCalendar('sp_earnings', EARN_FIELDS, range, 'startdatetime', 'ASC');
  const seen = new Set();
  const events = [];
  for (const row of rows) {
    const e = shapeEarning(row);
    if (!e || e.s !== symbol) continue;
    const id = `${e.date}|${e.when || ''}|${e.act ?? ''}|${e.est ?? ''}`;
    if (seen.has(id)) continue;
    seen.add(id);
    events.push(e);
  }
  const body = { symbol, events: events.sort((a, b) => a.t - b.t) };
  symbolEarningsCache.set(key, { t: Date.now(), body });
  if (symbolEarningsCache.size > 200) symbolEarningsCache.delete(symbolEarningsCache.keys().next().value);
  return body;
}

// ---------------------------------------------------------------------------
// Yahoo live prices: one upstream WebSocket, fanned out to browsers over SSE
// ---------------------------------------------------------------------------

const YAHOO_STREAM_URL = 'wss://streamer.finance.yahoo.com/?version=2';

/** Decodes the protobuf "PricingData" message Yahoo sends (only the fields we use). */
function decodePricing(buf) {
  const f = {};
  let i = 0;
  const varint = () => {
    let r = 0n, shift = 0n, b;
    do { b = buf[i++]; r |= BigInt(b & 0x7f) << shift; shift += 7n; } while (b & 0x80 && i < buf.length);
    return r;
  };
  const zigzag = (v) => Number((v >> 1n) ^ -(v & 1n));
  while (i < buf.length) {
    const key = Number(varint());
    const field = key >>> 3, wire = key & 7;
    if (wire === 0) f[field] = varint();
    else if (wire === 1) { f[field] = buf.readDoubleLE(i); i += 8; }
    else if (wire === 2) { const len = Number(varint()); f[field] = buf.toString('utf8', i, i + len); i += len; }
    else if (wire === 5) { f[field] = buf.readFloatLE(i); i += 4; }
    else break;
  }
  return {
    s: f[1],                                         // symbol
    p: typeof f[2] === 'number' ? Number(f[2].toPrecision(7)) : NaN, // price (sent as float32)
    t: f[3] != null ? zigzag(f[3]) : Date.now(),     // time, ms
    m: f[7] != null ? Number(f[7]) : 0,              // session: 0 pre, 1 regular, 2 post, 3 extended
    v: f[9] != null ? zigzag(f[9]) : undefined,      // day volume
  };
}

class YahooStreamer {
  constructor() {
    this.ws = null;
    this.refs = new Map();   // symbol -> number of subscribed browsers
    this.clients = new Set();
    this.retry = 0;
    this.idleTimer = null;
  }

  attach(client) {
    this.clients.add(client);
    const fresh = [];
    for (const s of client.symbols) {
      const n = this.refs.get(s) || 0;
      this.refs.set(s, n + 1);
      if (!n) fresh.push(s);
    }
    clearTimeout(this.idleTimer);
    if (!this.ws) this.connect();
    else if (fresh.length && this.ws.readyState === 1) this.ws.send(JSON.stringify({ subscribe: fresh }));
  }

  detach(client) {
    if (!this.clients.delete(client)) return;
    const gone = [];
    for (const s of client.symbols) {
      const n = (this.refs.get(s) || 1) - 1;
      if (n <= 0) { this.refs.delete(s); gone.push(s); } else this.refs.set(s, n);
    }
    if (gone.length && this.ws?.readyState === 1) this.ws.send(JSON.stringify({ unsubscribe: gone }));
    if (!this.refs.size) {
      clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        if (this.refs.size) return;
        const ws = this.ws;
        this.ws = null;
        ws?.close();
      }, 30000);
    }
  }

  /** Opens the stream again (through a newly set proxy); nothing to do if it isn't open. */
  restart() {
    if (!this.ws) return;
    this.retry = 0;
    this.ws.close(); // onclose reconnects while anyone is watching
  }

  connect() {
    if (typeof WebSocket === 'undefined') return; // Node < 22: fall back to polling only
    const ws = new WebSocket(YAHOO_STREAM_URL);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      if (this.refs.size) ws.send(JSON.stringify({ subscribe: [...this.refs.keys()] }));
    };
    ws.onmessage = (ev) => {
      let tick;
      try {
        const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
        if (!msg.message) return;
        tick = decodePricing(Buffer.from(msg.message, 'base64'));
      } catch {
        return;
      }
      if (!tick.s || !Number.isFinite(tick.p)) return;
      for (const c of this.clients) if (c.symbols.has(tick.s)) c.send(tick);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!this.refs.size) return;
      setTimeout(() => { if (!this.ws && this.refs.size) this.connect(); }, Math.min(1000 * 2 ** this.retry++, 30000));
    };
    ws.onerror = () => {}; // a close event follows
  }
}

const streamer = new YahooStreamer();
onServerProxyChange(() => streamer.restart());

function handleStream(url, req, res) {
  const symbols = new Set((url.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 100));
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-store',
    Connection: 'keep-alive',
    ...CORS,
  });
  res.write('retry: 3000\n\n');
  const client = { symbols, send: (tick) => res.write(`data: ${JSON.stringify(tick)}\n\n`) };
  streamer.attach(client);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    streamer.detach(client);
  });
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

// The API carries public market data only, so any site may use it (e.g. a static Terminal 930
// on GitHub Pages pointed at this server in its settings).
const CORS = { 'Access-Control-Allow-Origin': '*' };

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store', ...CORS });
  res.end(JSON.stringify(body));
}

async function handleApi(url, req, res, mcp) {
  const p = url.searchParams;
  if (url.pathname === '/api/health') return sendJson(res, 200, { app: 'wickline', version: VERSION, features: ['yahoo', 'stream', 'universe', 'screener', 'stock-screener', 'news', 'calendar', 'cryptocap', 'vci', 'bitstamp', ...(history ? ['history'] : []), ...(mcp ? ['mcp'] : [])] });
  if (mcp && url.pathname.startsWith('/api/mcp/')) return mcp.handleHttp(url, req, res);
  if (url.pathname.startsWith('/api/history/')) return handleHistory(url, req, res);
  if (url.pathname === '/api/yahoo/stream') return handleStream(url, req, res);
  try {
    const u = /^\/api\/universe\/(us-stocks|us-etfs)$/.exec(url.pathname);
    if (u) {
      const body = await universe(u[1]);
      res.writeHead(200, {
        'Content-Type': MIME['.json'], 'Content-Encoding': 'gzip', 'Cache-Control': 'public, max-age=300', Vary: 'Accept-Encoding', ...CORS,
      });
      return res.end(body);
    }
    if (url.pathname === '/api/yahoo/chart') {
      const symbol = p.get('symbol');
      if (!symbol) return sendJson(res, 400, { error: 'symbol required' });
      return sendJson(res, 200, await yahooChart(symbol, p.get('tf') || '1D', p.get('live') === '1', p.get('prepost') === '1', p.get('overnight') === '1', trustedRequest(req)));
    }
    // Vietnamese instruments and indices (lib/vci.mjs). Ticker case matters for the indices.
    if (url.pathname === '/api/vci/chart') {
      const symbol = (p.get('symbol') || '').trim();
      if (!VCI_TICKER.test(symbol)) return sendJson(res, 400, { error: 'bad symbol' });
      const tf = p.get('tf') || '1D';
      const payload = await vciChart(symbol, tf, Number(p.get('to')), Number(p.get('count')));
      return sendJson(res, 200, {
        symbol, tf, meta: vciMeta(symbol),
        bars: vciBars(payload, { daily: tf === '1D', tzOffset: VCI_TZ_OFFSET }),
      });
    }
    if (url.pathname === '/api/vci/list') return sendJson(res, 200, await vciSymbols());
    if (url.pathname === '/api/bitstamp/ticker') return sendJson(res, 200, await bitstampTicker());
    if (url.pathname === '/api/vci/quotes') {
      const symbols = (p.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!symbols.length) return sendJson(res, 400, { error: 'symbols required' });
      if (symbols.length > 4000 || symbols.some((s) => !VCI_TICKER.test(s))) return sendJson(res, 400, { error: 'bad symbols' });
      return sendJson(res, 200, await vciBoard(symbols));
    }
    if (url.pathname === '/api/yahoo/quotes') {
      const symbols = (p.get('symbols') || '').split(',').map((s) => s.trim()).filter(Boolean).slice(0, 200);
      return sendJson(res, 200, await yahooQuotes(symbols));
    }
    if (url.pathname === '/api/screener/replay') {
      const mode = p.get('mode') || 'intraday';
      let query;
      if (mode === 'eod') {
        const date = p.get('date') || '';
        if (!validIsoDay(date)) return sendJson(res, 400, { error: 'bad replay date' });
        query = { mode, date };
      } else if (mode === 'intraday') {
        const raw = p.get('at');
        const at = Number(raw);
        const resolution = p.get('resolution') || '5m';
        if (!raw || !Number.isFinite(at) || at <= 0) return sendJson(res, 400, { error: 'bad replay time' });
        if (resolution !== '1m' && resolution !== '5m') return sendJson(res, 400, { error: 'bad replay resolution' });
        query = { mode, at: Math.floor(at), resolution };
      } else {
        return sendJson(res, 400, { error: 'bad replay mode' });
      }
      const body = await screenerReplay(query);
      // The panel may have been closed or superseded while a cold whole-market scan was running.
      // Do not try to write the finished cached result to a dead response.
      if (req.destroyed || res.destroyed) return;
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store', ...CORS });
      return res.end(body);
    }
    if (url.pathname === '/api/screener') {
      const market = p.get('market') || 'us';
      if (!isScreenerMarket(market)) return sendJson(res, 400, { error: 'Unknown market' });
      const body = await screener(market);
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store', ...CORS });
      return res.end(body);
    }
    if (url.pathname === '/api/trading/snapshot') {
      const symbol = (p.get('symbol') || '').trim().toUpperCase();
      if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol)) return sendJson(res, 400, { error: 'bad symbol' });
      return sendJson(res, 200, await tradingSnapshot(symbol));
    }
    if (url.pathname === '/api/trading/adr') {
      const symbol = (p.get('symbol') || '').trim().toUpperCase();
      const date = p.get('date') || '';
      if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol) || !validIsoDay(date)) return sendJson(res, 400, { error: 'bad ADR request' });
      return sendJson(res, 200, { adr: await replayAdr(symbol, date, p.get('include') === '1') });
    }
    if (url.pathname === '/api/trading/earnings') {
      const symbol = (p.get('symbol') || '').trim().toUpperCase();
      const from = p.get('from') || '', to = p.get('to') || '';
      const a = Date.parse(`${from}T00:00:00Z`), b = Date.parse(`${to}T00:00:00Z`);
      if (!/^[A-Z0-9.\-]{1,12}$/.test(symbol) || !validIsoDay(from) || !validIsoDay(to)
        || !Number.isFinite(a) || !Number.isFinite(b) || a > b || b - a > 20 * 366 * 86400e3) {
        return sendJson(res, 400, { error: 'bad earnings range' });
      }
      return sendJson(res, 200, await symbolEarnings(symbol, from, to));
    }
    // The heatmap's other markets (lib/heatmap-markets.mjs): crypto and stock markets outside the US.
    if (url.pathname === '/api/heatmap') {
      const market = p.get('market') || '';
      if (!Object.hasOwn(HEATMAP_MARKETS, market)) return sendJson(res, 400, { error: 'Unknown market' });
      const body = await heatmapMarket(market, { getYahooSession, getUsCountries });
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store', ...CORS });
      return res.end(body);
    }
    if (url.pathname === '/api/options/replay') {
      const q = optionsQuery(p.get('symbol'), p.get('expiry'));
      const date = p.get('date') || '';
      const rawAt = p.get('at');
      const at = rawAt == null || rawAt === '' ? null : Number(rawAt);
      const spot = Number(p.get('spot'));
      if (q.error || q.source !== 'yahoo' || !validIsoDay(date) || !(spot > 0) || (rawAt && (!Number.isFinite(at) || at <= 0))) {
        return sendJson(res, 400, { error: 'bad replay options request' });
      }
      if (!history) return sendJson(res, 409, { error: 'Downloaded history is required for options replay' });
      await history.ready;
      if (!history.settings.alpaca) return sendJson(res, 409, { error: 'Alpaca key is required for options replay' });
      return sendJson(res, 200, await replayOptionsChain({
        underlying: q.ticker, symbol: q.full, date, at, spot, expiry: q.expiry, keys: history.settings.alpaca,
      }));
    }
    // Option chains (lib/options.mjs): Yahoo for US stocks and ETFs, Deribit for BTC and ETH.
    if (url.pathname === '/api/options') {
      const q = optionsQuery(p.get('symbol'), p.get('expiry'));
      if (q.error) return sendJson(res, 400, { error: q.error });
      const body = await optionsBody(q, { getYahooSession }); // gzipped JSON, cached per fetched chain
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store', ...CORS });
      return res.end(body);
    }
    if (url.pathname === '/api/news/replay') {
      const symbol = (p.get('symbol') || '').trim().toUpperCase();
      const date = p.get('date') || '';
      const rawAt = p.get('at');
      const at = rawAt == null || rawAt === '' ? null : Number(rawAt);
      if ((symbol && !/^[A-Z0-9.\-^=]{1,12}$/.test(symbol)) || !validIsoDay(date)
        || (rawAt && (!Number.isFinite(at) || at <= 0))) {
        return sendJson(res, 400, { error: 'bad replay news request' });
      }
      if (!history) return sendJson(res, 409, { error: 'Downloaded history is required for news replay' });
      await history.ready;
      if (!history.settings.alpaca) return sendJson(res, 409, { error: 'Alpaca key is required for news replay' });
      return sendJson(res, 200, await replayNews({ symbol, date, at, keys: history.settings.alpaca }));
    }
    if (url.pathname === '/api/news') {
      const symbol = (p.get('symbol') || '').trim().toUpperCase();
      const region = p.get('region') || 'us';
      if (symbol && !/^[A-Z0-9.\-^=]{1,12}$/.test(symbol)) return sendJson(res, 400, { error: 'bad symbol' });
      if (!Object.hasOwn(NEWS_REGIONS, region)) return sendJson(res, 400, { error: 'bad region' });
      return sendJson(res, 200, await news(symbol, region));
    }
    if (url.pathname === '/api/calendar') return sendJson(res, 200, await calendar());
    if (url.pathname === '/api/cryptocap') {
      const id = (p.get('id') || '').toUpperCase();
      return sendJson(res, 200, { id, bars: await cryptocap.series(id) });
    }
    if (url.pathname.startsWith('/api/community/')) {
      const rel = url.pathname.slice('/api/community/'.length);
      if (!isCommunityPath(rel)) return sendJson(res, 404, { error: 'Not found' });
      const { body } = await communityFile(rel);
      res.writeHead(200, {
        // Script code is served as plain text: the app runs it only in its sandboxed worker.
        'Content-Type': rel.endsWith('.json') ? MIME['.json'] : 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', ...CORS,
      });
      return res.end(body);
    }
    if (url.pathname === '/api/yahoo/screener') {
      return sendJson(res, 200, await yahooScreener(p.get('id') || 'most_actives'));
    }
    if (url.pathname === '/api/yahoo/search') {
      const q = (p.get('q') || '').trim();
      return sendJson(res, 200, q ? await yahooSearch(q) : []);
    }
    return sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    if (req.destroyed || res.destroyed) return;
    return sendJson(res, e.status || 502, { error: e.message || String(e) });
  }
}

async function serveFile(filePath, res) {
  try {
    const s = await stat(filePath);
    if (!s.isFile()) throw new Error('not a file');
    const body = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      // The worker that runs user and community scripts may load only the app's own modules and
      // can't reach the network at all (no fetch, WebSocket or imports from other sites).
      ...(path.basename(filePath) === 'script-worker.js' ? { 'Content-Security-Policy': SCRIPT_WORKER_CSP } : {}),
      ...(path.extname(filePath).toLowerCase() === '.html' ? { 'Content-Security-Policy': PAGE_CSP } : {}),
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
}

// Nothing a request does may stop the server: in the desktop app it runs inside the app itself.
async function handleRequest(req, res, mcp) {
  try {
    await routeRequest(req, res, mcp);
  } catch {
    try {
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.destroy();
    } catch { /* the connection is already gone */ }
  }
}

async function routeRequest(req, res, mcp) {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); } catch { return sendJson(res, 400, { error: 'Bad request' }); }
  if (mcp && url.pathname === '/mcp') return mcp.handleHttp(url, req, res);
  const mcpPost = mcp && req.method === 'POST' && url.pathname.startsWith('/api/mcp/');
  const historyPost = req.method === 'POST' && url.pathname.startsWith('/api/history/');
  if (req.method !== 'GET' && !historyPost && !mcpPost) { res.writeHead(405); return res.end(); }
  // A user script's import('/api/...') loads as a script (the worker's CSP allows this server's files).
  // The API answers fetches only; Sec-Fetch-Dest is set by the browser and a page can't change it.
  if (url.pathname.startsWith('/api/') && /^(script|worker|sharedworker|serviceworker)$/.test(req.headers['sec-fetch-dest'] || '')) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }
  if (url.pathname.startsWith('/api/')) return handleApi(url, req, res, mcp);

  let rel;
  try { rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname); } catch { return sendJson(res, 400, { error: 'Bad path' }); }
  const filePath = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
  return serveFile(filePath, res);
}

/**
 * Starts the server (also used by the desktop app). Resolves with the port it listens on.
 * dataDir: where downloaded history is kept (none: no downloaded history).
 */
export function startServer({ port = PORT, host = HOST, dataDir = null, mcp } = {}) {
  adrStore = new AdrStore({ dir: dataDir, load: fetchAdrRatios, ttl: ADR_TTL });
  adrWarmJob = null;
  replayAdrCache.clear();
  replayScreenerCache.clear();
  replayScreenerJobs.clear();
  replayScreenerData.reset();
  replayScreenerUniverse = null;
  replayScreenerUniverseJob = null;
  replayScreenerSeq++;
  if (dataDir && !cryptocap.file) cryptocap = new CryptocapStore({ dir: dataDir });
  if (dataDir && !history) history = new History({ dir: dataDir, sources: { yahoo: { first: async () => null, month: null } } });
  let boundPort = 0;
  const connectHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  // MCP is off by default: `mcp: true`, WICKLINE_MCP=1 or a saved enabled flag turn it on.
  const envMcp = process.env.WICKLINE_MCP;
  const initiallyEnabled = mcp === false || envMcp === '0' ? false
    : mcp === true || envMcp === '1' ? true
    : loadMcpEnabled(dataDir);
  const mcpInstance = mcp !== false ? createMcp({
    version: VERSION,
    enabled: initiallyEnabled,
    dataDir,
    serverInfo: () => ({ host: connectHost, port: boundPort, pid: process.pid, version: VERSION, startedAt: Date.now() }),
    getBaseUrl: () => `http://${connectHost}:${boundPort}`,
  }) : null;
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => handleRequest(req, res, mcpInstance));
    server.once('error', reject);
    server.listen(port, host, () => {
      boundPort = server.address().port;
      if (mcpInstance) {
        if (mcpInstance.enabled) mcpInstance.writeDiscovery();
        server.once('close', () => mcpInstance.close());
        process.once('exit', () => mcpInstance.close());
      }
      resolve({ server, port: boundPort, ...(mcpInstance ? { mcp: mcpInstance } : {}) });
    });
  });
}

// `npm start` / `node server.mjs`
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const proxy = envProxy();
  if (proxy.error) console.warn(`Ignoring the proxy "${proxy.text}": ${proxy.error}`);
  if (proxy.url) {
    await setServerProxy(proxy.url);
    console.log(`Connecting through the proxy ${proxy.url.replace(/\/\/[^@/]*@/, '//')}`);
  }
  const { port } = await startServer({ dataDir: process.env.WICKLINE_DATA_DIR || path.join(os.homedir(), '.wickline') });
  console.log(`Terminal 930 running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${port}`);
}
