// Historical screener replay data: one rolling daily cache plus a tiny LRU of intraday sessions.
// The cache may hold future bars for fast replay, but consumers always receive a state cut at replay time.

import { alpacaMultiBars, alpacaSymbol, nyOffset } from './history-sources.mjs';

const DAY = 86400;
const LOOKBACK_DAYS = 400;
const KEEP_DAYS = 450;
const OPEN = 9.5 * 3600;
const CLOSE = 16 * 3600;

const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
async function mapLimit(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;

export function replaySession(day) {
  const base = dayStart(day);
  const off = nyOffset(base + 12 * 3600);
  return { open: base + OPEN - off, close: base + CLOSE - off };
}

export function replayPoint(day, at) {
  const session = replaySession(day);
  if (at <= session.open) return { key: `${day}:pre`, at, granularity: 'eod', session };
  const capped = Math.min(at, session.close);
  const step = capped < session.open + 5 * 60 ? 60 : 5 * 60;
  const bucket = Math.max(session.open, Math.floor(capped / step) * step);
  return { key: `${day}:${bucket}`, at: bucket, granularity: step === 60 ? '1m' : '5m', session };
}

function cumulativeBars(rows, step, end) {
  let open = null, high = -Infinity, low = Infinity, volume = 0;
  const out = [];
  for (const b of [...(rows || [])].sort((a, b) => a.time - b.time)) {
    if (!(b.time < end) || !Number.isFinite(b.open) || !Number.isFinite(b.high)
      || !Number.isFinite(b.low) || !Number.isFinite(b.close)) continue;
    if (open == null) open = b.open;
    high = Math.max(high, b.high);
    low = Math.min(low, b.low);
    if (Number.isFinite(b.volume)) volume += b.volume;
    out.push({ time: b.time + step, open, high, low, close: b.close, volume });
  }
  return out;
}

function stateAt(rows, at) {
  let lo = 0, hi = rows.length - 1, best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].time <= at) { best = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return best >= 0 ? rows[best] : null;
}

function mergeBars(a, b) {
  if (!a?.length) return [...(b || [])].sort((x, y) => x.time - y.time);
  if (!b?.length) return a;
  const byTime = new Map(a.map((x) => [x.time, x]));
  for (const x of b) byTime.set(x.time, x);
  return [...byTime.values()].sort((x, y) => x.time - y.time);
}

function nextWeekday(day) {
  let t = dayStart(day);
  do t += DAY; while ([0, 6].includes(new Date(t * 1000).getUTCDay()));
  return new Date(t * 1000).toISOString().slice(0, 10);
}

export class ReplayScreenerData {
  constructor({ loadBars = alpacaMultiBars, batchSize = 500, concurrency = 2, cacheDays = 3 } = {}) {
    this.loadBars = loadBars;
    this.batchSize = batchSize;
    this.concurrency = concurrency;
    this.cacheDays = cacheDays;
    this.reset();
  }

  reset() {
    this.universeKey = null;
    this.daily = { from: null, to: null, bars: new Map() };
    this.dailyJob = null;
    this.intraday = new Map();
    this.intradayJobs = new Map();
    this.prefetchJobs = new Map();
  }

  prepareUniverse(universe) {
    const pairs = (universe || []).map((base) => ({ base, alpaca: alpacaSymbol(base.s) })).filter((x) => x.alpaca);
    const key = pairs.map((x) => x.base.s).join(',');
    if (this.universeKey != null && key !== this.universeKey) this.reset();
    this.universeKey = key;
    return pairs;
  }

  async fetchRange(pairs, timeframe, start, end, keys, priority = null) {
    const out = new Map();
    await mapLimit(chunks(pairs, this.batchSize), this.concurrency, async (batch) => {
      const got = await this.loadBars(
        batch.map((x) => x.alpaca), timeframe,
        new Date(start * 1000).toISOString(), new Date(end * 1000).toISOString(), keys, { priority },
      );
      for (const x of batch) out.set(x.base.s, got.get(x.alpaca) || []);
    });
    return out;
  }

  async ensureDaily(pairs, day, keys, background = false) {
    const end = dayStart(day);
    const start = end - LOOKBACK_DAYS * DAY;
    for (;;) {
      let range = null;
      if (this.daily.from == null) range = [start, end];
      else if (start < this.daily.from) range = [start, this.daily.from];
      else if (end > this.daily.to) range = [this.daily.to, end];
      if (!range) break;
      if (this.dailyJob) {
        if (!background) this.dailyJob.priority.background = false;
        await this.dailyJob.promise;
        continue;
      }

      const [a, b] = range;
      const priority = { background };
      let promise;
      promise = this.fetchRange(pairs, '1Day', a, b, keys, priority).then((got) => {
        for (const x of pairs) this.daily.bars.set(x.base.s, mergeBars(this.daily.bars.get(x.base.s), got.get(x.base.s)));
        this.daily.from = this.daily.from == null ? a : Math.min(this.daily.from, a);
        this.daily.to = this.daily.to == null ? b : Math.max(this.daily.to, b);
      }).finally(() => {
        if (this.dailyJob?.promise === promise) this.dailyJob = null;
      });
      this.dailyJob = { promise, priority };
      await promise;
    }

    const keepFrom = end - KEEP_DAYS * DAY;
    if (this.daily.from != null && keepFrom > this.daily.from) {
      for (const [symbol, bars] of this.daily.bars) this.daily.bars.set(symbol, bars.filter((b) => b.time >= keepFrom));
      this.daily.from = keepFrom;
    }
  }

  touchIntraday(day, data) {
    if (this.intraday.has(day)) this.intraday.delete(day);
    this.intraday.set(day, data);
    while (this.intraday.size > this.cacheDays) this.intraday.delete(this.intraday.keys().next().value);
  }

  async ensureIntraday(pairs, day, keys, background = false) {
    const hit = this.intraday.get(day);
    if (hit) { this.touchIntraday(day, hit); return hit; }
    const pending = this.intradayJobs.get(day);
    if (pending) {
      if (!background) pending.priority.background = false;
      return pending.promise;
    }

    const priority = { background };
    const promise = (async () => {
      const { open, close } = replaySession(day);
      const data = new Map();
      const tasks = [];
      for (const batch of chunks(pairs, this.batchSize)) {
        tasks.push({ batch, key: 'one', timeframe: '1Min', start: open, end: open + 5 * 60, step: 60 });
        tasks.push({ batch, key: 'five', timeframe: '5Min', start: open, end: close, step: 5 * 60 });
      }
      await mapLimit(tasks, this.concurrency, async (task) => {
        const got = await this.loadBars(
          task.batch.map((x) => x.alpaca), task.timeframe,
          new Date(task.start * 1000).toISOString(), new Date(task.end * 1000).toISOString(), keys, { priority },
        );
        for (const x of task.batch) {
          const entry = data.get(x.base.s) || { one: [], five: [] };
          entry[task.key] = cumulativeBars(got.get(x.alpaca) || [], task.step, task.end);
          data.set(x.base.s, entry);
        }
      });
      const result = { data, hasData: [...data.values()].some((x) => x.one.length || x.five.length) };
      this.touchIntraday(day, result);
      return result;
    })().finally(() => {
      if (this.intradayJobs.get(day)?.promise === promise) this.intradayJobs.delete(day);
    });

    this.intradayJobs.set(day, { promise, priority });
    return promise;
  }

  async load(universe, keys, day, at) {
    const pairs = this.prepareUniverse(universe);
    await this.ensureDaily(pairs, day, keys);
    const point = replayPoint(day, at);
    const intraday = new Map();
    if (point.at > point.session.open) {
      const dayData = await this.ensureIntraday(pairs, day, keys);
      const key = point.granularity === '1m' ? 'one' : 'five';
      for (const x of pairs) {
        const state = stateAt(dayData.data.get(x.base.s)?.[key] || [], point.at);
        if (state) intraday.set(x.base.s, state);
      }
    }
    return { point, before: dayStart(day), dailyBars: this.daily.bars, intraday };
  }

  async prefetchNext(universe, keys, day) {
    if (this.prefetchJobs.has(day)) return this.prefetchJobs.get(day);
    const job = (async () => {
      const pairs = this.prepareUniverse(universe);
      let next = nextWeekday(day);
      for (let i = 0; i < 4; i++) {
        await this.ensureDaily(pairs, next, keys, true);
        const data = await this.ensureIntraday(pairs, next, keys, true);
        if (data.hasData) return next;
        next = nextWeekday(next);
      }
      return null;
    })().finally(() => this.prefetchJobs.delete(day));
    this.prefetchJobs.set(day, job);
    return job;
  }
}
