// Quick ranges for the footer: the start of each range and the timeframe it is read on.
// Run: node test/chart-range.test.mjs
import assert from 'node:assert/strict';
import { RANGES, RANGE_TF, rangeStart } from '../public/js/chart-range.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

const DAY = 86400;
const now = Date.UTC(2026, 11, 9, 14, 30) / 1000; // 9 Dec 2026

ok('the range buttons go from one day to everything', () => {
  assert.deepEqual(RANGES, ['1D', '7D', '1M', '3M', 'YTD', '1Y', '5Y', 'ALL']);
});

ok('fixed spans count back from now', () => {
  assert.equal(rangeStart('1D', now), now - DAY);
  assert.equal(rangeStart('7D', now), now - 7 * DAY);
  assert.equal(rangeStart('1M', now), now - 30 * DAY);
  assert.equal(rangeStart('1Y', now), now - 365 * DAY);
  assert.equal(rangeStart('5Y', now), now - 5 * 365 * DAY);
});

ok('YTD starts at 1 January of the current year', () => {
  assert.equal(rangeStart('YTD', now), Date.UTC(2026, 0, 1) / 1000);
  assert.equal(rangeStart('YTD', Date.UTC(2027, 0, 1) / 1000), Date.UTC(2027, 0, 1) / 1000, 'on 1 January: the same instant');
});

ok('ALL has no start: everything loaded', () => {
  assert.equal(rangeStart('ALL', now), null);
});

ok('an unknown range falls back to one day', () => {
  assert.equal(rangeStart('nope', now), now - DAY);
});

ok('counting back from the last bar never inverts on a weekend', () => {
  // US stock (UTC-5): bar times are chart times, Friday's close stamped
  // 16:00. On Sunday the wall clock is more than a day past that stamp, so
  // rangeStart(Date.now()) would start AFTER the last bar. showRange anchors
  // on the last bar's chart time instead, so the target stays before it.
  const tz = -5 * 3600;
  const fridayCloseUtc = Date.UTC(2026, 11, 11, 21, 0) / 1000;
  const lastBarChartTime = fridayCloseUtc + tz; // Fri 16:00 in chart seconds
  const sundayNow = Date.UTC(2026, 11, 13, 12, 0) / 1000;
  assert.ok(sundayNow - DAY > lastBarChartTime, 'sanity: wall-clock anchoring really does overshoot');
  const target = rangeStart('1D', lastBarChartTime);
  assert.ok(target < lastBarChartTime, '1D start (chart time) precedes the last bar');
  assert.equal(target, lastBarChartTime - DAY);
});

ok('each range is read on a timeframe that fits it', () => {
  assert.equal(RANGE_TF['1D'], '1m');
  assert.equal(RANGE_TF['7D'], '5m');
  assert.equal(RANGE_TF['1M'], '30m');
  assert.equal(RANGE_TF['3M'], '1D');
  assert.equal(RANGE_TF.YTD, '1D');
  assert.equal(RANGE_TF['1Y'], '1D');
  assert.equal(RANGE_TF['5Y'], '1W');
  assert.equal(RANGE_TF.ALL, '1W');
  for (const id of RANGES) assert.ok(RANGE_TF[id], `${id} has a timeframe`);
});

console.log(`chart-range: ${n} checks passed`);
