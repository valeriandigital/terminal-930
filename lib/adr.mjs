// Qullamaggie-style ADR20 and its persistent daily-range cache.
// The cache keeps dated H/L ratios, not a frozen ADR value: today's live H/L can replace the
// current session without another history request, and replay can cut the same series at a date.

import { promises as fs } from 'node:fs';
import path from 'node:path';

const KEEP = 260;
const RETRY_MS = 5 * 60_000;
const WRITE_DELAY = 10_000;
const round = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

export function adr(highs, lows, len = 20, precision = 1) {
  const n = Math.min(highs?.length || 0, lows?.length || 0);
  let sum = 0, count = 0;
  for (let i = n - 1; i >= 0 && count < len; i--) {
    const h = highs[i], l = lows[i];
    if (!Number.isFinite(h) || !Number.isFinite(l) || l <= 0) continue;
    sum += h / l;
    count++;
  }
  return count === len ? round((sum / count - 1) * 100, precision) : null;
}

function cleanSeries(rows) {
  const byDay = new Map();
  for (const row of rows || []) {
    const date = String(row?.date || '');
    const ratio = Number(row?.ratio);
    if (/^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(ratio) && ratio >= 1) byDay.set(date, { date, ratio, dv: Number.isFinite(row.dv) && row.dv >= 0 ? row.dv : null, low: Number.isFinite(row.low) && row.low > 0 ? row.low : null, open: Number.isFinite(row.open) && row.open > 0 ? row.open : null, close: Number.isFinite(row.close) && row.close > 0 ? row.close : null, volume: Number.isFinite(row.volume) && row.volume >= 0 ? row.volume : null });
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-KEEP);
}

export function adrFromRatios(series, current = null, len = 20, precision = 1) {
  const rows = cleanSeries(current ? [...(series || []), current] : series);
  if (rows.length < len) return null;
  const last = rows.slice(-len);
  return round((last.reduce((sum, row) => sum + row.ratio, 0) / len - 1) * 100, precision);
}

export class AdrStore {
  constructor({ dir = null, load, ttl = 6 * 3600 * 1000 } = {}) {
    this.file = dir ? path.join(dir, 'adr20.json') : null;
    this.load = load;
    this.ttl = ttl;
    this.data = new Map();
    this.pending = new Map();
    this.retryAt = new Map();
    this.loaded = false;
    this.readPending = null;
    this.writeTimer = null;
    this.writePending = null;
  }

  async read() {
    if (this.loaded) return;
    if (this.readPending) return this.readPending;
    this.readPending = (async () => {
      if (this.file) {
        try {
          const raw = JSON.parse(await fs.readFile(this.file, 'utf8'));
          for (const [symbol, row] of Object.entries(raw || {})) {
            const t = Number(row?.[0]);
            const series = cleanSeries((row?.[1] || []).map(([date, ratio, dv, low, open, close, volume]) => ({ date, ratio, dv, low, open, close, volume })));
            if (Number.isFinite(t) && series.length) this.data.set(symbol, { t: row?.[1]?.every((x) => x.length >= 7) ? t : 0, series });
          }
        } catch { /* first run, or a damaged cache: rebuild it in the background */ }
      }
      this.loaded = true;
    })().finally(() => { this.readPending = null; });
    return this.readPending;
  }

  peek(symbol) {
    return this.data.get(symbol)?.series || [];
  }

  isFresh(symbol, now = Date.now()) {
    const hit = this.data.get(symbol);
    return !!hit && now - hit.t < this.ttl;
  }

  needsRefresh(symbol, now = Date.now()) {
    return !this.isFresh(symbol, now) && (this.retryAt.get(symbol) || 0) <= now;
  }

  async get(symbol) {
    await this.read();
    const hit = this.data.get(symbol);
    if (this.isFresh(symbol)) return hit.series;
    if ((this.retryAt.get(symbol) || 0) > Date.now()) return hit?.series || [];
    if (this.pending.has(symbol)) return this.pending.get(symbol);

    const job = Promise.resolve()
      .then(() => this.load(symbol))
      .then((rows) => {
        const series = cleanSeries(rows);
        if (!series.length) throw new Error('No ADR history');
        this.data.set(symbol, { t: Date.now(), series });
        this.retryAt.delete(symbol);
        this.scheduleWrite();
        return series;
      })
      .catch((e) => {
        this.retryAt.set(symbol, Date.now() + RETRY_MS);
        if (hit?.series?.length) return hit.series;
        throw e;
      })
      .finally(() => this.pending.delete(symbol));

    this.pending.set(symbol, job);
    return job;
  }

  scheduleWrite() {
    if (!this.file || this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.write();
    }, WRITE_DELAY);
    this.writeTimer.unref?.();
  }

  async write() {
    if (!this.file) return;
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (this.writePending) return this.writePending;
    this.writePending = (async () => {
      try {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        const body = {};
        for (const [symbol, row] of this.data) body[symbol] = [row.t, row.series.map((x) => [x.date, x.ratio, x.dv, x.low, x.open, x.close, x.volume])];
        const tmp = `${this.file}.tmp`;
        await fs.writeFile(tmp, JSON.stringify(body));
        await fs.rename(tmp, this.file);
      } catch { /* memory cache still works; try writing again after the next update */ }
    })().finally(() => { this.writePending = null; });
    return this.writePending;
  }
}
