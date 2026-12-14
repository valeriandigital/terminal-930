// Shared browser-side source for the US market Replay snapshot.
// Screener and Heatmap are independent consumers: the first one that asks owns the HTTP request,
// the other receives the same parsed object. The server has its own provider/cache layer too.

import { apiUrl } from './env.js';

const OPEN = 9.5 * 3600;
const CLOSE = 16 * 3600;
const CACHE_MAX = 2;
const REQUEST_TIMEOUT_MS = 180000;

const cache = new Map(); // replay bucket -> parsed snapshot
const jobs = new Map(); // replay bucket -> one HTTP/JSON job

const remember = (key, data) => {
  cache.delete(key);
  cache.set(key, data);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return data;
};

export function replayScreenerSpec(point, resolution = '5m') {
  if (!point) return null;
  if (point.mode === 'eod') {
    return point.date
      ? { key: `eod:${point.date}`, path: `api/screener/replay?mode=eod&date=${encodeURIComponent(point.date)}` }
      : null;
  }
  if (point.mode !== 'intraday' || !point.date || !Number.isFinite(point.at) || !Number.isFinite(point.sec)) return null;

  const res = resolution === '1m' ? '1m' : '5m';
  const step = res === '1m' ? 60 : 5 * 60;
  const bucket = Math.floor(Math.min(point.sec, CLOSE) / step) * step;
  const key = bucket <= OPEN ? `pre:${point.date}` : `${res}:${point.date}:${bucket}`;
  return {
    key,
    path: `api/screener/replay?mode=intraday&at=${encodeURIComponent(point.at)}&resolution=${res}`,
  };
}

function waitFor(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason || new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function replayScreenerCached(point, resolution = '5m') {
  const spec = replayScreenerSpec(point, resolution);
  return spec ? cache.get(spec.key) || null : null;
}

export function replayScreenerSnapshot(point, resolution = '5m', { signal } = {}) {
  const spec = replayScreenerSpec(point, resolution);
  if (!spec) return Promise.resolve(null);

  const hit = cache.get(spec.key);
  if (hit) {
    cache.delete(spec.key);
    cache.set(spec.key, hit);
    return Promise.resolve(hit);
  }

  if (!jobs.has(spec.key)) {
    const job = (async () => {
      const r = await fetch(apiUrl(spec.path), { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) throw new Error(j?.error || `HTTP ${r.status}`);
      if (!Array.isArray(j.rows)) throw new Error('Bad replay screener response');
      return remember(spec.key, j);
    })().finally(() => jobs.delete(spec.key));
    jobs.set(spec.key, job);
  }
  return waitFor(jobs.get(spec.key), signal);
}
