import { apiUrl, dataMode } from '../env.js';
import { esc } from '../util.js';
import { locale } from '../i18n.js';
import { tradingSettings } from './trading-settings.js';
import { EarningsEvents } from './earnings-events.js';

const DAY = 86400;
const SNAPSHOT_TTL = 60000;
const AUX_LOAD_DELAY = 250;
const HUD_LIVE_MS = 500;
const CACHE_LIMIT = 200;
const EARNINGS_LOOKAHEAD_DAYS = 120;
const EARNINGS_MAX_RANGE_DAYS = 20 * 366;
const snapshotCache = new Map();
const snapshotPending = new Map();
const earningsCache = new Map();
const earningsPending = new Map();

const dayNumber = (date) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 86400000);
const isoDay = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const barDay = (bar) => Math.floor(bar.time / DAY);
function earningsWindow(firstBar, today) {
  const toDay = today + EARNINGS_LOOKAHEAD_DAYS;
  return {
    fromDay: Math.max(barDay(firstBar), toDay - EARNINGS_MAX_RANGE_DAYS),
    toDay,
  };
}
const pct = (v) => Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : '—';

function cachePut(map, key, value) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > CACHE_LIMIT) map.delete(map.keys().next().value);
}

function cap(v) {
  if (!Number.isFinite(v)) return '—';
  if (v >= 1e12) return `$${(v / 1e12).toFixed(v >= 1e13 ? 1 : 2)}T`;
  if (v >= 1e9) return `$${(v / 1e9).toFixed(v >= 1e11 ? 0 : 1)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(v >= 1e8 ? 0 : 1)}M`;
  return `$${Math.round(v).toLocaleString(locale)}`;
}

function dateInZone(date, zone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone || 'UTC', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(date);
    const get = (type) => parts.find((p) => p.type === type)?.value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

function secondsInZone(t, zone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone || 'UTC', hourCycle: 'h23',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    }).formatToParts(new Date(t * 1000));
    const get = (type) => Number(parts.find((p) => p.type === type)?.value);
    return get('hour') * 3600 + get('minute') * 60 + get('second');
  } catch {
    const d = new Date(t * 1000);
    return d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  }
}

function eventAt(t, zone) {
  if (!Number.isFinite(t)) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone || 'UTC', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(t * 1000));
    const get = (type) => parts.find((p) => p.type === type)?.value;
    const mins = Number(get('hour')) * 60 + Number(get('minute'));
    const when = mins >= 4 * 60 && mins <= 9 * 60 + 30 ? 'bmo'
      : mins >= 16 * 60 ? 'amc' : 'tbd';
    return { date: `${get('year')}-${get('month')}-${get('day')}`, when };
  } catch {
    return { date: new Date(t * 1000).toISOString().slice(0, 10), when: 'tbd' };
  }
}

const whenLabel = (when) => when === 'bmo' ? 'BMO' : when === 'amc' ? 'AMC' : 'TBD';
const whenLong = (when) => when === 'bmo' ? 'Before market open'
  : when === 'amc' ? 'After market close' : 'Time not supplied by Yahoo';

function snapshotReady(symbol) {
  const hit = snapshotCache.get(symbol);
  return !!hit && Date.now() - hit.t < SNAPSHOT_TTL;
}

async function snapshot(symbol) {
  const hit = snapshotCache.get(symbol);
  if (hit && Date.now() - hit.t < SNAPSHOT_TTL) return hit.data;

  let pending = snapshotPending.get(symbol);
  if (!pending) {
    pending = (async () => {
      const r = await fetch(apiUrl(`api/trading/snapshot?symbol=${encodeURIComponent(symbol)}`));
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      cachePut(snapshotCache, symbol, { t: Date.now(), data });
      return data;
    })().finally(() => snapshotPending.delete(symbol));
    snapshotPending.set(symbol, pending);
  }
  return pending;
}

function earningsReady(symbol, fromDay, toDay) {
  const hit = earningsCache.get(symbol);
  return !!hit && hit.from <= fromDay && hit.to >= toDay;
}

async function loadEarningsRange(symbol, fromDay, toDay) {
  let hit = earningsCache.get(symbol);
  const requests = [];
  if (!hit) {
    requests.push([fromDay, toDay]);
    hit = { from: fromDay, to: toDay, events: [] };
  } else {
    if (fromDay < hit.from) requests.push([fromDay, hit.from - 1]);
    if (toDay > hit.to) requests.push([hit.to + 1, toDay]);
  }
  for (const [a, b] of requests) {
    if (a > b) continue;
    const q = new URLSearchParams({ symbol, from: isoDay(a), to: isoDay(b) });
    const r = await fetch(apiUrl(`api/trading/earnings?${q}`));
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    const map = new Map(hit.events.map((e) => [`${e.date}|${e.when || ''}|${e.act ?? ''}|${e.est ?? ''}`, e]));
    for (const e of data.events || []) map.set(`${e.date}|${e.when || ''}|${e.act ?? ''}|${e.est ?? ''}`, e);
    hit = { from: Math.min(hit.from, a), to: Math.max(hit.to, b), events: [...map.values()].sort((x, y) => x.t - y.t) };
  }
  cachePut(earningsCache, symbol, hit);
  return hit.events.filter((e) => {
    const d = dayNumber(e.date);
    return d >= fromDay && d <= toDay;
  });
}

async function earningsRange(symbol, fromDay, toDay) {
  const key = `${symbol}|${fromDay}|${toDay}`;
  let pending = earningsPending.get(key);
  if (!pending) {
    pending = loadEarningsRange(symbol, fromDay, toDay)
      .finally(() => earningsPending.delete(key));
    earningsPending.set(key, pending);
  }
  return pending;
}

/**
 * Warms the exact caches TradingHud.load() will read for the next stock. No DOM, primitives or
 * subscriptions are created here; disabled HUD/earnings features stay completely idle.
 */
export async function prefetchTradingData(symbol, firstBar) {
  if (!symbol || !firstBar || (!tradingSettings.tradingHud && !tradingSettings.earningsEvents)
    || (await dataMode()) !== 'server') return;
  const today = Math.floor(Date.now() / 86400000);
  const { fromDay, toDay } = earningsWindow(firstBar, today);
  await Promise.all([
    tradingSettings.tradingHud ? snapshot(symbol).catch(() => null) : Promise.resolve(null),
    tradingSettings.earningsEvents ? earningsRange(symbol, fromDay, toDay).catch(() => null) : Promise.resolve(null),
  ]);
}

export class TradingHud {
  constructor(view) {
    this.view = view;
    this.gen = 0;
    this.symbol = null;
    this.snapshot = null;
    this.replayAdr = null;
    this.replayAdrKey = null;
    this.replayAdrPending = null;
    this.replayAdrDate = null;
    this.events = [];
    this.earnings = new EarningsEvents(view);
    this.earningsAttached = false;
    this.hoveredMarker = null;
    this.openEventId = null;
    this.mainSeries = null;
    this.lastHudHtml = '';
    this.lastLiveRender = 0;

    this.el = document.createElement('div');
    this.el.className = 'trading-hud';
    this.el.hidden = true;
    view.q('.lg-ohlc').after(this.el);

    this.pop = document.createElement('div');
    this.pop.className = 'earnings-pop';
    this.pop.hidden = true;
    view.el.append(this.pop);

    this.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-earnings]');
      if (!b || !this.nextEarning) return;
      const r = b.getBoundingClientRect(), host = view.el.getBoundingClientRect();
      this.toggleEvent(this.nextEarning, { x: r.left - host.left, y: r.bottom - host.top });
    });
    this.pop.addEventListener('click', (e) => {
      if (e.target.closest('[data-earnings-close]')) { this.closePopover(); return; }
      if (!e.target.closest('[data-open-news]')) return;
      this.closePopover();
      view.hooks.onOpenNews?.(view);
    });

    this.onMove = (param) => {
      const id = param?.hoveredObjectId;
      this.hoveredMarker = typeof id === 'string' && id.startsWith('earnings:') ? id : null;
    };
    this.onClick = (param) => {
      const id = param?.hoveredObjectId;
      const event = typeof id === 'string' ? this.earnings.event(id) : null;
      if (event) this.toggleEvent(event, param.point);
      else this.closePopover();
    };
    view.chart.subscribeCrosshairMove(this.onMove);
    view.chart.subscribeClick(this.onClick);
  }

  isMarkerHovered() { return !!this.hoveredMarker; }

  setMainSeries(series) {
    if (this.earningsAttached) {
      try { this.mainSeries?.detachPrimitive(this.earnings); } catch { /* series already gone */ }
    }
    this.mainSeries = series || null;
    this.earningsAttached = false;
    if (this.mainSeries && tradingSettings.earningsEvents) {
      this.mainSeries.attachPrimitive(this.earnings);
      this.earningsAttached = true;
    }
    this.applyMarkers();
  }

  prepare() {
    this.gen++;
    this.hoveredMarker = null;
    this.closePopover();
    this.earnings.setEvents([]);
    if (this.symbol && this.symbol !== this.view.ticker) {
      this.symbol = null;
      this.snapshot = null;
      this.replayAdr = null;
      this.replayAdrKey = null;
      this.replayAdrPending = null;
      this.replayAdrDate = null;
      this.events = [];
      this.nextEarning = null;
      this.lastHudHtml = '';
      this.el.hidden = true;
    }
  }

  clear() {
    this.gen++;
    this.symbol = null;
    this.snapshot = null;
    this.replayAdr = null;
    this.replayAdrKey = null;
    this.replayAdrPending = null;
    this.replayAdrDate = null;
    this.events = [];
    this.nextEarning = null;
    this.lastHudHtml = '';
    this.earnings.setEvents([]);
    this.el.hidden = true;
    this.closePopover();
  }

  eligible() {
    return this.view.source === 'YAHOO' && this.view.meta?.type === 'EQUITY';
  }

  async load() {
    const gen = ++this.gen;
    if (!this.eligible() || (!tradingSettings.tradingHud && !tradingSettings.earningsEvents) || (await dataMode()) !== 'server') {
      if (gen === this.gen) this.clear();
      return;
    }
    const symbol = this.view.ticker;
    const first = this.view.bars[0], last = this.view.lastBar;
    if (!first || !last) return;
    const replay = !!this.view.replay;
    const today = Math.floor(Date.now() / 86400000);
    const { fromDay, toDay } = earningsWindow(first, today);

    // Cold auxiliary data waits so it never competes with chart switching. One-ahead prefetch
    // fills these same caches; when both are ready, render the HUD/earnings immediately.
    const ready = (!tradingSettings.tradingHud || replay || snapshotReady(symbol))
      && (!tradingSettings.earningsEvents || earningsReady(symbol, fromDay, toDay));
    if (!ready) {
      await new Promise((resolve) => setTimeout(resolve, AUX_LOAD_DELAY));
      if (gen !== this.gen || symbol !== this.view.ticker) return;
    }

    const [snap, events] = await Promise.all([
      tradingSettings.tradingHud && !replay ? snapshot(symbol).catch(() => null) : Promise.resolve(null),
      tradingSettings.earningsEvents ? earningsRange(symbol, fromDay, toDay).catch(() => []) : Promise.resolve([]),
    ]);
    if (gen !== this.gen || symbol !== this.view.ticker) return;
    this.symbol = symbol;
    this.snapshot = snap;
    this.events = events;
    if (replay) this.loadReplayAdr();
    this.renderHud();
    this.applyMarkers();
  }

  async onHistoryChanged() {
    if (!this.eligible() || !tradingSettings.earningsEvents || !this.view.bars.length
      || this.symbol !== this.view.ticker) return;
    const gen = this.gen;
    const symbol = this.view.ticker;
    const today = Math.floor(Date.now() / 86400000);
    const { fromDay, toDay } = earningsWindow(this.view.bars[0], today);
    const events = await earningsRange(symbol, fromDay, toDay).catch(() => null);
    if (!events || gen !== this.gen || symbol !== this.view.ticker) return;
    this.events = events;
    this.renderHud();
    this.applyMarkers();
  }

  updateLive() {
    if (!tradingSettings.tradingHud || this.el.hidden) return;
    const now = performance.now();
    if (now - this.lastLiveRender < HUD_LIVE_MS) return;
    this.lastLiveRender = now;
    if (this.view.replay) this.loadReplayAdr();
    this.renderHud();
  }

  replayAdrInput() {
    const last = this.view.lastBar;
    if (!last) return null;
    const zone = this.view.meta?.exchangeTz || 'UTC';
    const instant = (bar) => Number.isFinite(bar?.utcTime) ? bar.utcTime : this.view.utcAt(bar.time);
    const lastUtc = instant(last);
    const date = dateInZone(new Date(lastUtc * 1000), zone);

    if (this.view.tf.daily) return { date, high: last.high, low: last.low };

    const open = this.view.meta?.regularSessionOpen;
    const close = this.view.meta?.regularSessionClose;
    let high = -Infinity, low = Infinity;
    for (let i = this.view.bars.length - 1; i >= 0; i--) {
      const bar = this.view.bars[i], utc = instant(bar);
      if (dateInZone(new Date(utc * 1000), zone) !== date) break;
      if (Number.isFinite(open) && Number.isFinite(close)) {
        const sec = secondsInZone(utc, zone);
        const regular = open <= close ? sec >= open && sec < close : sec >= open || sec < close;
        if (!regular) continue;
      }
      high = Math.max(high, bar.high);
      low = Math.min(low, bar.low);
    }
    return {
      date,
      high: Number.isFinite(high) ? high : null,
      low: Number.isFinite(low) ? low : null,
    };
  }

  async loadReplayAdr() {
    if (!this.view.replay || !tradingSettings.tradingHud || !this.eligible()) return;
    const input = this.replayAdrInput();
    if (!input) return;
    const symbol = this.view.ticker;
    const key = `${symbol}|${input.date}|${input.high ?? ''}|${input.low ?? ''}`;
    if (key === this.replayAdrKey || key === this.replayAdrPending) return;

    if (this.replayAdrDate !== input.date) {
      this.replayAdr = null;
      this.replayAdrDate = input.date;
    }
    this.replayAdrPending = key;
    const gen = this.gen;
    try {
      const q = new URLSearchParams({ symbol, date: input.date });
      if (Number.isFinite(input.high) && Number.isFinite(input.low) && input.low > 0) {
        q.set('high', String(input.high));
        q.set('low', String(input.low));
      }
      const r = await fetch(apiUrl(`api/trading/adr?${q}`));
      const data = await r.json();
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      if (gen !== this.gen || !this.view.replay || symbol !== this.view.ticker || this.replayAdrPending !== key) return;
      this.replayAdr = Number.isFinite(data.adr) ? data.adr : null;
      this.replayAdrKey = key;
      this.renderHud();
    } catch { /* keep the HUD usable when the auxiliary ADR request fails */ }
    finally {
      if (this.replayAdrPending === key) this.replayAdrPending = null;
    }
  }

  onReplayStart() {
    this.replayAdr = null;
    this.replayAdrKey = null;
    this.replayAdrPending = null;
    this.replayAdrDate = null;
    this.loadReplayAdr();
    this.renderHud();
  }

  liveLod() {
    const p = this.view.lastBar?.close ?? this.snapshot?.price;
    let low = this.view.replay ? null : this.snapshot?.dayLow;
    if (this.view.lastBar && this.view.tf.sec <= DAY) {
      const today = barDay(this.view.lastBar);
      let chartLow = Infinity;
      for (let i = this.view.bars.length - 1; i >= 0 && barDay(this.view.bars[i]) === today; i--) {
        chartLow = Math.min(chartLow, this.view.bars[i].low);
      }
      if (Number.isFinite(chartLow)) low = Number.isFinite(low) ? Math.min(low, chartLow) : chartLow;
    }
    if (!Number.isFinite(p) || !Number.isFinite(low) || low <= 0) return null;
    return Math.max(0, (p / Math.min(low, p) - 1) * 100);
  }

  snapshotEarning() {
    const raw = this.snapshot?.earnings;
    const at = eventAt(raw?.t, this.view.meta?.exchangeTz);
    if (!at) return null;
    return {
      t: raw.t, date: at.date, s: this.view.ticker, n: '', when: at.when,
      est: null, act: null, surprise: null,
      // Unknown is treated conservatively as an estimate; only Yahoo's explicit false removes the label.
      estimated: raw.estimated !== false,
    };
  }

  upcoming() {
    if (!tradingSettings.earningsEvents) return null;
    const today = this.view.replay && this.view.lastBar
      ? barDay(this.view.lastBar) : dayNumber(dateInZone(new Date(), this.view.meta?.exchangeTz));
    const calendar = this.events.find((e) => dayNumber(e.date) >= today) || null;
    const quote = this.view.replay ? null : this.snapshotEarning();
    if (quote && dayNumber(quote.date) >= today) {
      if (calendar?.date === quote.date) {
        return {
          ...calendar,
          when: calendar.when && calendar.when !== 'tbd' ? calendar.when : quote.when,
          estimated: quote.estimated,
        };
      }
      return quote;
    }
    return calendar;
  }

  renderHud() {
    if (!tradingSettings.tradingHud || !this.eligible()) {
      this.el.hidden = true;
      this.lastHudHtml = '';
      return;
    }
    this.el.hidden = false;
    const s = this.view.replay ? {} : (this.snapshot || {});
    const adrValue = this.view.replay ? this.replayAdr : s.adr;
    const adrText = Number.isFinite(adrValue) ? `${adrValue.toFixed(1)}%` : '—';
    const lod = this.liveLod();
    const parts = [
      `<span>ADR20 <b>${adrText}</b></span>`,
      `<span>LoD <b>${Number.isFinite(lod) ? `${lod.toFixed(1)}%` : '—'}</b></span>`,
      `<span>MCap <b>${cap(s.marketCap)}</b></span>`,
    ];
    this.nextEarning = this.upcoming();
    if (this.nextEarning) {
      const today = this.view.replay && this.view.lastBar
        ? barDay(this.view.lastBar) : dayNumber(dateInZone(new Date(), this.view.meta?.exchangeTz));
      const d = dayNumber(this.nextEarning.date), delta = d - today;
      const date = delta === 0 ? 'today' : delta === 1 ? 'tomorrow'
        : new Date(`${this.nextEarning.date}T12:00:00Z`).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
      const estimated = this.nextEarning.estimated ? ' est.' : '';
      parts.push(`<button type="button" data-earnings>Earnings ${esc(date)} · ${whenLabel(this.nextEarning.when)}${estimated}</button>`);
    } else if (tradingSettings.earningsEvents) {
      parts.push('<span>Earnings <b>—</b></span>');
    }
    const html = parts.join('');
    if (html !== this.lastHudHtml) {
      this.el.innerHTML = html;
      this.lastHudHtml = html;
    }
  }

  applyMarkers() {
    this.earnings.setEnabled(tradingSettings.earningsEvents && this.eligible() && this.view.tf.sec <= DAY);
    this.earnings.setEvents(this.events);
  }

  toggleEvent(event, point) {
    const id = this.earnings.id(event);
    if (!this.pop.hidden && this.openEventId === id) { this.closePopover(); return; }
    this.openEvent(event, point);
  }

  openEvent(event, point) {
    const report = new Date(`${event.date}T12:00:00Z`).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' });
    const reaction = event.reactionDate && event.reactionDate !== event.date
      ? new Date(`${event.reactionDate}T12:00:00Z`).toLocaleDateString(locale, { month: 'short', day: 'numeric' }) : null;
    const surpriseClass = event.surprise > 0 ? 'up' : event.surprise < 0 ? 'down' : '';
    const today = Math.floor(Date.now() / 86400000);
    const eventDay = dayNumber(event.date);
    const reported = event.act != null || event.surprise != null || eventDay < today;
    const recent = reported && eventDay >= today - 7 && eventDay <= today;
    this.openEventId = this.earnings.id(event);
    this.pop.innerHTML = `
      <div class="earnings-pop-title"><b>Earnings</b><span><span class="earnings-pop-time">${esc(whenLabel(event.when))}</span><button type="button" class="earnings-pop-close" data-earnings-close aria-label="Close">×</button></span></div>
      <div class="earnings-pop-row"><span>${reported ? 'Reported' : 'Scheduled'}</span><b>${esc(report)} · ${esc(whenLong(event.when))}</b></div>
      ${event.estimated ? '<div class="earnings-pop-row"><span>Status</span><b>Yahoo estimate</b></div>' : ''}
      ${reaction ? `<div class="earnings-pop-row"><span>Reaction bar</span><b>${esc(reaction)}</b></div>` : ''}
      <div class="earnings-pop-row"><span>EPS</span><b>${event.act ?? '—'}</b></div>
      <div class="earnings-pop-row"><span>Estimate</span><b>${event.est ?? '—'}</b></div>
      <div class="earnings-pop-row"><span>Surprise</span><b class="${surpriseClass}">${pct(event.surprise)}</b></div>
      ${recent && this.view.hooks.onOpenNews ? '<div class="earnings-pop-actions"><button type="button" data-open-news>Open News</button></div>' : ''}`;
    this.pop.hidden = false;
    const w = 250, h = this.pop.offsetHeight || 150;
    const x = Math.max(8, Math.min(this.view.el.clientWidth - w - 8, (point?.x ?? 16) + 8));
    const py = point?.y ?? 20;
    const y = py > this.view.el.clientHeight / 2
      ? Math.max(8, py - h - 12)
      : Math.min(this.view.el.clientHeight - h - 8, py + 12);
    this.pop.style.left = `${x}px`;
    this.pop.style.top = `${y}px`;
  }

  closePopover() { this.pop.hidden = true; this.openEventId = null; }

  destroy() {
    this.gen++;
    if (this.earningsAttached) {
      try { this.mainSeries?.detachPrimitive(this.earnings); } catch { /* gone */ }
    }
    try { this.view.chart.unsubscribeCrosshairMove(this.onMove); } catch { /* gone */ }
    try { this.view.chart.unsubscribeClick(this.onClick); } catch { /* gone */ }
    this.el.remove();
    this.pop.remove();
  }
}
