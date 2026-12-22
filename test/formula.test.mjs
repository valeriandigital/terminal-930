// Formula charts (issue #69): the parser, what the search box makes of typed text, the stored
// symbol round trip, lining the legs' bars up, the formula's candles and live updates.
// Run: node test/formula.test.mjs
import assert from 'node:assert/strict';
import {
  parseFormula, evaluate, evaluateRange, formatFormula, detectFormula, resolveFormula, formulaOf, formulaLabel,
  formulaEditText, formulaSymbol, symbolAt, isFormula, guessSymbol, formulaBar, joinBars, upsertBars, applyTick, formulaQuote,
  barKey, MAX_LEGS, MAX_LENGTH, FormulaError,
} from '../public/js/formula.js';
import { FormulaFeed } from '../public/js/formula-feed.js';
import { makeTf } from '../public/js/timeframes.js';

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`  ok ${name}`); };
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof FormulaError, e.message); return e.code; } return null; };
const val = (text, vals) => evaluate(parseFormula(text).ast, vals);
const bar = (time, o, h, l, c, extra = {}) => ({ time, open: o, high: h, low: l, close: c, volume: 5, ...extra });
const valid = (b) => b.high >= Math.max(b.open, b.close) && b.low <= Math.min(b.open, b.close) && b.high >= b.low;

await ok('parses + - * / with precedence, brackets and unary minus', () => {
  assert.equal(val('A+B*C', [1, 2, 3]), 7);
  assert.equal(val('(A+B)*C', [1, 2, 3]), 9);
  assert.equal(val('A-B-C', [10, 2, 3]), 5);
  assert.equal(val('A/B/C', [12, 2, 3]), 2);
  assert.equal(val('-A+B', [1, 5]), 4);
  assert.equal(val('A*-B', [2, 3]), -6);
  assert.equal(val('--A', [4]), 4);
  assert.equal(val('(AAPL+MSFT)/2', [100, 300]), 200);
  assert.equal(val('A*1.5+.5', [2]), 3.5);
  assert.equal(val('A/0', [2]), NaN);
});

await ok('reads tickers with = . ^ and quoted ones with dashes, upper-cased, each once', () => {
  assert.deepEqual(parseFormula('gc=f/si=f').symbols, ['GC=F', 'SI=F']);
  assert.deepEqual(parseFormula('BRK.B-^GSPC').symbols, ['BRK.B', '^GSPC']);
  assert.deepEqual(parseFormula('"BTC-USD"/"eth-usd"').symbols, ['BTC-USD', 'ETH-USD']);
  assert.deepEqual(parseFormula("BINANCE:BTCUSDT/'ETH-USD'").symbols, ['BINANCE:BTCUSDT', 'ETH-USD']);
  const f = parseFormula('A/B+A');
  assert.deepEqual(f.symbols, ['A', 'B']);
  assert.equal(evaluate(f.ast, [2, 4]), 2.5);
});

await ok('bad input is rejected with a reason', () => {
  assert.equal(code(() => parseFormula('')), 'empty');
  assert.equal(code(() => parseFormula('A+')), 'end');
  assert.equal(code(() => parseFormula('A+*B')), 'unexpected');
  assert.equal(code(() => parseFormula('(A+B')), 'close');
  assert.equal(code(() => parseFormula('A+B)')), 'open');
  assert.equal(code(() => parseFormula('A B')), 'unexpected');
  assert.equal(code(() => parseFormula('A%B')), 'badChar');
  assert.equal(code(() => parseFormula('"A+B')), 'quote');
  assert.equal(code(() => parseFormula('""+A')), 'emptyQuote');
  assert.equal(code(() => parseFormula('2-3')), 'noSymbol');
  assert.equal(code(() => parseFormula('FORMULA:A+B')), 'nested');
  assert.equal(code(() => parseFormula('A'.repeat(MAX_LENGTH) + '+B')), 'tooLong');
  const many = Array.from({ length: MAX_LEGS + 1 }, (_, i) => `S${i}`).join('+');
  assert.equal(code(() => parseFormula(many)), 'tooMany');
  assert.equal(code(() => parseFormula('('.repeat(60) + 'A' + ')'.repeat(60))), 'deep');
  // a message for the person, not a code
  assert.match(code(() => parseFormula('A+')) && (() => { try { parseFormula('A+'); } catch (e) { return e.message; } })(), /\w/);
});

await ok('never runs code: no eval or Function in the parser', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(new URL('../public/js/formula.js', import.meta.url), 'utf8'));
  const body = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/\beval\s*\(|new\s+Function|\bFunction\s*\(/.test(body));
  assert.equal(code(() => parseFormula('alert(1)')), 'unexpected');
  assert.equal(code(() => parseFormula('A;B')), 'badChar');
});

await ok('the search box tells formulas from symbols', () => {
  for (const s of ['GC=F', 'BRK.B', 'S&P 500', 'AAPL', 'bitcoin', 'EUR/USD'.replace('/', ''), '^GSPC', 'BINANCE:BTCUSDT', 'FORMULA:A+B']) {
    assert.equal(detectFormula(s), null, s);
  }
  const f = detectFormula('GC=F/SI=F');
  assert.deepEqual(f.symbols, ['GC=F', 'SI=F']);
  assert.equal(f.ambiguous, false);
  assert.equal(detectFormula('(AAPL+MSFT)/2').ambiguous, false);
  assert.equal(detectFormula('AAPL - MSFT').ambiguous, false);
  // a dashed ticker is more likely a symbol: offered after the results
  assert.equal(detectFormula('BTC-USD').ambiguous, true);
  assert.equal(detectFormula('BRK-B').ambiguous, true);
  assert.equal(detectFormula('SPY-2').ambiguous, false);
  assert.ok(detectFormula('AAPL+').error);
  assert.ok(detectFormula('(AAPL').error);
  assert.ok(detectFormula('2-3').error);
});

await ok('formats with the fewest brackets and reads back to the same tree', () => {
  for (const s of ['A+B*C', '(A+B)*C', 'A-(B-C)', 'A/(B*C)', '-A*B', '-(A+B)', '(A+B)/2', 'A-B+C', 'A/B/C', 'A*(B/C)']) {
    const { ast } = parseFormula(s);
    const text = formatFormula(ast);
    assert.deepEqual(parseFormula(text).ast, ast, `${s} → ${text}`);
  }
  assert.equal(formatFormula(parseFormula('((A))+(B)').ast), 'A+B');
  assert.equal(formatFormula(parseFormula('(A+B)/2').ast, undefined, true), '(A + B)/2');
});

await ok('the stored symbol keeps sources, shows names and edits back to itself', async () => {
  const parsed = detectFormula('(gold+"ETH-USD")/2');
  const search = async (q) => [{ q }];
  const pick = (rows, q) => (q === 'GOLD' ? 'YAHOO:GC=F' : null);
  const full = await resolveFormula(parsed, search, pick);
  assert.equal(full, 'FORMULA:(GC=F+"ETH-USD")/2');
  assert.ok(isFormula(full) && isFormula('formula:a'));
  assert.deepEqual(formulaOf(full).legs, ['YAHOO:GC=F', 'YAHOO:ETH-USD']);
  assert.equal(formulaLabel(full, (s) => s.split(':')[1]), '(GC=F + ETH-USD)/2');
  assert.equal(formulaEditText(full), '(YAHOO:GC=F + "YAHOO:ETH-USD")/2');
  // typing the edit text again gives the same stored symbol
  const again = await resolveFormula(detectFormula(formulaEditText(full)), search, () => null);
  assert.equal(again, full);
  const pinned = formulaSymbol(parseFormula('BINANCE:BTCUSDT/"coinbase:btc-usd"').ast, ['BINANCE:BTCUSDT', 'COINBASE:BTC-USD']);
  assert.equal(pinned, 'FORMULA:BINANCE:BTCUSDT/"COINBASE:BTC-USD"');
  assert.deepEqual(formulaOf(pinned).legs, ['BINANCE:BTCUSDT', 'COINBASE:BTC-USD']);
  assert.equal(guessSymbol('ethusdt'), 'BINANCE:ETHUSDT');
  assert.equal(guessSymbol('nvda'), 'YAHOO:NVDA');
});

await ok('a candle: open and close from the legs, high and low over every price combination', () => {
  const { ast } = parseFormula('GC=F/SI=F');
  const b = formulaBar(ast, [bar(1, 2000, 2010, 1990, 2005), bar(1, 25, 26, 24, 25.5)], 1);
  assert.equal(b.open, 80);
  assert.equal(b.close, 2005 / 25.5);
  assert.equal(b.high, 2010 / 24);
  assert.equal(b.low, 1990 / 26);
  assert.equal(b.volume, 0);
  const spread = formulaBar(parseFormula('A-B').ast, [bar(1, 10, 12, 9, 11), bar(1, 5, 6, 4, 5)], 1);
  assert.deepEqual([spread.high, spread.low], [8, 3]);
  // brute force: random bars, every combination of each leg's O H L C stays inside the candle
  const { ast: ast3 } = parseFormula('(A-B)*C/2');
  for (let i = 0; i < 300; i++) {
    const legs = [0, 1, 2].map(() => {
      const o = 1 + Math.random() * 10, c = 1 + Math.random() * 10;
      return bar(1, o, Math.max(o, c) + Math.random(), Math.min(o, c) - Math.random() * 0.5, c);
    });
    const fb = formulaBar(ast3, legs, 1);
    assert.ok(valid(fb));
    for (const a of ['open', 'high', 'low', 'close']) for (const b2 of ['open', 'high', 'low', 'close']) for (const c of ['open', 'high', 'low', 'close']) {
      const v = evaluate(ast3, [legs[0][a], legs[1][b2], legs[2][c]]);
      assert.ok(v <= fb.high + 1e-9 && v >= fb.low - 1e-9);
    }
  }
  // a divisor that crosses zero inside the bar still gives a valid candle
  const cross = formulaBar(parseFormula('A/B').ast, [bar(1, 1, 2, 0.5, 1.5), bar(1, 1, 1, -1, 1)], 1);
  assert.ok(valid(cross));
  assert.equal(evaluateRange(parseFormula('A/B').ast, [1, -1], [2, 1]), null);
});

await ok('a division by zero drops that bar', () => {
  const { ast } = parseFormula('A/B');
  assert.equal(formulaBar(ast, [bar(1, 1, 1, 1, 1), bar(1, 0, 1, 0, 1)], 1), null);
  const legs = [
    { tz: 0, bars: [bar(86400, 1, 1, 1, 1), bar(2 * 86400, 2, 2, 2, 2), bar(3 * 86400, 3, 3, 3, 3)] },
    { tz: 0, bars: [bar(86400, 1, 1, 1, 1), bar(2 * 86400, 0, 0, 0, 0), bar(3 * 86400, 1, 1, 1, 1)] },
  ];
  assert.deepEqual(joinBars(ast, legs, true).map((b) => b.time), [86400, 3 * 86400]);
});

await ok('intraday legs line up by UTC start (inner join), the first leg\'s times shown', () => {
  const { ast } = parseFormula('A/B');
  const H = 3600, base = 1_700_000_000 - (1_700_000_000 % H);
  // leg A in UTC-5 chart time, leg B in UTC+2 chart time, both with utcTime; B misses one hour, A another
  const a = { tz: -5 * H, bars: [0, 1, 2, 3].map((k) => bar(base + k * H - 5 * H, 10 + k, 11 + k, 9 + k, 10 + k, { utcTime: base + k * H })) };
  const b = { tz: 2 * H, bars: [0, 2, 3, 4].map((k) => bar(base + k * H + 2 * H, 2, 2, 2, 2, { utcTime: base + k * H })) };
  const out = joinBars(ast, [a, b], false);
  assert.deepEqual(out.map((x) => x.time), [base - 5 * H, base + 2 * H - 5 * H, base + 3 * H - 5 * H]);
  assert.deepEqual(out.map((x) => x.utcTime), [base, base + 2 * H, base + 3 * H]);
  assert.deepEqual(out.map((x) => x.close), [5, 6, 6.5]);
  // bars with no utcTime fall back to chart time minus the time-zone offset
  const c = { tz: 2 * H, bars: b.bars.map(({ utcTime, ...rest }) => rest) };
  assert.equal(barKey(c.bars[0], c.tz, false), base);
  assert.equal(joinBars(ast, [a, c], false).length, 3);
});

await ok('daily legs line up by date', () => {
  const D = 86400, d0 = 1_700_006_400 - (1_700_006_400 % D);
  const { ast } = parseFormula('A+B');
  const a = { tz: -5 * 3600, bars: [0, 1, 2].map((k) => bar(d0 + k * D, 1, 1, 1, 1, { utcTime: d0 + k * D + 14.5 * 3600 })) };
  const b = { tz: 0, bars: [1, 2, 3].map((k) => bar(d0 + k * D, 2, 2, 2, 2)) };
  const out = joinBars(ast, [a, b], true);
  assert.deepEqual(out.map((x) => x.time), [d0 + D, d0 + 2 * D]);
  assert.equal(out[0].utcTime, d0 + D + 14.5 * 3600);
  assert.equal(out[0].close, 3);
});

await ok('updates go into a leg\'s bars in order, replacing the same time', () => {
  const bars = [bar(10, 1, 1, 1, 1), bar(20, 2, 2, 2, 2)];
  assert.equal(upsertBars(bars, [bar(20, 3, 3, 3, 3), bar(30, 4, 4, 4, 4), bar(15, 5, 5, 5, 5)]), 15);
  assert.deepEqual(bars.map((b) => [b.time, b.close]), [[10, 1], [15, 5], [20, 3], [30, 4]]);
  assert.equal(upsertBars(bars, []), null);
});

await ok('a live trade moves the last bar or starts the next, stale ones are ignored', () => {
  const tf = makeTf(1, 'm');
  const bars = [bar(600, 1, 2, 0.5, 1.5, { utcTime: 600 - 3600 })];
  let b = applyTick(bars, { time: 630, price: 3 }, tf, -3600);
  assert.equal(bars.length, 1);
  assert.deepEqual([b.close, b.high, b.low], [3, 3, 0.5]);
  b = applyTick(bars, { time: 670, price: 1 }, tf, -3600);
  assert.equal(bars.length, 2);
  assert.deepEqual([b.time, b.utcTime, b.open], [660, 4260, 1]);
  assert.equal(applyTick(bars, { time: 500, price: 9 }, tf), null);
  assert.equal(applyTick(bars, { time: 680, price: NaN }, tf), null);
  const daily = [bar(86400, 1, 1, 1, 1)];
  applyTick(daily, { time: 86400 + 5000, price: 2 }, makeTf(1, 'D'));
  assert.equal(daily.length, 1);
  assert.equal(daily[0].close, 2);
});

await ok('a quote: the formula on the legs\' prices and its change from their earlier prices', () => {
  const { ast } = parseFormula('A/B');
  const q = formulaQuote(ast, [{ price: 110, change: 10 }, { price: 50, change: 0 }]);
  assert.equal(q.price, 2.2);
  assert.ok(Math.abs(q.change - 10) < 1e-9);
  assert.equal(formulaQuote(ast, [{ price: 110, change: 10 }, null]), null);
  assert.equal(formulaQuote(ast, [{ price: 1 }, { price: 0 }]), null);
  assert.equal(formulaQuote(ast, [{ price: 1 }, { price: 2 }]).change, null);
  assert.equal(formulaQuote(ast, [{ price: 1 }, { price: 2 }]).prevClose, null);
  assert.ok(Math.abs(q.prevClose - 2) < 1e-9); // 100 / 50: the watchlist's Change is price - prevClose
  // A spread below zero: % against |prev| (-10 to -8 is +20%), the change itself is +2.
  const spread = formulaQuote(parseFormula('A-B').ast, [{ price: 90, change: 0 }, { price: 98, change: -2 }]);
  assert.ok(Math.abs(spread.price + 8) < 1e-9 && Math.abs(spread.prevClose + 10) < 1e-9 && Math.abs(spread.change - 20) < 1e-9);
});

// A leg's feed as the chart's createFeed gives it, with its bars and hooks to push updates.
function fakeFeed(bars, { tz = 0, older = [] } = {}) {
  const f = {
    bars, older, cb: null, closed: false, canLoadMore: older.length > 0,
    async loadInitial() { return { meta: { tzOffset: tz }, bars: this.bars.slice() }; },
    async loadOlder(first) { const o = this.older.filter((b) => b.time < first); this.older = []; this.canLoadMore = false; return o; },
    subscribe(cb) { this.cb = cb; cb.status('live'); },
    close() { this.closed = true; },
  };
  return f;
}

await ok('the formula feed: loads, joins, goes back in time and recomputes the last bar when a leg ticks', async () => {
  const D = 86400, d = (k) => 20000 * D + k * D;
  const feeds = {
    'YAHOO:A': fakeFeed([1, 2, 3, 4].map((k) => bar(d(k), 10, 12, 8, 10 + k)), { older: [bar(d(-1), 9, 9, 9, 9), bar(d(0), 9, 9, 9, 9)] }),
    'YAHOO:B': fakeFeed([0, 1, 2, 3, 4].map((k) => bar(d(k), 2, 2, 2, 2))),
  };
  const feed = new FormulaFeed('FORMULA:A/B', makeTf(1, 'D'), { createFeed: (s) => feeds[s], legName: (s) => s.split(':')[1] });
  const { meta, bars } = await feed.loadInitial();
  assert.equal(meta.symbol, 'A/B');
  assert.equal(meta.tzOffset, 0);
  assert.deepEqual(bars.map((b) => b.close), [5.5, 6, 6.5, 7]);
  assert.ok(bars.every(valid));
  assert.ok(feed.canLoadMore);
  const older = await feed.loadOlder(bars[0].time);
  assert.deepEqual(older.map((b) => b.time), [d(0)]);
  const sent = [], states = [];
  feed.subscribe({ bars: (b) => sent.push(...b), tick: () => {}, status: (s) => states.push(s) });
  assert.equal(states.at(-1), 'live');
  feeds['YAHOO:A'].cb.tick({ time: d(4) + 3600, price: 20 });
  assert.equal(sent.at(-1).time, d(4));
  assert.equal(sent.at(-1).close, 10);
  feeds['YAHOO:B'].cb.bars([bar(d(4), 2, 2, 4, 4)]);
  assert.equal(sent.at(-1).close, 5);
  assert.ok(sent.every(valid));
  // a new day on one leg only: nothing until the other leg has it
  const before = sent.length;
  feeds['YAHOO:A'].cb.bars([bar(d(5), 1, 1, 1, 1)]);
  assert.equal(sent.length, before);
  feeds['YAHOO:B'].cb.bars([bar(d(5), 2, 2, 2, 2)]);
  assert.equal(sent.at(-1).time, d(5));
  feeds['YAHOO:B'].cb.status('error');
  assert.equal(states.at(-1), 'error');
  feed.close();
  assert.ok(feeds['YAHOO:A'].closed && feeds['YAHOO:B'].closed);
});

await ok('the formula feed fails with the leg\'s name, or when the legs never meet', async () => {
  const bad = { async loadInitial() { throw new Error('Symbol not found'); }, subscribe() {}, close() {} };
  const feed = new FormulaFeed('FORMULA:A/B', makeTf(1, 'D'), {
    createFeed: (s) => (s === 'YAHOO:B' ? bad : fakeFeed([bar(86400, 1, 1, 1, 1)])), legName: (s) => s.split(':')[1],
  });
  await assert.rejects(feed.loadInitial(), /B.*Symbol not found/);
  const apart = new FormulaFeed('FORMULA:A/B', makeTf(1, 'D'), {
    createFeed: (s) => fakeFeed([bar(s === 'YAHOO:A' ? 86400 : 2 * 86400, 1, 1, 1, 1)]),
  });
  await assert.rejects(apart.loadInitial(), (e) => !/formula\.err/.test(e.message));
});

await ok('the symbol under the caret: its span, quotes included; none on operators or numbers', () => {
  const at = (text, c) => { const r = symbolAt(text, c); return r && `${r.symbol}@${r.start}-${r.end}`; };
  assert.equal(at('TSLA/AAPL', 0), 'TSLA@0-4');
  assert.equal(at('TSLA/AAPL', 4), 'TSLA@0-4'); // right after TSLA
  assert.equal(at('TSLA/AAPL', 5), 'AAPL@5-9'); // right before AAPL
  assert.equal(at('TSLA / AAPL', 5), null); // on the operator, spaced
  assert.equal(at('(gc=f+si=f)*2', 3), 'GC=F@1-5');
  assert.equal(at('(gc=f+si=f)*2', 13), null); // the number 2
  assert.equal(at('"btc-usd"/eth', 4), 'BTC-USD@0-9');
  assert.equal(at('"btc-usd/eth', 4), 'BTC-USD/ETH@0-12'); // unclosed quote: never throws
  assert.equal(at('YAHOO:TSLA/x', 3), 'YAHOO:TSLA@0-10');
  assert.equal(at('', 0), null);
});

console.log(`formula: ${n} checks passed`);
