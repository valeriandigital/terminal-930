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

// A failed history request retries the failing operation, not the initial chart load.
const { retryHistory } = await import('../public/js/history-retry.js');
const attempts = [];
let runs = 0;
const policy = { delays: [0, 0], sleep: async () => {}, onRetry: (n, total) => attempts.push([n, total]) };
assert.equal(await retryHistory(async () => {
  if (++runs < 3) throw new TypeError('network failed');
  return 'loaded';
}, policy), 'loaded');
assert.deepEqual(attempts, [[2, 3], [3, 3]]);
runs = 0;
await assert.rejects(retryHistory(async () => {
  runs++;
  throw Object.assign(new Error('throttled'), { status: 429 });
}, policy));
assert.equal(runs, 1, '429 is handled by the provider, never retried by the chart');
const cancel = new AbortController();
runs = 0;
await assert.rejects(retryHistory(async () => {
  runs++;
  throw new TypeError('network failed');
}, { ...policy, signal: cancel.signal, sleep: async () => cancel.abort() }), { name: 'AbortError' });
assert.equal(runs, 1, 'switching charts during retry cancels the next attempt');
runs = 0;
await assert.rejects(retryHistory(() => retryHistory(async () => {
  runs++; throw new TypeError('network failed');
}, policy), policy));
assert.equal(runs, 3, 'a page retried in a feed must not be retried again by the chart');

// Native Binance H1 and M15: a switch years back requests a range around that date,
// not 15 pages from today's candles. Retry just the failed page.
const { createFeed, tfById } = await import('../public/js/datafeed.js');
const realFetch = globalThis.fetch;
const hour = 3600, target = Date.parse('2024-06-01T12:00:00Z') / 1000;
const latestTime = Date.parse('2026-12-27T12:00:00Z') / 1000;
try {
  for (const id of ['1h', '15m']) {
    const feed = createFeed('BINANCE:BTCUSDT', tfById(id));
    const step = feed.tf.sec * 1000;
    const queries = [];
    let fail = true;
    globalThis.fetch = async (url) => {
      const q = new URL(url).searchParams;
      assert.ok(q.get('startTime') && q.get('endTime'), 'historical request has both date bounds');
      const from = +q.get('startTime'), end = +q.get('endTime'), limit = +q.get('limit');
      queries.push(from);
      if (fail && queries.length <= 2) throw new TypeError('connection failed'); // fail on both spot hosts
      fail = false;
      const rows = [];
      for (let at = Math.ceil(from / step) * step; at <= end && rows.length < limit; at += step) {
        rows.push([at, '1', '2', '1', '2', '3']);
      }
      return { ok: true, json: async () => rows };
    };
    const chart = view([bar(latestTime, feed.shift)], { from: 0, to: 0 }, 86400, feed.shift);
    chart.historyRequest = () => policy;
    const oldBars = chart.bars;
    const w = await chart.loadTimeframeBars(feed, oldBars, { end: target + 1, width: 100, right: 0 }, feed.tf, 1);
    assert.ok(w[0].utcTime < target && w.at(-1).utcTime > target, id + ': contains the requested date and bars to its right');
    assert.ok(queries.every(t => Math.abs(t / 1000 - target) < 20 * 86400), 'no traversal from today');
    assert.equal(chart.timeframeWindow, true);
    assert.equal(chart.bars, oldBars, 'the previous view is not replaced until data is ready');
    assert.equal(queries.length, 3, 'one successful logical attempt after failover');
    assert.equal(await feed.loadWindow(target, 100), null, 'API-only replay continues using its original backward paging');
  }

  // Multi-page forward requests retry only the second page; the first is not fetched again.
  const feed = createFeed('BINANCEF:BTCUSDT', tfById('1h'));
  const calls = new Map();
  globalThis.fetch = async url => {
    const q = new URL(url).searchParams, from = +q.get('startTime'), end = +q.get('endTime');
    calls.set(from, (calls.get(from) || 0) + 1);
    if (calls.size === 2 && calls.get(from) === 1) throw new TypeError('network failed');
    const rows = [];
    for (let at = Math.ceil(from / 3600000) * 3600000; at <= end; at += 3600000) rows.push([at, '1', '2', '1', '2', '3']);
    return { ok: true, json: async () => rows };
  };
  const page = await feed.loadWindow(target + feed.shift, 1200, policy);
  assert.equal(page.bars.length, 1200);
  assert.deepEqual([...calls.values()], [1, 2]);
  assert.ok(page.bars.every((b, i, a) => i === 0 || b.time === a[i - 1].time + hour));
} finally { globalThis.fetch = realFetch; }

// Ordinary charts top up the right edge, preserving the visible logical range.
// On failure the existing bars/window remain intact, and the same request can be retried.
const right = view([bar(target), bar(target + hour)], { from: 0, to: 1.5 }, hour);
right.state.tf = '1h';
right.timeframeWindow = true;
right.timeframeLatestTime = target + 3 * hour;
right.historyRequest = () => policy;
const elements = new Map();
right.q = selector => {
  if (!elements.has(selector)) elements.set(selector, { hidden: true });
  return elements.get(selector);
};
right.tradingHud = { onHistoryChanged() {} };
right.renderAll = () => right.chart.timeScale().setVisibleLogicalRange({ from: 8, to: 9 });
right.updateToLatest = () => {};
right.markViewReset = () => {};
right.loadOlderAhead = () => {};
right.loadNewerAhead = () => {};
let forwardCalls = 0;
right.feed = { async loadWindow(from) {
  assert.equal(from, target + hour + 1);
  forwardCalls++;
  if (forwardCalls <= 3) throw new TypeError('timeout');
  return { bars: [bar(target + 2 * hour), bar(target + 3 * hour)], more: false };
} };
const originalBars = right.bars;
const originalRange = right.chart.timeScale().getVisibleLogicalRange();
const oldWarn = console.warn;
try {
  console.warn = () => {};
  await right.loadNewer();
} finally { console.warn = oldWarn; }
assert.equal(forwardCalls, 3);
assert.equal(right.bars, originalBars);
assert.equal(right.timeframeWindow, true);
assert.equal(typeof right.historyRetry, 'function');
await right.loadNewer();
assert.equal(forwardCalls, 4);
assert.deepEqual(right.bars.map(b => b.time), [target, target + hour, target + 2 * hour, target + 3 * hour]);
assert.deepEqual(right.chart.timeScale().getVisibleLogicalRange(), originalRange);
assert.equal(right.timeframeWindow, false);
right.timeframeWindow = true;
right.replay = {};
await right.loadNewer();
assert.equal(forwardCalls, 4, 'ordinary forward loader never runs in Market Replay');
console.log('history: bounded retry, cancellation, Binance direct date range, same-page retry, forward append, viewport and Replay isolation passed');

// An exhausted actual timeframe load restores the old chart rather than fitting current data.
const rollback = view([bar(target)], { from: -5, to: 0 }, 86400);
rollback.state.tf = '1h';
rollback.renderedTfId = '1D';
rollback.hooks = {};
rollback.drawings = { setContext() {} };
rollback.tradingHud = { prepare() {}, load() {} };
rollback.shiftMeasure = { cancel() {} };
rollback.updateTitle = () => {};
rollback.historyRequest = () => ({ ...policy, signal: rollback.historyController.signal });
rollback.q = selector => {
  if (!elements.has(selector)) elements.set(selector, { hidden: true });
  return elements.get(selector);
};
let retry;
rollback.showError = (msg, code, next) => { if (msg) retry = next; };
rollback.renderAll = () => assert.fail('an unsuccessful switch must not render a different series');
const oldFeed = { close() { assert.fail('a failed switch must not dispose the previous feed'); } };
rollback.feed = oldFeed;
const oldChartBars = rollback.bars, oldMeta = rollback.meta;
try {
  globalThis.fetch = async () => { throw new TypeError('network failed'); };
  await rollback.load({ end: target + 86400, width: 10, right: 0 });
  assert.equal(rollback.bars, oldChartBars);
  assert.equal(rollback.meta, oldMeta);
  assert.equal(rollback.feed, oldFeed);
  assert.equal(rollback.state.tf, '1D');
  assert.equal(typeof retry, 'function');
} finally { globalThis.fetch = realFetch; }
console.log('exhausted timeframe switch retains the previous bars, timeframe, feed and retry action');

// A delayed archive and recently streamed data join at a real shared bar, not across a hole.
right.replay = null;
right.bars = [bar(target), bar(target + hour)];
right.timeframeWindow = true;
right.rememberHistoryTail([bar(target + 2 * hour), bar(target + 3 * hour), bar(target + 4 * hour)]);
right.feed = { async loadWindow() { return { bars: [bar(target + 2 * hour)], more: false }; } };
await right.loadNewer();
assert.deepEqual(right.bars.map(b => b.time), [target, target + hour, target + 2 * hour, target + 3 * hour, target + 4 * hour]);
assert.equal(right.timeframeWindow, false);
assert.equal(right.timeframeTail, null);
console.log('archive/live seam joins the bounded recent tail on a shared candle');
