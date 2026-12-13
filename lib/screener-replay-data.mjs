// Historical screener replay data.
// Daily history is one rolling window. Intraday history is cached per date + resolution.
// A cached session may contain later bars, but callers only receive state at the replay point.

import { alpacaMultiBars, alpacaSymbol, nyOffset } from './history-sources.mjs';

const DAY = 86400;
const LOOKBACK_DAYS = 400;
const KEEP_DAYS = 450;
const OPEN = 9.5 * 3600;
const CLOSE = 16 * 3600;
const INTRADAY_AHEAD_BARS = 30;

const RESOLUTIONS = {
  '1m': { timeframe: '1Min', step: 60, cacheDays: 2 },
  '5m': { timeframe: '5Min', step: 5 * 60, cacheDays: 3 },
};

const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));
async function mapLimit(items, limit, fn, controller = null) {
  let i = 0;
  let firstError = null;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length && !firstError && !controller?.signal.aborted) {
      const item = items[i++];
      try {
        await fn(item);
      } catch (e) {
        if (!firstError) firstError = e;
        if (controller && !controller.signal.aborted) controller.abort(e);
      }
    }
  }));
  if (firstError) throw firstError;
  if (controller?.signal.aborted) throw controller.signal.reason || new Error('Aborted');
}

const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) / 1000;
const addDays = (day, n) => new Date((dayStart(day) + n * DAY) * 1000).toISOString().slice(0, 10);
const resolutionOf = (value) => Object.hasOwn(RESOLUTIONS, value) ? value : '5m';

export function replaySession(day) {
  const base = dayStart(day);
  const off = nyOffset(base + 12 * 3600);
  return { open: base + OPEN - off, close: base + CLOSE - off };
}

export function replayPoint(day, at, resolution = '5m') {
  const session = replaySession(day);
  if (!(at > session.open)) return { key: `${day}:pre`, at: null, granularity: 'eod', session };

  const res = resolutionOf(resolution);
  const step = RESOLUTIONS[res].step;
  const capped = Math.min(at, session.close);
  const bucket = Math.floor(capped / step) * step;

  // A 5-minute screener remains on the prior EOD snapshot until the first 5-minute bar is complete.
  if (bucket <= session.open) return { key: `${day}:pre`, at: null, granularity: 'eod', session };

  return { key: `${day}:${res}:${bucket}`, at: bucket, granularity: res, session };
}

function appendCumulative(existing, rows, step, end) {
  const out = [...(existing || [])];
  const last = out.at(-1);
  let open = last?.open ?? null;
  let high = last?.high ?? -Infinity;
  let low = last?.low ?? Infinity;
  let volume = last?.volume ?? 0;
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


export class ReplayScreenerData {
  // The ~3000-stock universe is six 500-symbol pagination chains. Run those chains together; the
  // shared Alpaca limiter remains the single authority for the provider's request-per-minute cap.
  constructor({ loadBars = alpacaMultiBars, batchSize = 500, concurrency = 6 } = {}) {
    this.loadBars = loadBars;
    this.batchSize = batchSize;
    this.concurrency = concurrency;
    this.reset();
  }

  reset() {
    this.dailyJob?.controller.abort();
    for (const job of this.intradayJobs?.values?.() || []) job.controller.abort();

    this.universeRef = null;
    this.universeKey = null;
    this.pairs = [];
    this.daily = { from: null, to: null, bars: new Map() };
    this.dailyJob = null;
    this.intraday = new Map();
    this.intradayJobs = new Map();
    this.foregroundContext = null;
  }

  prepareUniverse(universe) {
    if (universe === this.universeRef) return this.pairs;

    const pairs = (universe || [])
      .map((base) => ({ base, alpaca: alpacaSymbol(base.s) }))
      .filter((x) => x.alpaca);
    const key = pairs.map((x) => x.base.s).join(',');
    if (this.universeKey != null && key !== this.universeKey) this.reset();

    this.universeRef = universe;
    this.universeKey = key;
    this.pairs = pairs;
    return pairs;
  }

  async fetchRange(pairs, timeframe, start, end, keys, controller = null) {
    const out = new Map();
    await mapLimit(chunks(pairs, this.batchSize), this.concurrency, async (batch) => {
      const got = await this.loadBars(
        batch.map((x) => x.alpaca), timeframe,
        new Date(start * 1000).toISOString(), new Date(end * 1000).toISOString(), keys,
        { signal: controller?.signal || null },
      );
      for (const x of batch) out.set(x.base.s, got.get(x.alpaca) || []);
    }, controller);
    return out;
  }

  replaceDaily() {
    this.dailyJob?.controller.abort(new Error('Superseded replay range'));
    this.dailyJob = null;
    this.daily = { from: null, to: null, bars: new Map() };
  }

  async ensureDaily(pairs, day, keys) {
    const end = dayStart(day);
    const start = end - LOOKBACK_DAYS * DAY;

    for (;;) {
      // Include the in-flight edge when deciding whether a new request is a nearby extension or a
      // genuine jump. This also handles a second date arriving before the first cold load completes.
      const pendingJob = this.dailyJob;
      const coverageFrom = [this.daily.from, pendingJob?.from].filter(Number.isFinite).reduce((a, b) => Math.min(a, b), Infinity);
      const coverageTo = [this.daily.to, pendingJob?.to].filter(Number.isFinite).reduce((a, b) => Math.max(a, b), -Infinity);
      if (coverageFrom !== Infinity && (end <= coverageFrom || start >= coverageTo)) {
        this.replaceDaily();
      }

      let range = null;
      if (this.daily.from == null) range = [start, end];
      else if (start < this.daily.from) range = [start, this.daily.from];
      else if (end > this.daily.to) range = [this.daily.to, end];
      if (!range) break;

      if (this.dailyJob) {
        await this.dailyJob.promise;
        continue;
      }

      const [a, b] = range;
      const controller = new AbortController();
      const job = { from: a, to: b, controller, promise: null };
      job.promise = this.fetchRange(pairs, '1Day', a, b, keys, controller)
        .then((got) => {
          if (this.dailyJob !== job) return;
          for (const x of pairs) this.daily.bars.set(x.base.s, mergeBars(this.daily.bars.get(x.base.s), got.get(x.base.s)));
          this.daily.from = this.daily.from == null ? a : Math.min(this.daily.from, a);
          this.daily.to = this.daily.to == null ? b : Math.max(this.daily.to, b);
        })
        .finally(() => { if (this.dailyJob === job) this.dailyJob = null; });
      this.dailyJob = job;
      await job.promise;
    }

    const keepFrom = end - KEEP_DAYS * DAY;
    if (this.daily.from != null && keepFrom > this.daily.from) {
      for (const [symbol, bars] of this.daily.bars) this.daily.bars.set(symbol, bars.filter((b) => b.time >= keepFrom));
      this.daily.from = keepFrom;
    }
  }

  dailyBefore(symbol, before, count = 20) {
    const bars = this.daily.bars.get(symbol) || [];
    const out = [];
    for (let i = bars.length - 1; i >= 0 && out.length < count; i--) {
      const bar = bars[i];
      if (bar.time < before) out.push(bar);
    }
    return out.reverse();
  }

  intradayKey(day, resolution) { return `${resolutionOf(resolution)}:${day}`; }

  touchIntraday(key, data) {
    const res = key.split(':', 1)[0];
    if (this.intraday.has(key)) this.intraday.delete(key);
    this.intraday.set(key, data);

    const limit = RESOLUTIONS[res]?.cacheDays || 3;
    const same = [...this.intraday.keys()].filter((k) => k.startsWith(`${res}:`));
    while (same.length > limit) {
      const oldest = same.shift();
      this.intraday.delete(oldest);
    }
  }

  cancelIntradayExcept(keepKey = null) {
    for (const [key, job] of this.intradayJobs) {
      if (key !== keepKey) job.controller.abort(new Error('Superseded replay context'));
    }
  }

  async ensureIntraday(pairs, day, resolution, keys, at) {
    const res = resolutionOf(resolution);
    const key = this.intradayKey(day, res);
    const { timeframe, step } = RESOLUTIONS[res];
    const { open, close } = replaySession(day);
    const required = Math.min(close, Math.max(open, Number(at) || open));

    for (;;) {
      const hit = this.intraday.get(key);
      if (hit?.through >= required) {
        this.touchIntraday(key, hit);
        return hit.data;
      }

      const pending = this.intradayJobs.get(key);
      if (pending) {
        await pending.promise;
        continue;
      }

      const from = hit?.through ?? open;
      const through = Math.min(close, required + step * INTRADAY_AHEAD_BARS);
      if (!(through > from)) return hit?.data || new Map();

      const controller = new AbortController();
      const job = { controller, promise: null };
      job.promise = (async () => {
        const data = new Map();
        await mapLimit(chunks(pairs, this.batchSize), this.concurrency, async (batch) => {
          const got = await this.loadBars(
            batch.map((x) => x.alpaca), timeframe,
            new Date(from * 1000).toISOString(), new Date(through * 1000).toISOString(), keys,
            { signal: controller.signal },
          );
          for (const x of batch) {
            data.set(x.base.s, appendCumulative(hit?.data.get(x.base.s), got.get(x.alpaca) || [], step, through));
          }
        }, controller);
        const entry = { through, data };
        if (this.intradayJobs.get(key) === job) this.touchIntraday(key, entry);
        return entry;
      })().finally(() => {
        if (this.intradayJobs.get(key) === job) this.intradayJobs.delete(key);
      });

      this.intradayJobs.set(key, job);
      await job.promise;
    }
  }

  async load(universe, keys, day, { mode = 'intraday', at = null, resolution = '5m' } = {}) {
    const pairs = this.prepareUniverse(universe);
    const res = resolutionOf(resolution);
    const wantedIntraday = mode === 'intraday' ? this.intradayKey(day, res) : null;
    const context = `${mode}:${day}:${res}`;

    // A newer date/mode/resolution makes an unfinished whole-market intraday request useless.
    // Same-day replay steps keep the context and share the in-flight/cache entry.
    if (context !== this.foregroundContext) {
      this.cancelIntradayExcept(wantedIntraday);
      this.foregroundContext = context;
    }

    if (mode === 'eod') {
      // The selected daily candle is already visible in Replay, so its completed session is known.
      const through = addDays(day, 1);
      await this.ensureDaily(pairs, through, keys);
      if (this.foregroundContext !== context) throw new Error('Superseded replay context');
      return {
        point: { key: `${day}:eod`, at: null, granularity: 'eod', session: replaySession(day) },
        before: dayStart(through),
        dailyBars: this.daily.bars,
        intraday: new Map(),
      };
    }

    await this.ensureDaily(pairs, day, keys);
    if (this.foregroundContext !== context) throw new Error('Superseded replay context');

    const point = replayPoint(day, at, res);
    const intraday = new Map();
    if (point.granularity !== 'eod') {
      const dayData = await this.ensureIntraday(pairs, day, res, keys, point.at);
      for (const x of pairs) {
        const state = stateAt(dayData.get(x.base.s) || [], point.at);
        if (state) intraday.set(x.base.s, state);
      }
    }

    return { point, before: dayStart(day), dailyBars: this.daily.bars, intraday };
  }

}
