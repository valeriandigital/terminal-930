// Historical EOD screener calculations.
// The server supplies daily OHLCV bars ending at the last fully completed session before replay.
// This module stays pure: no network, no disk and no chart state.

import { buildRow, technicals, insights } from './screener.mjs';
import { adr } from './adr.mjs';

const mean = (values) => values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;
const pctDiff = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b !== 0 ? ((a - b) / b) * 100 : null);
function average(values, n) {
  if (values.length < n) return null;
  return mean(values.slice(values.length - n));
}

function extrema(bars, n, key, fn) {
  if (bars.length < n) return null;
  return fn(...bars.slice(bars.length - n).map((b) => b[key]).filter(Number.isFinite));
}

/** One historical screener row, using only the supplied bars. */
export function historicalScreenerRow(base, bars, now) {
  const clean = (bars || [])
    .filter((b) => Number.isFinite(b?.time) && Number.isFinite(b?.open) && Number.isFinite(b?.high)
      && Number.isFinite(b?.low) && Number.isFinite(b?.close))
    .sort((a, b) => a.time - b.time);
  if (clean.length < 2) return null;

  const last = clean[clean.length - 1];
  const prev = clean[clean.length - 2];
  const closes = clean.map((b) => b.close);
  const highs = clean.map((b) => b.high);
  const lows = clean.map((b) => b.low);
  const priorVolumes = clean.slice(Math.max(0, clean.length - 11), -1).map((b) => b.volume).filter(Number.isFinite);
  const avg10 = priorVolumes.length === 10 ? mean(priorVolumes) : null;

  const quote = {
    shortName: base.n,
    regularMarketPrice: last.close,
    regularMarketChangePercent: pctDiff(last.close, prev.close),
    regularMarketVolume: Number.isFinite(last.volume) ? last.volume : null,
    regularMarketOpen: last.open,
    regularMarketPreviousClose: prev.close,
    averageDailyVolume10Day: avg10,
    fiftyDayAverage: average(closes, 50),
    twoHundredDayAverage: average(closes, 200),
    fiftyTwoWeekHigh: extrema(clean, 252, 'high', Math.max),
    fiftyTwoWeekLow: extrema(clean, 252, 'low', Math.min),
    fiftyTwoWeekChangePercent: closes.length > 252 ? pctDiff(last.close, closes[closes.length - 253]) : null,
    marketCap: null,
  };

  const row = buildRow(
    { ...base, p: null, c: null, v: null, m: null },
    quote,
    technicals(closes),
    now,
  );
  row.adr = adr(highs.slice(-20), lows.slice(-20), 20);
  return row;
}

/**
 * Builds the same row/insight shape as the live screener so the existing UI and filters can be reused.
 * Market cap and earnings are intentionally absent: current fundamentals must not leak into replay.
 */
export function buildReplayScreener(universe, barsBySymbol, now) {
  const rows = [];
  let latest = 0;
  for (const base of universe || []) {
    const bars = barsBySymbol.get(base.s) || [];
    const row = historicalScreenerRow(base, bars, now);
    if (!row) continue;
    rows.push(row);
    latest = Math.max(latest, bars[bars.length - 1]?.time || 0);
  }
  rows.sort((a, b) => ((b.p || 0) * (b.av ?? b.v ?? 0)) - ((a.p || 0) * (a.av ?? a.v ?? 0)));
  const info = insights(rows);
  for (const r of rows) {
    delete r.sma50;
    delete r.sma200;
    delete r.hi52;
    delete r.lo52;
    delete r.hi20;
    delete r.lo20;
  }
  return {
    rows,
    insights: info,
    snapshotDate: latest ? new Date(latest * 1000).toISOString().slice(0, 10) : null,
  };
}
