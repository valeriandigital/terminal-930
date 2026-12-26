// Yahoo before the US market opens: the day before has no close in the daily bars yet, and the
// watchlist's % change is measured from it. Values from real answers of 23 Dec 2026, 11:00 UTC.
// Run: node test/premarket-quotes.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeChart, pendingClose, sparkQuote } from '../server.mjs';
globalThis.window = new EventTarget();
const { yahooChangeBase } = await import('../public/js/datafeed.js');

const sec = (text) => Date.parse(text) / 1000;
const NVDA = { symbol: 'NVDA', instrumentType: 'EQUITY', gmtoffset: -18000, exchangeTimezoneName: 'America/New_York', shortName: 'NVIDIA Corporation', priceHint: 2,
  regularMarketTime: sec('2026-12-22T21:00:00Z'), regularMarketPrice: 134.93, chartPreviousClose: 141.44 };
const DAILY = { spacing: 86400, interval: '1d', daily: true };
const daily = (meta, days, closes) => ({ chart: { result: [{ meta, timestamp: days.map((d) => sec(`${d}T14:30:00Z`)),
  indicators: { quote: [{ open: closes.map(() => 134.91), high: closes.map(() => 142), low: closes.map(() => 133.89), close: closes, volume: closes.map(() => 203071043) }] } }] } });

test('the last daily bar without a close gets the regular price of that day', () => {
  const { bars } = normalizeChart(daily(NVDA, ['2026-12-18', '2026-12-21', '2026-12-22'], [141.22, 141.44, null]), DAILY);
  assert.deepEqual(bars.map((b) => b.close), [141.22, 141.44, 134.93]);
  assert.equal(bars.at(-1).time, sec('2026-12-22T00:00:00Z'));
});

test('a missing close in the middle, or a price of another day, stays missing', () => {
  const middle = normalizeChart(daily(NVDA, ['2026-12-18', '2026-12-21', '2026-12-22'], [141.22, null, 134.93]), DAILY);
  assert.deepEqual(middle.bars.map((b) => b.close), [141.22, 134.93]);
  assert.equal(pendingClose(NVDA, sec('2026-12-21T14:30:00Z'), DAILY, -18000), null);
  assert.equal(pendingClose(NVDA, sec('2026-12-23T14:30:00Z'), DAILY, -18000), null);
  assert.equal(pendingClose({ ...NVDA, regularMarketPrice: undefined }, sec('2026-12-22T14:30:00Z'), DAILY, -18000), null);
});

test('a quote carries the last close and when it was, for what trades in daily sessions', () => {
  const q = sparkQuote('NVDA', NVDA);
  assert.equal(q.price, 134.93);
  assert.equal(q.prevClose, 141.44);
  assert.equal(q.lastClose, 134.93);
  assert.equal(q.sessionTime, NVDA.regularMarketTime);
  assert.equal(q.change.toFixed(2), '-4.60');
  for (const instrumentType of ['FUTURE', 'CURRENCY', 'CRYPTOCURRENCY']) {
    assert.ok(!('lastClose' in sparkQuote('GC=F', { ...NVDA, instrumentType })), instrumentType);
  }
});

test('a live trade is measured from the close before its own session', () => {
  const base = sparkQuote('NVDA', NVDA);
  const at = (text, m) => yahooChangeBase(base, { t: Date.parse(text), m });
  assert.equal(at('2026-12-22T20:00:00Z', 1), 141.44, 'the session itself');
  assert.equal(at('2026-12-22T22:00:00Z', 2), 141.44, 'after-hours of the same day');
  assert.equal(at('2026-12-23T02:00:00Z', 3), 134.93, 'overnight, still the same day in New York');
  assert.equal(at('2026-12-23T11:00:00Z', 0), 134.93, 'pre-market of the next day');
  assert.equal(at('2026-12-23T14:31:00Z', 1), 134.93, 'the open, before the quote was polled again');
  assert.equal(yahooChangeBase({ prevClose: 3600 }, { t: Date.parse('2026-12-23T11:00:00Z'), m: 1 }), 3600, 'futures');
  assert.equal(yahooChangeBase({}, { t: 1, m: 1 }), null);
  assert.equal(yahooChangeBase(undefined, { t: 1, m: 1 }), null);
});
