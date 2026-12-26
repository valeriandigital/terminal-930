// A finished day that Yahoo sends without a close (issue #113): NVDA's 22 Dec 2026 came like that on
// 23 Dec, and the daily chart went from 21 Dec straight to 23 Dec. Offline: Yahoo's answers are made here.
// Run: node test/missing-close.test.mjs
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { closeGaps, fillCloses, normalizeChart, startServer } from '../server.mjs';
globalThis.window = new EventTarget();
const { ChartView } = await import('../public/js/chart-view.js');

const sec = (text) => Date.parse(text) / 1000;
const DAY = 86400;
const DAILY = { interval: '1d', spacing: DAY, daily: true };
const META = { symbol: 'NVDA', instrumentType: 'EQUITY', gmtoffset: -18000, exchangeTimezoneName: 'America/New_York',
  regularMarketTime: sec('2026-12-23T21:00:00Z'), regularMarketPrice: 140.81 };
const row = (time, o, h, l, c, v) => ({ time, o, h, l, c, v });
const answer = (rows, meta = {}) => ({ chart: { result: [{ meta: { ...META, ...meta }, timestamp: rows.map((r) => r.time),
  indicators: { quote: [{ open: rows.map((r) => r.o), high: rows.map((r) => r.h), low: rows.map((r) => r.l), close: rows.map((r) => r.c), volume: rows.map((r) => r.v) }] } }] } });
const d = (day, ...v) => row(sec(`2026-12-${day}T14:30:00Z`), ...v);
const D18 = d(18, 140, 142, 139, 141.22, 1e6), D21 = d(21, 141, 143, 140, 141.44, 1e6);
const D22 = d(22, 134.9, 136.45, 133.89, null, 2e8), D23 = d(23, 136, 141, 135, 140.81, 1e6);
const HALF_HOURS = answer([
  row(sec('2026-12-22T14:30:00Z'), 134.44, 136.45, 134, 135.5, 5e7),
  row(sec('2026-12-22T20:30:00Z'), 135, 135.2, 133.89, 134.91, 6e7),
  row(sec('2026-12-23T14:30:00Z'), 136, 136, 136, 136, 0), // the live point Yahoo adds past the asked range
]);
const days = (bars) => bars.map((b) => new Date(b.time * 1000).getUTCDate());

test('the day keeps its own prices and takes the close of its last half hour', () => {
  const json = answer([D18, D21, D22, D23]);
  const gaps = closeGaps(json, DAILY);
  assert.deepEqual(gaps, [{ i: 2, from: D22.time, to: D23.time }]);
  const { bars } = normalizeChart(fillCloses(json, gaps, HALF_HOURS), DAILY);
  assert.deepEqual(days(bars), [18, 21, 22, 23]);
  assert.deepEqual([bars[2].open, bars[2].high, bars[2].low, bars[2].close, bars[2].volume], [134.9, 136.45, 133.89, 134.91, 2e8]);
  assert.equal(json.chart.result[0].indicators.quote[0].close[2], null, 'the kept answer is not changed');
});

test('a day with no prices at all is built from its half hours, a holiday stays out', () => {
  const empty = answer([D18, D21, d(22, null, null, null, null, null), D23]);
  const { bars } = normalizeChart(fillCloses(empty, closeGaps(empty, DAILY), HALF_HOURS), DAILY);
  assert.deepEqual([bars[2].open, bars[2].high, bars[2].low, bars[2].close, bars[2].volume], [134.44, 136.45, 133.89, 134.91, 1.1e8]);
  const holiday = normalizeChart(fillCloses(empty, closeGaps(empty, DAILY), answer([])), DAILY);
  assert.deepEqual(days(holiday.bars), [18, 21, 23]);
});

test('nothing is asked for when every close is there or the quote has the newest one', () => {
  assert.deepEqual(closeGaps(answer([D18, D21, D23]), DAILY), []);
  assert.deepEqual(closeGaps(answer([D18, D21, D22], { regularMarketTime: sec('2026-12-22T21:00:00Z'), regularMarketPrice: 134.93 }), DAILY), []);
  assert.deepEqual(closeGaps(answer([D18, D21, D22, D23]), { interval: '30m', spacing: 1800 }), [], 'intraday');
  assert.deepEqual(closeGaps(answer([D21, D22, d(23, null, null, null, null, null)]), DAILY).map((g) => g.i), [1], 'a newest day without a trade yet');
  assert.deepEqual(closeGaps(answer([{ ...D22, time: sec('2026-09-01T13:30:00Z') }, D23]), DAILY), [], 'older than the 30-minute bars');
});

test('the newest day is asked for when the price is already of the next one', () => {
  const [gap] = closeGaps(answer([D18, D21, D22], { regularMarketTime: sec('2026-12-23T14:31:00Z') }), DAILY);
  assert.deepEqual(gap, { i: 2, from: D22.time, to: D22.time + DAY });
});

test('a futures day ends at 17:00', () => {
  const at = (day) => sec(`2026-12-${day}T05:00:00Z`);
  const [gap] = closeGaps(answer([row(at(21), 1, 1, 1, 1, 1), row(at(22), 1, 1, 1, null, 1), row(at(23), 1, 1, 1, 1, 1)], { instrumentType: 'FUTURE' }), DAILY);
  assert.equal(gap.to, sec('2026-12-22T22:00:00Z'));
});

test('the server sends the day, with one extra request', async () => {
  const real = globalThis.fetch;
  const asked = [];
  let halfHours = true;
  globalThis.fetch = async (url) => {
    const u = new URL(url);
    asked.push(u);
    if (u.searchParams.get('interval') === '30m' && !halfHours) return Response.json({}, { status: 500 });
    return Response.json(u.searchParams.get('interval') === '30m' ? HALF_HOURS : answer([D18, D21, D22, D23]));
  };
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1', mcp: false });
  const get = (symbol, live) => new Promise((resolve, reject) => http.get(`http://127.0.0.1:${port}/api/yahoo/chart?symbol=${symbol}&tf=1D${live ? '&live=1' : ''}`, (res) => {
    let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve(JSON.parse(s)));
  }).on('error', reject));
  try {
    assert.deepEqual(days((await get('NVDA')).bars), [18, 21, 22, 23]);
    const extra = asked.filter((u) => u.searchParams.get('interval') === '30m');
    assert.equal(extra.length, 1);
    assert.equal(extra[0].searchParams.get('period1'), String(D22.time));
    assert.equal(extra[0].searchParams.get('period2'), String(D23.time));
    assert.deepEqual(days((await get('NVDA', true)).bars), [18, 21, 22, 23], 'the refresh');
    assert.equal(asked.filter((u) => u.searchParams.get('interval') === '30m').length, 1, 'kept for the next refresh');
    halfHours = false;
    assert.deepEqual(days((await get('AMD')).bars), [18, 21, 23], 'no half hours: the rest of the chart still comes');
    const failed = asked.filter((u) => u.searchParams.get('interval') === '30m').length;
    assert.deepEqual(days((await get('AMD', true)).bars), [18, 21, 23]);
    assert.equal(asked.filter((u) => u.searchParams.get('interval') === '30m').length, failed, 'a failed request waits a minute');
  } finally {
    globalThis.fetch = real;
    server.closeAllConnections?.();
    server.close();
  }
});

const bar = (day, close = day) => ({ time: sec(`2026-12-${day}T00:00:00Z`), open: 1, high: 50, low: 1, close, volume: 1 });
function view(list, { lateBars = true, id = '1D' } = {}) {
  const v = Object.create(ChartView.prototype);
  return Object.assign(v, { bars: list.map((n) => bar(n)), state: { symbol: 'NVDA', tf: id }, meta: { tzOffset: 0 }, feed: { lateBars },
    lastTickAt: 0, tickBars: new Set(), renders: 0, renderAll() { this.renders++; }, markDirty() {} });
}

test('an open chart keeps a day the refresh lacks, and adds one that comes late', () => {
  const open = view([18, 21, 22]);
  open.applyBars([bar(18), bar(21), bar(23)]);
  assert.deepEqual(days(open.bars), [18, 21, 22, 23]);
  const late = view([18, 21, 23]);
  late.applyBars([bar(18), bar(21), bar(22), bar(23)]);
  assert.deepEqual(days(late.bars), [18, 21, 22, 23]);
  assert.equal(late.renders, 1);
  late.applyBars([bar(18), bar(21), bar(22), bar(23)]);
  assert.equal(late.renders, 1, 'drawn again once');
});

test('a day started by live trades still goes when the official bars put it elsewhere', () => {
  const v = view([17, 18]); // futures: Sunday 20 Dec's evening trades belong to Monday
  v.applyTick({ time: bar(20).time + 18 * 3600, price: 7 });
  assert.deepEqual(days(v.bars), [17, 18, 20]);
  v.applyBars([bar(17), bar(18), bar(21)]);
  assert.deepEqual(days(v.bars), [17, 18, 21]);
  // Once an official answer has had the day, it stays.
  const w = view([18, 21]);
  w.applyTick({ time: bar(22).time + 10 * 3600, price: 7 });
  w.applyBars([bar(18), bar(21), bar(22)]);
  w.applyBars([bar(18), bar(21), bar(23)]);
  assert.deepEqual(days(w.bars), [18, 21, 22, 23]);
});

test('other feeds take the official bars as before', () => {
  const v = view([18, 21, 22], { lateBars: false });
  v.applyBars([bar(18), bar(21), bar(23)]);
  assert.deepEqual(days(v.bars), [18, 21, 23]);
});
