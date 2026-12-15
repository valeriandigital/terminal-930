import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ibkrContractSymbol } from '../lib/market-data/ibkr.mjs';
import { ibkrChartBars, ibkrLastChartBar } from '../lib/market-data/ibkr-bars.mjs';
import { History } from '../lib/history.mjs';

const minute = (utc, open, high, low, close, volume = 100) => ({
  time: Date.parse(utc) / 1000, open, high, low, close, volume,
});

test('IBKR class-share symbols use the TWS contract form without changing the app symbol', () => {
  assert.equal(ibkrContractSymbol('BRK-B'), 'BRK B');
  assert.equal(ibkrContractSymbol('AAPL'), 'AAPL');
  assert.throws(() => ibkrContractSymbol('../AAPL'));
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
