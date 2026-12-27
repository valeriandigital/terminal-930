// Drawing tools: Shift snaps lines to horizontal (0°) while placing or dragging, and the magnet
// snaps drawing points to a bar's open, high, low or close. Run: node test/drawings.test.mjs
import assert from 'node:assert/strict';
import { DrawingLayer, MAGNET_MODES, SYMBOL_SIZE, TOOLS, anchoredVwap, anchoredVwapDeviation, isSymbol } from '../public/js/drawings.js';
import { avwapOf, AVWAP_DEFAULTS } from '../public/js/avwap-settings.js';
import { vwapBands } from '../public/js/indicators.js';
import { keepPoints, smoothStroke, strokeExtent, thinStroke } from '../public/js/pencil.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

// A chart where x = bar * 10 (one bar every 10 px) and y = (100 - price) * 10.
function makeLayer() {
  const chart = { timeScale: () => ({
    coordinateToLogical: (x) => x / 10,
    logicalToCoordinate: (l) => l * 10,
    width: () => 800,
  }) };
  const series = { coordinateToPrice: (y) => 100 - y / 10, priceToCoordinate: (p) => (100 - p) * 10 };
  const layer = new DrawingLayer({ formatPrice: (v) => String(v) });
  layer.attached({ chart, series, requestUpdate() {} });
  // Every bar: open 50, high 60, low 40, close 55 (at y = 500, 400, 600, 450).
  layer.setBars(Array.from({ length: 100 }, (_, i) => ({ time: 1000 * i, open: 50, high: 60, low: 40, close: 55 })));
  layer.setContext('TEST', 1000);
  return layer;
}

/** A canvas context that records its calls. */
function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (_, k) => (k === 'measureText' ? (s) => ({ width: String(s).length * 8 })
      : k === 'roundRect' ? undefined : (...a) => calls.push([k, ...a])),
    set: (_, k, v) => { calls.push(['set', k, v]); return true; },
  });
  return { ctx, calls };
}

const place = (layer, tool, a, b, shift = false) => {
  layer.setTool(tool);
  layer.handleClick({ point: a });
  layer.handleClick({ point: b, shift });
  return layer.items.at(-1);
};

ok('Shift while placing a trend line keeps the preview at 0°', () => {
  const l = makeLayer();
  l.setTool('trend');
  l.handleClick({ point: { x: 100, y: 300 } });
  l.handleMove({ point: { x: 500, y: 700 }, sourceEvent: { shiftKey: true } });
  assert.equal(l.pending.p2.price, l.pending.p1.price);
  assert.equal(l.pending.p2.time, 50000, 'the end still follows the pointer in time');
  l.handleMove({ point: { x: 500, y: 700 }, sourceEvent: { shiftKey: false } });
  assert.notEqual(l.pending.p2.price, l.pending.p1.price);
});

ok('the second click with Shift places a perfectly horizontal line', () => {
  const l = makeLayer();
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 600, y: 120 }, true);
  assert.equal(d.p2.price, d.p1.price);
  assert.equal(d.p2.time, 60000);
});

ok('without Shift the line is left as drawn', () => {
  const l = makeLayer();
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 600, y: 120 }, false);
  assert.notEqual(d.p2.price, d.p1.price);
});

ok('pressing and releasing Shift re-applies it without moving the mouse', () => {
  const l = makeLayer();
  l.setTool('ray');
  l.handleClick({ point: { x: 100, y: 300 } });
  l.handleMove({ point: { x: 400, y: 600 } });
  assert.notEqual(l.pending.p2.price, l.pending.p1.price);
  l.setShift(true);
  assert.equal(l.pending.p2.price, l.pending.p1.price);
  l.setShift(false);
  assert.notEqual(l.pending.p2.price, l.pending.p1.price);
});

ok('Shift applies to ray, extended line and arrow, not to a rectangle', () => {
  for (const tool of ['ray', 'extended', 'arrow']) {
    const d = place(makeLayer(), tool, { x: 100, y: 300 }, { x: 600, y: 120 }, true);
    assert.equal(d.p2.price, d.p1.price, tool);
  }
  const r = place(makeLayer(), 'rect', { x: 100, y: 300 }, { x: 600, y: 120 }, true);
  assert.notEqual(r.p2.price, r.p1.price);
});

ok('all four rectangle corners resize independently, in every placement direction', () => {
  for (const a of [{ x: 100, y: 200 }, { x: 500, y: 200 }, { x: 100, y: 600 }, { x: 500, y: 600 }]) {
    const b = { x: 600 - a.x, y: 800 - a.y };
    for (const [x, y] of [[100, 200], [500, 200], [100, 600], [500, 600]]) {
      const l = makeLayer();
      const d = place(l, 'rect', a, b);
      assert.equal(l._handles(d).length, 4);
      const opposite = [600 - x, 800 - y];
      assert.ok(l.beginDrag(x, y));
      // Cross both axes of the opposite corner; the handle must keep following the mouse.
      l.dragMove(opposite[0], opposite[1]);
      const target = [opposite[0] + (x < opposite[0] ? 100 : -100), opposite[1] + (y < opposite[1] ? 50 : -50)];
      l.dragMove(...target, true);
      l.endDrag();
      const corners = l._handles(d).map(([, hx, hy]) => [hx, hy]);
      assert.ok(corners.some(([hx, hy]) => hx === opposite[0] && hy === opposite[1]), 'opposite corner fixed');
      assert.ok(corners.some(([hx, hy]) => hx === target[0] && hy === target[1]), 'dragged corner follows pointer');
      assert.equal(Object.keys(d).filter((k) => /^p[1234]/.test(k)).length, 2, 'only two points stored');
      assert.ok(l.undo());
      assert.deepEqual(l.selected.p1, { time: a.x * 100, price: 100 - a.y / 10 });
      assert.deepEqual(l.selected.p2, { time: b.x * 100, price: 100 - b.y / 10 });
      assert.ok(l.redo());
      assert.deepEqual(l._handles(l.selected), l._handles(d));
    }
  }
});

ok('rectangle fill does not intercept chart panning or an AVWAP anchor; edges still move it', () => {
  const l = makeLayer();
  const av = place(l, 'avwap', { x: 300, y: 200 });
  const rect = place(l, 'rect', { x: 100, y: 200 }, { x: 600, y: 650 });
  l.select(null);
  assert.equal(l.hitTest(400, 300), null);
  assert.equal(l.beginDrag(400, 300), false);
  l.select(rect.id);
  assert.equal(l.beginDrag(400, 300), false);
  l.select(null);
  const [, x, y] = l._handles(av)[0];
  assert.equal(l.hitTest(x, y), av.id);
  assert.ok(l.beginDrag(x, y));
  assert.equal(l.drag.item.id, av.id);
  l.endDrag();
  assert.ok(l.beginDrag(400, 200));
  assert.equal(l.drag.item.id, rect.id);
  assert.equal(l.drag.handle, 'body');
  l.endDrag();
});

ok('a rectangle corner respects the magnet, a lock and the nearest handle', () => {
  const l = makeLayer();
  const d = place(l, 'rect', { x: 100, y: 200 }, { x: 500, y: 205 });
  assert.ok(l.beginDrag(100, 205), 'the nearer cross corner wins');
  l.setMagnet('strong');
  l.dragMove(200, 590);
  l.endDrag();
  assert.deepEqual(d.p1, { time: 20000, price: 80 });
  assert.deepEqual(d.p2, { time: 50000, price: 40 });
  l.toggleLockSelected();
  assert.equal(l.beginDrag(200, 600), false);
});

ok('a ray whose anchors are far offscreen still reaches the visible pane', () => {
  const l = makeLayer();
  const d = { id: 'far-ray', type: 'ray', p1: { time: -1000000, price: 70 }, p2: { time: -900000, price: 70 }, color: '#4FA3F7' };
  l.items = [d];
  assert.equal(l.hitTest(400, 300), d.id);
  const r = recorder();
  l._drawItem(r.ctx, d, { width: 800, height: 600 }, false);
  assert.ok(r.calls.some((c) => c[0] === 'lineTo' && c[1] >= 800), 'ray reaches across the pane');
});

ok('a channel flattens its first side; the width click stays free', () => {
  const l = makeLayer();
  l.setTool('channel');
  l.handleClick({ point: { x: 100, y: 300 } });
  l.handleClick({ point: { x: 600, y: 120 }, shift: true });
  assert.equal(l.pending.p2.price, l.pending.p1.price);
  l.handleClick({ point: { x: 350, y: 500 }, shift: true });
  const d = l.items.at(-1);
  assert.equal(d.p2.price, d.p1.price);
  assert.equal(d.p3.price, 100 - 500 / 10);
});

ok('Shift while dragging an end handle keeps it level with the other end', () => {
  const l = makeLayer();
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 600, y: 120 }, false);
  assert.ok(l.beginDrag(600, 120), 'grabs the p2 handle');
  l.dragMove(700, 50, true);
  assert.equal(d.p2.price, d.p1.price);
  assert.equal(d.p2.time, 70000);
  l.dragMove(700, 50, false);
  assert.notEqual(d.p2.price, d.p1.price);
  l.endDrag();
});

// --- magnet ---------------------------------------------------------------------------
const click = (l, x, y) => { l.handleClick({ point: { x, y } }); return l.items.at(-1); };

ok('the magnet is off by default and ignores bad modes', () => {
  const l = makeLayer();
  assert.deepEqual(MAGNET_MODES, ['off', 'weak', 'strong']);
  assert.equal(l.magnet, 'off');
  l.setMagnet('nonsense');
  assert.equal(l.magnet, 'off');
  l.setTool('hline');
  assert.equal(click(l, 100, 430).p1.price, 57, 'untouched with the magnet off');
});

ok('strong magnet snaps to the nearest of open, high, low and close, however far', () => {
  const l = makeLayer();
  l.setMagnet('strong');
  l.setTool('hline');
  assert.equal(click(l, 100, 430).p1.price, 55, 'closer to the close (y 450) than to the high (y 400)');
  l.setTool('hline');
  assert.equal(click(l, 100, 380).p1.price, 60, 'the high');
  l.setTool('hline');
  assert.equal(click(l, 100, 700).p1.price, 40, 'the low, even far below the bar');
  l.setTool('hline');
  assert.equal(click(l, 100, 495).p1.price, 50, 'the open');
});

ok('weak magnet snaps only when the pointer is close, and leaves the price alone otherwise', () => {
  const l = makeLayer();
  l.setMagnet('weak');
  l.setTool('hline');
  assert.equal(click(l, 100, 440).p1.price, 55, '10 px from the close');
  l.setTool('hline');
  assert.equal(click(l, 100, 425).p1.price, 57.5, '25 px from anything: unchanged');
});

ok('the magnet also snaps a point being dragged, but not a drawing moved as a whole', () => {
  const l = makeLayer();
  const d = place(l, 'trend', { x: 100, y: 450 }, { x: 600, y: 520 }, false);
  l.setMagnet('strong');
  assert.ok(l.beginDrag(600, 520), 'grabs the p2 handle');
  l.dragMove(700, 590);
  assert.equal(d.p2.price, 40, 'the handle snaps to the low');
  l.endDrag();
  // The line now runs (100, 450) → (700, 600); grab it in the middle and move it 45 px up.
  assert.ok(l.beginDrag(400, 525), 'grabs the line, not a handle');
  l.dragMove(400, 480);
  l.endDrag();
  assert.equal(d.p1.price, 59.5, 'moved by the pointer (+4.5), not snapped to a bar value');
});

ok('past the last bar there is nothing to snap to', () => {
  const l = makeLayer();
  l.setMagnet('strong');
  l.setTool('hline');
  assert.equal(click(l, 2000, 430).p1.price, 57);
});

ok('Shift and the magnet work together: the first point snaps, the line is level', () => {
  const l = makeLayer();
  l.setMagnet('strong');
  const d = place(l, 'trend', { x: 100, y: 430 }, { x: 600, y: 700 }, true);
  assert.equal(d.p1.price, 55);
  assert.equal(d.p2.price, 55);
});

ok('a ring marks where the magnet snaps while a tool is selected, and goes away after', () => {
  const l = makeLayer();
  l.setMagnet('strong');
  l.handleMove({ point: { x: 100, y: 430 } });
  assert.equal(l.hint, null, 'cursor tool: no ring');
  l.setTool('trend');
  l.handleMove({ point: { x: 100, y: 430 } });
  assert.deepEqual(l.hint, { time: 10000, price: 55 });
  l.handleMove({ point: undefined });
  assert.equal(l.hint, null, 'pointer left the chart');
  l.handleMove({ point: { x: 100, y: 430 } });
  l.setMagnet('off');
  assert.equal(l.hint, null, 'magnet turned off');
  l.handleMove({ point: { x: 100, y: 430 } });
  assert.equal(l.hint, null);
});

// Long/short positions: a click-click on one candle used to leave a box with no width (only its
// labels showing) that nothing could select or delete.
ok('a long placed with both clicks on one candle gets a ready-made size, target above, stop below', () => {
  const l = makeLayer();
  const d = place(l, 'long', { x: 300, y: 500 }, { x: 302, y: 501 });
  assert.ok(l.logicalFromTime(d.p2.time) - l.logicalFromTime(d.p1.time) >= 5, 'at least 5 bars wide');
  assert.ok(d.p2.price > d.p1.price, 'target above the entry');
  assert.ok(d.p3.price < d.p1.price, 'stop below the entry');
  assert.equal(l.hitTest(305, 500), d.id, 'it can be picked up');
});

ok('a short placed with one click-click points down', () => {
  const l = makeLayer();
  const d = place(l, 'short', { x: 300, y: 500 }, { x: 300, y: 500 });
  assert.ok(d.p2.price < d.p1.price && d.p3.price > d.p1.price);
});

ok('a long drawn as usual keeps the size it was drawn with', () => {
  const l = makeLayer();
  const d = place(l, 'long', { x: 300, y: 500 }, { x: 500, y: 300 });
  assert.equal(d.p2.time, 50000);
  assert.equal(d.p2.price, 70);
  assert.equal(d.p3.price, 30);
});

ok('a very thin position can still be selected (a few pixels of margin)', () => {
  const l = makeLayer();
  const d = place(l, 'long', { x: 300, y: 500 }, { x: 500, y: 300 });
  l.select(null);
  assert.equal(l.hitTest(296, 400), d.id, 'just left of the box');
  assert.equal(l.hitTest(250, 400), null, 'well outside it');
});

ok('while a long is being placed it previews (no stop yet) without errors', () => {
  const l = makeLayer();
  l.setTool('long');
  l.handleClick({ point: { x: 300, y: 500 } });
  l.handleMove({ point: { x: 450, y: 350 } });
  assert.ok(l.pending && !l.pending.p3);
  assert.deepEqual(l._handles(l.pending).map(([h]) => h), ['p1', 'p2']);
});

ok('anchored VWAP: volume-weighted typical price from the anchor on; equal weights when there is no volume', () => {
  const bars = [
    { high: 12, low: 8, close: 10, volume: 100 }, // typical 10
    { high: 24, low: 18, close: 21, volume: 300 }, // typical 21
    { high: 30, low: 30, close: 30, volume: 0 }, // no volume: no weight
  ];
  assert.deepEqual(anchoredVwap(bars, 0), [10, (10 * 100 + 21 * 300) / 400, (10 * 100 + 21 * 300) / 400]);
  assert.deepEqual(anchoredVwap(bars, 1), [21, 21]);
  assert.deepEqual(anchoredVwap(bars.map((b) => ({ ...b, volume: 0 })), 0), [10, 15.5, 61 / 3]);
  assert.deepEqual(anchoredVwap(bars, 5), []);
});

ok('anchored VWAP deviation is volume-weighted, non-negative and guards zero volume', () => {
  const bars = [
    { time: 0, high: 12, low: 8, close: 10, volume: 100 },
    { time: 1, high: 24, low: 18, close: 21, volume: 300 },
    { time: 2, high: 30, low: 30, close: 30, volume: 0 },
  ];
  const { values, dev } = anchoredVwapDeviation(bars, 0);
  assert.deepEqual(values, anchoredVwap(bars, 0), 'mean is unchanged');
  assert.ok(dev.every((v) => Number.isFinite(v) && v >= 0), 'finite, non-negative deviations');
  assert.ok(dev[1] > dev[0], 'the wider second bar widened the distribution');
  assert.equal(dev.length, bars.length, 'one deviation per bar from the anchor');

  const none = anchoredVwapDeviation(bars.map((b) => ({ ...b, volume: 0 })), 0);
  assert.deepEqual(none.values, anchoredVwap(bars.map((b) => ({ ...b, volume: 0 })), 0));
  assert.equal(none.dev.length, 3, 'one deviation per bar, no NaN');
  assert.equal(none.dev[0], 0, 'no spread at the anchor');
  assert.ok(none.dev.every((v) => Number.isFinite(v) && v >= 0));
  assert.ok(none.dev[2] > none.dev[1], 'equal unit weights still widen as bars arrive');
  assert.deepEqual(anchoredVwapDeviation(bars, 5), { values: [], dev: [] });
});

ok('anchored deviation matches vwapBands for a single-day series', () => {
  const bars = [0, 1, 2, 3].map((i) => ({ time: i * 3600, high: 102 + i, low: 98 + i, close: 100 + i, volume: 100 + i * 50 }));
  const { dev } = anchoredVwapDeviation(bars, 0);
  const ref = vwapBands(bars);
  for (let i = 0; i < bars.length; i++) assert.ok(Math.abs(dev[i] - ref.dev[i]) < 1e-9, `${i}: ${dev[i]} vs ${ref.dev[i]}`);
});

ok('AVWAP settings default to no bands so existing drawings are unchanged', () => {
  assert.deepEqual(avwapOf({}), AVWAP_DEFAULTS);
  assert.deepEqual(avwapOf({ avwap: { multiples: [1] } }).multiples, [1]);
});

ok('AVWAP settings normalise multiples, colours and fill', () => {
  const cfg = avwapOf({ avwap: {
    multiples: [3, 1, 2, 2, 9, '1'], color: 'red', fill: 'yes',
  } });
  assert.deepEqual(cfg.multiples, [1, 2, 3], 'deduped, filtered and sorted');
  assert.equal(cfg.color, AVWAP_DEFAULTS.color, 'bad colour falls back');
  assert.equal(cfg.fill, true, 'bad fill falls back');
  assert.equal(avwapOf({ avwap: { color: '#aBcDeF', fill: false } }).color, '#aBcDeF');
});

ok('anchored VWAP drawing: one click anchors it at that bar; it can be picked up on its line, not off it', () => {
  const l = makeLayer(); // every bar's typical price: (60 + 40 + 55) / 3
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  assert.equal(d.type, 'avwap');
  const { from, values } = l._vwap(d);
  assert.equal(from, 30);
  assert.equal(values.length, 70);
  const y = (100 - 155 / 3) * 10;
  assert.ok(Math.abs(l._y(values[10]) - y) < 1e-9);
  l.select(null);
  assert.equal(l.hitTest(500, y + 2), d.id, 'on the line');
  assert.equal(l.hitTest(250, y), null, 'before the anchor');
  assert.equal(l.hitTest(500, y + 60), null, 'far from the line');
  const [[name, hx, hy]] = l._handles(d);
  assert.deepEqual([name, hx, Math.round(hy)], ['p1', 300, Math.round(y)]);
  assert.ok(!Object.keys(d).some((k) => k.startsWith('_vwap')), 'the cache is not saved with the drawing');
});

ok('AVWAP band arrays are cached by settings and anchor, and legacy drawings have none', () => {
  const l = makeLayer();
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  assert.deepEqual(l._vwap(d).bands, {}, 'no bands by default');
  d.avwap = { multiples: [1, 2] };
  const a = l._vwap(d);
  assert.ok(a.bands[1] && a.bands[2] && !a.bands[3]);
  assert.equal(a.bands[1].upper.length, a.values.length);
  for (let i = 0; i < a.values.length; i++) {
    assert.ok(Math.abs(a.bands[1].upper[i] - (a.values[i] + a.dev[i])) < 1e-9);
    assert.ok(Math.abs(a.bands[1].lower[i] - (a.values[i] - a.dev[i])) < 1e-9);
  }
  d.avwap = { multiples: [3] };
  assert.ok(l._vwap(d).bands[3], 'changing settings invalidates the cache');
  d.avwap = { multiples: [3] };
  l.setBars(l.bars.slice(1));
  assert.equal(l._vwap(d).from, 29, 'new bars still invalidate the cache');
});

ok('a tick that mutates bars in place still invalidates the AVWAP band cache', () => {
  const l = makeLayer();
  const last = l.bars[l.bars.length - 1];
  last.high = 100; // give the last bar a different typical price so volume can affect dev
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  d.avwap = { multiples: [1] };
  const before = l._vwap(d).bands[1].upper.slice();
  const close = last.close;
  last.volume = 999999;
  assert.equal(last.close, close, 'the close is unchanged');
  l.setBars(l.bars); // same array identity, same first/last time, same last close
  const after = l._vwap(d).bands[1].upper;
  assert.notDeepEqual(after, before, 'volume alone invalidates the cached bands');
});

ok('AVWAP bands paint only enabled multiples and do not become hit targets', () => {
  const l = makeLayer();
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  d.avwap = { multiples: [1, 3], color: '#123456', fill: true };
  d.labels = false; // avoid the VWAP label's background fill skewing the fill count
  const { ctx, calls } = recorder();
  l._drawItem(ctx, d, { width: 800, height: 400 }, false);
  const fills = calls.filter((c) => c[0] === 'fill').length;
  const strokeStyles = calls.filter((c) => c[0] === 'set' && c[1] === 'strokeStyle');
  assert.equal(fills, 2, 'one fill per enabled multiple');
  assert.equal(strokeStyles.length, 3, 'global style plus one per enabled multiple');
  assert.ok(strokeStyles.some((c) => c[2] === 'rgba(18,52,86,0.75)'), 'multiple 1 line alpha used');
  assert.ok(strokeStyles.some((c) => c[2] === 'rgba(18,52,86,0.4)'), 'multiple 3 line alpha used');
  assert.ok(calls.some((c) => c[0] === 'set' && String(c[2]).includes('18,52,86')), 'band colour used');
  assert.ok(calls.some((c) => c[0] === 'save') && calls.some((c) => c[0] === 'restore'), 'canvas state restored');
  const lastRestore = calls.findLastIndex((c) => c[0] === 'restore');
  const lastStroke = calls.findLastIndex((c) => c[0] === 'stroke');
  assert.ok(lastRestore < lastStroke, 'restore happens before the main VWAP line is stroked');
  assert.ok(!calls.slice(lastRestore + 1, lastStroke).some((c) => c[0] === 'set' && ['strokeStyle', 'lineWidth', 'setLineDash'].includes(c[1])), 'no band style leaks into the main line');
  delete d.avwap; // a drawing saved before the feature has no settings
  const legacy = recorder();
  l._drawItem(legacy.ctx, d, { width: 800, height: 400 }, false);
  assert.equal(legacy.calls.filter((c) => c[0] === 'fill').length, 0, 'legacy drawings paint no bands');
  const loose = makeLayer();
  loose.setTool('avwap'); loose.handleClick({ point: { x: 300, y: 200 } });
  const av = loose.items.at(-1); av.avwap = { multiples: [1] };
  assert.equal(loose.hitTest(500, 100), null, 'the upper band is not a hit target');
});

// --- arrow symbols -------------------------------------------------------------------------
ok('arrow symbols are one-point tools with a label and size', () => {
  assert.ok(isSymbol('arrowUp') && isSymbol('arrowDown') && !isSymbol('trend'));
  const l = makeLayer();
  l.setTool('arrowDown');
  l.handleClick({ point: { x: 300, y: 500 } });
  const d = l.items[0];
  assert.equal(d.type, 'arrowDown');
  assert.equal(d.text, '');
  assert.equal(d.size, SYMBOL_SIZE.default);
  assert.equal(l.tool, 'cursor', 'back to the cursor after placing');
  assert.equal(l.selectedId, d.id);
  assert.equal(l.focusText, true);
});

ok('the label and size can be edited, and size stays within its limits', () => {
  const l = makeLayer();
  l.setTool('arrowUp');
  l.handleClick({ point: { x: 300, y: 500 } });
  l.updateSelected({ text: '17', size: 24 });
  assert.equal(l.selected.text, '17');
  assert.equal(l.selected.size, 24);
  l.updateSelected({ size: 999 });
  assert.equal(l.selected.size, SYMBOL_SIZE.max);
  l.updateSelected({ size: 1 });
  assert.equal(l.selected.size, SYMBOL_SIZE.min);
  l.setTool('arrowDown');
  l.handleClick({ point: { x: 400, y: 500 } });
  assert.equal(l.items[1].size, SYMBOL_SIZE.min, 'the next symbol starts at the last size used');
});

ok('▼ sits above its price with the label on top; ▲ below with the label underneath', () => {
  const l = makeLayer();
  const down = l._symbolGeom({ type: 'arrowDown', size: 20 }, 300, 500);
  assert.ok(down.tipY < 500 && down.tailY < down.tipY && down.labelY < down.tailY);
  const up = l._symbolGeom({ type: 'arrowUp', size: 20 }, 300, 500);
  assert.ok(up.tipY > 500 && up.tailY > up.tipY && up.labelY > up.tailY);
});

ok('a symbol is selectable by clicking its arrow or label, and not far away', () => {
  const l = makeLayer();
  l.setTool('arrowDown');
  l.handleClick({ point: { x: 300, y: 500 } });
  l.updateSelected({ text: 'Sell 13', size: 20 });
  const id = l.items[0].id;
  assert.equal(l.hitTest(300, 480), id, 'on the arrow');
  assert.equal(l.hitTest(300, 440), id, 'on the label');
  assert.equal(l.hitTest(300, 560), null);
  assert.equal(l.hitTest(600, 480), null);
});

ok('dragging a symbol moves it', () => {
  const l = makeLayer();
  l.setTool('arrowUp');
  l.handleClick({ point: { x: 300, y: 500 } });
  const d = l.items[0];
  assert.ok(l.beginDrag(300, 515));
  l.dragMove(400, 415);
  l.endDrag();
  assert.equal(d.p1.time, 40000);
  assert.equal(Math.round(d.p1.price), 60); // 50 + the 10 the pointer moved up
});

ok('drawing a symbol paints the arrow and the label, and survives a missing label', () => {
  const l = makeLayer();
  l.setTool('arrowDown');
  l.handleClick({ point: { x: 300, y: 500 } });
  const d = l.items[0];
  let r = recorder();
  l._drawItem(r.ctx, d, { width: 800, height: 600 }, false);
  assert.ok(r.calls.some((c) => c[0] === 'fill'));
  assert.ok(!r.calls.some((c) => c[0] === 'fillText'), 'no label, no text');
  l.updateSelected({ text: '13', size: 30 });
  r = recorder();
  l._drawItem(r.ctx, d, { width: 800, height: 600 }, true);
  const text = r.calls.find((c) => c[0] === 'fillText');
  assert.deepEqual(text.slice(0, 2), ['fillText', '13']);
  assert.ok(r.calls.some((c) => c[0] === 'set' && c[1] === 'font' && String(c[2]).includes('30px')));
  assert.ok(r.calls.some((c) => c[0] === 'arc'), 'selected: a handle is drawn');
});

ok('a point between two bars sits between them, not at the left edge (#14)', () => {
  const l = makeLayer();
  // Like the chart library: an index between two bars gives 0.
  const ts = { coordinateToLogical: (x) => x / 10, logicalToCoordinate: (i) => (Number.isInteger(i) ? i * 10 : 0), width: () => 800 };
  l.chart = { timeScale: () => ts };
  assert.equal(l._x(5000), 50, 'on a bar');
  assert.equal(l._x(5250), 52.5, 'a quarter of the way to the next bar');
  assert.equal(l._x(99500), 995, 'half a bar after the last one');
});

ok('a line\'s label sits where the user put it (#18)', () => {
  const l = makeLayer();
  const at = (d) => {
    const r = recorder();
    l._drawItem(r.ctx, d, { width: 800, height: 600 }, false);
    const i = r.calls.findIndex((c) => c[0] === 'fillText');
    const align = r.calls.slice(0, i).filter((c) => c[0] === 'set' && c[1] === 'textAlign').at(-1)?.[2];
    return [r.calls[i][2], align];
  };
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 500, y: 300 });
  l.updateSelected({ label: 'Hi' });
  assert.deepEqual(at(d), [300, 'center'], 'a line: above its middle by default');
  l.updateSelected({ labelPos: 'left' });
  assert.deepEqual(at(d), [106, 'left']);
  l.updateSelected({ labelPos: 'right' });
  assert.deepEqual(at(d), [494, 'right']);
  l.setTool('hline');
  l.handleClick({ point: { x: 300, y: 500 } });
  const h = l.items.at(-1);
  l.updateSelected({ label: 'Level' });
  assert.deepEqual(at(h), [792, 'right'], 'a horizontal line: at the right edge by default');
  l.updateSelected({ labelPos: 'left' });
  assert.deepEqual(at(h), [8, 'left']);
  l.updateSelected({ labelPos: 'center' });
  assert.deepEqual(at(h), [400, 'center']);
});

ok('Duplicate (Ctrl+D) puts a selected copy on top: same points and look, new id, unlocked (#15)', () => {
  const l = makeLayer();
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 300, y: 200 });
  l.updateSelected({ color: '#2962FF', width: 3, style: 'dashed', locked: true });
  assert.ok(l.duplicateSelected());
  assert.equal(l.items.length, 2);
  const c = l.items[1];
  assert.notEqual(c.id, d.id);
  assert.equal(l.selected, c);
  assert.deepEqual([c.type, c.color, c.width, c.style, c.p1, c.p2], [d.type, d.color, d.width, d.style, d.p1, d.p2]);
  assert.equal(c.locked, undefined, 'the copy is free to move');
  assert.equal(d.locked, true, 'the original keeps its lock');
  c.p1.price = 1; // a deep copy
  assert.notEqual(d.p1.price, 1);
  l.select(null);
  assert.equal(l.duplicateSelected(), false, 'nothing selected');
});

ok('a locked drawing is selected but not dragged; unlocked, it moves again (#15)', () => {
  const l = makeLayer();
  l.setTool('arrowUp');
  l.handleClick({ point: { x: 300, y: 500 } });
  const d = l.items[0];
  assert.ok(l.toggleLockSelected());
  assert.equal(d.locked, true);
  l.select(null);
  assert.equal(l.beginDrag(300, 515), false, 'no drag on the body');
  assert.equal(l.selected, d, 'but it is selected');
  assert.equal(l.beginDrag(300, 500), false, 'no drag on a handle either');
  assert.deepEqual([d.p1.time, d.p1.price], [30000, 50]);
  l.updateSelected({ text: 'still editable' });
  assert.equal(d.text, 'still editable');
  l.toggleLockSelected();
  assert.equal(d.locked, undefined);
  assert.ok(l.beginDrag(300, 515));
  l.dragMove(400, 415);
  l.endDrag();
  assert.equal(d.p1.time, 40000);
  l.toggleLockSelected();
  assert.ok(l.deleteSelected(), 'a locked drawing can still be deleted');
  assert.equal(l.items.length, 0);
});

ok('undo / redo (#22): placing, moving, restyling, deleting and clearing are each one step', () => {
  const l = makeLayer();
  const pts = (d) => [d.p1.time, d.p1.price, d.p2.time, d.p2.price];
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 300, y: 200 });
  const placed = pts(d);
  l.setTool('cursor');
  assert.ok(l.beginDrag(200, 250));
  l.dragMove(250, 250);
  l.dragMove(300, 250);
  l.endDrag(); // one drag, however many moves
  const moved = pts(l.selected);
  assert.notDeepEqual(moved, placed);
  l.updateSelected({ color: '#FF0000' });
  l.deleteSelected();
  place(l, 'hline', { x: 100, y: 500 }, { x: 100, y: 500 });
  l.setTool('cursor');
  l.clearAll();
  assert.equal(l.items.length, 0);
  assert.ok(l.undo()); assert.deepEqual(l.items.map((x) => x.type), ['hline'], 'clear all is undone');
  assert.ok(l.undo()); assert.equal(l.items.length, 0, 'the hline is gone again');
  assert.ok(l.undo()); assert.equal(l.items[0].color, '#FF0000', 'the deleted line is back, red');
  assert.ok(l.undo()); assert.notEqual(l.items[0].color, '#FF0000', 'its color is back');
  assert.deepEqual(pts(l.items[0]), moved);
  assert.ok(l.undo()); assert.deepEqual(pts(l.items[0]), placed, 'the drag is undone in one step');
  assert.ok(l.undo()); assert.equal(l.items.length, 0, 'the line was never placed');
  assert.equal(l.undo(), false, 'nothing more to undo');
  assert.ok(l.redo()); assert.ok(l.redo());
  assert.deepEqual(pts(l.items[0]), moved, 'redo puts the drag back');
  l.updateSelected({ width: 3 }); // nothing selected: no change, redo stays
  l.select(l.items[0].id);
  l.updateSelected({ width: 3 });
  assert.equal(l.redo(), false, 'a new change drops what could be redone');
  assert.ok(l.undo()); assert.equal(l.items[0].width, undefined);
});

ok('undo / redo: a burst of typing is one step, a click without moving is none, the selection stays', () => {
  const l = makeLayer();
  const selections = [];
  l.onSelect = (d) => selections.push(d?.text ?? null);
  l.setTool('text');
  l.handleClick({ point: { x: 300, y: 500 } });
  const d = l.items[0];
  for (const text of ['a', 'ab', 'abc']) l.updateSelected({ text });
  l.updateSelected({ color: '#FF0000' }); // another field: its own step
  l.setTool('cursor');
  l.select(d.id);
  assert.ok(l.beginDrag(300, 500));
  l.endDrag(); // a click: nothing moved
  selections.length = 0;
  assert.ok(l.undo());
  assert.equal(l.items[0].text, 'abc');
  assert.notEqual(l.items[0].color, '#FF0000', 'the click added no step: undo took back the color');
  assert.equal(l.selected?.id, d.id, 'the drawing stays selected');
  assert.deepEqual(selections, ['abc'], 'and its toolbar is refreshed');
  assert.ok(l.undo());
  assert.equal(l.items[0].text, TOOLS.text.label, 'the three keystrokes are one step');
  // An edit undone by hand within the burst (lock, unlock) leaves nothing to undo.
  const l2 = makeLayer();
  place(l2, 'trend', { x: 100, y: 300 }, { x: 300, y: 200 });
  l2.toggleLockSelected();
  l2.toggleLockSelected();
  assert.ok(l2.undo());
  assert.equal(l2.items.length, 0, 'the next undo takes back the placing, not an empty step');
  // ...and the same field later on is a step of its own.
  const realNow = Date.now;
  try {
    let now = 1e12;
    Date.now = () => now;
    const l3 = makeLayer();
    l3.setTool('text');
    l3.handleClick({ point: { x: 300, y: 500 } });
    l3.updateSelected({ text: 'one' });
    now += 5000;
    l3.updateSelected({ text: 'two' });
    assert.ok(l3.undo());
    assert.equal(l3.items[0].text, 'one');
  } finally { Date.now = realNow; }
});

ok('undo / redo: while placing, undo drops the drawing in progress; Duplicate and Lock undo too', () => {
  const l = makeLayer();
  place(l, 'trend', { x: 100, y: 300 }, { x: 300, y: 200 });
  l.setTool('trend');
  l.handleClick({ point: { x: 100, y: 100 } }); // first point of a second line
  assert.ok(l.pending);
  assert.equal(l.redo(), false, 'no redo while placing');
  assert.ok(l.undo());
  assert.equal(l.pending, null);
  assert.equal(l.items.length, 1, 'the placed line stays');
  l.setTool('cursor');
  l.select(l.items[0].id);
  l.duplicateSelected();
  l.toggleLockSelected();
  assert.equal(l.selected.locked, true);
  assert.ok(l.undo()); assert.equal(l.items[1].locked, undefined, 'the lock is undone');
  assert.ok(l.undo()); assert.equal(l.items.length, 1, 'the copy is undone');
  assert.equal(l.selected, null, 'the copy was selected: now nothing is');
  // Mid-drag, undo waits.
  l.select(l.items[0].id);
  assert.ok(l.beginDrag(200, 250));
  assert.equal(l.undo(), false);
  l.endDrag();
});

ok('undo / redo: each symbol keeps its own history; the renderer\'s cached fields are no step', () => {
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  try {
    const l = makeLayer();
    place(l, 'trend', { x: 100, y: 300 }, { x: 300, y: 200 });
    l.setContext('OTHER', 1000);
    assert.equal(l.undo(), false, 'nothing drawn on OTHER');
    place(l, 'hline', { x: 100, y: 500 }, { x: 100, y: 500 });
    l.setContext('TEST', 1000);
    assert.equal(l.items.length, 1);
    l.items[0]._w = 42; // what drawing a label caches
    l.select(l.items[0].id);
    l.updateSelected({});
    assert.ok(!mem.get('wickline.drawings.TEST').includes('_w'), 'saved without cached fields');
    assert.ok(l.undo(), 'back on TEST, its history is still there (and the cached field made no step)');
    assert.equal(l.items.length, 0);
    assert.equal(JSON.parse(mem.get('wickline.drawings.TEST')).length, 0, 'and the undo is saved');
    // Another chart changed TEST's drawings meanwhile: this chart's history for it no longer applies.
    const other = makeLayer();
    other.setContext('TEST', 1000);
    place(other, 'hline', { x: 100, y: 500 }, { x: 100, y: 500 });
    l.setContext('OTHER', 1000);
    l.setContext('TEST', 1000);
    assert.equal(l.redo(), false);
    assert.equal(l.undo(), false);
    assert.equal(l.items.length, 1, 'the other chart\'s line is untouched');
  } finally { delete globalThis.localStorage; }
});

ok('undo / redo: the history keeps the last 100 steps', () => {
  const l = makeLayer();
  for (let i = 0; i < 105; i++) place(l, 'hline', { x: 100, y: 100 + i }, { x: 100, y: 100 + i });
  let steps = 0;
  while (l.undo()) steps++;
  assert.equal(steps, 100);
  assert.equal(l.items.length, 5);
});

ok('history availability follows edits, undo, redo and a new edit after undo', () => {
  const l = makeLayer();
  const states = [];
  l.onHistoryChange = () => states.push([l.canUndo, l.canRedo]);
  assert.equal(l.canUndo, false);
  assert.equal(l.canRedo, false);
  place(l, 'hline', { x: 100, y: 100 }, { x: 100, y: 100 });
  assert.deepEqual(states.at(-1), [true, false]);
  l.undo();
  assert.deepEqual(states.at(-1), [false, true]);
  l.redo();
  assert.deepEqual(states.at(-1), [true, false]);
  l.undo();
  place(l, 'hline', { x: 100, y: 200 }, { x: 100, y: 200 });
  assert.deepEqual(states.at(-1), [true, false]);
});

ok('history availability includes cancelling a preview and blocks redo until it is cancelled', () => {
  const l = makeLayer();
  const states = [];
  l.onHistoryChange = () => states.push([l.canUndo, l.canRedo]);
  place(l, 'hline', { x: 100, y: 100 }, { x: 100, y: 100 });
  l.undo();
  l.setTool('trend');
  l.handleClick({ point: { x: 100, y: 300 } });
  assert.deepEqual(states.at(-1), [true, false]);
  l.undo();
  assert.equal(l.pending, null);
  assert.deepEqual(states.at(-1), [false, true]);
  l.setTool('trend');
  l.handleClick({ point: { x: 100, y: 300 } });
  l.setTool('cursor');
  assert.deepEqual(states.at(-1), [false, true]);
});

ok('history availability blocks both actions during handle and body drags, then restores them', () => {
  for (const at of [{ x: 100, y: 300 }, { x: 350, y: 300 }]) {
    const l = makeLayer();
    const states = [];
    l.onHistoryChange = () => states.push([l.canUndo, l.canRedo]);
    place(l, 'trend', { x: 100, y: 300 }, { x: 600, y: 300 });
    assert.equal(l.beginDrag(at.x, at.y), true);
    assert.deepEqual(states.at(-1), [false, false]);
    l.endDrag();
    assert.deepEqual(states.at(-1), [true, false]);
    l.undo();
    assert.equal(l.items.length, 0, 'a click without moving must not add an undo step');
  }
});

ok('history availability updates when switching symbol contexts and stays read-only', () => {
  const l = makeLayer();
  const states = [];
  l.onHistoryChange = () => states.push([l.canUndo, l.canRedo]);
  place(l, 'hline', { x: 100, y: 100 }, { x: 100, y: 100 });
  l.undo();
  l.setContext('OTHER', 1000);
  assert.deepEqual(states.at(-1), [false, false]);
  l.setContext('TEST', 1000);
  assert.deepEqual(states.at(-1), [false, true]);
  const empty = new DrawingLayer({ formatPrice: String });
  assert.equal(empty.canUndo, false);
  assert.equal(empty.canRedo, false);
  assert.equal(empty._histories.size, 0, 'reading availability must not create a history');
});

ok('AVWAP bands recompute on a tick but reuse the cache when bars are unchanged', () => {
  const l = makeLayer();
  l.setBars(l.bars.map((b, i) => ({ ...b, volume: 100, high: 60 + (i % 3) })));
  l.setTool('avwap');
  l.handleClick({ point: { x: 300, y: 200 } });
  const d = l.items.at(-1);
  d.avwap = { multiples: [1] };
  const first = l._vwap(d);
  l.setBars(l.bars); // same array, nothing changed (e.g. a theme/legend redraw)
  assert.equal(l._vwap(d), first, 'an unchanged setBars must reuse the cached bands');
  l.bars[l.bars.length - 1].volume = 999999; // an in-place tick on the last bar
  l.setBars(l.bars);
  assert.notEqual(l._vwap(d), first, 'a last-bar tick must recompute');
});

ok('volume profile is a two-point drawing tool', () => {
  assert.equal(TOOLS.vprofile.points, 2);
  assert.ok(TOOLS.vprofile.color.startsWith('#'));
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  assert.equal(d.type, 'vprofile');
  assert.equal(d.p1.time, l.bars[10].time);
  assert.equal(d.p2.time, l.bars[50].time);
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const vp = l._vp(d);
  assert.ok(vp.points.length > 0);
  assert.equal(vp.total, 41 * 100); // bars 10..50 inclusive, all with volume 100
});

ok('a volume profile paints its range, histogram and value-area levels', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const { ctx, calls } = recorder();
  const target = {
    useMediaCoordinateSpace: (fn) => fn({ context: ctx, mediaSize: { width: 800, height: 400 } }),
    useBitmapCoordinateSpace: (fn) => fn({ context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1 }),
  };
  l._draw(target);
  const rects = calls.filter((c) => c[0] === 'fillRect');
  assert.ok(rects.length > 2, `only ${rects.length} rectangles`);
  assert.ok(calls.some((c) => c[0] === 'set' && c[1] === 'fillStyle'), 'no fill color set');
  assert.ok(calls.some((c) => c[0] === 'fillText' && String(c[1]).startsWith('POC')), 'no POC label');
  assert.ok(l.hitTest(450, 500), 'the bars can be selected');
  assert.equal(l.hitTest(300, 500), null, 'the shaded background is not selectable');
  l.select(d.id);
  assert.ok(l._handles(d).length === 2, 'both range ends can be dragged');
});

const vpRects = (layer, d, cfg = {}) => {
  d.vp = cfg;
  const { ctx, calls } = recorder();
  layer._drawVProfile(ctx, d, { context: ctx, horizontalPixelRatio: 1, verticalPixelRatio: 1,
    bitmapSize: { width: 800, height: 400 } });
  return { calls, rects: calls.filter((c) => c[0] === 'fillRect').slice(1) };
};

ok('default placement is right: bins grow leftwards from the end of the selected range', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const { rects } = vpRects(l, d);
  const x2 = l._x(d.p2.time);
  assert.ok(rects.length > 2);
  assert.ok(rects.every((r) => Math.abs(r[1] + r[3] - x2) < 2), 'every bin ends at the range');
});

ok('placement left grows rightwards from the start of the range', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const { rects } = vpRects(l, d, { placement: 'left' });
  const x1 = l._x(d.p1.time);
  assert.ok(rects.every((r) => Math.abs(r[1] - x1) < 2), 'every bin starts at the range');
});

ok('width is a percentage of the selected range, and colours come from the config', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const { calls, rects } = vpRects(l, d, { width: 20, up: '#123456', down: '#abcdef', box: '#000000' });
  const range = Math.abs(l._x(d.p2.time) - l._x(d.p1.time));
  assert.ok(Math.max(...rects.map((r) => r[3])) <= range * 0.21, 'the widest bin fits 20% of the box');
  assert.ok(calls.some((c) => c[0] === 'set' && String(c[2]).includes('18,52,86')), 'up colour used');
  assert.ok(calls.some((c) => c[0] === 'set' && String(c[2]).includes('0,0,0')), 'box colour used');
});

ok('VAH, VAL and POC can each be hidden', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const { calls } = vpRects(l, d, { vah: false, val: false, poc: false });
  const text = calls.filter((c) => c[0] === 'fillText').map((c) => String(c[1]));
  assert.deepEqual(text, []);
  const shown = vpRects(l, d, {}).calls.filter((c) => c[0] === 'fillText').map((c) => String(c[1]));
  assert.equal(shown.length, 3);
});

ok('POC / VAH / VAL labels sit on the open side, opposite the bars', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const left = l._x(d.p1.time), right = l._x(d.p2.time);
  const labelsFor = (placement) => vpRects(l, d, { placement }).calls
    .filter((c) => c[0] === 'fillText').map((c) => c[2]);
  const toRight = labelsFor('left');
  assert.equal(toRight.length, 3);
  assert.ok(toRight.every((x) => x > right), 'placement Left: bars on the left, labels to the right');
  const toLeft = labelsFor('right');
  assert.equal(toLeft.length, 3);
  assert.ok(toLeft.every((x) => x < left), 'placement Right: bars on the right, labels to the left');
});

ok('ticks-per-row mode derives the bin count from the range and tick size', () => {
  const l = makeLayer(); // every bar high 60, low 40 → range 20
  l.tickSize = 0.5;
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  d.vp = { rowMode: 'ticks', ticks: 2 }; // rowHeight = 2 * 0.5 = 1 → 20 rows
  assert.equal(l._vp(d).points.length, 20);
  d.vp = { rowMode: 'rows', rows: 8 };
  assert.equal(l._vp(d).points.length, 8);
});

const mixedBars = () => ([
  { time: 0, open: 10, high: 10, low: 10, close: 10, volume: 100 },       // up, bucket 0
  { time: 1, open: 20, high: 20, low: 18.9, close: 19, volume: 40 },      // down, bucket 1
  { time: 2, open: 30, high: 30, low: 30, close: 30, volume: 20 },        // up, bucket 2
  { time: 3, open: 40, high: 40, low: 38.9, close: 39, volume: 10 },      // down, bucket 3
]);

ok('volume type total draws one bar per row; up/down draws two', () => {
  const l = makeLayer();
  l.setBars(mixedBars());
  const d = place(l, 'vprofile', { x: 0, y: 300 }, { x: 30, y: 150 });
  const total = vpRects(l, d, { rows: 4, volume: 'total' });
  assert.equal(total.rects.length, 4, 'total: one segment per non-empty row');
  const updown = vpRects(l, d, { rows: 4, volume: 'updown' });
  assert.equal(updown.rects.length, 4, 'up/down: one up or down segment per non-empty row');
});

ok('each level line uses its own configured colour', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const { calls } = vpRects(l, d, { pocColor: '#112233', vahColor: '#445566', valColor: '#778899', up: '#abcdef' });
  const strokes = calls.filter((c) => c[0] === 'set' && c[1] === 'strokeStyle').map((c) => c[2]);
  assert.ok(strokes.includes('rgba(17,34,51,1)') || strokes.includes('#112233'), `POC colour missing from ${strokes}`);
  assert.ok(strokes.includes('rgba(68,85,102,1)') || strokes.includes('#445566'), `VAH colour missing from ${strokes}`);
  assert.ok(strokes.includes('rgba(119,136,153,1)') || strokes.includes('#778899'), `VAL colour missing from ${strokes}`);
  assert.ok(!strokes.some((c) => String(c).includes('171,205,239')), 'the volume colour must not leak into a level line');
});

ok('a profile is selected only on its bars, not on the shaded background', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  d.vp = { placement: 'right', width: 30 }; // strip is the right 30%: x 380..500
  assert.ok(l.hitTest(450, 500), 'clicking on a histogram bar selects it');
  assert.equal(l.hitTest(200, 500), null, 'clicking the shaded background does not');
  assert.equal(l.hitTest(450, 200), null, 'clicking above the profile does not');
  assert.equal(l.hitTest(700, 500), null, 'clicking outside the range does not');
  d.vp = { placement: 'left', width: 30 }; // strip is the left 30%: x 100..220
  assert.ok(l.hitTest(150, 500), 'left placement: the strip is on the left');
  assert.equal(l.hitTest(450, 500), null, 'left placement: the right side is background');
});

ok('volume-profile level labels are placed in bitmap space (HiDPI-correct)', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  d.vp = { placement: 'right' };
  const left = l._x(d.p1.time);
  const { ctx, calls } = recorder();
  l._drawVProfile(ctx, d, { context: ctx, horizontalPixelRatio: 2, verticalPixelRatio: 2,
    bitmapSize: { width: 1600, height: 800 } });
  const labels = calls.filter((c) => c[0] === 'fillText').map((c) => c[2]);
  assert.ok(labels.length === 3);
  assert.ok(labels.every((x) => Math.abs(x - (left - 5) * 2) < 1e-6), `labels at ${labels}, expected ${(left - 5) * 2}`);
});

ok('a past-ending profile reuses its cache on a tick; one reaching the last bar recomputes', () => {
  const l = makeLayer();
  const d = place(l, 'vprofile', { x: 100, y: 300 }, { x: 500, y: 150 });
  l.setBars(l.bars.map((b) => ({ ...b, volume: 100 })));
  const past = place(l, 'vprofile', { x: 100, y: 300 }, { x: 300, y: 150 }); // ends before the last bar
  const firstPast = l._vp(past);
  l.bars[l.bars.length - 1].volume = 999999; // a tick on the newest bar
  l.setBars(l.bars);
  assert.equal(l._vp(past), firstPast, 'a range ending in the past must not recompute on a tick');
  const reaches = place(l, 'vprofile', { x: 100, y: 300 }, { x: 1000, y: 150 }); // reaches the last bar
  const firstReach = l._vp(reaches);
  l.bars[l.bars.length - 1].volume = 555555;
  l.setBars(l.bars);
  assert.notEqual(l._vp(reaches), firstReach, 'a range reaching the last bar recomputes on a tick');
});

ok('the tools are registered', () => {
  assert.equal(TOOLS.arrowUp.points, 1);
  assert.equal(TOOLS.arrowDown.points, 1);
});


ok('Price Note keeps its price anchor separate from the movable note position', () => {
  const l = makeLayer();
  const d = place(l, 'priceNote', { x: 100, y: 300 }, { x: 500, y: 250 });
  assert.equal(d.p1.price, 70);
  assert.equal(d.p2.price, 75);
  d.label = 'Support';
  assert.ok(l.beginDrag(500, 250), 'the second handle moves the note box');
  l.dragMove(600, 260, false);
  l.endDrag();
  assert.equal(d.p1.price, 70, 'the original price anchor stays pinned');
  assert.equal(d.p2.price, 74, 'the note position moves independently');
  assert.equal(d.p2.time, 60000);
});

ok('Price Note renders the anchored price and custom description', () => {
  const l = makeLayer();
  const d = place(l, 'priceNote', { x: 100, y: 300 }, { x: 500, y: 250 });
  d.label = 'Support';
  const { ctx, calls } = recorder();
  l._drawItem(ctx, d, { width: 800, height: 400 }, false);
  const labels = calls.filter(([name]) => name === 'fillText').map(([, value]) => value);
  assert.deepEqual(labels, ['70', 'Support']);
});

ok('hidden drawings cannot be seen, picked, dragged, erased or undone, and stay saved (#105)', () => {
  const l = makeLayer();
  const d = place(l, 'trend', { x: 100, y: 300 }, { x: 600, y: 300 });
  l.addHorizontalLine(50);
  const saved = JSON.stringify(l.items);
  const target = (rec) => ({ useMediaCoordinateSpace: (f) => f({ context: rec.ctx, mediaSize: { width: 800, height: 600 } }) });
  const strokes = () => { const r = recorder(); l._draw(target(r)); return r.calls.filter((c) => c[0] === 'stroke').length; };
  assert.ok(strokes() > 0);
  assert.equal(l.priceAxisViews().length, 1);
  l.select(d.id);
  l.setHidden(true);
  assert.equal(l.selectedId, null);
  assert.equal(strokes(), 0);
  assert.equal(l.priceAxisViews().length, 0, 'no price tag either');
  assert.equal(l.hitTest(300, 300), null);
  assert.equal(l.beginDrag(300, 300), false);
  assert.equal(l.eraseAt(300, 300), null);
  assert.deepEqual([l.canUndo, l.undo(), l.canRedo], [false, false, false]);
  assert.equal(JSON.stringify(l.items), saved);
  l.setHidden(false);
  assert.equal(l.hitTest(300, 300), d.id);
  assert.equal(l.priceAxisViews().length, 1);
  assert.equal(l.canUndo, true);
});

ok('picking a drawing tool or adding a line shows hidden drawings again', () => {
  const l = makeLayer();
  let shown = 0;
  l.onReveal = () => shown++;
  l.setHidden(true);
  l.setTool('cursor');
  assert.deepEqual([l.hidden, shown], [true, 0]);
  l.setTool('trend');
  assert.deepEqual([l.hidden, shown, l.tool], [false, 1, 'trend']);
  l.handleClick({ point: { x: 100, y: 300 } });
  l.setHidden(true);
  assert.deepEqual([l.pending, l.tool], [null, 'cursor'], 'a drawing being placed is dropped');
  assert.ok(l.addHorizontalLine(50));
  assert.deepEqual([l.hidden, shown], [false, 2]);
});

ok('a pencil stroke keeps its corners and drops the points between them', () => {
  const line = Array.from({ length: 50 }, (_, i) => [i, 0]);
  assert.deepEqual(keepPoints(line), [0, 49]);
  const corner = [...line, ...Array.from({ length: 50 }, (_, i) => [49, i + 1])];
  assert.deepEqual(keepPoints(corner), [0, 49, 99]);
  assert.deepEqual(keepPoints([[1, 1]]), [0]);
  const wild = Array.from({ length: 4000 }, (_, i) => [i, (i * 7919) % 97]);
  assert.ok(thinStroke(wild).length <= 800, 'never more than the maximum');
  const smooth = smoothStroke([[0, 0], [1, 1], [2, 0]]);
  assert.deepEqual([smooth[0], smooth[2]], [[0, 0], [2, 0]], 'the ends stay');
  assert.equal(strokeExtent([[0, 0], [3, 8]]), 8);
});

ok('the pencil draws by dragging, stays active, and its stroke moves as one', () => {
  const l = makeLayer();
  l.setTool('pencil');
  assert.equal(l.beginStroke(100, 100), true);
  for (let i = 1; i <= 40; i++) l.strokeTo(100 + i * 5, 100 + Math.round(60 * Math.sin(i / 6)));
  l.endStroke();
  assert.deepEqual([l.items.length, l.items[0].type, l.tool], [1, 'pencil', 'pencil']);
  assert.ok(l.items[0].pts.length > 2 && l.items[0].pts.length < 41);
  l.beginStroke(300, 300); l.endStroke();
  assert.equal(l.items.length, 1, 'a press without a move draws nothing');
  l.setTool('cursor');
  const before = structuredClone(l.items[0].pts);
  assert.equal(l.beginDrag(100, 100), true);
  l.dragMove(150, 130); l.endDrag();
  const after = l.items[0].pts;
  assert.equal(after.length, before.length);
  assert.ok(after.every((p, i) => p[0] - before[i][0] === 5000 && Math.abs(p[1] - before[i][1] + 3) < 1e-9));
  l.undo();
  assert.deepEqual(l.items[0].pts, before);
});

// An indicator pane 0-100 over 200 px: y = (100 - value) * 2.
const RSI = { series: { coordinateToPrice: (y) => 100 - y / 2, priceToCoordinate: (v) => (100 - v) * 2 }, format: (v) => v.toFixed(2) };
function paneLayer() {
  const l = makeLayer();
  l.paneScale = (key) => (key === 'rsi' ? RSI : null);
  return l;
}

ok('a drawing started on an indicator pane keeps that pane and its values (#87)', () => {
  const l = paneLayer();
  l.setTool('trend');
  l.handleClick({ point: { x: 100, y: 60, pane: 'rsi' } });
  l.handleClick({ point: { x: 300, y: 80, pane: null } });
  assert.ok(l.pending, 'a click on another pane does not finish it');
  l.handleClick({ point: { x: 300, y: 80, pane: 'rsi' } });
  const [d] = l.items;
  assert.deepEqual([d.pane, d.p1.price, d.p2.price], ['rsi', 70, 60]);
  l.setTool('hline');
  l.handleClick({ point: { x: 100, y: 300, pane: null } });
  assert.ok(!('pane' in l.items[1]), 'price drawings are saved as before');
});

ok('selecting and dragging use the scale of the pane under the pointer', () => {
  const l = paneLayer();
  l.items = [{ id: 'r', type: 'hline', color: '#fff', pane: 'rsi', p1: { time: 1000, price: 70 }, p2: { time: 1000, price: 70 } },
    { id: 'p', type: 'hline', color: '#fff', p1: { time: 1000, price: 94 }, p2: { time: 1000, price: 94 } }]; // both at y = 60
  l._changed(true);
  assert.equal(l.hitTest(200, 60), 'p');
  assert.equal(l.hitTest(200, 60, { pane: 'rsi' }), 'r');
  assert.equal(l.hitTest(200, 60, { pane: 'macd' }), null, 'a pane that is not on the chart has nothing');
  assert.equal(l.beginDrag(200, 60, 'rsi'), true);
  l.dragMove(200, 80); l.endDrag();
  assert.deepEqual(l.items.map((d) => d.p1.price), [60, 94]);
  l.undo();
  assert.deepEqual(l.items.map((d) => d.p1.price), [70, 94]);
  l.items[0].locked = true;
  assert.equal(l.eraseAt(200, 60, new Set(), 'rsi'), null, 'a locked one stays');
});

ok('each pane shows only its own price tags', () => {
  const l = paneLayer();
  l.items = [{ id: 'r', type: 'hline', color: '#fff', pane: 'rsi', p1: { time: 1000, price: 70 }, p2: { time: 1000, price: 70 } },
    { id: 'p', type: 'hline', color: '#fff', p1: { time: 1000, price: 94 }, p2: { time: 1000, price: 94 } }];
  l._changed(false);
  assert.deepEqual(l.priceAxisViews().map((v) => v.text()), ['94']);
  assert.deepEqual(l.axisViews('rsi').map((v) => v.text()), ['70.00']);
  assert.equal(l.axisViews('macd').length, 0);
});

ok('position, VWAP and volume tools do nothing on an indicator pane but say so', () => {
  for (const tool of ['long', 'short', 'avwap', 'vprofile']) {
    const l = paneLayer(), said = [];
    l.onPriceOnly = (x) => said.push(x);
    l.setTool(tool);
    l.handleClick({ point: { x: 100, y: 60, pane: 'rsi' } });
    assert.deepEqual([l.items.length, l.pending, said], [0, null, [tool]]);
  }
});

console.log(`drawings: ${n} checks passed`);
