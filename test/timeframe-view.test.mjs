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
old.meta.type = 'crypto';
let paged = 0;
const feed = { async loadWindow() { return null; }, canLoadMore: true,
  async loadOlder() { paged++; return [bar(start)]; } };
const resolved = await old.loadTimeframeBars(feed, old.bars, { end: start + 1, width: 10, right: 0 }, { sec: 14400 }, 1);
assert.equal(paged, 1);
assert.equal(resolved[0].time, start);
assert.equal(old.bars.length, 1, 'old visible bars remain until target history is loaded');
// A stock random-access miss must not download all intervening months.
old.meta.type = 'stock';
old.state.symbol = 'NASDAQ:AAPL';
await old.loadTimeframeBars(feed, old.bars, { end: start + 1, width: 10, right: 0 }, { sec: 14400 }, 1);
assert.equal(paged, 1);
// One range write when the data for the target is ready; no temporary latest/default range.
old.bars = resolved;
old.main = { priceScale: () => ({ applyOptions() {} }) };
old.live = new Map();
old.compareEntries = new Map();
let writes = [];
old.chart.timeScale = () => ({ setVisibleLogicalRange: r => writes.push(r) });
old.resetView({ end: start + 1, width: 10, right: 0 });
assert.deepEqual(writes, [{ from: -10, to: 0 }]);
// A delayed older page can arrive after the initial range reset frame. Even if the renderer
// shifts its logical indices, the final range must still show the same bars before the next paint.
const late = view(Array.from({ length: 10 }, (_, i) => bar(start + i * 14400)), { from: 2, to: 7 }, 14400);
late.feed = { async loadOlder() { return [bar(start - 14400), bar(start - 28800)].reverse(); } };
late.q = () => ({ hidden: true });
late.tradingHud = { onHistoryChanged() {} };
late.renderAll = () => late.chart.timeScale().setVisibleLogicalRange({ from: 0, to: 5 });
assert.equal(await late.loadOlderNow(), 2);
assert.deepEqual(late.chart.timeScale().getVisibleLogicalRange(), { from: 4, to: 9 });
// Rapid switching invalidates a delayed history response.
let finish;
const stale = view([bar(start + 10 * 86400)], { from: 0, to: 0 }, 14400);
stale.meta.type = 'crypto';
const waiting = stale.loadTimeframeBars({ canLoadMore: true, loadOlder: () => new Promise(r => { finish = r; }) },
  stale.bars, { end: start + 1, width: 10, right: 0 }, { sec: 14400 }, 1);
stale.loadGen++;
finish([bar(start)]);
assert.equal((await waiting).length, 1);
console.log('timeframe view: latest, historical, early/late prepend, pre-render history, single reset, stale response passed');

// Footer range buttons deliberately return to the newest data, even when a normal timeframe
// switch would preserve an old, separately loaded history window.
const footer = view([bar(start)], { from: 0, to: 0 }, 86400);
footer.state.tf = '1D';
footer.timeframeWindow = true;
footer.drawings = { setContext() {} };
footer.hooks = {};
let loadView = 'not loaded';
let visible;
footer.load = async (value) => {
  loadView = value;
  footer.loadGen++;
  footer.timeframeWindow = false;
  footer.bars = [bar(start), bar(start + 86400 * 10)];
  footer.feed = { canLoadMore: false };
};
footer.chart.timeScale = () => ({ setVisibleRange: (r) => { visible = r; } });
await footer.showRange('1M');
assert.equal(loadView, null, 'a range-triggered timeframe change must not reuse the historical viewport');
assert.equal(visible.to, start + 86400 * 10);
assert.equal(footer.range, '1M');
footer.timeframeWindow = true;
loadView = 'not loaded';
await footer.showRange('1M');
assert.equal(loadView, undefined, 'the same timeframe reloads its latest data if it is in a history window');

// A slow range load must not resize a different symbol or timeframe that has already taken over.
let endLoad;
footer.load = () => { footer.loadGen++; return new Promise((resolve) => { endLoad = resolve; }); };
const previous = visible;
const pendingRange = footer.showRange('1D');
footer.loadGen++;
endLoad();
await pendingRange;
assert.equal(visible, previous);
console.log('footer range: latest window and stale-request protections passed');

// A symbol change keeps the number of visible bars (even at a historical position), but
// anchors the next instrument at its latest visible bar and resets the price-scale lock.
const symbol = view(Array.from({length: 500}, (_, i) => bar(start+i*86400)), {from: 30, to: 230}, 86400);
symbol.hooks = {};
symbol.toggleScaleLock = () => {};
symbol.load = async (target) => { symbol.pendingTimeframeView = target; };
symbol.setSymbol('YAHOO:AAA');
assert.equal(symbol.pendingTimeframeView.width, 200);
assert.equal(symbol.pendingTimeframeView.latest, true);
assert.equal(symbol.pendingTimeframeView.right, 11);
symbol.setSymbol('YAHOO:BBB'); // before prior load finished
assert.equal(symbol.pendingTimeframeView.width, 200);
symbol.bars = Array.from({length: 100}, (_, i) => bar(start+i*86400));
assert.ok(symbol.positionTimeframeView(symbol.pendingTimeframeView));
assert.deepEqual(symbol.chart.timeScale().getVisibleLogicalRange(), {from:-90,to:110});
// In Replay "latest" means the last bar visible at the replay clock, never its hidden future.
symbol.replay = {clock: start + 99*86400};
assert.ok(symbol.positionTimeframeView(symbol.pendingTimeframeView));
assert.deepEqual(symbol.chart.timeScale().getVisibleLogicalRange(), {from:-90,to:110});
symbol.pendingTimeframeView = null;
symbol.viewResetPending = null;
symbol.bars = []; // missing ticker history must not discard the zoom
symbol.setSymbol('YAHOO:CCC');
assert.equal(symbol.pendingTimeframeView.width, 200);
const near = view(Array.from({length: 100}, (_, i) => bar(start+i*86400)), {from: 85, to: 104.5}, 86400);
near.replay = {};
near.hooks = {};
near.toggleScaleLock = () => {};
near.load = async (target) => { near.pendingTimeframeView = target; };
near.setSymbol('YAHOO:DDD');
assert.equal(near.pendingTimeframeView.width, 19.5);
assert.equal(near.pendingTimeframeView.right, 5.5);
near.bars = Array.from({length: 300}, (_, i) => bar(start+i*86400));
assert.ok(near.positionTimeframeView(near.pendingTimeframeView));
assert.deepEqual(near.chart.timeScale().getVisibleLogicalRange(), {from:285,to:304.5});
const close = view(Array.from({length: 100}, (_, i) => bar(start+i*86400)), {from: 10, to: 15}, 86400);
close.hooks = {};
close.toggleScaleLock = () => {};
close.load = async target => { close.pendingTimeframeView = target; };
close.setSymbol('YAHOO:EEE');
assert.equal(close.pendingTimeframeView.right, 1, 'a very close zoom must still show the last bar');
console.log('symbol view: zoom in/out, replay, rapid switches and empty history passed');
