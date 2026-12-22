// The themed list of native selects (public/js/themed-select.js): rows from options and optgroups,
// keyboard steps over disabled options, typeahead, placement and opening keys. The browser half
// (the native list stopped, picks, closing) runs in test/themed-select.e2e.mjs.
// Run: node test/themed-select.test.mjs
import assert from 'node:assert/strict';
import { menuItems, stepIndex, typeaheadIndex, menuPlacement, opensMenu, handles } from '../public/js/themed-select.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

const option = (label, extra = {}) => ({ tagName: 'OPTION', label, ...extra });
const group = (label, children, extra = {}) => ({ tagName: 'OPTGROUP', label, children, ...extra });
const opts = (...labels) => labels.map((l) => (typeof l === 'string' ? { label: l, disabled: false } : l));

ok('options and optgroups become rows in order, with their index in select.options', () => {
  const { options, groups } = menuItems({ children: [
    option('All'),
    group('US', [option('S&P 500'), option('Nasdaq 100')]),
    group('Popular', [option('Crypto')]),
    option('Last'),
  ] });
  assert.deepEqual(options.map((o) => [o.index, o.label, o.group]), [[0, 'All', -1], [1, 'S&P 500', 0], [2, 'Nasdaq 100', 0], [3, 'Crypto', 1], [4, 'Last', -1]]);
  assert.deepEqual(groups.map((g) => g.label), ['US', 'Popular']);
});

ok('disabled options and options in a disabled group are disabled; hidden ones are left out but keep the index count', () => {
  const { options } = menuItems({ children: [
    option('a', { disabled: true }),
    option('b', { hidden: true }),
    group('g', [option('c')], { disabled: true }),
    option('d'),
  ] });
  assert.deepEqual(options.map((o) => [o.index, o.label, o.disabled]), [[0, 'a', true], [2, 'c', true], [3, 'd', false]]);
});

ok('a label falls back to the text, with whitespace collapsed', () => {
  const { options } = menuItems({ children: [{ tagName: 'OPTION', textContent: '  New\n   York ' }, { tagName: 'option', label: 'lower-case tag' }] });
  assert.deepEqual(options.map((o) => o.label), ['New York', 'lower-case tag']);
});

ok('arrow steps skip disabled options and stop at the ends', () => {
  const list = opts('a', { label: 'b', disabled: true }, 'c', 'd', { label: 'e', disabled: true });
  assert.equal(stepIndex(list, 0, 1), 2);
  assert.equal(stepIndex(list, 2, -1), 0);
  assert.equal(stepIndex(list, 3, 1), 3, 'the last enabled option stays');
  assert.equal(stepIndex(list, 0, -1), 0, 'the first stays');
  assert.equal(stepIndex(list, -1, 1), 0, 'Home');
  assert.equal(stepIndex(list, list.length, -1), 3, 'End skips the disabled last option');
  assert.equal(stepIndex(list, 0, 10), 3, 'PageDown past the end stops at the last enabled');
  assert.equal(stepIndex(opts({ label: 'x', disabled: true }), -1, 1), -1, 'nothing enabled');
});

ok('typeahead finds the next option by its first letters, wraps, and cycles on a repeated letter', () => {
  const list = opts('Berlin', 'London', 'Los Angeles', { label: 'Lima', disabled: true }, 'New York', 'Paris');
  assert.equal(typeaheadIndex(list, 'l', 0), 1);
  assert.equal(typeaheadIndex(list, 'l', 1), 2, 'the next one starting with l');
  assert.equal(typeaheadIndex(list, 'll', 1), 2, 'a repeated letter cycles');
  assert.equal(typeaheadIndex(list, 'l', 2), 1, 'wraps, skipping the disabled Lima');
  assert.equal(typeaheadIndex(list, 'lo', 1), 1, 'a word keeps the current match');
  assert.equal(typeaheadIndex(list, 'los', 1), 2);
  assert.equal(typeaheadIndex(list, 'NEW', 0), 4, 'case is ignored');
  assert.equal(typeaheadIndex(list, 'x', 0), -1);
  assert.equal(typeaheadIndex(list, 'p', -1), 5, 'from no option');
});

ok('the menu opens under the select, at least its width, inside the window', () => {
  const view = { width: 1000, height: 800 };
  const p = menuPlacement({ left: 100, top: 50, bottom: 80, width: 150 }, { width: 120, height: 200 }, view);
  assert.deepEqual(p, { left: 100, top: 84, width: 150, maxHeight: 200, down: true });
  const wide = menuPlacement({ left: 900, top: 50, bottom: 80, width: 80 }, { width: 300, height: 200 }, view);
  assert.equal(wide.width, 300);
  assert.equal(wide.left, 1000 - 8 - 300, 'pushed left to stay inside');
});

ok('near the bottom it opens above when there is more room there, and is cut to the room it has', () => {
  const view = { width: 1000, height: 800 };
  const up = menuPlacement({ left: 10, top: 700, bottom: 730, width: 100 }, { width: 100, height: 320 }, view);
  assert.equal(up.down, false);
  assert.equal(up.top + up.maxHeight, 700 - 4);
  assert.equal(up.maxHeight, 320);
  const tight = menuPlacement({ left: 10, top: 200, bottom: 230, width: 100 }, { width: 100, height: 700 }, view);
  assert.equal(tight.down, true, 'more room below');
  assert.equal(tight.maxHeight, 800 - 8 - 234);
});

ok('opening keys: arrows, Alt+arrows, F4, Enter and Space; not Alt+F4, Ctrl or letters', () => {
  for (const e of [{ key: 'ArrowDown' }, { key: 'ArrowUp' }, { key: 'ArrowDown', altKey: true }, { key: 'F4' }, { key: 'Enter' }, { key: ' ' }]) assert.equal(opensMenu(e), true, JSON.stringify(e));
  for (const e of [{ key: 'F4', altKey: true }, { key: 'ArrowDown', ctrlKey: true }, { key: 'a' }, { key: 'Home' }, { key: 'Tab' }, { key: 'Escape' }, { key: 'Enter', altKey: true }]) assert.equal(opensMenu(e), false, JSON.stringify(e));
});

ok('only single-choice dropdowns on a fine pointer are served', () => {
  const win = (coarse) => ({ matchMedia: () => ({ matches: coarse }) });
  const sel = (extra = {}, coarse = false) => ({ tagName: 'SELECT', multiple: false, size: 0, ownerDocument: { defaultView: win(coarse) }, ...extra });
  assert.equal(handles(sel()), true);
  assert.equal(handles(sel({ multiple: true })), false);
  assert.equal(handles(sel({ size: 5 })), false);
  assert.equal(handles(sel({}, true)), false, 'touch screens keep the native picker');
  assert.equal(handles({ tagName: 'INPUT' }), false);
  assert.equal(handles(null), false);
});

console.log(`themed-select: ${n} passed`);
