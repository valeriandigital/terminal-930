// Vietcap (VCI) market data: pure helpers shared by the server relay and the browser feed.
// VCI is Vietcap's public charting API for HOSE, HNX, UPCOM and the Vietnamese indices.
// It is not an official, documented API, so everything here is defensive about its payload.

/** Indices trade in points (2 decimals); stocks quote in dong. */
const INDEX_RE = /^(VNINDEX|VN30|VN100|HNXIndex|HNX30|HNXUpcomIndex|VNALL|VNMID|VNSML|VNIT|VNFIN|VNREAL|VNMAT|VNCONS|VNHEAL|VNENE|VNCOND|VNDIAMOND|VNXALL|VNX50)$/i;

/** Vietnam time, UTC+7 all year (no daylight saving). */
export const VCI_TZ_OFFSET = 7 * 3600;

// VCI sends times and prices as strings; a missing value is null.
const num = (x) => (x == null ? NaN : Number(x));

/** The chartable timeframe ids and the VCI granularity each one asks for. Others are aggregated. */
const GRANULARITY = { '1m': 'ONE_MINUTE', '1h': 'ONE_HOUR', '1D': 'ONE_DAY' };

/** VCI's native granularity for a timeframe id, or null when the app aggregates it from a base. */
export function vciGranularity(tfId) {
  return GRANULARITY[tfId] || null;
}

/**
 * A VCI chart response → chart bars, ascending by time. `t` is unix seconds; daily bars are
 * stamped at 00:00 UTC of the trading day (used as-is), while intraday bars are true instants
 * and are shifted to the exchange's wall clock (the chart stores wall-clock time as UTC).
 */
export function vciBars(payload, { daily = false, tzOffset = VCI_TZ_OFFSET } = {}) {
  const row = Array.isArray(payload) ? payload[0] : null;
  if (!row || !Array.isArray(row.t)) return [];
  const bars = [];
  for (let i = 0; i < row.t.length; i++) {
    const utcTime = num(row.t[i]);
    const close = num(row.c[i]);
    if (!Number.isFinite(utcTime) || !Number.isFinite(close)) continue;
    const val = (x) => (Number.isFinite(x) ? x : close); // a missing OHLC field falls back to the close
    bars.push({
      time: daily ? Math.floor((utcTime + tzOffset) / 86400) * 86400 : utcTime + tzOffset, // daily: the Vietnam trading date at 00:00
      utcTime,
      open: val(num(row.o[i])), high: val(num(row.h[i])), low: val(num(row.l[i])), close,
      volume: Number.isFinite(num(row.v?.[i])) ? num(row.v[i]) : 0,
    });
  }
  return bars.sort((a, b) => a.time - b.time);
}

/** The instruments listing → [{ ticker, name }], dropping rows without a ticker. */
export function vciListing(json) {
  const rows = Array.isArray(json?.ticker_info) ? json.ticker_info : [];
  return rows
    .map((r) => ({ ticker: String(r?.ticker || '').trim(), name: String(r?.organ_name || '').trim() }))
    .filter((r) => r.ticker);
}

/**
 * The price board (getList) → one quote per instrument: last matched price, the session's
 * reference price and the percent change between them (null before any trade).
 */
export function vciQuotes(payload) {
  const rows = Array.isArray(payload) ? payload : [];
  return rows.map((r) => {
    const info = r?.listingInfo || {}, match = r?.matchPrice || {};
    const price = num(match.matchPrice), reference = num(info.refPrice) || num(match.referencePrice);
    return {
      ticker: String(info.symbol || match.symbol || '').trim(),
      board: String(info.board || ''),
      price: Number.isFinite(price) ? price : 0,
      reference: Number.isFinite(reference) ? reference : 0,
      change: reference > 0 && price > 0 ? ((price - reference) / reference) * 100 : null,
    };
  }).filter((q) => q.ticker);
}

/** True for a Vietnamese index code (it trades in points rather than dong). */
export const isVciIndex = (ticker) => INDEX_RE.test(String(ticker || ''));

/** The hosts that serve the chart endpoint (identical payloads, different CDN pools). */
export const VCI_CHART_HOSTS = ['https://trading.vietcap.com.vn', 'https://api.vietcap.com.vn'];

/** The host whose Origin/Referer the chart requests carry (accepted by both pools). */
export const VCI_SITE_ORIGIN = 'https://trading.vietcap.com.vn';

/**
 * POSTs a chart body to each host in turn until one answers with JSON.
 * `fetchFn(url, init)` behaves like fetch and resolves to { ok, status, json() }.
 * A 404 means there is no such chart, so it is not retried on the next host;
 * a 400 or 403 (both are how a pool refuses a caller), 5xx and network failures
 * fall through to the next pool. Throws the last error.
 */
export async function fetchVciChartHosts(fetchFn, hosts, body, headers) {
  let lastErr = null;
  for (const host of hosts) {
    let r;
    try {
      r = await fetchFn(`${host}/api/chart/OHLCChart/gap-chart`, { method: 'POST', headers, body });
    } catch (e) {
      lastErr = e; // network/timeout: try the next pool
      continue;
    }
    const data = await r.json().catch(() => null);
    if (r.ok && data) return data;
    const err = new Error(`VCI HTTP ${r.status}`);
    err.status = r.status === 400 || r.status === 403 || r.status === 404 ? r.status : 502;
    if (err.status === 404) throw err;
    lastErr = err;
  }
  throw lastErr;
}

/** Chart metadata for an instrument: an index trades in points, a stock quotes in dong. */
export function vciMeta(ticker) {
  const index = isVciIndex(ticker);
  return {
    type: index ? 'index' : 'stock',
    precision: index ? 2 : 0,
    currency: index ? 'points' : 'VND',
    exchange: 'Vietnam',
    tzOffset: VCI_TZ_OFFSET,
  };
}
