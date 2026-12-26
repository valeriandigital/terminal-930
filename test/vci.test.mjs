// Vietcap (VCI) data helpers: payload mapping, bar counts, listing rows. Run: node test/vci.test.mjs
import assert from 'node:assert/strict';
import { vciBars, vciListing, vciMeta, vciGranularity, vciQuotes, VCI_CHART_HOSTS, fetchVciChartHosts } from '../lib/vci.mjs';

let n = 0;
const ok = (name, fn) => {
  const done = () => { n++; console.log(`  ok ${name}`); };
  const r = fn();
  return r?.then ? r.then(done) : done();
};

const payload = [{
  symbol: 'HPG',
  o: [10, 11, 12], h: [10.5, 11.5, 12.5], l: [9.5, 10.5, 11.5], c: [10, 11, 12], v: [100, 200, 0],
  t: ['1700000000', '1700003600', '1700007200'], // VCI sends times as strings
}];

ok('the VCI chart payload maps to ascending OHLCV bars', () => {
  const bars = vciBars(payload, { daily: true });
  assert.equal(bars.length, 3);
  assert.deepEqual(bars[0], { time: 1700006400, utcTime: 1700000000, open: 10, high: 10.5, low: 9.5, close: 10, volume: 100 });
  assert.equal(bars[2].volume, 0, 'a missing volume is 0, not NaN');
});

ok('intraday bars are shifted to the exchange clock; daily bars are not', () => {
  const tz = 7 * 3600; // Vietnam (ICT), no daylight saving
  const intraday = vciBars(payload, { daily: false, tzOffset: tz });
  assert.equal(intraday[0].time, 1700000000 + tz);
  assert.equal(intraday[0].utcTime, 1700000000, 'the source instant is kept');
  const daily = vciBars(payload, { daily: true, tzOffset: tz });
  assert.equal(daily[0].time, 1700006400, 'daily bars sit at 00:00 of the Vietnam date (15 Nov 2023)');
  const midnightVn = vciBars([{ ...payload[0], t: ['1699981200'] }], { daily: true, tzOffset: tz }); // 14 Nov 17:00 UTC = 15 Nov 00:00 in Vietnam
  assert.equal(midnightVn[0].time, 1700006400, 'a bar stamped at Vietnam midnight keeps its Vietnam date');
});

ok('a VCI payload is read in ascending time order and junk rows are dropped', () => {
  const shuffled = [{
    o: [2, 1], h: [2, 1], l: [2, 1], c: [2, 1], v: [20, 10], t: [200, 100],
  }];
  assert.deepEqual(vciBars(shuffled, { tzOffset: 0 }).map((b) => b.time), [100, 200]);
  const withHole = [{ o: [1, 2], h: [1, 2], l: [1, 2], c: [1, null], v: [1, 2], t: [100, 200] }];
  assert.equal(vciBars(withHole, {}).length, 1, 'a row without a close is skipped');
  assert.deepEqual(vciBars([], {}), []);
  assert.deepEqual(vciBars(null, {}), []);
});

ok('a missing OHLC field falls back to the close instead of poisoning the chart', () => {
  const bars = vciBars([{ o: [1], h: [null], l: [0.5], c: [2], v: [1], t: [100] }], {});
  assert.deepEqual({ open: bars[0].open, high: bars[0].high, low: bars[0].low, close: bars[0].close },
    { open: 1, high: 2, low: 0.5, close: 2 });
});

ok('the listing keeps real tickers with their company names', () => {
  const rows = vciListing({ ticker_info: [{ ticker: 'HPG', organ_name: 'Hoa Phat' }, { ticker: '', organ_name: 'x' }, { organ_name: 'y' }] });
  assert.deepEqual(rows, [{ ticker: 'HPG', name: 'Hoa Phat' }]);
  assert.deepEqual(vciListing(null), []);
});

ok('indices are read in points with 2 decimals; stocks in dong', () => {
  assert.deepEqual(vciMeta('VNINDEX'), { type: 'index', precision: 2, currency: 'points', exchange: 'Vietnam', tzOffset: 25200 });
  assert.deepEqual(vciMeta('HPG'), { type: 'stock', precision: 0, currency: 'VND', exchange: 'Vietnam', tzOffset: 25200 });
});

ok('only chartable timeframes map to a native VCI granularity', () => {
  assert.equal(vciGranularity('1m'), 'ONE_MINUTE');
  assert.equal(vciGranularity('1h'), 'ONE_HOUR');
  assert.equal(vciGranularity('1D'), 'ONE_DAY');
  assert.equal(vciGranularity('5m'), null, 'aggregated from 1m by the app');
  assert.equal(vciGranularity('4h'), null);
});

ok('price-board rows give price, reference and percent change', () => {
  const rows = vciQuotes([
    { listingInfo: { symbol: 'HPG', refPrice: 20100, board: 'HSX' }, matchPrice: { matchPrice: 19700 } },
    { listingInfo: { symbol: 'SHS', refPrice: 12200, board: 'HNX' }, matchPrice: { matchPrice: 11800 } },
    { listingInfo: { symbol: 'NOPE', refPrice: 10000, board: 'HSX' }, matchPrice: { matchPrice: 0 } },
    { listingInfo: { symbol: 'NEW', refPrice: 0, board: 'HSX' }, matchPrice: { matchPrice: 100, referencePrice: 0 } },
    { listingInfo: {}, matchPrice: {} },
  ]);
  assert.equal(rows.length, 4, 'rows without a ticker are dropped');
  assert.equal(rows[0].ticker, 'HPG');
  assert.equal(rows[0].board, 'HSX');
  assert.equal(rows[0].price, 19700);
  assert.equal(rows[0].reference, 20100);
  assert.ok(Math.abs(rows[0].change - ((19700 - 20100) / 20100) * 100) < 1e-9);
  assert.equal(rows[2].change, null, 'no trade yet: no percent change');
  assert.equal(rows[3].change, null, 'no reference price: no percent change');
  assert.deepEqual(vciQuotes(null), []);
});

ok('the chart hosts are trading. then api. (same payload, different CDN pools)', () => {
  assert.deepEqual(VCI_CHART_HOSTS, ['https://trading.vietcap.com.vn', 'https://api.vietcap.com.vn']);
});

await ok('chart fetch falls through to the next host on 400, 403, 5xx and network errors', async () => {
  const hosts = ['https://a.test', 'https://b.test'];
  const okBody = [{ symbol: 'VCB' }];
  assert.deepEqual(await fetchVciChartHosts(async (url) => url.includes('a.test') ? { ok: false, status: 403, json: async () => null } : { ok: true, status: 200, json: async () => okBody }, hosts, '{}', {}), okBody);
  assert.deepEqual(await fetchVciChartHosts(async (url) => url.includes('a.test') ? { ok: false, status: 400, json: async () => null } : { ok: true, status: 200, json: async () => okBody }, hosts, '{}', {}), okBody);
  assert.deepEqual(await fetchVciChartHosts(async (url) => url.includes('a.test') ? { ok: false, status: 503, json: async () => null } : { ok: true, status: 200, json: async () => okBody }, hosts, '{}', {}), okBody);
  assert.deepEqual(await fetchVciChartHosts(async (url) => { if (url.includes('a.test')) throw new Error('ECONNRESET'); return { ok: true, status: 200, json: async () => okBody }; }, hosts, '{}', {}), okBody);
});

await ok('chart fetch does not retry a 404 on the next host; a 400 from every host stays a 400', async () => {
  const hosts = ['https://a.test', 'https://b.test'];
  let calls = 0;
  const counting = (status) => async () => { calls++; return { ok: false, status, json: async () => null }; };
  await assert.rejects(fetchVciChartHosts(counting(400), hosts, '{}', {}), (e) => e.status === 400);
  assert.equal(calls, 2, '400 tries both hosts');
  calls = 0;
  await assert.rejects(fetchVciChartHosts(counting(404), hosts, '{}', {}), (e) => e.status === 404);
  assert.equal(calls, 1, '404 stops at the first host');
});

await ok('chart fetch throws the last host error when every host refuses', async () => {
  const hosts = ['https://a.test', 'https://b.test'];
  await assert.rejects(
    fetchVciChartHosts(async (url) => ({ ok: false, status: url.includes('a.test') ? 403 : 502, json: async () => null }), hosts, '{}', {}),
    (e) => e.status === 502, 'the final refusal is what the caller sees');
});

console.log(`vci: ${n} checks passed`);
