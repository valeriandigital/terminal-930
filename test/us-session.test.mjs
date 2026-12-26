// Pre-market and after-hours shading: which bars are colored, and where (public/js/us-session.js,
// BarShade in primitives.js, sessionShading in chart-view.js).
// Run: node test/us-session.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closesEarly, extendedPart } from '../public/js/us-session.js';
globalThis.window = new EventTarget();
const { BarShade } = await import('../public/js/primitives.js');
const { ChartView, setSessionShade, setChartPalette } = await import('../public/js/chart-view.js');

const ny = (text) => Date.parse(`${text}Z`) / 1000; // New York wall clock, as the bars have it

test('4:00 to 9:30 is pre-market, 16:00 to 20:00 after hours', () => {
  const at = (hm) => extendedPart(ny(`2026-12-22T${hm}`));
  assert.deepEqual(['03:59', '04:00', '09:29', '09:30', '15:59', '16:00', '19:59', '20:00'].map(at),
    [null, 'pre', 'pre', null, null, 'post', 'post', null]);
});

test('after an early close, after hours are 13:00 to 17:00', () => {
  for (const day of ['2026-11-27', '2026-12-24', '2025-11-28', '2025-07-03', '2025-12-24', '2028-07-03']) {
    assert.ok(closesEarly(ny(`${day}T10:00`)), day);
  }
  // A plain Friday, Christmas Eve and July 3 on a Friday (holiday observed) or on a weekend.
  for (const day of ['2026-11-20', '2027-12-24', '2026-07-03', '2022-12-24', '2026-12-23']) {
    assert.ok(!closesEarly(ny(`${day}T10:00`)), day);
  }
  const at = (hm) => extendedPart(ny(`2026-12-24T${hm}`));
  assert.deepEqual(['09:00', '12:59', '13:00', '16:59', '17:00'].map(at), ['pre', null, 'post', 'post', null]);
});

test('only intraday charts of US stocks and ETFs, and only when switched on', () => {
  setChartPalette('dark', { preMarket: '#111111', afterHours: '#222222' }, {});
  const v = Object.create(ChartView.prototype);
  v.bars = [{ time: ny('2026-12-22T08:00') }, { time: ny('2026-12-22T10:00') }, { time: ny('2026-12-22T17:00') }];
  v.state = { tf: '5m' };
  v.meta = { exchangeTz: 'America/New_York', type: 'EQUITY' };
  assert.equal(v.sessionShading(), null, 'off by default');
  setSessionShade(true);
  const shade = v.sessionShading();
  assert.deepEqual(v.bars.map(shade.colorAt), ['#111111', null, '#222222']);
  for (const [meta, tf] of [[{ ...v.meta, type: 'FUTURE' }, '5m'], [{ ...v.meta, exchangeTz: 'Europe/Berlin' }, '5m'], [v.meta, '1D'], [null, '5m']]) {
    assert.equal(Object.assign(Object.create(ChartView.prototype), { bars: v.bars, state: { tf }, meta }).sessionShading(), null);
  }
  setSessionShade(false);
});

test('one rectangle per run of bars, from edge to edge, the whole height', () => {
  const rects = [];
  const ctx = { fillStyle: '', fillRect(...r) { rects.push([this.fillStyle, ...r]); } };
  const colors = ['a', 'a', null, 'b', 'a'];
  const shade = new BarShade(() => ({ bars: colors, colorAt: (c) => c }));
  shade.attached({ chart: { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 4 }), logicalToCoordinate: (i) => 10 + i * 6 }) } });
  shade.draw({ useBitmapCoordinateSpace: (fn) => fn({ context: ctx, bitmapSize: { width: 100, height: 50 }, horizontalPixelRatio: 2 }) });
  assert.deepEqual(rects, [['a', 14, 0, 24, 50], ['b', 50, 0, 12, 50], ['a', 62, 0, 12, 50]]);
});
