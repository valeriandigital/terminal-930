// Historical screener calculations.
// Daily bars are completed sessions only; an optional intraday state is a synthetic current daily bar.
// Network, cache and replay-clock handling live outside this pure module.

import { buildRow, technicals, insights, dailyActivity, dollarVolume, lowMomentum } from './screener.mjs';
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

export function historicalScreenerRow(base, bars, now, { before = Infinity, intraday = null } = {}) {
  const completed = [];
  let ordered = true, lastTime = -Infinity;
  for (const b of bars || []) {
    if (!(b?.time < before) || !Number.isFinite(b.time) || !Number.isFinite(b.open)
      || !Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.close)) continue;
    if (b.time < lastTime) ordered = false;
    lastTime = b.time;
    completed.push(b);
  }
  // ReplayScreenerData keeps these arrays sorted. Keep the pure helper defensive for other callers
  // without paying for ~3,000 redundant sorts on every replay step.
  if (!ordered) completed.sort((a, b) => a.time - b.time);
  if (completed.length < 2) return null;

  const current = intraday && Number.isFinite(intraday.open) && Number.isFinite(intraday.high)
    && Number.isFinite(intraday.low) && Number.isFinite(intraday.close) ? { ...intraday, time: now } : null;
  const calc = current ? [...completed, current] : completed;
  const last = calc.at(-1), prev = calc.at(-2);
  const closes = calc.map((b) => b.close);
  const completedCloses = completed.map((b) => b.close);
  const priorVolumes = calc.slice(Math.max(0, calc.length - 11), -1).map((b) => b.volume).filter(Number.isFinite);
  const avg10 = priorVolumes.length === 10 ? mean(priorVolumes) : null;
  const smaCloses = current ? completedCloses : closes;

  const quote = {
    shortName: base.n,
    regularMarketPrice: last.close,
    regularMarketChangePercent: pctDiff(last.close, prev.close),
    regularMarketVolume: Number.isFinite(last.volume) ? last.volume : null,
    regularMarketOpen: last.open,
    regularMarketPreviousClose: prev.close,
    averageDailyVolume10Day: avg10,
    fiftyDayAverage: average(smaCloses, 50),
    twoHundredDayAverage: average(smaCloses, 200),
    fiftyTwoWeekHigh: extrema(calc, 252, 'high', Math.max),
    fiftyTwoWeekLow: extrema(calc, 252, 'low', Math.min),
    fiftyTwoWeekChangePercent: closes.length > 252 ? pctDiff(last.close, closes[closes.length - 253]) : null,
    marketCap: null,
  };

  const row = buildRow({ ...base, p: null, c: null, v: null, m: null }, quote, technicals(closes), now);
  Object.assign(row, dailyActivity(calc.slice(-20).map((b) => ({
    dv: dollarVolume(b.close, b.volume),
    ratio: b.low > 0 ? b.high / b.low : null,
  }))));
  Object.assign(row, lowMomentum(calc, last.close));
  row.adr = adr(completed.map((b) => b.high).slice(-20), completed.map((b) => b.low).slice(-20), 20);
  return row;
}

export function buildReplayScreener(universe, barsBySymbol, now, { before = Infinity, intraday = new Map() } = {}) {
  const rows = [];
  let latest = 0;
  for (const base of universe || []) {
    const bars = barsBySymbol.get(base.s) || [];
    const row = historicalScreenerRow(base, bars, now, { before, intraday: intraday.get(base.s) || null });
    if (!row) continue;
    rows.push(row);
    for (let i = bars.length - 1; i >= 0; i--) {
      if (bars[i].time < before) { latest = Math.max(latest, bars[i].time); break; }
    }
  }
  rows.sort((a, b) => ((b.p || 0) * (b.av ?? b.v ?? 0)) - ((a.p || 0) * (a.av ?? a.v ?? 0)));
  const info = insights(rows);
  for (const r of rows) {
    delete r.sma50; delete r.sma200; delete r.hi52; delete r.lo52; delete r.hi20; delete r.lo20;
  }
  return { rows, insights: info, snapshotDate: latest ? new Date(latest * 1000).toISOString().slice(0, 10) : null };
}
