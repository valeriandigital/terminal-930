// Setups file (#82): what it carries, how an untrusted file is read, the replace with its rollback,
// the write lock during the reload after an import, and a scan of the code for saved keys that are
// in neither the EXPORTED nor the EXCLUDED list (a new key must be sorted into one of them).
// Run: node test/setups.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

class FakeStorage {
  constructor(init = {}) { this.m = new Map(Object.entries(init)); this.cap = Infinity; } // cap: characters it holds, like a browser's quota
  get used() { let n = 0; for (const [k, v] of this.m) n += k.length + v.length; return n; }
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    const old = this.m.has(k) ? k.length + this.m.get(k).length : 0;
    if (this.used - old + k.length + String(v).length > this.cap) throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' });
    this.m.set(k, String(v));
  }
  removeItem(k) { this.m.delete(k); }
  snapshot() { return Object.fromEntries([...this.m].sort(([a], [b]) => a.localeCompare(b))); }
}
const page = new FakeStorage();
globalThis.localStorage = page;
globalThis.window = new EventTarget();

const {
  EXPORTED, EXCLUDED, isSetupKey, collectSetups, setupsFile, setupsFileName, readSetupsFile, replaceSetups, SETUPS_MAX_BYTES,
} = await import('../public/js/setups.js');
const { blockWrites, writeBlocked } = await import('../public/js/storage-lock.js');
const { store } = await import('../public/js/util.js');
const { DrawingLayer } = await import('../public/js/drawings.js');

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const file = (data, head = {}) => JSON.stringify({ app: 'wickline', kind: 'setups', version: 1, exported: '2026-12-16T10:00:00.000Z', appVersion: '0.1.27', data, ...head });

const WS = { layout: '2h', active: 1, charts: [{ symbol: 'YAHOO:AAPL', tf: '1D', indicators: [{ type: 'ema', params: { length: 50 } }] }, { symbol: 'BINANCE:BTCUSDT', tf: '1h' }], sync: { symbol: true, interval: false, crosshair: true } };
const A = {
  'wickline.workspace': JSON.stringify(WS),
  'wickline.savedLayouts': JSON.stringify([{ id: 'l1', name: 'Two', data: { layout: '2h', charts: [] }, at: 1 }]),
  'wickline.watchlists': JSON.stringify([{ id: 'wl1', name: 'Swing', list: ['YAHOO:AAPL', '§Tech', 'YAHOO:MSFT'], collapsed: [] }]),
  'wickline.watchlistActive': '"wl1"',
  'wickline.drawings.YAHOO:AAPL': JSON.stringify([{ id: 'd1', type: 'hline', points: [{ time: 1, price: 100 }], color: '#F23645' }]),
  'wickline.symbolSize': '14',
  'wickline.theme': '"light"',
  'wickline.appearance': JSON.stringify({ preset: 'dusk', custom: { dark: { up: '#00FF00' }, light: {} } }),
  'wickline.scripts': JSON.stringify([{ id: 's1', name: 'Mine', code: 'plot(close)', created: 1, updated: 2 }]),
  'wickline.alerts': JSON.stringify([{ id: 'a1', symbol: 'YAHOO:AAPL', condition: 'up', price: 200, message: 'hi', line: { visible: true, color: '#FF9800', style: 'dashed' }, active: true, created: 3, triggeredAt: null, triggerPrice: null }]),
  'wickline.chartTimeZone': '"utc"',
  'wickline.futureBars': '20',
  'wickline.lang': '"de"',
  // left out of every file:
  'wickline.apiBase': '"https://example.test"',
  'wickline.tdKey': '"test-key-not-real"',
  'wickline.paper': '{"cash":1}',
  'wickline.paint': '{"mode":"light"}',
  'wickline.sideTab': '"news"',
};

ok('the lists: disjoint, every exclusion has a reason, secrets and machine settings are excluded', () => {
  for (const k of Object.keys(EXCLUDED)) assert.ok(!Object.hasOwn(EXPORTED, k) && !isSetupKey(k), `${k} is in both lists`);
  for (const [k, why] of Object.entries(EXCLUDED)) assert.ok(typeof why === 'string' && why.length > 8, `${k} needs a reason`);
  for (const k of ['wickline.apiBase', 'wickline.tdKey', 'wickline.paper', 'file:history/', 'file:history/settings.json', 'file:proxy.json', 'file:window-state.json']) {
    assert.ok(Object.hasOwn(EXCLUDED, k), `${k} must be excluded`);
  }
  assert.ok(isSetupKey('wickline.drawings.YAHOO:AAPL') && !isSetupKey('wickline.drawings.') && !isSetupKey('wickline.drawings.a\nb'));
  assert.ok(!isSetupKey('wickline.proxy') && !isSetupKey('apiBase') && !isSetupKey('__proto__') && !isSetupKey('wickline.constructor'));
});

ok('export carries the setups and nothing else; the file name has the local date', () => {
  const data = collectSetups(new FakeStorage(A));
  assert.deepEqual(Object.keys(data).sort(), Object.keys(A).filter(isSetupKey).sort());
  for (const k of ['wickline.apiBase', 'wickline.tdKey', 'wickline.paper', 'wickline.paint', 'wickline.sideTab']) assert.ok(!(k in data), k);
  assert.deepEqual(data['wickline.workspace'], WS);
  // An old or damaged value the import would refuse stays out of the file, so the file still imports.
  const old = collectSetups(new FakeStorage({ ...A, 'wickline.theme': JSON.stringify('blue'), 'wickline.magnet': '{bad' }));
  assert.ok(!('wickline.theme' in old) && !('wickline.magnet' in old) && 'wickline.workspace' in old);
  assert.doesNotThrow(() => readSetupsFile(JSON.stringify(setupsFile({ data: old }))));
  const f = setupsFile({ data, appVersion: '0.1.27', now: new Date('2026-12-16T10:00:00Z') });
  assert.deepEqual(Object.keys(f), ['app', 'kind', 'version', 'exported', 'appVersion', 'data']);
  assert.equal(f.exported, '2026-12-16T10:00:00.000Z');
  assert.equal(setupsFileName(new Date(2026, 0, 5, 23, 59)), 'wickline-setups-2026-01-05.json');
});

ok('export, then import elsewhere, gives the same setups and keeps the other computer\'s own keys', () => {
  const text = JSON.stringify(setupsFile({ data: collectSetups(new FakeStorage(A)) }));
  const r = readSetupsFile(text);
  assert.equal(r.skipped, 0);
  const B = new FakeStorage({ 'wickline.theme': '"dark"', 'wickline.drawings.YAHOO:SPY': '[{"id":"x","type":"hline"}]', 'wickline.tdKey': '"b-key"', 'wickline.paper': '{"cash":2}' });
  replaceSetups(r.data, B);
  const s = B.snapshot();
  for (const k of Object.keys(A).filter(isSetupKey)) assert.deepEqual(JSON.parse(s[k]), JSON.parse(A[k]), k);
  assert.ok(!('wickline.drawings.YAHOO:SPY' in s), 'B\'s own drawings are replaced too');
  assert.equal(s['wickline.tdKey'], '"b-key"');
  assert.equal(s['wickline.paper'], '{"cash":2}');
  assert.ok(!('wickline.apiBase' in s));
});

ok('a file that is not a setups file, too big, newer or empty is refused', () => {
  assert.equal(code(() => readSetupsFile('not json')), 'bad');
  assert.equal(code(() => readSetupsFile(null)), 'bad');
  assert.equal(code(() => readSetupsFile('[]')), 'bad');
  assert.equal(code(() => readSetupsFile(file({ 'wickline.theme': 'dark' }, { app: 'other' }))), 'bad');
  assert.equal(code(() => readSetupsFile(file({ 'wickline.theme': 'dark' }, { kind: 'layout' }))), 'bad');
  assert.equal(code(() => readSetupsFile(file({ 'wickline.theme': 'dark' }, { version: '1' }))), 'bad');
  assert.equal(code(() => readSetupsFile(file({ 'wickline.theme': 'dark' }, { exported: 'yesterday' }))), 'bad');
  assert.equal(code(() => readSetupsFile(file([]))), 'bad');
  assert.equal(code(() => readSetupsFile(file({ 'wickline.theme': 'dark' }, { version: 2 }))), 'newer');
  assert.equal(code(() => readSetupsFile(file({}))), 'empty');
  assert.equal(code(() => readSetupsFile(file({ 'wickline.apiBase': 'x' }))), 'empty');
  assert.equal(code(() => readSetupsFile(' '.repeat(SETUPS_MAX_BYTES + 1))), 'big');
  const many = Object.fromEntries(Array.from({ length: 20001 }, (_, i) => [`k${i}`, 1]));
  assert.equal(code(() => readSetupsFile(file(many))), 'big');
});

ok('__proto__, constructor and prototype anywhere refuse the file', () => {
  for (const evil of [
    '{"__proto__":{"polluted":1},"app":"wickline","kind":"setups","version":1,"exported":"2026-12-16T10:00:00Z","data":{"wickline.theme":"dark"}}',
    file({ 'wickline.theme': 'dark', __proto__x: 1 }).replace('"__proto__x"', '"__proto__"'),
    file({ 'wickline.workspace': { ...WS, charts: [{ symbol: 'A', constructor: { prototype: { x: 1 } } }] } }),
    file({ 'wickline.drawings.X': [{ type: 'hline', prototype: 1 }] }),
  ]) assert.equal(code(() => readSetupsFile(evil)), 'bad', evil.slice(0, 80));
  assert.equal({}.polluted, undefined);
  assert.equal(Object.prototype.polluted, undefined);
});

ok('unknown keys, apiBase, API keys and proxy settings are stripped, and counted', () => {
  const r = readSetupsFile(file({
    'wickline.theme': 'light', 'wickline.apiBase': 'https://example.test', 'wickline.tdKey': 'k', 'wickline.tdRate': 99,
    'wickline.proxy': { mode: 'manual' }, 'wickline.paper': {}, 'wickline.whatever': 1, apiBase: 'x', 'file:proxy.json': {},
  }));
  assert.deepEqual(Object.keys(r.data), ['wickline.theme']);
  assert.equal(r.skipped, 8);
  assert.equal(Object.getPrototypeOf(r.data), null);
});

ok('a wrong type for a known key refuses the file; bad list items are dropped', () => {
  for (const [k, v] of [['wickline.theme', 'blue'], ['wickline.workspace', []], ['wickline.scripts', {}], ['wickline.alerts', 'x'],
    ['wickline.extHours', 'yes'], ['wickline.futureBars', 9999], ['wickline.lang', 'constructor'], ['wickline.chartTimeZone', '<b>'],
    ['wickline.toolGroups', null], ['wickline.symbolSize', '12'], ['wickline.drawings.X', {}]]) {
    assert.equal(code(() => readSetupsFile(file({ [k]: v }))), 'bad', k);
  }
  const r = readSetupsFile(file({
    'wickline.drawings.X': [null, 5, { type: 'hline' }, { type: 'toString' }, { type: 'no such!' }],
    'wickline.scripts': [{ id: 's', name: 'n', code: 1 }, { id: 'ok', name: 'n', code: 'plot(close)' }],
    'wickline.alerts': [{ id: 'a', symbol: 'S', condition: 'sideways', price: 1 }, { id: 'b', symbol: 'S', condition: 'cross', price: 1, line: 'x', message: 7 }],
    'wickline.favoriteTools': ['trend', 7],
  }));
  assert.deepEqual(r.data['wickline.drawings.X'], [{ type: 'hline' }]);
  assert.deepEqual(r.data['wickline.scripts'].map((s) => s.id), ['ok']);
  assert.deepEqual(r.data['wickline.alerts'].map((a) => [a.id, a.message, a.line.style, a.active]), [['b', '', 'dashed', false]]);
  assert.deepEqual(r.data['wickline.favoriteTools'], ['trend']);
  assert.equal(r.skipped, 7);
});

ok('values are cleaned: workspace index, colors, presets, community labels', () => {
  const r = readSetupsFile(file({
    'wickline.workspace': { layout: '2h', active: { x: 1 }, charts: [{ symbol: 'A' }, 3], sync: { symbol: 'yes', crosshair: false, evil: true } },
    'wickline.appearance': { preset: 'valueOf', custom: { dark: { up: 'red', down: '#00ff00', toString: '#000000' }, light: 5 } },
    'wickline.scripts': [
      { id: 'a', name: 'A', code: 'x', community: { id: 'fake', author: 'someone' } }, // no issue: would show as Official
      { id: 'b', name: 'B', code: 'x', community: { id: 'real-one', issue: 12, author: 'dev-1', updated: '2026-12-01', extra: 1 } },
    ],
  }));
  assert.deepEqual(r.data['wickline.workspace'], { layout: '2h', active: 0, charts: [{ symbol: 'A' }], sync: { crosshair: false } });
  assert.deepEqual(r.data['wickline.appearance'], { preset: 'crimson', custom: { dark: { down: '#00FF00' }, light: {} } });
  assert.equal(r.data['wickline.scripts'][0].community, undefined);
  assert.deepEqual(r.data['wickline.scripts'][1].community, { id: 'real-one', issue: 12, author: 'dev-1', updated: '2026-12-01' });
});

ok('a failed replace (storage full) puts the old setups back', () => {
  const B = new FakeStorage({ 'wickline.theme': '"dark"', 'wickline.drawings.YAHOO:SPY': '[]', 'wickline.tdKey': '"b-key"' });
  const before = B.snapshot();
  B.cap = B.used + 300; // room for a few of the new keys, not all
  const r = readSetupsFile(JSON.stringify(setupsFile({ data: collectSetups(new FakeStorage(A)) })));
  assert.throws(() => replaceSetups(r.data, B), /quota/);
  assert.deepEqual(B.snapshot(), before);
});

ok('after an import, savers can\'t write setups over it; other keys still save', () => {
  page.m.clear();
  store.set('theme', 'dark');
  const layer = new DrawingLayer({ formatPrice: String });
  layer.attached({
    chart: { timeScale: () => ({ coordinateToLogical: (x) => x / 10, logicalToCoordinate: (l) => l * 10, width: () => 800 }) },
    series: { coordinateToPrice: (y) => 100 - y / 10, priceToCoordinate: (p) => (100 - p) * 10 },
    requestUpdate() {},
  });
  layer.setBars(Array.from({ length: 100 }, (_, i) => ({ time: 1000 * i, open: 50, high: 60, low: 40, close: 55 })));
  layer.setContext('SYM', 1000);
  replaceSetups({ 'wickline.theme': 'light', 'wickline.drawings.SYM': [] }, page);
  blockWrites(isSetupKey);
  try {
    assert.ok(writeBlocked('wickline.workspace') && writeBlocked('wickline.drawings.SYM') && writeBlocked('wickline.scripts'));
    assert.ok(!writeBlocked('wickline.paper') && !writeBlocked('wickline.paint'));
    store.set('theme', 'dark'); // an old page's saver
    store.set('workspace', { layout: '1', charts: [{}] });
    store.set('paper', { cash: 5 });
    layer.setTool('hline'); layer.handleClick({ point: { x: 100, y: 300 } });
    assert.equal(page.getItem('wickline.theme'), '"light"');
    assert.equal(page.getItem('wickline.workspace'), null);
    assert.equal(page.getItem('wickline.drawings.SYM'), '[]');
    assert.equal(page.getItem('wickline.paper'), '{"cash":5}');
  } finally { blockWrites(null); }
  store.set('theme', 'dark');
  assert.equal(page.getItem('wickline.theme'), '"dark"');
});

// ---------------------------------------------------------------------------------------------
// The code scan: every key the app saves (localStorage, sessionStorage, util.js's store, settings)
// must be in EXPORTED or EXCLUDED, and every listed key must still be in the code.
// ---------------------------------------------------------------------------------------------
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = path.join(dir, f);
  if (statSync(p).isDirectory()) return f === 'lang' || f === 'node_modules' ? [] : walk(p);
  return /\.(m|c)?js$/.test(f) ? [p] : [];
});
const files = [...walk(path.join(root, 'public', 'js')), ...walk(path.join(root, 'desktop'))]
  .filter((p) => !p.endsWith(`${path.sep}setups.js`)); // the lists themselves
const rel = (p) => path.relative(root, p).split(path.sep).join('/');
// Files that may name a key only at run time, and why.
const DYNAMIC_OK = {
  'public/js/util.js': 'store.get/set(key): the helper itself',
  'public/js/env.js': 'settings.set(key, value): its callers name the key (scanned as settings.set)',
};
// The only files that write localStorage directly; each checks storage-lock.js first.
const WRITERS_OK = ['public/js/util.js', 'public/js/drawings.js', 'public/js/scripts.js', 'public/js/i18n.js',
  'desktop/main.mjs']; // main.mjs: the packaged-app smoke test sets the theme before its reload

const found = new Map(); // full key -> first file
const problems = [];
const note = (key, f) => { if (!found.has(key)) found.set(key, f); };
for (const p of files) {
  const f = rel(p);
  const src = readFileSync(p, 'utf8');
  const consts = new Map([...src.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(['"])([^'"\n]+)\2/g)].map((m) => [m[1], m[3]]));
  const full = (k) => (k.startsWith('wickline.') ? k : `wickline.${k}`);
  // 'wickline.x' anywhere (also `wickline.x` with no ${}); `wickline.drawings.${…}` is the drawings prefix.
  for (const m of src.matchAll(/(['"`])(wickline\.[A-Za-z][\w.]*)\1/g)) note(m[2], f);
  for (const m of src.matchAll(/`wickline\.([A-Za-z][\w.]*\.)?\$\{\s*([^}]+?)\s*\}`/g)) {
    if (m[1]) { note(`wickline.${m[1]}`, f); continue; } // a prefix: wickline.drawings.${symbol}
    if (consts.has(m[2])) note(full(consts.get(m[2])), f);
    else if (!DYNAMIC_OK[f]) problems.push(`${f}: \`wickline.\${${m[2]}}\` names a key at run time`);
  }
  // store.get('x') / storage.set('x', …) / settings.set('x', …), with a literal, a constant or KEYS[…].
  for (const m of src.matchAll(/\b(?:store|storage|settings)\.(?:get|set)\(\s*([^,)]+)/g)) {
    const arg = m[1].trim();
    const lit = /^(['"])([^'"]+)\1$/.exec(arg);
    if (lit) { note(full(lit[2]), f); continue; }
    if (consts.has(arg)) { note(full(consts.get(arg)), f); continue; }
    const member = /^([A-Za-z_$][\w$]*)\[/.exec(arg);
    const obj = member && new RegExp(`\\b(?:const|let|var)\\s+${member[1]}\\s*=\\s*\\{([^}]*)\\}`).exec(src);
    if (obj) { for (const v of obj[1].matchAll(/:\s*(['"])([^'"]+)\1/g)) note(full(v[2]), f); continue; }
    if (f === 'public/js/chart-view.js' && arg === 'storageKey') {
      for (const id of ['REPLAY_POSITION_KEY', 'QUICK_TRADE_POSITION_KEY']) note(full(consts.get(id)), f);
      continue;
    }
    if (!DYNAMIC_OK[f]) problems.push(`${f}: ${m[0]}… names a key that the scan can't read`);
  }
  if (/\blocalStorage\.(?:setItem|removeItem|clear)\b/.test(src) && !WRITERS_OK.includes(f)) {
    problems.push(`${f} writes localStorage directly: use util.js's store (it honours the import's write lock)`);
  }
}

ok('the scan finds the keys the app saves', () => {
  assert.deepEqual(problems, []);
  assert.ok(found.size > 40, `only ${found.size} keys found`);
  for (const k of ['wickline.workspace', 'wickline.scripts', 'wickline.theme', 'wickline.favoriteTools', 'wickline.drawingDefaults',
    'wickline.savedLayouts', 'wickline.drawings.', 'wickline.symbolSize', 'wickline.lang', 'wickline.apiBase', 'wickline.tdKey']) {
    assert.ok(found.has(k), `the scan missed ${k}`);
  }
});

ok('every saved key is in EXPORTED or EXCLUDED', () => {
  const unsorted = [...found].filter(([k]) => !(k === 'wickline.drawings.' || Object.hasOwn(EXPORTED, k) || Object.hasOwn(EXCLUDED, k)))
    .map(([k, f]) => `${k} (${f})`);
  assert.deepEqual(unsorted, [], `add these to EXPORTED or EXCLUDED in public/js/setups.js: ${unsorted.join(', ')}`);
});

ok('every listed key is still saved somewhere', () => {
  const listed = [...Object.keys(EXPORTED), ...Object.keys(EXCLUDED).filter((k) => !k.startsWith('file:')), 'wickline.drawings.'];
  const stale = listed.filter((k) => !found.has(k));
  assert.deepEqual(stale, [], `no longer in the code: ${stale.join(', ')}`);
});

console.log(`setups: ${n} checks passed (${Object.keys(EXPORTED).length} exported keys + drawings, ${Object.keys(EXCLUDED).length} excluded, ${found.size} keys in the code)`);
