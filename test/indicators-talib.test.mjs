// Built-in indicators against TA-Lib (the ta-lib devDependency), bar by bar, warm-up bars included.
// Only indicators that share TA-Lib's definition and warm-up are listed.
import assert from 'node:assert/strict';
import * as TL from 'ta-lib/js';
import { INDICATORS, defaultParams } from '../public/js/indicators.js';

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};

let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const bars = [];
for (let i = 0, c = 100; i < 1000; i++) {
  const o = c * (1 + (rnd() - 0.5) * 0.002);
  c = Math.max(1, o * (1 + (rnd() - 0.49) * 0.02));
  bars.push({ time: 1_700_000_000 + i * 300, open: o, high: Math.max(o, c) * (1 + rnd() * 0.004), low: Math.min(o, c) * (1 - rnd() * 0.004), close: c, volume: 1000 + Math.round(rnd() * 5000) });
}
const hlc = { high: bars.map((b) => b.high), low: bars.map((b) => b.low), close: bars.map((b) => b.close) };
const LENGTHS = [2, 3, 5, 9, 14, 20, 50];

const run = (type, p) => INDICATORS[type].calc(bars, { ...defaultParams(type), ...p }, { tfSec: 300 });
// TA-Lib returns values from begIdx on; before it a bar has no value, as NaN does here.
const aligned = (res, key = 'values') => bars.map((_, i) => (i < res.begIdx ? NaN : res[key][i - res.begIdx]));
const same = (ours, ref, what) => {
  assert.equal(ours.length, ref.length, what);
  ours.forEach((v, i) => {
    if (Number.isNaN(ref[i])) assert.ok(Number.isNaN(v), `${what}[${i}] = ${v}, TA-Lib has no value yet`);
    else assert.ok(Math.abs(v - ref[i]) <= 1e-9 * Math.max(1, Math.abs(ref[i])), `${what}[${i}] = ${v}, TA-Lib ${ref[i]}`);
  });
};

const closeOnly = { sma: TL.sma, ema: TL.ema, wma: TL.wma, hma: TL.hma, dema: TL.dema, tema: TL.tema, lsma: TL.linearreg };
for (const [type, fn] of Object.entries(closeOnly)) {
  test(`${type} matches TA-Lib`, () => {
    for (const length of LENGTHS) same(run(type, { length }).ma, aligned(fn(hlc.close, { timePeriod: length })), `${type}(${length})`);
  });
}

test('rsi matches TA-Lib', () => {
  for (const length of LENGTHS) same(run('rsi', { length }).rsi, aligned(TL.rsi(hlc.close, { timePeriod: length })), `rsi(${length})`);
});

test('cmo matches TA-Lib CMOU (sums of changes, without smoothing)', () => {
  for (const length of LENGTHS) same(run('cmo', { length }).cmo, aligned(TL.cmou(hlc.close, { timePeriod: length })), `cmo(${length})`);
});

test('cci matches TA-Lib', () => {
  for (const length of LENGTHS) same(run('cci', { length }).cci, aligned(TL.cci(hlc, { timePeriod: length })), `cci(${length})`);
});

test('williams %r matches TA-Lib', () => {
  for (const length of LENGTHS) same(run('willr', { length }).r, aligned(TL.willr(hlc, { timePeriod: length })), `willr(${length})`);
});

test('bollinger bands match TA-Lib', () => {
  for (const length of LENGTHS) {
    for (const mult of [1, 2.5]) {
      const ours = run('bb', { length, mult });
      const ref = TL.bbands(hlc.close, { timePeriod: length, nbDevUp: mult, nbDevDn: mult, maType: TL.MAType.SMA });
      same(ours.upper, aligned(ref, 'outUpperBand'), `bb(${length}, ${mult}).upper`);
      same(ours.basis, aligned(ref, 'outMiddleBand'), `bb(${length}, ${mult}).basis`);
      same(ours.lower, aligned(ref, 'outLowerBand'), `bb(${length}, ${mult}).lower`);
    }
  }
});

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
