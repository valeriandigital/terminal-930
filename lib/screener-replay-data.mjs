// Historical screener replay data.
// Daily history is one rolling window. Intraday history is cached per date + resolution.
// Background prefetch may hold future bars, but callers only receive state at the replay point.

import { alpacaMultiBars, alpacaSymbol, nyOffset } from './history-sources.mjs';

const DAY = 86400;
const LOOKBACK_DAYS = 400;
const KEEP_DAYS = 450;
const OPEN = 9.5 * 3600;
const CLOSE = 16 * 3600;

const RESOLUTIONS = {
  // A full-market 1m session is large enough that prefetching tomorrow doubles both bandwidth and RAM.
  '1m': { timeframe: '1Min', step: 60, cacheDays: 2, prefetch: false },
  '5m': { timeframe: '5Min', step: 5 * 60, cacheDays: 3, prefetch: true },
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
  constructor({ loadBars = alpacaMultiBars, batchSize = 500, concurrency = 2 } = {}) {
    this.loadBars = loadBars;
    this.batchSize = batchSize;
    this.concurrency = concurrency;
    this.reset();
  }

  reset() {
    this.dailyJob?.controller.abort();
    for (const job of this.intradayJobs?.values?.() || []) job.controller.abort();

    this.universeKey = null;
    this.daily = { from: null, to: null, bars: new Map() };
    this.dailyJob = null;
    this.intraday = new Map();
    this.intradayJobs = new Map();
    this.prefetchJobs = new Map();
    this.foregroundContext = null;
  }

  prepareUniverse(universe) {
    const pairs = (universe || [])
      .map((base) => ({ base, alpaca: alpacaSymbol(base.s) }))
      .filter((x) => x.alpaca);
    const key = pairs.map((x) => x.base.s).join(',');
    if (this.universeKey != null && key !== this.universeKey) this.reset();
    this.universeKey = key;
    return pairs;
  }

  async fetchRange(pairs, timeframe, start, end, keys, priority = null, controller = null) {
    const out = new Map();
    const limit = priority?.background ? 1 : this.concurrency;
    await mapLimit(chunks(pairs, this.batchSize), limit, async (batch) => {
      const got = await this.loadBars(
        batch.map((x) => x.alpaca), timeframe,
        new Date(start * 1000).toISOString(), new Date(end * 1000).toISOString(), keys,
        { priority, signal: controller?.signal || null },
      );
      for (const x of batch) out.set(x.base.s, got.get(x.alpaca) || []);
    }, controller);
    return out;
  }

  replaceDaily() {
    this.dailyJob?.controller.abort();
    this.dailyJob = null;
    this.daily = { from: null, to: null, bars: new Map() };
  }

  async ensureDaily(pairs, day, keys, background = false) {
    const end = dayStart(day);
    const start = end - LOOKBACK_DAYS * DAY;

    // A distant replay jump must load the target window, not every day between the old and new dates.
    if (this.daily.from != null && (end <= this.daily.from || start >= this.daily.to)) this.replaceDaily();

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
      const controller = new AbortController();
      const job = { priority, controller, promise: null };
      job.promise = this.fetchRange(pairs, '1Day', a, b, keys, priority, controller)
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

  cancelBackgroundIntraday(keepKey = null) {
    for (const [key, job] of this.intradayJobs) {
      if (job.priority.background && key !== keepKey) job.controller.abort();
    }
  }

  async ensureIntraday(pairs, day, resolution, keys, background = false) {
    const res = resolutionOf(resolution);
    const key = this.intradayKey(day, res);
    const hit = this.intraday.get(key);
    if (hit) { this.touchIntraday(key, hit); return hit; }

    const pending = this.intradayJobs.get(key);
    if (pending) {
      if (!background) pending.priority.background = false;
      return pending.promise;
    }

    const { timeframe, step } = RESOLUTIONS[res];
    const { open, close } = replaySession(day);
    const priority = { background };
    const controller = new AbortController();
    const job = { priority, controller, promise: null };

    job.promise = (async () => {
      const data = new Map();
      await mapLimit(chunks(pairs, this.batchSize), background ? 1 : this.concurrency, async (batch) => {
        const got = await this.loadBars(
          batch.map((x) => x.alpaca), timeframe,
          new Date(open * 1000).toISOString(), new Date(close * 1000).toISOString(), keys,
          { priority, signal: controller.signal },
        );
        for (const x of batch) data.set(x.base.s, cumulativeBars(got.get(x.alpaca) || [], step, close));
      }, controller);
      const result = { data, hasData: [...data.values()].some((rows) => rows.length) };
      if (this.intradayJobs.get(key) === job) this.touchIntraday(key, result);
      return result;
    })().finally(() => {
      if (this.intradayJobs.get(key) === job) this.intradayJobs.delete(key);
    });

    this.intradayJobs.set(key, job);
    return job.promise;
  }

  async load(universe, keys, day, { mode = 'intraday', at = null, resolution = '5m' } = {}) {
    const pairs = this.prepareUniverse(universe);
    const res = resolutionOf(resolution);
    const wantedIntraday = mode === 'intraday' ? this.intradayKey(day, res) : null;
    const context = `${mode}:${day}:${res}`;

    // Do not repeatedly abort a useful next-day prefetch on every 1m/5m replay step.
    // Only a real context change (date, mode or resolution) invalidates speculative intraday work.
    if (context !== this.foregroundContext) {
      this.cancelBackgroundIntraday(wantedIntraday);
      this.foregroundContext = context;
    }

    if (mode === 'eod') {
      // The selected daily candle is already visible in Replay, so its completed session is known.
      const through = addDays(day, 1);
      await this.ensureDaily(pairs, through, keys, false);
      return {
        point: { key: `${day}:eod`, at: null, granularity: 'eod', session: replaySession(day) },
        before: dayStart(through),
        dailyBars: this.daily.bars,
        intraday: new Map(),
      };
    }

    await this.ensureDaily(pairs, day, keys, false);

    const point = replayPoint(day, at, res);
    const intraday = new Map();
    if (point.granularity !== 'eod') {
      const dayData = await this.ensureIntraday(pairs, day, res, keys, false);
      for (const x of pairs) {
        const state = stateAt(dayData.data.get(x.base.s) || [], point.at);
        if (state) intraday.set(x.base.s, state);
      }
    }

    return { point, before: dayStart(day), dailyBars: this.daily.bars, intraday };
  }

  async prefetchNext(universe, keys, day, { mode = 'intraday', resolution = '5m' } = {}) {
    const res = resolutionOf(resolution);
    const id = `${day}:${mode}:${res}`;
    if (this.prefetchJobs.has(id)) return this.prefetchJobs.get(id);

    const job = (async () => {
      const pairs = this.prepareUniverse(universe);

      if (mode === 'eod') {
        // One cheap daily extension covers the next trading session even across a weekend/holiday.
        const through = addDays(day, 7);
        await this.ensureDaily(pairs, through, keys, true);
        return through;
      }

      // 1m is deliberately on-demand: prefetching another full-market minute session is too heavy
      // and can compete with the active chart for Alpaca capacity. 5m keeps the cheap next-day warmup.
      if (!RESOLUTIONS[res].prefetch) return null;

      let next = nextWeekday(day);
      for (let i = 0; i < 4; i++) {
        await this.ensureDaily(pairs, next, keys, true);
        const data = await this.ensureIntraday(pairs, next, res, keys, true);
        if (data.hasData) return next;
        next = nextWeekday(next);
      }
      return null;
    })().finally(() => this.prefetchJobs.delete(id));

    this.prefetchJobs.set(id, job);
    return job;
  }
}
