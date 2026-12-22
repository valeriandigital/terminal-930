// Tests for the watchlist's order and sections (public/js/watchlist.js).
import assert from 'node:assert/strict';
import {
  isSection, sectionName, sectionOf, symbolsOf, cleanList, uniqueName, addSection, renameSection,
  removeSection, moveEntry, sectionsBySymbol, nextSort, sortedOrder, uniqueListName, cleanLists,
  loadWatchlists, addList, renameList, removeList, updateList, absChange, changeText, clickSort, sortValue,
} from '../public/js/watchlist.js';

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};

const L = ['A', 'B', '§Crypto', 'BTC', 'ETH', '§Tech', 'AAPL', 'NVDA'];

test('sections are marked entries in the same list', () => {
  assert.equal(isSection('§Crypto'), true);
  assert.equal(isSection('YAHOO:AAPL'), false);
  assert.equal(sectionName('§Crypto'), 'Crypto');
  assert.equal(sectionOf('Tech'), '§Tech');
  assert.deepEqual(symbolsOf(L), ['A', 'B', 'BTC', 'ETH', 'AAPL', 'NVDA']);
});

test('old saved lists load unchanged; bad entries are dropped', () => {
  assert.deepEqual(cleanList(['YAHOO:AAPL', 'BINANCE:BTCUSDT']), ['YAHOO:AAPL', 'BINANCE:BTCUSDT']);
  assert.deepEqual(cleanList(['A', 'A', 3, null, '', '§', '§  ', '§ X ', '§X']), ['A', '§X']);
  assert.equal(cleanList('nope'), null);
});

test('new sections get unique names and go at the end', () => {
  assert.equal(uniqueName(L, 'Crypto'), 'Crypto 2');
  assert.equal(uniqueName(L, '  '), 'Section');
  assert.equal(uniqueName(L, 'Crypto', 'Crypto'), 'Crypto');
  const { list, name } = addSection(L, 'Tech');
  assert.equal(name, 'Tech 2');
  assert.deepEqual(list.slice(-1), ['§Tech 2']);
});

test('renaming keeps names unique; a blank name changes nothing', () => {
  assert.deepEqual(renameSection(L, 'Tech', 'Stocks').list, ['A', 'B', '§Crypto', 'BTC', 'ETH', '§Stocks', 'AAPL', 'NVDA']);
  assert.equal(renameSection(L, 'Tech', 'Crypto').name, 'Crypto 2');
  assert.equal(renameSection(L, 'Tech', '   ').name, 'Tech');
});

test('deleting a section keeps its symbols', () => {
  assert.deepEqual(removeSection(L, 'Crypto'), ['A', 'B', 'BTC', 'ETH', '§Tech', 'AAPL', 'NVDA']);
});

test('a symbol moves anywhere, into or out of sections', () => {
  assert.deepEqual(moveEntry(L, 0, 2), ['B', 'A', '§Crypto', 'BTC', 'ETH', '§Tech', 'AAPL', 'NVDA']); // down one
  assert.deepEqual(moveEntry(L, 7, 0), ['NVDA', 'A', 'B', '§Crypto', 'BTC', 'ETH', '§Tech', 'AAPL']); // to the top
  assert.deepEqual(moveEntry(L, 0, 4), ['B', '§Crypto', 'BTC', 'A', 'ETH', '§Tech', 'AAPL', 'NVDA']); // into Crypto
  assert.deepEqual(moveEntry(L, 3, 8), ['A', 'B', '§Crypto', 'ETH', '§Tech', 'AAPL', 'NVDA', 'BTC']); // to the end
  assert.deepEqual(moveEntry(L, 3, 3), L); // onto itself
  assert.deepEqual(moveEntry(L, 3, 4), L);
});

test('a section moves with its symbols, only between sections', () => {
  assert.deepEqual(moveEntry(L, 5, 2), ['A', 'B', '§Tech', 'AAPL', 'NVDA', '§Crypto', 'BTC', 'ETH']);
  assert.deepEqual(moveEntry(L, 2, 8), ['A', 'B', '§Tech', 'AAPL', 'NVDA', '§Crypto', 'BTC', 'ETH']);
  // Dropped among the ungrouped symbols at the top or inside another section: snaps to the next section.
  assert.deepEqual(moveEntry(L, 5, 0), ['A', 'B', '§Tech', 'AAPL', 'NVDA', '§Crypto', 'BTC', 'ETH']);
  assert.deepEqual(moveEntry(L, 2, 7), ['A', 'B', '§Tech', 'AAPL', 'NVDA', '§Crypto', 'BTC', 'ETH']);
  assert.deepEqual(moveEntry(L, 2, 4), L); // inside itself
  assert.equal(symbolsOf(moveEntry(L, 2, 8)).length, 6);
});

test('each symbol knows its section', () => {
  const m = sectionsBySymbol(L);
  assert.equal(m.get('A'), '');
  assert.equal(m.get('ETH'), 'Crypto');
  assert.equal(m.get('NVDA'), 'Tech');
});

test('the % change header cycles high to low, low to high, own order', () => {
  assert.equal(nextSort(null), 'desc');
  assert.equal(nextSort('desc'), 'asc');
  assert.equal(nextSort('asc'), null);
});

test('sorting is a view inside each section and never changes the list', () => {
  const list = ['A', 'B', 'C', '§Tech', 'D', 'E', 'F'];
  const before = [...list];
  const chg = { A: 1, B: 3, C: -2, D: NaN, E: 5, F: 5 };
  const show = (mode) => sortedOrder(list, (s) => chg[s], mode).map((i) => list[i]);
  assert.deepEqual(show('desc'), ['B', 'A', 'C', '§Tech', 'E', 'F', 'D']);
  assert.deepEqual(show('asc'), ['C', 'A', 'B', '§Tech', 'E', 'F', 'D']); // ties keep order, no change last
  assert.deepEqual(show(null), list);
  assert.deepEqual(list, before);
});

// #91: the Change column (absolute change since the previous close), its text and its sort.
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const en = (v, d) => new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
const de = (v, d) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d }).format(v);

test('the change is worked back from the % change, or read from the previous close', () => {
  near(absChange({ price: 102, change: 2 }), 2); // previous close 100
  near(absChange({ price: 99, change: -1 }), -1);
  const pct = ((1.08123 - 1.08) / 1.08) * 100; // forex, as a feed computes it
  near(absChange({ price: 1.08123, change: pct }), 0.00123);
  near(absChange({ price: 0.00001234, change: ((0.00001234 - 0.0000129) / 0.0000129) * 100 }), -0.00000056);
  // A spread below zero: the % is taken against |previous|, so the change comes from prevClose.
  assert.equal(absChange({ price: -8, change: 20, prevClose: -10 }), 2);
  assert.equal(absChange({ price: 5, change: 0 }), 0);
  for (const q of [null, {}, { price: 5 }, { price: 5, change: null }, { price: 5, change: NaN }, { price: NaN, change: 1 }, { price: 5, change: -100 }]) {
    assert.equal(absChange(q), null, JSON.stringify(q));
  }
});

test('the change is written to the symbol\'s own decimals, + and green up, red down', () => {
  assert.deepEqual(changeText(2.45, 2, en), { text: '+2.45', dir: 'up' });
  assert.deepEqual(changeText(-1.1, 2, en), { text: '-1.10', dir: 'down' });
  assert.deepEqual(changeText(-2345.678, 2, en), { text: '-2,345.68', dir: 'down' }); // BTC-sized
  assert.deepEqual(changeText(0.00123, 5, en), { text: '+0.00123', dir: 'up' }); // forex
  assert.deepEqual(changeText(-0.00000056, 8, en), { text: '-0.00000056', dir: 'down' }); // a small coin
  assert.deepEqual(changeText(0.00123, 5, de), { text: '+0,00123', dir: 'up' }); // the UI language's decimal mark
  assert.deepEqual(changeText(1.5, 0, en), { text: '+2', dir: 'up' });
  // Rounded before the sign: a change too small for the precision is a plain zero, never "-0.00".
  assert.deepEqual(changeText(-0.001, 2, en), { text: '0.00', dir: '' });
  assert.deepEqual(changeText(-0, 2, en), { text: '0.00', dir: '' });
  assert.deepEqual(changeText(0.004, 2), { text: '0.00', dir: '' });
  assert.deepEqual(changeText(null, 2), { text: '—', dir: '' });
  assert.deepEqual(changeText(NaN, 2), { text: '—', dir: '' });
  assert.deepEqual(changeText(1.234, undefined), { text: '+1.23', dir: 'up' }); // no precision: 2
});

test('one column is sorted at a time: the same header cycles, the other starts high to low', () => {
  let s = { by: 'pct', mode: null };
  s = clickSort(s, 'abs'); assert.deepEqual(s, { by: 'abs', mode: 'desc' });
  s = clickSort(s, 'abs'); assert.deepEqual(s, { by: 'abs', mode: 'asc' });
  s = clickSort(s, 'abs'); assert.deepEqual(s, { by: 'abs', mode: null });
  s = clickSort(s, 'abs'); assert.deepEqual(s, { by: 'abs', mode: 'desc' });
  s = clickSort(s, 'pct'); assert.deepEqual(s, { by: 'pct', mode: 'desc' }); // switching resets to high to low
  s = clickSort(clickSort(s, 'pct'), 'abs'); assert.deepEqual(s, { by: 'abs', mode: 'desc' });
  assert.deepEqual(clickSort(null, 'pct'), { by: 'pct', mode: 'desc' });
});

test('sorting by change orders by the amount, not the %, and still never changes the list', () => {
  const list = ['AAPL', 'MSFT', 'NVDA', '§FX', 'EURUSD', 'GBPUSD', 'X'];
  const before = [...list];
  const quotes = {
    AAPL: { price: 200, change: (5 / 195) * 100 }, // +5.00, +2.56%
    MSFT: { price: 400, change: (-10 / 410) * 100 }, // -10.00, -2.44%
    NVDA: { price: 100, change: (3 / 97) * 100 }, // +3.00, +3.09%
    EURUSD: { price: 1.08123, change: (0.00123 / 1.08) * 100 },
    GBPUSD: { price: 1.25, change: (-0.002 / 1.252) * 100 },
    X: { price: 7 }, // no change yet: last
  };
  const show = (mode, by) => sortedOrder(list, (s) => sortValue(quotes[s], by), mode).map((i) => list[i]);
  assert.deepEqual(show('desc', 'pct'), ['NVDA', 'AAPL', 'MSFT', '§FX', 'EURUSD', 'GBPUSD', 'X']);
  assert.deepEqual(show('desc', 'abs'), ['AAPL', 'NVDA', 'MSFT', '§FX', 'EURUSD', 'GBPUSD', 'X']);
  assert.deepEqual(show('asc', 'abs'), ['MSFT', 'NVDA', 'AAPL', '§FX', 'GBPUSD', 'EURUSD', 'X']);
  assert.deepEqual(show(null, 'abs'), list);
  assert.deepEqual(list, before);
  near(sortValue(quotes.AAPL, 'abs'), 5);
  assert.equal(sortValue(quotes.AAPL, 'pct'), quotes.AAPL.change);
  assert.equal(sortValue(undefined, 'abs'), null);
});

test('lists: add, rename, delete, unique names', () => {
  let lists = [{ id: 'wl1', name: 'Watchlist 1', list: ['A'], collapsed: [] }];
  let r = addList(lists, 'Watchlist 1');
  assert.equal(r.id, 'wl2');
  assert.equal(r.lists[1].name, 'Watchlist 1 (2)');
  assert.deepEqual(r.lists[1].list, []);
  lists = renameList(r.lists, 'wl2', '  Crypto ');
  assert.equal(lists[1].name, 'Crypto');
  assert.equal(renameList(lists, 'wl2', '   '), lists); // blank keeps the name
  assert.equal(uniqueListName(lists, 'Crypto', 'wl2'), 'Crypto'); // its own name is free
  lists = updateList(lists, 'wl2', { list: ['BTC'] });
  assert.deepEqual(lists[1].list, ['BTC']);
  assert.deepEqual(lists[0].list, ['A']);
  r = removeList(lists, 'wl2', 'wl2');
  assert.deepEqual(r.lists.map((l) => l.id), ['wl1']);
  assert.equal(r.active, 'wl1');
  assert.equal(removeList(r.lists, 'wl1', 'wl1').lists.length, 1); // never the last
  assert.equal(removeList(lists, 'wl1', 'wl2').active, 'wl2'); // another list shown: stays
});

test('the old single watchlist becomes "Watchlist 1" with nothing lost', () => {
  const legacy = ['YAHOO:AAPL', '§Crypto', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', '§Tech', 'YAHOO:NVDA'];
  const r = loadWatchlists({ lists: null, active: null, legacy, legacyCollapsed: ['Crypto'], fallback: ['X'], firstName: 'Watchlist 1' });
  assert.equal(r.migrated, true);
  assert.equal(r.active, 'wl1');
  assert.deepEqual(r.lists, [{ id: 'wl1', name: 'Watchlist 1', list: legacy, collapsed: ['Crypto'] }]);
  // An emptied old list stays empty; nothing saved at all gets the default.
  assert.deepEqual(loadWatchlists({ legacy: [], fallback: ['X'] }).lists[0].list, []);
  assert.deepEqual(loadWatchlists({ legacy: null, fallback: ['X'] }).lists[0].list, ['X']);
});

test('saved lists load as saved, with the shown one remembered', () => {
  const lists = [{ id: 'wl1', name: 'Main', list: ['A'], collapsed: [] }, { id: 'wl2', name: 'Crypto', list: ['§Coins', 'BTC'], collapsed: ['Coins'] }];
  const r = loadWatchlists({ lists, active: 'wl2', legacy: ['IGNORED'] });
  assert.equal(r.migrated, false);
  assert.equal(r.active, 'wl2');
  assert.deepEqual(r.lists, lists);
  assert.equal(loadWatchlists({ lists, active: 'gone' }).active, 'wl1');
  // Broken entries are dropped; repeated ids and names are fixed.
  const fixed = cleanLists([null, { id: 'a', name: 'X', list: ['A'] }, { id: 'a', name: 'X', list: ['B'] }, { id: 'b', list: 'nope' }]);
  assert.deepEqual(fixed.map((l) => [l.id, l.name]), [['a', 'X'], ['wl1', 'X (2)']]);
  assert.equal(cleanLists([]), null);
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
