import assert from 'node:assert/strict';
// Import the real chart methods without constructing the renderer or starting any feed.
globalThis.window = { addEventListener() {} };
const { ChartView } = await import('../public/js/chart-view.js');
const frames = [];
globalThis.requestAnimationFrame = (fn) => frames.push(fn);
const bar = (time, shift = 0) => ({ time: time + shift, utcTime: time });
function view(bars, range, tfSec, shift = 0) {
  const chart = Object.create(ChartView.prototype);
  chart.bars = bars;
  chart.meta = { tzOffset: shift };
  chart.renderedTfSec = tfSec;
  chart.state = { tf: tfSec === 86400 ? '1D' : tfSec === 604800 ? '1W' : '4h', symbol: 'BINANCE:BTCUSDT' };
  chart.chart = { timeScale: () => ({ getVisibleLogicalRange: () => range, setVisibleLogicalRange: (r) => { range = r; } }) };
  chart.loadGen = 1;
  return chart;
}
const start = 1_700_000_000;
const v = view(Array.from({ length: 10 }, (_, i) => bar(start + i * 86400)), { from: -5, to: 14 }, 86400);
const latest = v.timeframeView();
assert.equal(latest.latest, true);
v.bars = Array.from({ length: 100 }, (_, i) => bar(start + i * 14400, 3600));
v.meta.tzOffset = 3600;
assert.equal(v.positionTimeframeView(latest), true);
assert.deepEqual(v.chart.timeScale().getVisibleLogicalRange(), { from: 85, to: 104 });
// Upstream defers a visible-range assignment to the next frame. Older bars can arrive first.
v.bars = [bar(start - 14400, 3600), ...v.bars];
assert.equal(v.positionTimeframeView(v.viewResetPending.view), true);
assert.deepEqual(v.chart.timeScale().getVisibleLogicalRange(), { from: 86, to: 105 });
for (const frame of frames.splice(0)) frame();
assert.equal(v.viewResetPending, null);
const historical = view(Array.from({ length: 10 }, (_, i) => bar(start + i * 86400)), { from: 0, to: 3.5 }, 86400);
const anchor = historical.timeframeView();
assert.equal(anchor.latest, false);
historical.bars = Array.from({ length: 60 }, (_, i) => bar(start + i * 14400, 3600));
historical.meta.tzOffset = 3600;
assert.equal(historical.positionTimeframeView(anchor), true);
assert.deepEqual(historical.chart.timeScale().getVisibleLogicalRange(), { from: 20, to: 23.5 });
// Binance long timeframes expose loadWindow but return null; the older-page fallback must still run.
const old = view([bar(start + 10 * 86400)], { from: 0, to: 0 }, 14400);
old.feed = { loadWindow() {}, canLoadMore: true };
let paged = 0;
old.loadOlder = async () => { paged++; old.bars.unshift(bar(start)); return 1; };
await old.restoreTimeframeView({ end: start + 1, width: 10, right: 0 }, 1);
assert.equal(paged, 1);
assert.equal(old.chart.timeScale().getVisibleLogicalRange().to, 0);
console.log('timeframe view: latest, historical, early prepend, crypto history fallback passed');
