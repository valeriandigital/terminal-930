// Tests for the stock screener: metrics, signals, insights (lib/screener.mjs) and the
// ideas/filters/sorting in the panel (public/js/screener.js).
import assert from 'node:assert/strict';
import { rsi, technicals, signals, buildRow, insights, dailyActivity, dollarVolume, liveDailyRows, lowMomentum } from '../lib/screener.mjs';
import { adr, adrFromRatios, AdrStore } from '../lib/adr.mjs';
import { applyScreen, IDEAS, fmtCap, PRESETS, availablePresets, Screener } from '../public/js/screener.js';
import { historicalScreenerRow, buildReplayScreener } from '../lib/screener-replay.mjs';

import { ema } from '../public/js/indicators.js';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

let failed = 0;
const test = (name, fn) => {
  try { fn(); console.log(`  ok   ${name}`); } catch (e) { failed++; console.log(`  FAIL ${name}\n       ${e.message}`); }
};
const NOW = 1_800_000_000;

test('RSI: 100 on a steady rise, 0 on a steady fall, 50 when flat', () => {
  const rise = Array.from({ length: 30 }, (_, i) => 100 + i);
  assert.equal(rsi(rise), 100);
  assert.equal(rsi(rise.slice().reverse()), 0);
  assert.equal(rsi(Array(30).fill(10)), 50);
  assert.equal(rsi([1, 2, 3]), null);
});

test('ADR20: Qullamaggie high/low formula', () => {
  const highs = Array.from({ length: 20 }, (_, i) => 102 + i);
  const lows = highs.map((h) => h / 1.05);
  assert.equal(adr(highs, lows), 5);
});

test('ADR20: current session replaces H0 instead of being double-counted', () => {
  const ratios = Array.from({ length: 20 }, (_, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, '0')}`,
    ratio: 1.02,
  }));
  assert.equal(adrFromRatios(ratios, { date: '2026-01-20', ratio: 1.10 }), 2.4);
  assert.equal(adrFromRatios(ratios, { date: '2026-01-21', ratio: 1.10 }), 2.4);
});

test('technicals stay independent of ADR OHLC data', () => {
  const closes = Array.from({ length: 220 }, (_, i) => 100 + i * 0.1);
  const t = technicals(closes);
  assert.ok(t && !Object.hasOwn(t, 'adr'));
});

test('technicals: returns, breakout, streak', () => {
  const closes = Array.from({ length: 260 }, (_, i) => 100 + i * 0.1);
  closes.push(150); // jumps above the last 20 days' range
  const t = technicals(closes);
  assert.ok(t.hi20 && !t.lo20);
  assert.ok(t.r1w > 0 && t.r1m > 0 && t.r3m > 0);
  assert.ok(t.streak >= 2, `streak ${t.streak}`);
  assert.ok(t.rsi > 70);
});

test('technicals: spots a fresh golden cross', () => {
  // Long slide, then a sharp rally: the 50-day average climbs back over the 200-day.
  const closes = [...Array.from({ length: 200 }, (_, i) => 200 - i * 0.5), ...Array.from({ length: 60 }, (_, i) => 100 + i * 4)];
  let found = null;
  for (let end = 230; end <= closes.length; end++) {
    const t = technicals(closes.slice(0, end));
    if (t.cross?.type === 'golden') { found = t.cross; break; }
  }
  assert.ok(found && found.daysAgo === 0, JSON.stringify(found));
});

test('technicals: too little history gives nulls, not errors', () => {
  const t = technicals([10, 11, 12]);
  assert.equal(t.rsi, null);
  assert.equal(t.r1m, null);
  assert.equal(t.cross, null);
  assert.equal(technicals([]), null);
});

const base = { s: 'TEST', n: 'Test Inc', p: 100, c: 1, v: 1e6, m: 5e9, sec: 'Technology', ind: 'Software' };
const quote = (extra) => ({
  regularMarketPrice: 110, regularMarketChangePercent: 5, regularMarketVolume: 3e6, averageDailyVolume10Day: 1e6,
  regularMarketOpen: 108, regularMarketPreviousClose: 104.76, fiftyDayAverage: 100, twoHundredDayAverage: 90,
  fiftyTwoWeekHigh: 110, fiftyTwoWeekLow: 60, marketCap: 6e9, earningsTimestamp: NOW + 2 * 86400, ...extra,
});

test('buildRow: metrics from quote data', () => {
  const r = buildRow(base, quote(), null, NOW);
  assert.equal(r.p, 110);
  assert.equal(r.c, 5);
  assert.equal(r.rv, 3);
  assert.equal(r.d50, 10);
  assert.equal(r.d200, 22.22); // (110 - 90) / 90
  assert.equal(r.gap, 3.09);
  assert.equal(r.h52, 0);
  assert.equal(r.m, 6e9);
});

test('signals: new high, unusual volume, gap up, uptrend, earnings', () => {
  const r = buildRow(base, quote(), { rsi: 75, cross: { type: 'golden', daysAgo: 3 } }, NOW);
  for (const tag of ['new-high', 'unusual-volume', 'gap-up', 'uptrend', 'earnings', 'overbought', 'golden-cross']) {
    assert.ok(r.sig.includes(tag), `${tag} missing from ${r.sig}`);
  }
  assert.ok(!r.sig.includes('downtrend') && !r.sig.includes('new-low'));
});

test('signals: new low, gap down, downtrend, oversold', () => {
  const q = quote({ regularMarketPrice: 60, regularMarketOpen: 58, regularMarketPreviousClose: 64, fiftyDayAverage: 70, twoHundredDayAverage: 80, regularMarketVolume: 1e6 });
  const r = buildRow(base, q, { rsi: 22 }, NOW);
  for (const tag of ['new-low', 'gap-down', 'downtrend', 'oversold']) assert.ok(r.sig.includes(tag), `${tag} missing from ${r.sig}`);
  assert.ok(!r.sig.includes('unusual-volume'));
});

test('buildRow works with list data only (no quote, no history)', () => {
  const r = buildRow(base, null, null, NOW);
  assert.equal(r.p, 100);
  assert.equal(r.rv, null);
  assert.equal(r.rsi, null);
  assert.deepEqual(r.sig, []);
});

test('earnings more than a week away is not flagged', () => {
  assert.ok(!signals({ p: 1, er: NOW + 9 * 86400 }, NOW).includes('earnings'));
});

test('insights: breadth, participation, sectors', () => {
  const rows = [
    { c: 2, d50: 1, d200: 1, sec: 'Tech', m: 10, sig: ['new-high'] },
    { c: 1, d50: 1, d200: -1, sec: 'Tech', m: 10, sig: [] },
    { c: -1, d50: -1, d200: -1, sec: 'Energy', m: 10, sig: ['new-low', 'unusual-volume'] },
    ...Array.from({ length: 5 }, () => ({ c: 3, d50: 2, d200: 2, sec: 'Tech', m: 10, sig: [] })),
    ...Array.from({ length: 5 }, () => ({ c: -2, d50: -2, d200: -2, sec: 'Energy', m: 10, sig: [] })),
  ];
  const i = insights(rows);
  assert.equal(i.up, 7);
  assert.equal(i.down, 6);
  assert.equal(i.newHighs, 1);
  assert.equal(i.newLows, 1);
  assert.equal(i.unusualVolume, 1);
  assert.equal(i.sectors[0].sec, 'Tech');
  assert.ok(i.sectors[0].change > 0 && i.sectors.at(-1).change < 0);
  assert.equal(i.above50, 54);
});

const rows = [
  { s: 'AAA', p: 50, c: 6, adr: 6.2, rv: 3, m: 5e9, av: 2e6, sec: 'Tech', rsi: 60, r1m: 8, gap: 4, sig: ['unusual-volume', 'uptrend', 'gap-up'] },
  { s: 'BBB', p: 20, c: -7, adr: 8.1, rv: 1, m: 3e9, av: 1e6, sec: 'Energy', rsi: 25, r1m: -12, gap: -5, sig: ['oversold', 'downtrend', 'gap-down'] },
  { s: 'CCC', p: 300, c: 2, adr: 2.8, rv: 2.5, m: 4e11, av: 5e6, sec: 'Tech', rsi: 55, r1m: 3, gap: 0, sig: ['unusual-volume', 'uptrend'] },
  { s: 'DDD', p: 3, c: 9, adr: null, rv: 0.5, m: 1e8, av: 5e4, sec: 'Health', rsi: null, r1m: null, gap: 1, sig: [] },
];

test('ideas: gainers largest first, losers smallest first', () => {
  assert.deepEqual(applyScreen(rows, { idea: 'gainers' }).map((r) => r.s), ['DDD', 'AAA', 'CCC']);
  assert.deepEqual(applyScreen(rows, { idea: 'losers' }).map((r) => r.s), ['BBB']);
});

test('ADR filter keeps only stocks at or above the requested ADR', () => {
  assert.deepEqual(applyScreen(rows, { idea: 'all', adrMin: 5 }).map((r) => r.s), ['AAA', 'BBB']);
});

test('ideas: unusual volume, uptrend, oversold, gaps', () => {
  assert.deepEqual(applyScreen(rows, { idea: 'unusual' }).map((r) => r.s), ['AAA', 'CCC']);
  assert.deepEqual(applyScreen(rows, { idea: 'uptrend' }).map((r) => r.s), ['AAA', 'CCC']);
  assert.deepEqual(applyScreen(rows, { idea: 'oversold' }).map((r) => r.s), ['BBB']);
  assert.deepEqual(applyScreen(rows, { idea: 'gaps' }).map((r) => r.s), ['BBB', 'AAA']);
});

test('filters: market cap, volume, sector, price', () => {
  assert.deepEqual(applyScreen(rows, { idea: 'all', cap: 2e9 }).map((r) => r.s), ['CCC', 'AAA', 'BBB']);
  assert.deepEqual(applyScreen(rows, { idea: 'all', vol: 1.5e6 }).map((r) => r.s), ['CCC', 'AAA']);
  assert.deepEqual(applyScreen(rows, { idea: 'all', sector: 'Tech' }).map((r) => r.s), ['CCC', 'AAA']);
  assert.deepEqual(applyScreen(rows, { idea: 'all', priceMin: 25 }).map((r) => r.s), ['CCC', 'AAA']);
});

test('clicked column sorting, with missing values last', () => {
  assert.deepEqual(applyScreen(rows, { idea: 'all' }, ['rsi', 1]).map((r) => r.s), ['BBB', 'CCC', 'AAA', 'DDD']);
  assert.deepEqual(applyScreen(rows, { idea: 'all' }, ['rsi', -1]).map((r) => r.s), ['AAA', 'CCC', 'BBB', 'DDD']);
  assert.deepEqual(applyScreen(rows, { idea: 'all' }, ['s', 1]).map((r) => r.s), ['AAA', 'BBB', 'CCC', 'DDD']);
});

test('every idea has a label, a hint and a sort', () => {
  for (const x of IDEAS) assert.ok(x.id && x.label && x.hint && x.sort?.length === 2, x.id);
});

test('market cap formatting', () => {
  assert.equal(fmtCap(3.2e12), '$3.20T');
  assert.equal(fmtCap(4.5e11), '$450B');
  assert.equal(fmtCap(2.15e9), '$2.1B');
  assert.equal(fmtCap(3.5e8), '$350M');
  assert.equal(fmtCap(null), '—');
});

test('other markets: the size filter works in dollars, caps show in their currency', () => {
  const rows = [
    { s: '7203.T', p: 3000, c: 1, m: 4e13, v: 1e7, sig: [] }, // about $260B at 0.0065
    { s: '9999.T', p: 500, c: 2, m: 1e11, v: 1e6, sig: [] }, // about $650M
  ];
  assert.deepEqual(applyScreen(rows, { idea: 'all', cap: 2e9, fx: 0.0065 }).map((r) => r.s), ['7203.T']);
  assert.deepEqual(applyScreen(rows, { idea: 'all', cap: 2e9, fx: null }).map((r) => r.s), ['7203.T', '9999.T']);
  assert.match(fmtCap(4e13, 'JPY'), /40/);
  assert.match(fmtCap(4e13, 'JPY'), /¥|JP/);
  assert.equal(fmtCap(2.5e12), '$2.50T');
});

test('no volume yet means unknown, not zero relative volume', () => {
  const r = buildRow({ s: '005930.KS', p: 100 }, { regularMarketPrice: 100, regularMarketVolume: 0, averageDailyVolume10Day: 1e6 });
  assert.equal(r.v, null);
  assert.equal(r.rv, null);
  assert.equal(r.av, 1e6);
});


test('historical screener row ignores live list price, volume and market cap', () => {
  const bars = Array.from({ length: 260 }, (_, i) => {
    const close = 50 + i * 0.2;
    return {
      time: Date.UTC(2025, 0, 1 + i) / 1000,
      open: close - 0.5,
      high: close * 1.025,
      low: close / 1.025,
      close,
      volume: i === 259 ? 3e6 : 1e6,
    };
  });
  const r = historicalScreenerRow({ ...base, p: 999, v: 999, m: 999 }, bars, NOW);
  assert.ok(Math.abs(r.p - bars.at(-1).close) < 1e-9);
  assert.equal(r.rv, 3);
  assert.equal(r.m, null);
  assert.ok(r.adr > 4 && r.adr < 6);
  assert.ok(r.d50 > 0 && r.d200 > 0);
});

test('replay screener returns the same row shape without current fundamentals', () => {
  const bars = Array.from({ length: 260 }, (_, i) => ({
    time: Date.UTC(2025, 0, 1 + i) / 1000,
    open: 100 + i,
    high: 102 + i,
    low: 99 + i,
    close: 101 + i,
    volume: 1e6,
  }));
  const built = buildReplayScreener([{ ...base, m: 9e12 }], new Map([['TEST', bars]]), NOW);
  assert.equal(built.rows.length, 1);
  assert.equal(built.rows[0].m, null);
  assert.equal(built.snapshotDate, new Date(bars.at(-1).time * 1000).toISOString().slice(0, 10));
});

test('replay screener order follows historical liquidity, not current market cap', () => {
  const bars = (volume) => Array.from({ length: 30 }, (_, i) => ({
    time: Date.UTC(2025, 0, 1 + i) / 1000,
    open: 100, high: 103, low: 98, close: 101, volume,
  }));
  const universe = [
    { ...base, s: 'BIG', m: 1e12 },
    { ...base, s: 'LIQ', m: 1e8 },
  ];
  const built = buildReplayScreener(universe, new Map([
    ['BIG', bars(1e5)],
    ['LIQ', bars(5e6)],
  ]), NOW);
  assert.deepEqual(built.rows.map((r) => r.s), ['LIQ', 'BIG']);
  assert.ok(built.rows.every((r) => r.m == null));
});

test('replay intraday state changes price and volume but includes only visible current range in ADR', () => {
  const bars = Array.from({ length: 260 }, (_, i) => ({
    time: Date.UTC(2024, 0, 1 + i) / 1000,
    open: 100 + i * 0.1,
    high: (100 + i * 0.1) * 1.03,
    low: (100 + i * 0.1) / 1.03,
    close: 100 + i * 0.1,
    volume: 1e6,
  }));
  const before = bars.at(-1).time + 86400;
  const eod = historicalScreenerRow(base, bars, NOW, { before });
  const live = historicalScreenerRow(base, bars, NOW, {
    before,
    intraday: { open: 140, high: 145, low: 139, close: 144, volume: 2e6 },
  });
  assert.equal(live.p, 144);
  assert.equal(live.v, 2e6);
  assert.notEqual(live.c, eod.c);
  assert.notEqual(live.adr, eod.adr);
  assert.equal(live.adr, adr([...bars.slice(-19).map(b=>b.high),145],[...bars.slice(-19).map(b=>b.low),139],20,6));
});

test('historical replay helper stays correct if a caller gives unsorted daily bars', () => {
  const bars = [
    { time: Date.parse('2024-01-03T05:00:00Z') / 1000, open: 11, high: 13, low: 10, close: 12, volume: 100 },
    { time: Date.parse('2024-01-02T05:00:00Z') / 1000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
  ];
  const r = historicalScreenerRow(base, bars, NOW);
  assert.equal(r.p, 12);
});

test('replay daily cutoff ignores cached future sessions', () => {
  const bars = [
    { time: Date.parse('2024-01-02T05:00:00Z') / 1000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
    { time: Date.parse('2024-01-03T05:00:00Z') / 1000, open: 11, high: 13, low: 10, close: 12, volume: 100 },
    { time: Date.parse('2024-01-04T05:00:00Z') / 1000, open: 99, high: 100, low: 98, close: 100, volume: 100 },
  ];
  const r = historicalScreenerRow(base, bars, NOW, { before: Date.parse('2024-01-04T00:00:00Z') / 1000 });
  assert.equal(r.p, 12);
});

test('momentum uses 21/63/126 trading sessions and chart EMA formula', () => {
  const close = Array.from({ length: 270 }, (_, i) => 50 + i * 0.1 + Math.sin(i));
  const result = technicals(close);
  for (const [k, n] of [['r1m', 21], ['r3m', 63], ['r6m', 126]]) {
    assert.equal(result[k], Math.round((close.at(-1) - close.at(-n-1)) / close.at(-n-1)*10000)/100);
  }
  for (const n of [9, 21, 50]) assert.equal(result['ema' + n], ema(close, n).at(-1));
  assert.equal(technicals(close.slice(0,126)).r6m, null);
  assert.equal(technicals(close.slice(0,49)).ema50, null);
});

test('live daily history replaces current day and requires verified preceding close', () => {
  const prior = [{date:'2025-01-02',close:238},{date:'2025-01-03',close:239}];
  const current = {date:'2025-01-03',close:250};
  assert.deepEqual(liveDailyRows(prior,current,238),[prior[0],current]);
  const next = {...current,date:'2025-01-06'};
  assert.deepEqual(liveDailyRows(prior,next,239),[...prior,next]);
  assert.deepEqual(liveDailyRows(prior,next,123),[]);
  assert.deepEqual(liveDailyRows(prior,{...next,date:'2025-01-10'},239),[]);
  assert.equal(prior.at(-1).close,239);
});

test('weekly turnover, calendar volatility, 30-day open and rolling daily turnover', () => {
  const days = Array.from({length:42},(_,i)=>({date:new Date(Date.UTC(2025,0,1+i)).toISOString().slice(0,10),open:80+i,close:100+i,volume:1e6,ratio:1.04})).filter(b=>![0,6].includes(new Date(b.date).getUTCDay()));
  const r = dailyActivity(days); // Tue Feb 11, current weekly close 141, 2 sessions
  assert.equal(r.dvWeek,282e6);
  assert.equal(r.dv20,days.slice(-20).reduce((sum,b)=>sum+b.close*1e6,0)/20);
  assert.ok(Math.abs(r.volatilityWeek-4)<1e-10);
  // Jan 12 is Sunday: previous session Jan 10, OPEN 89, not close 109.
  assert.ok(Math.abs(r.perf1m-(141/89-1)*100)<1e-10);
  assert.equal(dailyActivity(days.slice(-2)).dvWeek,null);
  assert.equal(dailyActivity([...days.slice(0,-1),{...days.at(-1),volume:null}]).dv20,null);
  assert.equal(dollarVolume(0,100),null);
  assert.equal(dollarVolume(100,null),null);
});

test('premarket is not postmarket and from-open is distinct from day change', () => {
  const pre = buildRow(base, quote({marketState:'PRE', preMarketChangePercent:4, postMarketChangePercent:8}));
  assert.equal(pre.pre,4);
  assert.ok(Math.abs(pre.fromOpen-1.8518518518518516)<1e-9);
  assert.equal(pre.dv,330e6);
  assert.equal(buildRow(base,quote({marketState:'POST',preMarketChangePercent:4,postMarketChangePercent:8})).pre,null);
});

test('Luk presets have their own filters: no ADR20 in Leader, exact EMA rule and both open directions in Potent', () => {
  const leader = PRESETS.find(p=>p.id==='luk-leader'), potent = PRESETS.find(p=>p.id==='luk-potent');
  const valid = { s:'valid', p:100, c:3, adr:1, av10:500001, m:100000001, dv:50000001, dvWeek:300000001, perf1m:5, ema21:100, ema50:95, volatilityWeek:4, fromOpen:-1, r1m:5, sig:[] };
  const invalid = {...valid,s:'invalid',ema21:101, av10:null,av:9e6};
  const pool = [invalid,valid,{...valid,s:'no-turnover',dv:null,dvWeek:null}];
  assert.deepEqual(applyScreen(pool,leader.filters,leader.sort).map(r=>r.s), ['valid']);
  assert.deepEqual(applyScreen(pool,potent.filters,potent.sort).map(r=>r.s), ['valid']);
  assert.equal(applyScreen([{...valid,m:null}],{...leader.filters,fx:null},leader.sort).length,1);
  assert.equal(applyScreen([{...valid,fromOpen:0.5}],potent.filters,potent.sort).length,0);
  for (const [k,v] of [['m',1e8],['av10',5e5],['dvWeek',300e6]]) {
    assert.equal(applyScreen([{...valid,[k]:v}],leader.filters,leader.sort).length,0);
  }
  for (const [k,v] of [['dv',50e6],['volatilityWeek',3.5]]) {
    assert.equal(applyScreen([{...valid,[k]:v}],potent.filters,potent.sort).length,0);
  }
  assert.ok(!availablePresets(true).some(p=>p.id==='luk-premarket'));
});

test('Qullamaggie ranks independently before filters, excludes missing/negative returns, includes ties', () => {
  const pool = Array.from({length:100},(_,i)=>({s:String(i),low1m:100-i,low3m:i,low6m:100-i,p:2,adr:5.1,dv:11e6,m:null,sig:[]}));
  pool.push({...pool[0],s:'tie',low1m:99,low3m:null,low6m:null});
  pool[0].adr=1;
  const one=PRESETS.find(p=>p.id==='qull-0'), three=PRESETS.find(p=>p.id==='qull-1');
  assert.deepEqual(applyScreen(pool.slice(0,100),one.filters,one.sort).map(r=>r.s),['1']);
  assert.deepEqual(applyScreen(pool,three.filters,three.sort).map(r=>r.s),['99','98']);
  assert.deepEqual(applyScreen(pool,one.filters,one.sort).map(r=>r.s),['1','tie']);
  assert.equal(applyScreen(pool.map(r=>({...r,dv:1e7})),one.filters,one.sort).length,0);
  assert.equal(applyScreen(pool.map(r=>({...r,adr:5})),one.filters,one.sort).length,0);
  assert.equal(applyScreen(pool.map(r=>({...r,low1m:-1})),one.filters,one.sort).length,0);
});

test('Low momentum uses actual lows in independent windows, not close-to-close returns', () => {
  const bars = Array.from({length: 126}, () => ({low: 80}));
  bars[0].low=20; bars[59].low=40; bars[104].low=50;
  assert.deepEqual(lowMomentum(bars,100), {low1m:100,low3m:150,low6m:400});
  assert.equal(lowMomentum(bars.slice(-21),100).low1m,null);
  bars[125].low=null;
  assert.equal(lowMomentum(bars,100).low6m,null);
});

test('Replay new metrics ignore future daily bars and use only visible intraday state', () => {
  const bars = Array.from({length:140},(_,i)=>({ time: NOW - (140-i)*86400, open:100, high:104, low:100,close:102,volume:1e6 }));
  const intraday={open:102,high:106,low:102,close:105,volume:2e6};
  const r=historicalScreenerRow(base,bars,NOW,{before:bars.at(-1).time,intraday});
  const future={time:bars.at(-1).time,open:10000,high:20000,low:1,close:19000,volume:1e10};
  const r2=historicalScreenerRow(base,[...bars.slice(0,-1),future],NOW,{before:bars.at(-1).time,intraday});
  assert.deepEqual(r,r2);
  assert.equal(r.dv,210e6);
  assert.ok(Number.isFinite(r.dvWeek));
  assert.equal(r.dv20,107.4e6);
  assert.ok(Math.abs(r.low1m - 5) < 1e-10);
  assert.equal(r.pre,null);
  assert.ok(Math.abs(r.adr-(19*0.04+4/102)/20*100)<1e-6);
  assert.equal(r.ema50,ema([...bars.slice(0,-1).map(b=>b.close),105],50).at(-1));
});

test('mode switching preserves independent filters and rank sort without requesting data', () => {
  const original=globalThis.localStorage;
  const memory=new Map();
  globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v)};
  try {
    const sc=Object.assign(Object.create(Screener.prototype),{
      el:{hidden:true}, renderSub(){}, state:{...PRESETS[0].filters},sort:PRESETS[0].sort,
      replayPoint:null,replayRestore:null,replayResolution:'5m'
    });
    const replay={mode:'eod',date:'2022-06-21'};
    sc.setReplayPoint(replay);
    Object.assign(sc.state,PRESETS.at(-1).filters);
    sc.sort=PRESETS.at(-1).sort;sc.save();
    sc.setReplayPoint(null);
    assert.deepEqual(sc.state,PRESETS[0].filters);
    assert.deepEqual(sc.sort,PRESETS[0].sort);
    sc.setReplayPoint(replay);
    assert.equal(sc.state.rank,'low6m');
    assert.deepEqual(sc.sort,['low6m',-1]);
  } finally { if(original===undefined) delete globalThis.localStorage; else globalThis.localStorage=original; }
});

test('old saved recipes migrate without overwriting edited filters', () => {
  const original=globalThis.localStorage;
  const memory=new Map();
  globalThis.localStorage={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v)};
  const q=PRESETS.find(p=>p.id==='qull-0');
  const old={...q.filters,cap:3e8,vol:5e5,priceMin:5,turnoverMin:0,sort:q.sort};
  try {
    for (const [saved,expected] of [
      [old,q.filters],
      [{...old,priceMin:8},{...old,priceMin:8}],
      [{...PRESETS[0].filters,turnoverPeriod:'dv5',sort:['r1m',-1]},PRESETS[0].filters],
    ]) {
      memory.set('wickline.screenerReplayFilters',JSON.stringify(saved));
      const sc=Object.assign(Object.create(Screener.prototype),{el:{hidden:true},renderSub(){},state:{...q.filters},sort:q.sort,replayPoint:null,replayRestore:null,replayResolution:'5m'});
      sc.setReplayPoint({mode:'eod',date:'2022-06-21'});
      for (const [k,v] of Object.entries(expected)) if(k!=='sort') assert.equal(sc.state[k],v,k);
      if (saved.turnoverPeriod==='dv5') assert.deepEqual(sc.sort,['perf1m',-1]);
    }
  } finally { if(original===undefined) delete globalThis.localStorage; else globalThis.localStorage=original; }
});

test('Replay panel shows cap N/A, preset selection and rank coverage, not live premkt controls', () => {
  const p=PRESETS.find(p=>p.id==='qull-0');
  const wrap={scrollTop:0,focus(){}};
  const body={innerHTML:'',querySelector:()=>wrap};
  const status={textContent:'',title:''};
  const sc=Object.assign(Object.create(Screener.prototype),{
    body,el:{hidden:false,querySelector:()=>status},state:{...p.filters},sort:p.sort,limit:300,
    data:{replay:true,market:'us',snapshotDate:'2022-06-21',fx:null,capCur:'USD',
      rows:[{s:'TEST',n:'Test',p:10,r1m:50,r3m:20,r6m:100,low1m:65,adr:5.1,dv:11e6,av10:5e5,m:null,sig:[]}],
      insights:{up:1,down:0,above50:100,above200:100,newHighs:0,newLows:0,unusualVolume:0,sectors:[]}},
    getActiveSymbol:()=>null,
  });
  const doc=globalThis.document;globalThis.document={activeElement:null};
  try {
    sc.render();
    assert.match(body.innerHTML,/Market cap: N\/A/);
    assert.doesNotMatch(body.innerHTML,/data-f="cap"|Premkt %/);
    assert.match(body.innerHTML,/value="luk-premarket" disabled>Luk · Premarket \(Live only\)/);
    assert.match(body.innerHTML,/From low 1M/);
    assert.match(body.innerHTML,/value="none">No preset/);
    assert.match(body.innerHTML,/data-f="market"[^>]+ disabled/);
    assert.match(body.innerHTML,/value="qull-0" selected/);
    assert.equal(status.textContent,'Rank coverage: 1/1');
    assert.match(body.innerHTML,/More filters · 2/);
    assert.doesNotMatch(body.innerHTML,/data-f="rank"/);
    assert.match(body.innerHTML,/<div class="sc-filters">[\s\S]*?data-copy/);
    const advanced = {closest:s=>s==='[data-advanced]'};
    sc.onClick({target:advanced});
    assert.match(body.innerHTML,/class="sc-filters sc-extra-filters"/);
    assert.match(body.innerHTML,/value="low1m" selected/);
    sc.onClick({target:advanced});
    assert.doesNotMatch(body.innerHTML,/data-f="rank"/);
    assert.equal(sc.shown.length,1);
    sc.save=()=>{};
    sc.onChange({target:{dataset:{f:'preset'},value:'none'}});
    assert.equal(sc.state.rank,'');
    assert.equal(sc.state.adrMin,0);
    assert.equal(sc.state.vol,0);
    assert.equal(sc.state.cap,0);
    assert.equal(sc.sort,null);
    assert.match(body.innerHTML,/value="none" selected/);
  } finally { if(doc===undefined) delete globalThis.document; else globalThis.document=doc; }
});

{
  const dir=await mkdtemp(path.join(tmpdir(),'930-adr-'));
  try {
    const file=path.join(dir,'adr20.json');
    const old=Array.from({length:20},(_,i)=>[`2026-01-${String(i+1).padStart(2,'0')}`,1.05]);
    await writeFile(file,JSON.stringify({TEST:[Date.now(),old]}));
    const store=new AdrStore({dir,load:async()=>old.map(([date,ratio])=>({date,ratio,dv:1e6,low:20,open:20,close:20,volume:50000}))});
    await store.read();
    assert.equal(adrFromRatios(store.peek('TEST')),5);
    assert.equal(store.needsRefresh('TEST'),true);
    await store.get('TEST'); await store.write();
    const raw=JSON.parse(await readFile(file,'utf8'));
    assert.equal(raw.TEST[1][0][2],1e6);
    assert.equal(raw.TEST[1][0][3],20);
    const reopened=new AdrStore({dir,load:async()=>[]});
    await reopened.read();
    assert.equal(reopened.isFresh('TEST'),true);
    assert.equal(dailyActivity(reopened.peek('TEST')).dv20,1e6);
    console.log('  ok   ADR cache migration preserves old ratios and persists new turnover');
  } catch(e) {failed++; console.error(e);}
  finally {await rm(dir,{recursive:true,force:true});}
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exitCode = failed ? 1 : 0;
