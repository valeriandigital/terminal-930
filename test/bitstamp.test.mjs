// Bitstamp (public/js/crypto-exchanges.js) against canned answers in Bitstamp's own shapes, no network.
// Run: node test/bitstamp.test.mjs
import assert from 'node:assert/strict';
import { ExchangeFeed, exchangeMarket, streamExchangeQuotes } from '../public/js/crypto-exchanges.js';
import { tfById } from '../public/js/timeframes.js';

let failed = 0;
const test = async (name, fn) => {
  try { await fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.stack}`); }
};

const DAY = 86400;
const FIRST = Date.UTC(2011, 7, 18) / 1000; // BTC/USD's first daily candle on Bitstamp

// The markets list (kept 5 minutes by the module, so one list for the whole file) and the ticker.
const MARKETS = [
  { name: 'BTC/USD', market_symbol: 'btcusd', base_currency: 'BTC', counter_currency: 'USD', counter_decimals: 2, trading: 'Enabled', market_type: 'SPOT' },
  { name: 'XRP/EUR', market_symbol: 'xrpeur', base_currency: 'XRP', counter_currency: 'EUR', counter_decimals: 5, trading: 'Enabled', market_type: 'SPOT' },
  { name: 'PNUT/USD', market_symbol: 'pnutusd', base_currency: 'PNUT', counter_currency: 'USD', counter_decimals: 5, trading: 'Disabled', market_type: 'SPOT' },
  { name: 'BTC/USD-PERP', market_symbol: 'btcusd-perp', base_currency: 'BTC', counter_currency: 'USD', counter_decimals: 0, trading: 'Enabled', market_type: 'PERPETUAL' },
];
const TICKER = [
  { pair: 'BTC/USD', last: '44000.00', open_24: '40000.00', volume: '10' },
  { pair: 'XRP/EUR', last: '2.00000', open_24: '2.50000', volume: '1000' },
  { pair: 'BTC/USD-PERP', last: '44010', open_24: '40010', volume: '5' },
];

/**
 * Bitstamp's OHLC endpoint for a market with `total` candles of `step` seconds from `first`:
 * the last `limit` candles that start at or before `end` (now without it), oldest first, prices as strings.
 */
const ohlc = (total, step = DAY, first = FIRST) => (url) => {
  const q = new URL(url).searchParams;
  assert.equal(Number(q.get('step')), step, 'the step asked for');
  const limit = Number(q.get('limit'));
  const end = q.has('end') ? Number(q.get('end')) : first + (total - 1) * step;
  const last = Math.min(total - 1, Math.floor((end - first) / step)); // index of the last candle at or before end
  const list = [];
  for (let i = Math.max(0, last - limit + 1); i <= last; i++) {
    list.push({ timestamp: String(first + i * step), open: '10.00', high: '12.00', low: '9.00', close: String(10 + i), volume: '1.50000000' });
  }
  return { data: { pair: 'BTC/USD', market: 'BTC/USD', ohlc: list } };
};

// fetch: the first route whose test matches the URL answers; every URL asked is kept.
let routes = [];
const asked = [];
globalThis.fetch = async (url) => {
  asked.push(url);
  const r = routes.find(([re]) => re.test(url));
  if (!r) return { ok: false, status: 404, json: async () => { throw new SyntaxError('empty body'); } }; // Bitstamp's unknown market
  const body = typeof r[1] === 'function' ? r[1](url) : r[1];
  return { ok: true, status: 200, json: async () => body };
};
// With the Wickline server (as in the app) the ticker comes through it: Bitstamp's CDN copy lacks the CORS header.
const base = [[/^api\/health$/, { app: 'wickline', features: ['bitstamp'] }], [/\/api\/v2\/markets\/$/, MARKETS], [/^api\/bitstamp\/ticker$/, TICKER]];
const ohlcAsked = () => asked.filter((u) => u.includes('/api/v2/ohlc/'));

await test('1D: seconds become bar times, older pages ask for an end before the oldest bar, a short page is the start (2011)', async () => {
  asked.length = 0;
  routes = [...base, [/\/api\/v2\/ohlc\/btcusd\//, ohlc(2500)]];
  const f = new ExchangeFeed('BITSTAMP', 'btcusd', tfById('1D'));
  const r = await f.loadInitial();
  assert.equal(r.meta.name, 'BTC / USD');
  assert.equal(r.meta.exchange, 'Bitstamp');
  assert.equal(r.meta.currency, 'USD');
  assert.equal(r.meta.precision, 2, 'from counter_decimals');
  assert.equal(r.bars.length, 1000);
  assert.equal(r.bars[0].time, FIRST + 1500 * DAY, 'timestamps are seconds already');
  assert.equal(r.bars[0].close, 1510);
  assert.equal(r.bars[0].volume, 1.5);
  assert.ok(r.bars.every((b, i) => i === 0 || b.time - r.bars[i - 1].time === DAY), 'oldest first, one a day');
  assert.match(ohlcAsked()[0], /\/api\/v2\/ohlc\/btcusd\/\?step=86400&limit=1000$/, 'lower-case market, no end for the latest page');

  const older = await f.loadOlder(r.bars[0].time);
  assert.equal(older.length, 1000);
  assert.ok(ohlcAsked().at(-1).endsWith(`&end=${FIRST + 1500 * DAY - 1}`), 'end: one second before the oldest bar');
  assert.equal(older.at(-1).time, r.bars[0].time - DAY, 'no gap and no overlap');
  assert.equal(f.canLoadMore, true, 'a full page: there may be more');

  const oldest = await f.loadOlder(older[0].time);
  assert.equal(oldest.length, 500);
  assert.equal(oldest[0].time, FIRST, '18 August 2011');
  assert.equal(f.canLoadMore, false, 'a page of 500 is the start of the history');

  const n = ohlcAsked().length;
  assert.deepEqual(await f.loadOlder(oldest[0].time), []);
  assert.equal(ohlcAsked().length, n, 'no request after the start');
});

await test('a full last page: the empty page after it ends the paging', async () => {
  asked.length = 0;
  routes = [...base, [/\/api\/v2\/ohlc\/btcusd\//, ohlc(2000)]];
  const f = new ExchangeFeed('BITSTAMP', 'BTCUSD', tfById('1D'));
  const r = await f.loadInitial();
  const older = await f.loadOlder(r.bars[0].time);
  assert.equal(older.length, 1000);
  assert.equal(older[0].time, FIRST);
  assert.equal(f.canLoadMore, true);
  assert.deepEqual(await f.loadOlder(older[0].time), [], 'nothing before the first candle');
  assert.ok(ohlcAsked().at(-1).endsWith(`&end=${FIRST - 1}`));
  assert.equal(f.canLoadMore, false);
  const n = ohlcAsked().length;
  assert.deepEqual(await f.loadOlder(older[0].time), []);
  assert.equal(ohlcAsked().length, n, 'no request after the start');
});

await test('timeframes: native steps where Bitstamp has them, weeks grouped from days', async () => {
  asked.length = 0;
  routes = [...base, [/step=7200/, ohlc(50, 7200, Date.UTC(2026, 10, 1) / 1000)], [/step=300&/, ohlc(50, 300, Date.UTC(2026, 10, 1) / 1000)]];
  const two = new ExchangeFeed('BITSTAMP', 'BTCUSD', tfById('2h'));
  two.shift = 0;
  assert.equal((await two.loadInitial()).bars.length, 50);
  const ten = new ExchangeFeed('BITSTAMP', 'BTCUSD', tfById('10m'));
  ten.shift = 0;
  const tenBars = (await ten.loadInitial()).bars;
  assert.equal(tenBars.length, 25, '10m from 5m candles');
  assert.ok(tenBars.every((b) => b.time % 600 === 0));

  asked.length = 0;
  routes = [...base, [/\/api\/v2\/ohlc\/btcusd\//, ohlc(2500)]];
  const week = new ExchangeFeed('BITSTAMP', 'BTCUSD', tfById('1W'));
  const w = (await week.loadInitial()).bars;
  assert.ok(ohlcAsked().every((u) => u.includes('step=86400')), '1W from 1D');
  assert.equal(ohlcAsked().length, 3, 'up to 4 pages for a week chart; the third is short');
  assert.ok(w.every((b) => (Math.floor(b.time / DAY) + 3) % 7 === 0), 'weeks start on Monday');
  assert.ok(w.every((b, i) => i === 0 || b.time - w[i - 1].time === 7 * DAY));
});

await test('an unknown market is an error the chart can show', async () => {
  routes = [...base];
  await assert.rejects(new ExchangeFeed('BITSTAMP', 'NOPEUSD', tfById('1h')).loadInitial(), /NOPEUSD/);
});

await test('live: subscribes to the market\'s trades; each trade moves the chart; a reconnect request closes the socket', async () => {
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.sent = []; this.closed = false; sockets.push(this); setTimeout(() => this.onopen?.(), 0); }
    send(m) { this.sent.push(m); }
    close() { this.closed = true; }
  };
  const f = new ExchangeFeed('BITSTAMP', 'BTCUSD', tfById('1h'));
  f.shift = 0;
  const ticks = [];
  f.subscribe({ bars: () => {}, tick: (x) => ticks.push(x), status: () => {} });
  await new Promise((r) => setTimeout(r, 10));
  const ws = sockets[0];
  assert.equal(ws.url, 'wss://ws.bitstamp.net');
  assert.deepEqual(JSON.parse(ws.sent[0]), { event: 'bts:subscribe', data: { channel: 'live_trades_btcusd' } });
  ws.onmessage({ data: JSON.stringify({ event: 'bts:subscription_succeeded', channel: 'live_trades_btcusd', data: {} }) });
  ws.onmessage({ data: JSON.stringify({ event: 'bts:heartbeat', channel: '', data: { status: 'success' } }) });
  // A trade as Bitstamp sends it (16 Dec 2026).
  ws.onmessage({ data: JSON.stringify({ data: { id: 704399389, timestamp: '1797452166', amount: 0.00073022, amount_str: '0.00073022', price: 43674.04, price_str: '43674.04', type: 0, microtimestamp: '1797452166933000', buy_order_id: 1, sell_order_id: 2 }, channel: 'live_trades_btcusd', event: 'trade' }) });
  assert.deepEqual(ticks, [{ time: 1797452166, utcTime: 1797452166, price: 43674.04, volume: 0.00073022 }]);
  assert.equal(ws.closed, false);
  ws.onmessage({ data: JSON.stringify({ event: 'bts:request_reconnect', channel: '', data: '' }) });
  assert.equal(ws.closed, true, 'closed, so onclose connects again');
  f.close();
});

await test('markets: spot pairs that trade, with the change from 24h ago and turnover in the quote currency', async () => {
  routes = [...base];
  const rows = await exchangeMarket('BITSTAMP');
  assert.deepEqual(rows, [
    { ticker: 'BTCUSD', base: 'BTC', quote: 'USD', price: 44000, change: 10, rank: 440000 },
    { ticker: 'XRPEUR', base: 'XRP', quote: 'EUR', price: 2, change: -20, rank: 2000 },
  ]);
  assert.ok(!asked.some((u) => u.includes('bitstamp.net/api/v2/ticker')), 'not straight from Bitstamp');
});

await test('markets: without the ticker the pairs still list, without prices', async () => {
  routes = base.filter(([re]) => !re.test('api/bitstamp/ticker'));
  const rows = await exchangeMarket('BITSTAMP');
  assert.deepEqual(rows.map((r) => [r.ticker, r.price, r.change, r.rank]), [['BTCUSD', null, null, 0], ['XRPEUR', null, null, 0]]);
});

await test('watchlist quotes: the ticker first, then every trade moves the last price and keeps the 24h open', async () => {
  const sockets = [];
  globalThis.WebSocket = class {
    constructor(url) { this.url = url; this.sent = []; sockets.push(this); setTimeout(() => this.onopen?.(), 0); }
    send(m) { this.sent.push(m); }
    close() {}
  };
  routes = [...base];
  const got = [];
  const stream = { gen: 1, sockets: [], timers: [], emit: (full, price, open) => got.push([full, price, Math.round(open)]) };
  streamExchangeQuotes(stream, 'BITSTAMP', ['BTCUSD'], 1);
  await new Promise((r) => setTimeout(r, 10));
  const ws = sockets[0];
  assert.deepEqual(JSON.parse(ws.sent[0]), { event: 'bts:subscribe', data: { channel: 'live_trades_btcusd' } });
  ws.onmessage({ data: JSON.stringify({ data: { price: 44100, price_str: '44100.00', amount_str: '0.1', microtimestamp: '1797452166933000' }, channel: 'live_trades_btcusd', event: 'trade' }) });
  assert.deepEqual(got, [['BITSTAMP:BTCUSD', 44000, 40000], ['BITSTAMP:BTCUSD', 44100, 40000]]);
  assert.equal(stream.timers.length, 1, 'the 24h open is read again later');
  stream.gen = 2;
  ws.onclose();
  stream.timers.forEach(clearTimeout);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
