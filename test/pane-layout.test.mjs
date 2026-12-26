// Indicator pane heights and order (public/js/pane-layout.js, issue #105).
import assert from 'node:assert/strict';
import { FOLDED, MAIN_STRETCH, PANE_DEFAULT, movePane, paneSize, resizedPanes } from '../public/js/pane-layout.js';

// A saved size is checked: it comes from storage, a template or an imported file.
assert.equal(paneSize(0.4), 0.4);
assert.equal(paneSize(0.33333), 0.333);
for (const bad of [undefined, null, '0.4', NaN, Infinity, 0, -1, 0.01, 21, {}]) assert.equal(paneSize(bad), undefined, String(bad));
assert.ok(FOLDED > 0 && FOLDED * 20 < 0.01 * MAIN_STRETCH, 'folded panes add up to nothing, and never to zero');
assert.equal(PANE_DEFAULT, paneSize(PANE_DEFAULT));

// Moving swaps two panes; the lines on the price pane keep their order.
const list = ['vol', 'ema', 'rsi', 'sma', 'macd', 'atr'].map((id) => ({ id }));
const panes = ['rsi', 'macd', 'atr'];
const ids = (l) => l && l.map((i) => i.id).join(' ');
assert.equal(ids(movePane(list, panes, 'macd', -1)), 'vol ema macd sma rsi atr');
assert.equal(ids(movePane(list, panes, 'macd', 1)), 'vol ema rsi sma atr macd');
assert.equal(movePane(list, panes, 'rsi', -1), null, 'the first pane stays under the prices');
assert.equal(movePane(list, panes, 'atr', 1), null);
assert.equal(movePane(list, panes, 'ema', 1), null, 'a line on the price pane has no pane to move');
assert.equal(ids(list), 'vol ema rsi sma macd atr', 'the list given is not changed');

// A drag of the line above RSI changes the price pane and RSI: every size is measured against the new price pane.
const before = { main: 2, panes: [{ id: 'rsi', factor: 0.3 }, { id: 'macd', factor: 0.3 }] };
assert.equal(resizedPanes(before, { main: 2, panes: before.panes }), null, 'a plain click saves nothing');
assert.equal(resizedPanes(null, before), null);
let r = resizedPanes(before, { main: 1.5, panes: [{ id: 'rsi', factor: 0.8 }, { id: 'macd', factor: 0.3 }] });
assert.equal(r.dragged, 'rsi');
assert.deepEqual([...r.sizes], [['rsi', 0.533], ['macd', 0.2]]);
// The line between RSI and MACD: MACD's top edge was dragged.
r = resizedPanes(before, { main: 2, panes: [{ id: 'rsi', factor: 0.1 }, { id: 'macd', factor: 0.5 }] });
assert.equal(r.dragged, 'macd');
assert.deepEqual([...r.sizes], [['rsi', 0.05], ['macd', 0.25]]);
// A pane added during the drag did not change by the drag.
r = resizedPanes(before, { main: 2, panes: [{ id: 'rsi', factor: 0.1 }, { id: 'macd', factor: 0.5 }, { id: 'new', factor: 1 }] });
assert.equal(r.dragged, 'macd');

console.log('pane layout: all checks passed');
