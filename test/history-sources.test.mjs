// Where downloaded history comes from (lib/history-sources.mjs), with recorded answers instead of the
// network. Run: node test/history-sources.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import zlib from 'node:zlib';
import { unzipFirst, parseBinanceCsv, binanceArchiveUrl, binanceMonth, inUsSession, nyOffset, alpacaSymbol, alpacaBars, alpacaMultiBars } from '../lib/history-sources.mjs';
import { ReplayScreenerData, replayPoint } from '../lib/screener-replay-data.mjs';

let n = 0;
const ok = async (name, fn) => { await fn(); n++; console.log(`  ok ${name}`); };
const T = (s) => Date.parse(s) / 1000;

/** A one-file zip, the way the archive writes them (deflated). */
function makeZip(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text));
  const nameBuf = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(text.length, 22); local.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(8, 10); cd.writeUInt32LE(data.length, 20); cd.writeUInt32LE(text.length, 24); cd.writeUInt16LE(nameBuf.length, 28); cd.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(cd.length + nameBuf.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, data, cd, nameBuf, eocd]);
}

/** A fetch that answers from a table: url -> { status, body }. Records the urls asked. */
function fakeFetch(table) {
  const asked = [];
  const fn = async (url) => {
    asked.push(url);
    const hit = typeof table === 'function' ? table(url) : Object.entries(table).find(([k]) => url.startsWith(k))?.[1];
    const status = hit?.status ?? (hit ? 200 : 404);
    const body = hit?.body ?? '';
    return {
      ok: status >= 200 && status < 300, status,
      json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
      text: async () => String(body),
      arrayBuffer: async () => { const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); },
    };
  };
  fn.asked = asked;
  return fn;
}

await ok('a one-file zip is read back', () => {
  const csv = 'a,b\n1,2\n'.repeat(500);
  assert.equal(unzipFirst(makeZip('x.csv', csv)).toString(), csv);
  assert.throws(() => unzipFirst(Buffer.from('not a zip')), /zip/);
});

await ok('archive rows: milliseconds, microseconds (spot from 2025) and a header row (futures)', () => {
  const ms = '1704067200000,42283.58,42298.62,42261.02,42298.61,35.9,1704067259999,1519031.6,132,1,1,0\n';
  const us = '1748736000000000,104591.88,104647.11,104591.88,104647.0,3.5,1748736059999999,1,1,1,1,0\n';
  const head = 'open_time,open,high,low,close,volume,close_time,quote_volume,count,taker_buy_volume,taker_buy_quote_volume,ignore\n';
  const bars = parseBinanceCsv(head + ms + us + '\n');
  assert.deepEqual(bars.map((b) => b.time), [1704067200, 1748736000]);
  assert.deepEqual(bars[0], { time: 1704067200, open: 42283.58, high: 42298.62, low: 42261.02, close: 42298.61, volume: 35.9 });
  assert.equal(binanceArchiveUrl('binancef', 'BTCUSDT', '1m', '2024-01'), 'https://data.binance.vision/data/futures/um/monthly/klines/BTCUSDT/1m/BTCUSDT-1m-2024-01.zip');
});

await ok('a finished month comes from the archive and is checked against its checksum', async () => {
  const csv = '1704067200000,1,2,0.5,1.5,10,0,0,0,0,0,0\n1704067260000,1.5,2,1,1.8,11,0,0,0,0,0,0\n';
  const zip = makeZip('BTCUSDT-1m-2024-01.csv', csv);
  const sum = createHash('sha256').update(zip).digest('hex');
  const url = binanceArchiveUrl('binance', 'BTCUSDT', '1m', '2024-01');
  const good = fakeFetch((u) => (u === url ? { body: zip } : u === `${url}.CHECKSUM` ? { body: `${sum}  BTCUSDT-1m-2024-01.zip\n` } : null));
  const m = await binanceMonth('binance', 'BTCUSDT', '1m', '2024-01', { fetchFn: good, now: T('2026-11-27T00:00:00Z') });
  assert.equal(m.complete, true);
  assert.deepEqual(m.bars.map((b) => b.close), [1.5, 1.8]);
  assert.equal(m.bytes, zip.length);
  const bad = fakeFetch((u) => (u === url ? { body: zip } : u === `${url}.CHECKSUM` ? { body: `${'0'.repeat(64)}  x.zip` } : null));
  await assert.rejects(binanceMonth('binance', 'BTCUSDT', '1m', '2024-01', { fetchFn: bad, now: T('2026-11-27T00:00:00Z') }), /checksum/);
});

await ok('a month missing from the archive, and the current month, come from the REST API', async () => {
  const k = (t, c) => [t * 1000, String(c), String(c), String(c), String(c), '1'];
  const api = fakeFetch((u) => (u.includes('data.binance.vision') ? { status: 404 } : u.includes('/api/v3/klines') ? { body: [k(T('2026-11-01T00:00:00Z'), 7)] } : null));
  const cur = await binanceMonth('binance', 'BTCUSDT', '1m', '2026-11', { fetchFn: api, now: T('2026-11-27T12:00:00Z') });
  assert.equal(cur.complete, false, 'the current month is never complete');
  assert.equal(cur.bars[0].close, 7);
  assert.ok(!api.asked.some((u) => u.includes('data.binance.vision')), 'the current month is not in the archive');
  const old = await binanceMonth('binance', 'NEWCOIN', '1m', '2019-03', { fetchFn: fakeFetch((u) => (u.includes('/api/v3/klines') ? { body: [] } : null)), now: T('2026-11-27T12:00:00Z') });
  assert.deepEqual(old, { bars: [], complete: true, bytes: 0 }, 'before the symbol traded: an empty, complete month');
});

await ok('US market hours follow New York time through daylight saving', () => {
  assert.equal(nyOffset(T('2024-07-01T15:00:00Z')), -4 * 3600);
  assert.equal(nyOffset(T('2024-01-02T15:00:00Z')), -5 * 3600);
  assert.equal(inUsSession(T('2024-07-01T13:30:00Z')), true, '9:30 in summer');
  assert.equal(inUsSession(T('2024-07-01T13:29:00Z')), false);
  assert.equal(inUsSession(T('2024-01-02T14:30:00Z')), true, '9:30 in winter');
  assert.equal(inUsSession(T('2024-01-02T20:59:00Z')), true, '15:59');
  assert.equal(inUsSession(T('2024-01-02T21:00:00Z')), false, '16:00');
  assert.equal(inUsSession(T('2024-01-02T21:00:00Z'), true), true, 'after-hours with ext');
  assert.equal(inUsSession(T('2024-01-02T08:59:00Z'), true), false, 'before 4:00');
});

await ok('Alpaca: US tickers only, pages followed, the last 15 minutes left out, a wrong key reported', async () => {
  assert.equal(alpacaSymbol('AAPL'), 'AAPL');
  assert.equal(alpacaSymbol('BRK-B'), 'BRK.B');
  for (const s of ['EURUSD=X', '^GSPC', 'SAP.DE', 'BTC-USD', 'GC=F']) assert.equal(alpacaSymbol(s), null, s);
  const now = T('2024-03-05T15:00:00Z');
  const pages = fakeFetch((u) => {
    const q = new URL(u).searchParams;
    if (q.get('page_token') === 'p2') return { body: { bars: [{ t: '2024-03-05T14:31:00Z', o: 2, h: 2, l: 2, c: 2, v: 2 }], next_page_token: null } };
    return { body: { bars: [{ t: '2024-03-05T14:30:00Z', o: 1, h: 1, l: 1, c: 1, v: 1 }], next_page_token: 'p2' } };
  });
  const bars = await alpacaBars('AAPL', T('2024-03-05T14:00:00Z'), T('2024-03-05T16:00:00Z'), { keyId: 'k', secret: 's' }, { fetchFn: pages, now });
  assert.deepEqual(bars.map((b) => b.close), [1, 2]);
  assert.equal(new URL(pages.asked[0]).searchParams.get('end'), new Date((now - 16 * 60) * 1000).toISOString(), 'ends 16 minutes ago');
  assert.equal(new URL(pages.asked[0]).searchParams.get('feed'), 'sip');
  await assert.rejects(alpacaBars('AAPL', T('2024-03-04T00:00:00Z'), T('2024-03-05T00:00:00Z'), { keyId: 'k', secret: 'bad' }, { fetchFn: fakeFetch(() => ({ status: 403 })), now }), (e) => e.code === 'alpaca-auth');
});

await ok('Alpaca: bulk bars accept a timeframe, share pagination and append pages per symbol', async () => {
  const pages = fakeFetch((u) => {
    const q = new URL(u).searchParams;
    assert.equal(q.get('symbols'), 'AAPL,MSFT');
    assert.equal(q.get('timeframe'), '1Day');
    assert.equal(q.get('adjustment'), 'split');
    assert.equal(q.get('feed'), 'sip');
    if (q.get('page_token') === 'p2') return { body: { bars: {
      AAPL: [{ t: '2024-01-03T05:00:00Z', o: 11, h: 13, l: 10, c: 12, v: 120 }],
      MSFT: [{ t: '2024-01-03T05:00:00Z', o: 20, h: 22, l: 19, c: 21, v: 200 }],
    }, next_page_token: null } };
    return { body: { bars: { AAPL: [{ t: '2024-01-02T05:00:00Z', o: 10, h: 12, l: 9, c: 11, v: 100 }] }, next_page_token: 'p2' } };
  });
  const bars = await alpacaMultiBars(['AAPL', 'MSFT'], '1Day', '2024-01-01', '2024-01-31', { keyId: 'k', secret: 's' }, { fetchFn: pages });
  assert.deepEqual(bars.get('AAPL').map((b) => b.close), [11, 12]);
  assert.equal(bars.get('MSFT')[0].close, 21);
  assert.equal(pages.asked.length, 2);
  await assert.rejects(alpacaMultiBars(['AAPL'], '1Day', '2024-01-01', '2024-01-31', { keyId: 'k', secret: 'bad' }, { fetchFn: fakeFetch(() => ({ status: 403 })) }), (e) => e.code === 'alpaca-auth');
});

await ok('replay screener resolution is explicit: 5m waits for 09:35, 1m updates at 09:31', () => {
  const pre = replayPoint('2024-01-03', T('2024-01-03T14:34:00Z'), '5m');
  const five = replayPoint('2024-01-03', T('2024-01-03T14:37:00Z'), '5m');
  const one = replayPoint('2024-01-03', T('2024-01-03T14:31:00Z'), '1m');
  assert.equal(pre.granularity, 'eod');
  assert.equal(pre.at, null);
  assert.equal(five.granularity, '5m');
  assert.equal(five.at, T('2024-01-03T14:35:00Z'));
  assert.equal(one.granularity, '1m');
  assert.equal(one.at, T('2024-01-03T14:31:00Z'));
});

await ok('replay screener fetches only the selected intraday resolution and reuses it inside the day', async () => {
  const asked = [];
  const loadBars = async (symbols, timeframe, start) => {
    asked.push({ symbols: [...symbols], timeframe, start });
    const out = new Map();
    const t = timeframe === '1Day'
      ? T(start.slice(0, 10) + 'T05:00:00Z')
      : T(start);
    for (const symbol of symbols) {
      out.set(symbol, [{ time: t, open: 10, high: 12, low: 9, close: 11, volume: 100 }]);
    }
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:00:00Z'), resolution: '5m',
  });
  assert.deepEqual([...new Set(asked.map((x) => x.timeframe))].sort(), ['1Day', '5Min']);

  const first = asked.length;
  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T16:00:00Z'), resolution: '5m',
  });
  assert.equal(asked.length, first, 'same date + resolution is entirely cached');

  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T16:00:00Z'), resolution: '1m',
  });
  assert.equal(asked.filter((x) => x.timeframe === '1Min').length, 1, '1m is fetched only when selected');
});

await ok('cold 1m replay loads only around the current point and later extends only the missing tail', async () => {
  const asked = [];
  const loadBars = async (symbols, timeframe, start, end) => {
    asked.push({ timeframe, start, end });
    const out = new Map();
    const t = timeframe === '1Day' ? T(start.slice(0, 10) + 'T05:00:00Z') : T(start);
    for (const symbol of symbols) out.set(symbol, [{ time: t, open: 10, high: 12, low: 9, close: 11, volume: 100 }]);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  const firstSnapshot = await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:00:00Z'), resolution: '1m',
  });
  assert.equal(firstSnapshot.intraday.get('AAPL')?.volume, 100);
  const firstMinute = asked.find((x) => x.timeframe === '1Min');
  assert.ok(firstMinute);
  assert.equal(firstMinute.start, '2024-01-03T14:30:00.000Z');
  assert.equal(firstMinute.end, '2024-01-03T15:30:00.000Z', 'only 30 bars ahead are warmed');

  const before = asked.length;
  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:20:00Z'), resolution: '1m',
  });
  assert.equal(asked.length, before, 'a point inside the warmed range uses cache only');

  const extendedSnapshot = await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:40:00Z'), resolution: '1m',
  });
  assert.equal(extendedSnapshot.intraday.get('AAPL')?.volume, 200, 'the appended tail keeps the earlier cumulative state');
  const minute = asked.filter((x) => x.timeframe === '1Min');
  assert.equal(minute.length, 2);
  assert.equal(minute[1].start, '2024-01-03T15:30:00.000Z', 'extension starts exactly at cached coverage');
  assert.equal(minute[1].end, '2024-01-03T16:10:00.000Z', 'extension adds only the next 30 one-minute bars');
});

await ok('a newer point waits for the same in-flight intraday load and then extends its tail', async () => {
  const asked = [];
  let releaseFirstMinute;
  let markFirstMinute;
  const firstMinuteStarted = new Promise((resolve) => { markFirstMinute = resolve; });
  const firstMinuteGate = new Promise((resolve) => { releaseFirstMinute = resolve; });
  let minuteCalls = 0;
  const loadBars = async (symbols, timeframe, start, end) => {
    asked.push({ timeframe, start, end });
    if (timeframe === '1Min' && ++minuteCalls === 1) {
      markFirstMinute();
      await firstMinuteGate;
    }
    const out = new Map();
    const t = timeframe === '1Day' ? T(start.slice(0, 10) + 'T05:00:00Z') : T(start);
    for (const symbol of symbols) out.set(symbol, [{ time: t, open: 10, high: 12, low: 9, close: 11, volume: 100 }]);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  await cache.load(universe, keys, '2024-01-03', { mode: 'eod' });
  const first = cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:00:00Z'), resolution: '1m',
  });
  await firstMinuteStarted;
  const newer = cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:40:00Z'), resolution: '1m',
  });
  releaseFirstMinute();
  await Promise.all([first, newer]);

  const minute = asked.filter((x) => x.timeframe === '1Min');
  assert.equal(minute.length, 2, JSON.stringify(minute));
  assert.equal(minute[0].start, '2024-01-03T14:30:00.000Z');
  assert.equal(minute[0].end, '2024-01-03T15:30:00.000Z');
  assert.equal(minute[1].start, '2024-01-03T15:30:00.000Z', 'the newer point extends instead of duplicating the cold request');
  assert.equal(minute[1].end, '2024-01-03T16:10:00.000Z');
});

await ok('1m screener reuses the same day when a 5m chart advances its clock', async () => {
  const asked = [];
  const loadBars = async (symbols, timeframe, start) => {
    asked.push(timeframe);
    const out = new Map();
    const t = timeframe === '1Day' ? T(start.slice(0, 10) + 'T05:00:00Z') : T(start);
    for (const symbol of symbols) out.set(symbol, [{ time: t, open: 10, high: 12, low: 9, close: 11, volume: 100 }]);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:00:00Z'), resolution: '1m',
  });
  const first = asked.length;
  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T15:05:00Z'), resolution: '1m',
  });

  assert.equal(asked.length, first, 'a 5-minute clock jump must use the existing 1m day cache');
});

await ok('a failed replay batch aborts its sibling and does not start later batches', async () => {
  const started = [];
  const aborted = [];
  const loadBars = async (symbols, _timeframe, _start, _end, _keys, { signal } = {}) => {
    const symbol = symbols[0];
    started.push(symbol);
    if (symbol === 'AAPL') throw new Error('boom');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 200);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        aborted.push(symbol);
        reject(signal.reason || new Error('aborted'));
      }, { once: true });
    });
    return new Map([[symbol, []]]);
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 1, concurrency: 2 });
  const keys = { keyId: 'k', secret: 's' };

  await assert.rejects(cache.load([{ s: 'AAPL' }, { s: 'MSFT' }, { s: 'GOOG' }], keys, '2024-01-03', { mode: 'eod' }), /boom/);
  assert.ok(started.includes('MSFT'), started.join(','));
  assert.ok(!started.includes('GOOG'), 'a third batch must not start after the first failure');
  assert.deepEqual(aborted, ['MSFT']);
});

await ok('a resolution change during the shared daily load does not start the old intraday resolution later', async () => {
  const asked = [];
  let releaseDaily;
  let markDailyStarted;
  const dailyStarted = new Promise((resolve) => { markDailyStarted = resolve; });
  const dailyGate = new Promise((resolve) => { releaseDaily = resolve; });
  const loadBars = async (symbols, timeframe, start) => {
    asked.push(timeframe);
    if (timeframe === '1Day') {
      markDailyStarted();
      await dailyGate;
    }
    const out = new Map();
    const t = timeframe === '1Day' ? T(start.slice(0, 10) + 'T05:00:00Z') : T(start);
    for (const symbol of symbols) out.set(symbol, [{ time: t, open: 10, high: 12, low: 9, close: 11, volume: 100 }]);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  const five = cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T16:00:00Z'), resolution: '5m',
  }).then(() => null, (e) => e);
  await dailyStarted;
  const one = cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T16:00:00Z'), resolution: '1m',
  });
  releaseDaily();
  const fiveError = await five;
  await one;

  assert.match(fiveError?.message || '', /Superseded replay context/);
  assert.ok(asked.includes('1Min'), asked.join(','));
  assert.ok(!asked.includes('5Min'), 'the stale 5m call must not start after the daily gate opens');
});

await ok('a rapid distant replay jump aborts the old cold window instead of filling the years between', async () => {
  const asked = [];
  let markStarted;
  const started = new Promise((resolve) => { markStarted = resolve; });
  let calls = 0;
  const loadBars = async (symbols, timeframe, start, end, _keys, { signal } = {}) => {
    asked.push({ timeframe, start, end });
    calls++;
    if (calls === 1) {
      markStarted();
      await new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason || new Error('aborted')), { once: true });
      });
    }
    const out = new Map();
    for (const symbol of symbols) out.set(symbol, []);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  const old = cache.load(universe, keys, '2020-03-20', { mode: 'eod' }).then(() => null, (e) => e);
  await started;
  await cache.load(universe, keys, '2026-03-20', { mode: 'eod' });
  const oldError = await old;

  assert.match(oldError?.message || '', /Superseded replay range/);
  const daily = asked.filter((x) => x.timeframe === '1Day');
  assert.equal(daily.length, 2, JSON.stringify(daily));
  assert.ok(daily[1].start.startsWith('2025-02-'), daily[1].start);
  assert.ok(daily[1].end.startsWith('2026-03-21'), daily[1].end);
});

await ok('changing replay resolution aborts an unfinished intraday scan from the old resolution', async () => {
  const asked = [];
  let markFiveStarted;
  const fiveStarted = new Promise((resolve) => { markFiveStarted = resolve; });
  let fiveAborted = false;
  const loadBars = async (symbols, timeframe, start, _end, _keys, { signal } = {}) => {
    asked.push(timeframe);
    if (timeframe === '5Min') {
      markFiveStarted();
      await new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => {
          fiveAborted = true;
          reject(signal.reason || new Error('aborted'));
        }, { once: true });
      });
    }
    const out = new Map();
    const t = timeframe === '1Day' ? T(start.slice(0, 10) + 'T05:00:00Z') : T(start);
    for (const symbol of symbols) out.set(symbol, [{ time: t, open: 10, high: 12, low: 9, close: 11, volume: 100 }]);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  await cache.load(universe, keys, '2024-01-03', { mode: 'eod' });
  const five = cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T16:00:00Z'), resolution: '5m',
  }).then(() => null, (e) => e);
  await fiveStarted;
  await cache.load(universe, keys, '2024-01-03', {
    mode: 'intraday', at: T('2024-01-03T16:00:00Z'), resolution: '1m',
  });
  const fiveError = await five;

  assert.equal(fiveAborted, true);
  assert.match(fiveError?.message || '', /Superseded replay context/);
  assert.ok(asked.includes('1Min'), asked.join(','));
});

await ok('EOD replay never fetches intraday data', async () => {
  const asked = [];
  const loadBars = async (symbols, timeframe) => {
    asked.push(timeframe);
    const out = new Map();
    for (const symbol of symbols) out.set(symbol, []);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  const eod = await cache.load(universe, keys, '2024-01-03', { mode: 'eod' });
  assert.equal(eod.before, T('2024-01-04T00:00:00Z'), 'the selected daily candle is included');
  assert.ok(asked.length >= 1);
  assert.ok(asked.every((x) => x === '1Day'), asked.join(','));
});

await ok('a distant replay jump replaces the daily window instead of downloading all years between', async () => {
  const asked = [];
  const loadBars = async (symbols, timeframe, start, end) => {
    asked.push({ timeframe, start, end });
    const out = new Map();
    for (const symbol of symbols) out.set(symbol, []);
    return out;
  };
  const cache = new ReplayScreenerData({ loadBars, batchSize: 200, concurrency: 1 });
  const universe = [{ s: 'AAPL' }];
  const keys = { keyId: 'k', secret: 's' };

  await cache.load(universe, keys, '2020-03-20', { mode: 'eod' });
  asked.length = 0;
  await cache.load(universe, keys, '2026-03-20', { mode: 'eod' });

  const daily = asked.filter((x) => x.timeframe === '1Day');
  assert.equal(daily.length, 1);
  assert.ok(daily[0].start.startsWith('2025-02-'), daily[0].start);
  assert.ok(daily[0].end.startsWith('2026-03-21'), daily[0].end);
});

console.log(`history-sources: ${n} checks passed`);
