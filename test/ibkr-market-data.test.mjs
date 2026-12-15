import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';

import { IbkrMarketData, ibkrContractSymbol } from '../lib/market-data/ibkr.mjs';
import { ibkrChartBars, ibkrChartSeed, ibkrLastChartBar } from '../lib/market-data/ibkr-bars.mjs';
import { History } from '../lib/history.mjs';
import { replaceBarTail } from '../public/js/formula.js';

const minute = (utc, open, high, low, close, volume = 100) => ({
  time: Date.parse(utc) / 1000, open, high, low, close, volume,
});

test('IBKR class-share symbols use the TWS contract form without changing the app symbol', () => {
  assert.equal(ibkrContractSymbol('BRK-B'), 'BRK B');
  assert.equal(ibkrContractSymbol('AAPL'), 'AAPL');
  assert.throws(() => ibkrContractSymbol('../AAPL'));
});

test('IBKR farm errors remain visible even while the local TWS socket is connected', () => {
  const provider = new IbkrMarketData();
  provider.connected = true;
  provider.lastError = 'historical farm disconnected';
  assert.equal(provider.status().state, 'error');
  assert.equal(provider.status().connected, true);
});

test('IBKR canonical 1m bars are filtered to RTH and grouped from the New York session open', () => {
  const raw = [
    minute('2026-12-14T13:00:00Z', 90, 91, 89, 90.5, 10), // 08:00 ET: pre-market
    minute('2026-12-14T14:30:00Z', 100, 101, 99, 100.5, 10),
    minute('2026-12-14T14:31:00Z', 100.5, 102, 100, 101, 20),
    minute('2026-12-14T14:32:00Z', 101, 103, 100.5, 102, 30),
    minute('2026-12-14T14:33:00Z', 102, 102.5, 101, 101.5, 40),
    minute('2026-12-14T14:34:00Z', 101.5, 104, 101, 103, 50),
  ];

  const rth = ibkrChartBars(raw, '5m', false);
  assert.equal(rth.length, 1);
  assert.deepEqual(
    { open: rth[0].open, high: rth[0].high, low: rth[0].low, close: rth[0].close, volume: rth[0].volume },
    { open: 100, high: 104, low: 99, close: 103, volume: 150 },
  );
  assert.equal(rth[0].utcTime, Date.parse('2026-12-14T14:30:00Z') / 1000);

  const ext = ibkrChartBars(raw, '1m', true);
  assert.equal(ext.length, 6);
  assert.equal(ext[0].utcTime, Date.parse('2026-12-14T13:00:00Z') / 1000);
});

test('live aggregation returns only the current derived timeframe bar', () => {
  const raw = [];
  for (let i = 0; i < 15; i++) {
    raw.push(minute(`2026-12-14T14:${String(30 + i).padStart(2, '0')}:00Z`, 100 + i, 101 + i, 99 + i, 100.5 + i, 1));
  }
  const last = ibkrLastChartBar(raw, '5m', false);
  assert.equal(last.utcTime, Date.parse('2026-12-14T14:40:00Z') / 1000);
  assert.equal(last.open, 110);
  assert.equal(last.close, 114.5);
  assert.equal(last.volume, 5);
});

test('IBKR seed starts at a complete New York session and removes the partial look-back day', () => {
  const raw = [
    minute('2026-12-14T15:37:00Z', 90, 91, 89, 90.5, 10), // oldest day begins mid-session
    minute('2026-12-15T14:31:00Z', 100, 101, 99, 100.5, 20), // no trade at 09:30 is valid
    minute('2026-12-15T14:32:00Z', 100.5, 102, 100, 101, 30),
    minute('2026-12-15T14:35:00Z', 101, 103, 100.5, 102, 40),
  ];
  const seed = ibkrChartSeed(raw, '5m', false);
  const sessionOpen = Date.parse('2026-12-15T09:30:00Z') / 1000; // chart time is exchange wall-clock time
  assert.equal(seed.replaceFrom, sessionOpen);
  assert.deepEqual(seed.bars.map((b) => b.time), [sessionOpen, sessionOpen + 300]);
  assert.equal(seed.bars[0].open, 100);
  assert.equal(seed.bars[0].volume, 50);
});

test('authoritative provider tail never retains or blends Yahoo bars at and after handoff', () => {
  const old = [
    { time: 100, open: 1, high: 1, low: 1, close: 1, volume: 1 },
    { time: 200, open: 20, high: 25, low: 19, close: 24, volume: 200 },
    { time: 300, open: 30, high: 35, low: 29, close: 34, volume: 300 },
    { time: 400, open: 40, high: 45, low: 39, close: 44, volume: 400 },
  ];
  const ibkr = [
    { time: 300, open: 31, high: 36, low: 28, close: 33, volume: 30 },
  ];
  const out = replaceBarTail(old, ibkr, 200);
  assert.deepEqual(out.map((b) => b.time), [100, 300], 'old-provider gaps and newer tail stay removed');
  assert.deepEqual(out[1], ibkr[0], 'same timestamp is the complete IBKR bar, not blended OHLCV');
});

test('IBKR timestamps stay on the same 09:30 chart grid across New York DST', () => {
  const winter = ibkrChartBars([minute('2026-01-15T14:30:00Z', 1, 1, 1, 1)], '1m', false)[0];
  const summer = ibkrChartBars([minute('2026-07-15T13:30:00Z', 1, 1, 1, 1)], '1m', false)[0];
  const wallClock = (b) => new Date(b.time * 1000).toISOString().slice(11, 16);
  assert.equal(wallClock(winter), '09:30');
  assert.equal(wallClock(summer), '09:30');
  assert.equal(winter.utcTime, Date.parse('2026-01-15T14:30:00Z') / 1000);
  assert.equal(summer.utcTime, Date.parse('2026-07-15T13:30:00Z') / 1000);
});

test('IBKR seed metadata reaches the chart as an authoritative tail replacement', () => {
  const source = readFileSync(new URL('../public/js/datafeed.js', import.meta.url), 'utf8');
  const classSource = source.slice(source.indexOf('class YahooFeed'), source.indexOf('export async function prefetchYahooChart'));
  let eventSource;
  class FakeEventSource {
    constructor() { this.listeners = new Map(); eventSource = this; }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    close() {}
  }
  const YahooFeed = new Function('EventSource', 'apiUrl', `${classSource}; return YahooFeed;`)(FakeEventSource, (x) => x);
  const feed = Object.assign(Object.create(YahooFeed.prototype), { ticker: 'AAPL', tf: { id: '5m' }, ext: false, closed: false });
  let received = null;
  feed.subscribeIbkr({
    bars: (bars, options) => { received = { bars, options }; },
    status: () => {},
    extended: () => {},
  });
  const bars = [{ time: 300, open: 1, high: 2, low: 0, close: 1, volume: 1 }];
  eventSource.listeners.get('seed')({ data: JSON.stringify({ bars, replaceFrom: 200 }) });
  assert.deepEqual(received, { bars, options: { replaceFrom: 200 } });

  const blocked = Object.assign(Object.create(YahooFeed.prototype), {
    ibkrBlockedByOvernight: true,
    ibkrEligible: false,
  });
  let blockedStatus = null;
  blocked.subscribe({ bars: () => {}, tick: () => {}, status: (s) => { blockedStatus = s; }, extended: () => {} });
  assert.equal(blockedStatus, 'error', '24/5 cannot silently masquerade as a complete IBKR stream');

  const chartSource = readFileSync(new URL('../public/js/chart-view.js', import.meta.url), 'utf8');
  const body = chartSource.slice(chartSource.indexOf('  applyBars('), chartSource.indexOf('  markDirty(i) {'));
  const proto = new Function('replaceBarTail', `return { ${body} };`)(replaceBarTail);
  const chart = Object.assign(Object.create(proto), {
    bars: [
      { time: 100, open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { time: 200, open: 2, high: 2, low: 2, close: 2, volume: 2 },
      { time: 400, open: 4, high: 4, low: 4, close: 4, volume: 4 },
    ],
    renders: 0,
    renderAll() { this.renders++; },
  });
  chart.applyBars(received.bars, received.options);
  assert.deepEqual(chart.bars.map((b) => b.time), [100, 300]);
  assert.equal(chart.renders, 1);
});

test('history settings persist an explicit IBKR live provider without exposing secrets', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'terminal930-ibkr-'));
  try {
    const history = new History({ dir });
    await history.ready;
    await history.updateSettings({
      liveProvider: 'ibkr',
      ibkr: { host: '127.0.0.1', port: 7497, clientId: 930 },
    });
    const settings = history.publicSettings();
    assert.equal(settings.liveProvider, 'ibkr');
    assert.deepEqual(settings.ibkr, { host: '127.0.0.1', port: 7497, clientId: 930 });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
