// Run: node test/indicator-search.test.mjs
import assert from 'node:assert/strict';
import { POPULAR, matchTier, rankIndicators } from '../public/js/indicator-search.js';
import { INDICATORS } from '../public/js/indicators.js';
import es from '../public/js/lang/es.js';
import ja from '../public/js/lang/ja.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`  ok   ${name}`); };
const all = Object.entries(INDICATORS).map(([type, d]) => ({ type, name: d.name, short: d.short, description: d.description }));
const script = (name) => ({ script: name, name });
const find = (q, extra = []) => rankIndicators(q, [...extra, ...all]).map((e) => e.type || e.script);

test('every popular indicator exists, once', () => {
  assert.equal(new Set(POPULAR).size, POPULAR.length);
  for (const type of POPULAR) assert.ok(INDICATORS[type], type);
});

test('the short names people type put that indicator first', () => {
  const first = { rsi: 'rsi', RSI: 'rsi', macd: 'macd', sma: 'sma', ema: 'ema', ma: 'sma', bb: 'bb', bollinger: 'bb', vwap: 'vwap', atr: 'atr',
    adx: 'adx', dmi: 'adx', stoch: 'stoch', 'stoch rsi': 'stochrsi', volume: 'volume', 'volume profile': 'vpvr', 'moving average': 'sma',
    'relative strength index': 'rsi', ichimoku: 'ichimoku', 'super trend': 'supertrend', obv: 'obv', '%r': 'willr', 'z score': 'zscore', 'a/d': 'ad' };
  for (const [q, type] of Object.entries(first)) assert.equal(find(q)[0], type, q);
});

test('a prefix of a popular name finds it first', () => {
  for (const [q, type] of [['rs', 'rsi'], ['mac', 'macd'], ['super', 'supertrend'], ['ichi', 'ichimoku'], ['relative', 'rsi']]) assert.equal(find(q)[0], type, q);
});

test('own scripts with the text in their name follow the exact match', () => {
  const list = find('rsi', [script('Conversion table'), script('My RSI bands'), script('RSI divergence')]);
  assert.deepEqual(list.slice(0, 2), ['rsi', 'RSI divergence']);
  assert.ok(list.indexOf('My RSI bands') > 0 && list.indexOf('My RSI bands') < list.indexOf('mfi'));
});

test('three letters inside a word of the description are no match', () => {
  assert.ok(!find('rsi').includes('ichimoku')); // "Conversion"
  assert.ok(find('rsi').includes('mfi')); // "Volume-weighted RSI"
  assert.ok(find('version').includes('ichimoku'));
});

test('words match in any order, and all of them have to', () => {
  assert.equal(find('rsi stochastic')[0], 'stochrsi');
  assert.deepEqual(find('rsi nonsense'), []);
  assert.equal(matchTier('xyzzy', all[0]), Infinity);
});

test('other languages find an indicator by its translated and its English name', () => {
  const inLang = (dict) => Object.keys(INDICATORS).map((type) => ({ type, short: INDICATORS[type].short, name: dict[`ind.${type}.name`] || INDICATORS[type].name, description: dict[`ind.${type}.desc`] || INDICATORS[type].description }));
  const first = (dict, q) => rankIndicators(q, inLang(dict))[0]?.type;
  assert.equal(first(es, 'indice de fuerza relativa'), 'rsi'); // typed without the accent
  assert.equal(first(es, 'bollinger bands'), 'bb');
  assert.equal(first(es, 'media'), 'sma');
  assert.equal(first(ja, 'ボリンジャー'), 'bb');
  assert.equal(first(ja, '相対力'), 'rsi');
  assert.equal(first(ja, 'moving average'), 'sma');
});

test('without a search text: popular first, then the usual order, nothing lost', () => {
  const list = find('');
  assert.deepEqual(list.slice(0, POPULAR.length), POPULAR);
  assert.equal(list.length, all.length);
  assert.deepEqual(list.slice(POPULAR.length), all.map((e) => e.type).filter((x) => !POPULAR.includes(x)));
});

console.log(`${passed} passed`);
