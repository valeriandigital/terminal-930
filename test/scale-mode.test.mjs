// Price-scale state: saved-layout migration, compare forcing, and the frozen
// lock. ChartView methods run on a bare prototype with fake price scales, so
// no chart is created (same pattern as test/indicator-legend.test.mjs).
// Run: node test/scale-mode.test.mjs
import assert from 'node:assert/strict';
globalThis.window = new EventTarget();
const { ChartView, normalizeChartState } = await import('../public/js/chart-view.js');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

function fakeScale(range = null) {
  return {
    range,
    auto: null,
    applied: null,
    modes: [],
    visibleSet: null,
    getVisibleRange() { return this.range; },
    setAutoScale(on) { this.auto = on; },
    setVisibleRange(r) { this.visibleSet = r; },
    applyOptions(o) { this.applied = o; if ('mode' in o) this.modes.push(o.mode); },
  };
}

function view({ scaleMode = 'normal', compares = 0, lock = false, range = null, unit = 'price' } = {}) {
  const v = Object.create(ChartView.prototype);
  v.state = normalizeChartState({ indicators: [], scaleMode });
  v.state.lockScale = lock;
  v.state.invertScale = false;
  v.compareEntries = new Map(Array.from({ length: compares }, (_, i) => [`S${i}`, {}]));
  v.state.lockRange = lock ? { ...range, unit } : null;
  const psRight = fakeScale(range);
  const psMain = fakeScale(range);
  v.chart = { priceScale: () => psRight };
  v.main = { priceScale: () => psMain };
  return { v, psRight, psMain };
}

ok('saved layouts migrate logScale to the log mode', () => {
  assert.equal(normalizeChartState({ indicators: [], logScale: true }).scaleMode, 'log');
  assert.equal(normalizeChartState({ indicators: [], logScale: false }).scaleMode, 'normal');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'percent' }).scaleMode, 'percent');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'indexed' }).scaleMode, 'indexed');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'bogus', logScale: true }).scaleMode, 'log');
  assert.equal(normalizeChartState({ indicators: [], scaleMode: 'bogus' }).scaleMode, 'normal');
});

ok('without compares the stored mode applies as-is', () => {
  for (const m of ['normal', 'log', 'percent', 'indexed']) {
    assert.equal(view({ scaleMode: m }).v.scaleModeApplied(), m, m);
  }
});

ok('with compares, log/percent/normal all apply as percent; indexed still wins', () => {
  for (const m of ['normal', 'log', 'percent']) {
    assert.equal(view({ scaleMode: m, compares: 1 }).v.scaleModeApplied(), 'percent', m);
  }
  assert.equal(view({ scaleMode: 'indexed', compares: 1 }).v.scaleModeApplied(), 'indexed');
});

ok('applyScaleMode never touches autoscale (a dragged axis must survive renders)', () => {
  const { v, psMain } = view({ scaleMode: 'log', lock: false });
  v.applyScaleMode();
  assert.equal(psMain.auto, null);
  assert.ok(psMain.applied && 'mode' in psMain.applied, 'mode was applied');
  const locked = view({ scaleMode: 'log', lock: true, range: { from: 10, to: 20 } });
  locked.v.applyScaleMode();
  assert.equal(locked.psMain.auto, null, 'even locked, renders do not call setAutoScale');
});

ok('locking freezes the range visible at toggle time and restores it after loads', () => {
  const { v, psRight, psMain } = view({ range: { from: 100, to: 200 } });
  v.toggleScaleLock(true);
  assert.equal(v.state.lockScale, true);
  assert.deepEqual(v.state.lockRange, { from: 100, to: 200, unit: 'price' });
  assert.equal(psMain.auto, false);
  assert.deepEqual(psMain.visibleSet, { from: 100, to: 200 });
  // A later render re-applies the SAME captured range, not whatever the
  // (possibly stale) scale reports now.
  psMain.range = { from: 999, to: 1001 };
  v.applyScaleLock();
  assert.deepEqual(psMain.visibleSet, { from: 100, to: 200 });
  assert.equal(psRight.auto, null, 'only the main series scale is driven');
});

ok('without a usable range on screen the lock stays off', () => {
  for (const bad of [null, { from: 50, to: 50 }, { from: 60, to: 50 }, { from: NaN, to: 10 }]) {
    const { v, psMain } = view({ range: bad });
    v.toggleScaleLock(true);
    assert.equal(v.state.lockScale, false);
    assert.equal(psMain.auto, true, 'auto-scale stays on');
    assert.equal(psMain.visibleSet, null, `range ${JSON.stringify(bad)} not applied`);
  }
});

ok('unlocking clears the frozen range and restores auto-scale', () => {
  const { v, psRight, psMain } = view({ range: { from: 1, to: 2 } });
  v.toggleScaleLock(true);
  v.toggleScaleLock(false);
  assert.equal(v.state.lockScale, false);
  assert.equal(v.state.lockRange, null);
  assert.equal(psMain.auto, true, 'the main series scale drives autoscale');
  assert.equal(psRight.auto, null, 'the chart right scale is not driven separately');
});

/** A scale in log mode as the library has it: ranges go in as logarithms and come out as prices. */
function logScale(offset, prices) {
  const coord = 10 ** -offset, toLog = (p) => Math.log10(p + coord) + offset, toPrice = (l) => 10 ** (l - offset) - coord;
  const ps = fakeScale();
  ps.logs = { from: toLog(prices.from), to: toLog(prices.to) };
  ps.getVisibleRange = () => ({ from: toPrice(ps.logs.from), to: toPrice(ps.logs.to) });
  ps.setVisibleRange = (r) => { ps.logs = r; };
  return ps;
}

ok('a lock on a log scale is set in logarithms, also with the larger offset of prices under 1', () => {
  for (const [offset, from, to] of [[4, 100, 200], [6, 0.02, 0.05], [9, 0.0000121, 0.0000145]]) {
    const { v } = view({ scaleMode: 'log' });
    const ps = logScale(offset, { from, to });
    v.main = { priceScale: () => ps };
    v.toggleScaleLock(true);
    const r = ps.getVisibleRange();
    assert.ok(Math.abs(r.from / from - 1) < 1e-9 && Math.abs(r.to / to - 1) < 1e-9, `${r.from} to ${r.to}, wanted ${from} to ${to}`);
  }
});

ok('normal to log sets a held range again; an automatic one is left to the library', () => {
  for (const autoScale of [false, true]) {
    const { v, psMain } = view({ range: { from: 100, to: 200 } });
    psMain.options = () => ({ mode: 0, invertScale: false, autoScale });
    let set = null;
    v.setPriceRange = (r) => { set = r; };
    v.state.scaleMode = 'log';
    v.applyScaleMode();
    assert.deepEqual(set, autoScale ? null : { from: 100, to: 200 });
  }
});

ok('percent back to prices turns auto-scale on: the held numbers were percent', () => {
  const { v, psMain } = view({ range: { from: -5, to: 12 } });
  psMain.options = () => ({ mode: 2, invertScale: false, autoScale: false });
  v.applyScaleMode();
  assert.equal(psMain.auto, true);
  assert.equal(psMain.visibleSet, null);
});

ok('normal to log keeps the lock; to percent or indexed, whose numbers mean something else, ends it', () => {
  const { v, psMain } = view({ range: { from: 100, to: 200 } });
  v.toggleScaleLock(true);
  v.state.scaleMode = 'log';
  v.applyScaleMode();
  assert.equal(v.state.lockScale, true);
  v.state.scaleMode = 'percent';
  v.applyScaleMode();
  assert.equal(v.state.lockScale, false);
  assert.equal(v.state.lockRange, null);
  assert.equal(psMain.auto, true);
});

ok('another symbol ends the lock', () => {
  const { v, psMain } = view({ range: { from: 100, to: 200 } });
  v.state.symbol = 'YAHOO:NVDA';
  v.load = () => {};
  v.hooks = {};
  v.toggleScaleLock(true);
  v.setSymbol('BINANCE:BTCUSDT');
  assert.equal(v.state.lockScale, false);
  assert.equal(psMain.auto, true);
});

ok('a saved lock comes back with its range, and is dropped without one', () => {
  const range = { from: 1, to: 2, unit: 'price' };
  assert.deepEqual(normalizeChartState({ indicators: [], lockScale: true, lockRange: range }).lockRange, range);
  assert.equal(normalizeChartState({ indicators: [], lockScale: true, lockRange: range }).lockScale, true);
  for (const bad of [undefined, null, {}, { from: 2, to: 1 }, { from: 'x', to: 3 }]) {
    const s = normalizeChartState({ indicators: [], lockScale: true, lockRange: bad });
    assert.equal(s.lockScale, false);
    assert.equal(s.lockRange, null);
  }
  assert.equal(normalizeChartState({ indicators: [], lockScale: false, lockRange: range }).lockRange, null);
});

ok('a mode already set is not set again (it would turn auto-scale back on)', () => {
  const { v, psMain } = view({ scaleMode: 'percent' });
  psMain.options = () => ({ mode: 2, invertScale: false });
  v.applyScaleMode();
  assert.equal(psMain.applied, null);
  v.state.invertScale = true;
  v.applyScaleMode();
  assert.deepEqual(psMain.applied, { mode: 2, invertScale: true });
});

console.log(`scale-mode: ${n} checks passed`);
