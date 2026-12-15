// 24/5 (opt-in, with an Alpaca key): the US overnight session (20:00-4:00 New York, Blue Ocean via Alpaca's
// "boats" feed) next to the existing sessions. Pins that 4:00-20:00 comes out exactly as before.
// Run: node test/overnight.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inUsSession, isUsOvernight, nyOffset, alpacaBars, withOvernightBars } from '../lib/history-sources.mjs';
import { aggregateSessions, sessionStart, overnightStart, parseTf, yahooPlan, tfById } from '../public/js/timeframes.js';
import { offsetAt } from '../lib/tz.mjs';
import { chartBucketUtc } from '../server.mjs';
import { ALPACA_NIGHT, monthBytes, seriesLabel } from '../lib/history.mjs';

const T = (s) => Date.parse(s) / 1000;
const NY = 'America/New_York';
const H = 3600;
/** The session rule before 24/5 existed, to compare against. */
const before24 = (t, ext = false) => {
  const local = (((t + nyOffset(t)) % 86400) + 86400) % 86400;
  return ext ? local >= 4 * H && local < 20 * H : local >= 9.5 * H && local < 16 * H;
};
const bar = (time, i = 0, extra = {}) => ({ time, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10 + i, ...extra });

test('24/5 session: the overnight session runs Sunday to Thursday night, 20:00-4:00 New York', () => {
  // Winter (UTC-5): Sunday 2026-11-29 to Saturday 2026-12-05
  assert.equal(isUsOvernight(T('2026-11-30T00:59:00Z')), false, 'Sunday 19:59 (4:00-20:00 stays as with ext, which has no weekdays)');
  assert.equal(inUsSession(T('2026-11-30T01:00:00Z'), 'overnight'), true, 'Sunday 20:00');
  assert.equal(inUsSession(T('2026-11-30T08:59:00Z'), 'overnight'), true, 'Monday 3:59');
  assert.equal(inUsSession(T('2026-11-30T09:00:00Z'), 'overnight'), true, 'Monday 4:00 (pre-market)');
  assert.equal(inUsSession(T('2026-12-04T04:00:00Z'), 'overnight'), true, 'Thursday 23:00');
  assert.equal(inUsSession(T('2026-12-04T08:59:00Z'), 'overnight'), true, 'Friday 3:59');
  assert.equal(inUsSession(T('2026-12-05T00:59:00Z'), 'overnight'), true, 'Friday 19:59 (after hours)');
  assert.equal(inUsSession(T('2026-12-05T01:00:00Z'), 'overnight'), false, 'Friday 20:00: no overnight session');
  assert.equal(inUsSession(T('2026-12-05T07:00:00Z'), 'overnight'), false, 'Saturday 2:00');
  // Summer (UTC-4)
  assert.equal(inUsSession(T('2026-07-06T00:00:00Z'), 'overnight'), true, 'Sunday 20:00 in summer');
  assert.equal(isUsOvernight(T('2026-07-05T23:59:00Z')), false, 'Sunday 19:59 in summer');
  assert.equal(inUsSession(T('2026-07-10T07:59:00Z'), 'overnight'), true, 'Friday 3:59 in summer');
});

test('24/5 session: 4:00-20:00 and the other modes are exactly as before, every minute of two weeks', () => {
  for (const start of [T('2026-11-29T00:00:00Z'), T('2026-07-05T00:00:00Z')]) {
    for (let t = start; t < start + 7 * 86400; t += 60) {
      assert.equal(inUsSession(t), before24(t), `regular ${t}`);
      assert.equal(inUsSession(t, true), before24(t, true), `ext ${t}`);
      if (before24(t, true)) {
        assert.equal(inUsSession(t, 'overnight'), true, `overnight mode keeps 4:00-20:00 ${t}`);
        assert.equal(isUsOvernight(t), false, `4:00-20:00 is never the overnight session ${t}`);
      } else assert.equal(inUsSession(t, 'overnight'), isUsOvernight(t));
    }
  }
});

test('overnightStart: 20:00 the evening before, null from 4:00 to 20:00', () => {
  const day = T('2026-12-01T00:00:00Z'); // chart time: New York's clock read as UTC
  assert.equal(overnightStart(day + 20 * H), day + 20 * H);
  assert.equal(overnightStart(day + 23 * H + 59 * 60), day + 20 * H);
  assert.equal(overnightStart(day + 3 * H + 59 * 60), day - 4 * H);
  assert.equal(overnightStart(day + 4 * H), null);
  assert.equal(overnightStart(day + 19 * H + 59 * 60), null);
});

test('Alpaca boats feed: same 16-minute rule, feed=boats; the default stays sip', async () => {
  const asked = [];
  const fetchFn = async (u) => { asked.push(u); return { ok: true, status: 200, json: async () => ({ bars: [{ t: '2026-12-01T02:00:00Z', o: 1, h: 1, l: 1, c: 1, v: 5 }], next_page_token: null }) }; };
  const now = T('2026-12-01T06:30:00Z');
  const bars = await alpacaBars('AAPL', T('2026-12-01T01:00:00Z'), now, { keyId: 'k', secret: 's' }, { fetchFn, now, feed: 'boats' });
  assert.equal(bars.length, 1);
  const q = new URL(asked[0]).searchParams;
  assert.equal(q.get('feed'), 'boats');
  assert.equal(q.get('end'), new Date((now - 16 * 60) * 1000).toISOString());
  await alpacaBars('AAPL', T('2026-12-01T01:00:00Z'), now, { keyId: 'k', secret: 's' }, { fetchFn, now });
  assert.equal(new URL(asked[1]).searchParams.get('feed'), 'sip');
  assert.equal(ALPACA_NIGHT, '1m+night');
  assert.ok(monthBytes({ provider: 'alpaca', interval: ALPACA_NIGHT }) < monthBytes({ provider: 'alpaca', interval: '1m' }));
  assert.equal(seriesLabel({ symbol: 'AAPL', interval: ALPACA_NIGHT }), 'AAPL 1m 24/5');
});

// A winter Monday and Tuesday of 5-minute chart bars (4:00-20:00, chart time = New York's clock) and the
// overnight minutes between them (UTC), with a daytime bar and a Saturday one that must be ignored.
const off = -5 * H;
const mon = T('2026-11-30T00:00:00Z');
const day5m = [mon, mon + 86400].flatMap((d) => Array.from({ length: 16 * 12 }, (_, i) => d + 4 * H + i * 300)).map((t, i) => bar(t, i % 7, { utcTime: t - off }));
const nightUtc = [
  ...Array.from({ length: 60 }, (_, i) => T('2026-12-01T01:00:00Z') + i * 7 * 60), // Monday 20:00 on, every 7 minutes
  T('2026-12-01T17:00:00Z'), // a daytime bar (12:00): not overnight
  T('2026-12-06T03:00:00Z'), // Saturday 22:00: no session
].map((t, i) => bar(t, i % 5));
const isNightChart = (b) => overnightStart(b.time) != null;

test('withOvernightBars: 4:00-20:00 untouched, the night grouped from 20:00 with its UTC time', () => {
  const out = withOvernightBars(day5m, nightUtc, { spacing: 300, tz: NY, off, utcAt: chartBucketUtc(NY, off) });
  assert.deepEqual(out.filter((b) => !isNightChart(b)), day5m, 'the day bars are the same objects, in the same order');
  const night = out.filter(isNightChart);
  assert.ok(night.length > 50);
  assert.ok(night.every((b) => (b.time - overnightStart(b.time)) % 300 === 0), 'on the 5-minute grid from 20:00');
  assert.ok(night.every((b) => b.utcTime === b.time - off));
  assert.equal(night[0].time, mon + 20 * H);
  const vol = nightUtc.slice(0, 60).reduce((s, b) => s + b.volume, 0);
  assert.equal(night.reduce((s, b) => s + b.volume, 0), vol, 'every overnight minute counted once, the stray ones not at all');
  assert.deepEqual(out.map((b) => b.time), [...out.map((b) => b.time)].sort((a, b) => a - b));
});

test('withOvernightBars with grouped timeframes: the day groups as before (2h from session opens, 45m from the first bar)', () => {
  const starts = [mon + 4 * H, mon + 86400 + 4 * H];
  const utcAt = chartBucketUtc(NY, off);
  const two = withOvernightBars(day5m, nightUtc, { spacing: 300, aggregate: 7200, tz: NY, off, starts, utcAt });
  assert.deepEqual(two.filter((b) => !isNightChart(b)), aggregateSessions(day5m, 7200, { anchor: (t) => sessionStart(t, null, starts), utcAt }));
  assert.deepEqual(two.filter(isNightChart).map((b) => (b.time - mon) / H), [20, 22, 24, 26]);
  const odd = withOvernightBars(day5m, nightUtc, { spacing: 300, aggregate: 2700, tz: NY, off, utcAt });
  assert.deepEqual(odd.filter((b) => !isNightChart(b)), aggregateSessions(day5m, 2700, { utcAt }));
  assert.equal(odd.filter(isNightChart)[0].time, mon + 20 * H, 'the night starts its own 45-minute grid at 20:00');
});

test('server: older Alpaca bars keep 4:00-20:00 as before, 24/5 adds the night (server filter)', async () => {
  const src = readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function yahooOlder('), src.indexOf('/** A crypto chart'));
  // Alpaca minutes (UTC): sip 4:00-20:00 on Monday and Tuesday, and the overnight minutes from boats.
  const sip = day5m.flatMap((b) => [0, 60, 120].map((s) => bar(b.utcTime + s, 1)));
  const history = {
    settings: { alpaca: { keyId: 'k', secret: 's' } },
    older: async (key, o) => ({ bars: (key.interval === ALPACA_NIGHT ? nightUtc : sip).filter((b) => b.time < o.before && (o.from == null || b.time >= o.from)), done: true }),
  };
  const info = new Map([['AAPL', { tz: NY, off, sessionOpen: 4 * H, type: 'EQUITY', currency: 'USD' }]]);
  const older = new Function('parseTf', 'yahooPlan', 'yahooInfo', 'offsetAt', 'chartBucketUtc', 'history', 'alpacaKeyFor', 'alpacaSymbol', 'aggregateSessions', 'sessionStart', 'inUsSession', 'isUsOvernight', 'overnightStart', 'ALPACA_NIGHT',
    `${fn}; return yahooOlder;`)(parseTf, yahooPlan, info, offsetAt, chartBucketUtc, history, () => ({ provider: 'alpaca', symbol: 'AAPL', interval: '1m' }), () => 'AAPL', aggregateSessions, sessionStart, inUsSession, isUsOvernight, overnightStart, ALPACA_NIGHT);
  const ask = { symbol: 'AAPL', tf: '15m', prepost: true, before: mon + 2 * 86400 + 4 * H, count: 100000 };
  const ext = await older(ask);
  // What the server answered before 24/5: sip minutes of 4:00-20:00, grouped from 4:00.
  const toChart = (b) => ({ ...b, utcTime: b.time, time: b.time + offsetAt(NY, b.time, off) });
  const mins = sip.filter((b) => before24(b.time, true)).map(toChart);
  const was = aggregateSessions(mins, 900, { anchor: (x) => sessionStart(x, 4 * H), trimFirst: true, utcAt: chartBucketUtc(NY, off) }).filter((b) => b.time < ask.before);
  assert.deepEqual(ext.bars, was, 'switch off: unchanged');
  const all = await older({ ...ask, overnight: true });
  assert.deepEqual(all.bars.filter((b) => !isNightChart(b)), was, 'switch on: 4:00-20:00 unchanged');
  const night = all.bars.filter(isNightChart);
  assert.ok(night.length > 20 && night.every((b) => (b.time - overnightStart(b.time)) % 900 === 0));
  assert.deepEqual(await older({ ...ask, prepost: false, overnight: true }), await older({ ...ask, prepost: false }), 'without extended hours 24/5 does nothing');
});

test('live: overnight trades build candles only with 24/5 (else the price line)', () => {
  const feedSource = readFileSync(new URL('../public/js/datafeed.js', import.meta.url), 'utf8');
  const src = feedSource.slice(feedSource.indexOf('class YahooFeed'), feedSource.indexOf('export async function prefetchYahooChart'));
  let receive;
  const yahooLive = { subscribe: (ticker, cb) => { receive = cb; return () => {}; } };
  const Yahoo = new Function('yahooLive', 'setTimeout', 'clearTimeout', 'REGULAR_SESSION', 'PRE_MARKET', 'AFTER_HOURS', `${src}; return YahooFeed;`)(yahooLive, () => 1, () => {}, 1, 0, 2);
  for (const night of [false, true]) {
    const feed = Object.assign(Object.create(Yahoo.prototype), {
      ticker: 'AAPL', tf: tfById('5m'), tzOffset: off, server: true, dayVolume: null, ext: true, night,
      historyController: new AbortController(),
    });
    let tick = null, line = null;
    feed.subscribe({ bars: () => {}, status: () => {}, tick: (x) => { tick = x; }, extended: (x) => { line = x; } });
    receive({ t: T('2026-12-01T06:30:00Z') * 1000, p: 344.5, v: 100, m: 4 }); // Yahoo: overnight
    assert.equal(!!tick, night, `candle with 24/5 ${night ? 'on' : 'off'}`);
    assert.equal(!!line, !night, 'else the price line');
    feed.close();
  }
});

test('chart: overnight bars that arrive after live candles fill the gap (only when the feed says lateBars)', () => {
  const cv = readFileSync(new URL('../public/js/chart-view.js', import.meta.url), 'utf8');
  const body = cv.slice(cv.indexOf('  applyBars('), cv.indexOf('  markDirty(i) {'));
  const sameBar = (a, b) => a.time === b.time && a.open === b.open && a.high === b.high && a.low === b.low && a.close === b.close && a.volume === b.volume;
  const replaceBarTail = () => { throw new Error('not used by this test'); };
  const proto = new Function('sameBar', 'replaceBarTail', `return { ${body}, ${cv.slice(cv.indexOf('  indexOfTime(t) {'), cv.indexOf('return -1;', cv.indexOf('  indexOfTime(t) {')) + 10)} } };`)(sameBar, replaceBarTail);
  const m = (t, v = 1) => bar(t, 0, { volume: v });
  const run = (lateBars) => {
    // History to 6:37, then candles from live trades at 6:53 and 6:54; the refresh brings 6:30-6:41.
    const view = Object.assign(Object.create(proto), { bars: [m(630), m(636), m(637), m(653, 0), m(654, 0)], feed: { lateBars }, tf: { sec: 60 }, state: {}, lastTickAt: 0, renders: 0, renderAll() { this.renders++; }, markDirty() {} });
    view.applyBars([630, 636, 637, 638, 639, 640, 641].map((t) => m(t, 5)));
    return view;
  };
  const on = run(true);
  assert.deepEqual(on.bars.map((b) => b.time), [630, 636, 637, 638, 639, 640, 641, 653, 654]);
  assert.equal(on.renders, 1);
  const off = run(false);
  assert.deepEqual(off.bars.map((b) => b.time), [630, 636, 637, 653, 654], 'without 24/5: as before');
});
