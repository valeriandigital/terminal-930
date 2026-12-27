// Stock screener panel: ready-made ideas (gainers, unusual volume, breakouts, oversold...),
// filters, a sortable table with signal tags, and market insights, for the US or another stock
// market. Data comes from the server's /api/screener?market= (lib/screener.mjs); clicking a row
// opens it on the active chart.

import { apiUrl, dataMode } from './env.js';
import { $, esc, store, formatVolume, fixed, copyText } from './util.js';
import { t, locale } from './i18n.js';
import { appZone, instantText } from './time-display.js';
import { groupName as sectorName, MARKETS as HEATMAP_MARKETS, tileCode } from './heatmap.js';
import { replayScreenerSnapshot, replayScreenerSpec } from './replay-market.js';

/** Markets: the heatmap's stock markets ('us' is every US-listed stock; the others, a market's largest companies). */
export const MARKETS = HEATMAP_MARKETS.filter(([k]) => k !== 'crypto');
const marketName = (id) => MARKETS.find(([k]) => k === id)?.[1] || id;
// The US list holds every listed stock, so it starts at sizeable, traded ones; the other lists are already the largest.
const marketDefaults = (id) => (id === 'us' ? { cap: 2e9, vol: 5e5 } : { cap: 0, vol: 0 });

const has = (r, ...tags) => tags.some((g) => r.sig.includes(g));
const between = (v, lo, hi) => v != null && v >= lo && v <= hi;

/** Ready-made screens. sort: [column, direction] (-1 = largest first). */
export const IDEAS = [
  { id: 'gainers', label: t('sc.idea.gainers'), hint: t('sc.idea.gainersHint'), filter: (r) => r.c > 0, sort: ['c', -1] },
  { id: 'losers', label: t('sc.idea.losers'), hint: t('sc.idea.losersHint'), filter: (r) => r.c < 0, sort: ['c', 1] },
  { id: 'unusual', label: t('sc.idea.unusual'), hint: t('sc.idea.unusualHint'), filter: (r) => r.rv >= 2, sort: ['rv', -1] },
  { id: 'highs', label: t('sc.idea.highs'), hint: t('sc.idea.highsHint'), filter: (r) => has(r, 'new-high', 'breakout'), sort: ['c', -1] },
  { id: 'lows', label: t('sc.idea.lows'), hint: t('sc.idea.lowsHint'), filter: (r) => has(r, 'new-low', 'breakdown'), sort: ['c', 1] },
  { id: 'uptrend', label: t('sc.idea.uptrend'), hint: t('sc.idea.uptrendHint'), filter: (r) => has(r, 'uptrend') && between(r.rsi, 50, 70), sort: ['r1m', -1] },
  { id: 'downtrend', label: t('sc.idea.downtrend'), hint: t('sc.idea.downtrendHint'), filter: (r) => has(r, 'downtrend'), sort: ['r1m', 1] },
  { id: 'oversold', label: t('sc.idea.oversold'), hint: t('sc.idea.oversoldHint'), filter: (r) => has(r, 'oversold'), sort: ['rsi', 1] },
  { id: 'overbought', label: t('sc.idea.overbought'), hint: t('sc.idea.overboughtHint'), filter: (r) => has(r, 'overbought'), sort: ['rsi', -1] },
  { id: 'gaps', label: t('sc.idea.gaps'), hint: t('sc.idea.gapsHint'), filter: (r) => has(r, 'gap-up', 'gap-down'), sort: ['gapAbs', -1] },
  { id: 'crosses', label: t('sc.idea.crosses'), hint: t('sc.idea.crossesHint'), filter: (r) => has(r, 'golden-cross', 'death-cross'), sort: ['d50', -1] },
  { id: 'earnings', label: t('sc.idea.earnings'), hint: t('sc.idea.earningsHint'), filter: (r) => has(r, 'earnings'), sort: ['er', 1] },
  { id: 'premarket', label: t('sc.momentum.premarket'), hint: t('sc.momentum.premarketHint'), filter: (r) => Number.isFinite(r.pre), sort: ['pre', -1] },
  { id: 'all', label: t('sc.idea.all'), hint: t('sc.idea.allHint'), filter: () => true, sort: ['m', -1] },
];

const CAPS = [[0, t('sc.anySize')], [1e8, '≥ $100M'], [3e8, '≥ $300M'], [2e9, '≥ $2B'], [1e10, '≥ $10B'], [2e11, '≥ $200B']];
const VOLS = [[0, t('sc.anyVolume')], [1e5, t('sc.volPerDay', { v: '100K' })], [5e5, t('sc.volPerDay', { v: '500K' })],
  [1e6, t('sc.volPerDay', { v: '1M' })], [5e6, t('sc.volPerDay', { v: '5M' })]];

// Opt-in strategy fields; the original ideas keep their existing meanings.
const MOMENTUM_DEFAULTS = { turnoverMin: 0, turnoverPeriod: 'dv', emaRule: '', volatilityMin: 0, openMoveMin: 0, rank: '', strictVolume: false };
const NO_PRESET = { ...MOMENTUM_DEFAULTS, idea: 'all', cap: 0, vol: 0, adrMin: 0, priceMin: 0, sector: '' };
const LOW_RANKS = ['low1m', 'low3m', 'low6m'];
const RANKS = ['r1m', 'r3m', 'r6m', ...LOW_RANKS];
const PRESET_BASE = { ...MOMENTUM_DEFAULTS, idea: 'all', market: 'us', cap: 1e8, vol: 0, strictVolume: true, adrMin: 0, priceMin: 0, sector: '' };
const preset = (id, label, filters, sort) => ({ id, label, filters: { ...PRESET_BASE, ...filters }, sort });
export const PRESETS = [
  preset('luk-leader', 'Luk · Leader', { vol: 5e5, turnoverPeriod: 'dvWeek', turnoverMin: 300 }, ['perf1m', -1]),
  preset('luk-potent', 'Luk · Potent', { turnoverMin: 50, emaRule: '21-50', volatilityMin: 3.5, openMoveMin: 0.5 }, ['c', -1]),
  preset('luk-premarket', 'Luk · Premarket', { idea: 'premarket', vol: 5e5, turnoverMin: 50, volatilityMin: 3.5 }, ['pre', -1]),
  ...LOW_RANKS.map((rank, i) => preset(`qull-${i}`, `Qullamaggie · ${[1, 3, 6][i]}M`,
    { cap: 0, adrMin: 5, turnoverMin: 10, rank }, [rank, -1])),
];
export function availablePresets(replay) {
  return PRESETS.filter((p) => !replay || p.filters.idea !== 'premarket');
}

// Migrate unchanged old recipes; keep manual edits and ordinary return sorting.
function migratePreset(state, sort) {
  const idx = ['r1m', 'r3m', 'r6m'].indexOf(state.rank);
  const lowIdx = LOW_RANKS.indexOf(state.rank);
  const p = PRESETS.find(p => p.id === `qull-${idx >= 0 ? idx : lowIdx}`);
  const matches = (filters) => Object.entries(filters).every(([k, v]) => state[k] === v);
  if (p && sort?.[0] === state.rank && sort[1] === -1
    && matches({ ...p.filters, cap: 3e8, vol: 5e5, priceMin: 5, turnoverMin: 0, rank: state.rank })) {
    Object.assign(state, p.filters);
    return p.sort;
  }
  const leader = PRESETS[0];
  if (sort?.[0] === 'r1m' && sort[1] === -1 && matches({ ...leader.filters, turnoverPeriod: 'dv5' })) {
    Object.assign(state, leader.filters);
    return leader.sort;
  }
  if (state.turnoverPeriod === 'dv5') state.turnoverPeriod = 'dvWeek';
  return sort;
}

const COLUMNS = [
  ['s', t('common.symbol')], ['p', t('common.price')], ['c', t('common.changePct')], ['adr', 'ADR'], ['rv', t('sc.col.relVol')], ['v', t('common.volume')],
  ['m', t('sc.col.mktCap')], ['d50', t('sc.col.vs50')], ['d200', t('sc.col.vs200')], ['h52', t('sc.col.from52h')], ['rsi', 'RSI'],
  ['r1m', t('sc.col.r1m')], ['r3m', '3M'], ['r6m', '6M'],
  ['dv', 'DV 1D'], ['dvWeek', 'DV 1W'], ['dv20', 'Avg DV 20D'], ['volatilityWeek', 'Vol 1W'], ['fromOpen', 'From open'], ['pre', 'Premkt %'], ['sig', t('sc.col.signals')],
];

// Signal ids (from lib/screener.mjs) → [label in the UI language, tone].
const TAGS = {
  'new-high': [t('sc.tag.newHigh'), 'up'], breakout: [t('sc.tag.breakout'), 'up'], 'new-low': [t('sc.tag.newLow'), 'down'],
  breakdown: [t('sc.tag.breakdown'), 'down'], uptrend: [t('sc.tag.uptrend'), 'up'], downtrend: [t('sc.tag.downtrend'), 'down'],
  'golden-cross': [t('sc.tag.goldenCross'), 'up'], 'death-cross': [t('sc.tag.deathCross'), 'down'],
  oversold: [t('sc.idea.oversold'), 'info'], overbought: [t('sc.idea.overbought'), 'info'], 'unusual-volume': [t('common.volume'), 'info'],
  'gap-up': [t('sc.tag.gapUp'), 'up'], 'gap-down': [t('sc.tag.gapDown'), 'down'], earnings: [t('sc.tag.earnings'), 'info'],
};

const pct = (v, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${fixed(Math.abs(v), d)}%`);
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
export function fmtCap(m, cur = 'USD') {
  if (!m) return '—';
  if (cur !== 'USD') return new Intl.NumberFormat(locale, { style: 'currency', currency: cur, notation: 'compact', maximumFractionDigits: 1 }).format(m);
  if (m >= 1e12) return `$${fixed(m / 1e12, 2)}T`;
  if (m >= 1e9) return `$${fixed(m / 1e9, m >= 1e11 ? 0 : 1)}B`;
  return `$${(m / 1e6).toFixed(0)}M`;
}
const day = (ts) => new Date(ts * 1000).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short' });

function tag(r, id) {
  const [label, tone] = Object.hasOwn(TAGS, id) ? TAGS[id] : [id, 'info'];
  let text = label, title = '';
  if (id === 'unusual-volume') text = t('sc.tag.vol', { x: fixed(r.rv, 1) });
  if (id === 'gap-up' || id === 'gap-down') text = t('sc.tag.gap', { pct: pct(r.gap, 1) });
  if (id === 'earnings' && r.er) { text = t('sc.tag.earningsOn', { date: day(r.er) }); title = t('sc.tag.earningsTitle'); }
  if (id === 'golden-cross' || id === 'death-cross') title = r.cross?.daysAgo === 0 ? t('sc.tag.today') : t('sc.tag.sessionsAgo', { n: r.cross?.daysAgo });
  return `<span class="sc-tag ${tone}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
}

/**
 * Rows that pass an idea and the filters, sorted. Exported for tests. fx: dollars per unit of the
 * market caps' currency (the size filter is in dollars); null when unknown, which skips that filter.
 */
export function applyScreen(rows, { idea = 'gainers', cap = 0, vol = 0, adrMin = 0, sector = '', priceMin = 0, fx = 1,
  turnoverMin = 0, turnoverPeriod = 'dv', emaRule = '', volatilityMin = 0, openMoveMin = 0, rank = '', strictVolume = false } = {}, sort = null) {
  const def = IDEAS.find((x) => x.id === idea) || IDEAS[0];
  const [key, dir] = sort || def.sort;
  const val = (r) => (key === 'gapAbs' ? Math.abs(r.gap ?? 0) : key === 'sig' ? r.sig.length : r[key]);
  // Rank over the available market universe before applying the liquidity/ADR filters.
  // Missing history is not ranked, and a negative return is never a momentum leader.
  const ranked = RANKS.includes(rank)
    ? rows.filter((r) => Number.isFinite(r[rank])).sort((a, b) => b[rank] - a[rank]) : null;
  const cutoff = ranked?.[Math.ceil(ranked.length * 0.02) - 1]?.[rank];
  const above = (value, threshold) => Number.isFinite(value) && value >= threshold;
  const passes = (value, threshold) => Number.isFinite(value) && (strictVolume ? value > threshold : value >= threshold);
  const emaPass = (r) => emaRule === '21-50'
    ? above(r.p, r.ema21) && Number.isFinite(r.ema21) && Number.isFinite(r.ema50) && r.p > r.ema50
    : emaRule === 'leading' ? [r.ema9, r.ema21, r.ema50].every(Number.isFinite) && r.ema9 > r.ema21 && r.ema21 > r.ema50 : true;
  return rows
    .filter((r) => (!cap || fx == null || passes((r.m || 0) * fx, cap)) && (strictVolume ? (!vol || passes(r.av10, vol)) : ((r.av ?? r.v) || 0) >= vol)
      && (!adrMin || passes(r.adr, adrMin)) && (!sector || r.sec === sector) && (r.p || 0) >= priceMin && def.filter(r)
      && (!turnoverMin || passes(r[turnoverPeriod], turnoverMin * 1e6)) && emaPass(r)
      && (!volatilityMin || passes(r.volatilityWeek, volatilityMin))
      && (!openMoveMin || (Number.isFinite(r.fromOpen) && Math.abs(r.fromOpen) > openMoveMin))
      && (!ranked || (Number.isFinite(cutoff) && r[rank] > 0 && above(r[rank], cutoff))))
    .sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1; // missing values last, whatever the direction
      if (y == null) return -1;
      return typeof x === 'string' ? dir * x.localeCompare(y) : dir * (x - y);
    });
}

const ROWS = 300;
const REQUEST_TIMEOUT_MS = 180000;

export class Screener {
  constructor({ onPick, getActiveSymbol }) {
    this.onPick = onPick;
    this.getActiveSymbol = getActiveSymbol;
    this.replayPoint = null;
    this.replayRestore = null;
    this.replayResolution = store.get('screenerReplayResolution', '5m') === '1m' ? '1m' : '5m';
    this.el = $('#screener');
    this.resolutionEl = $('#sc-replay-resolution');
    this.resolutionEl.value = this.replayResolution;
    this.body = $('#sc-body');
    this.data = null;
    this.dataKey = null;
    this.request = null;
    this.loadStatusTimer = null;
    this.timer = null;
    this.selected = -1;
    this.shown = [];
    this.all = [];
    this.limit = ROWS; // rows drawn; "Show all" lifts it until the market or idea changes
    const saved = store.get('screener', {});
    this.state = { market: 'us', idea: 'gainers', cap: 2e9, vol: 5e5, adrMin: 0, sector: '', priceMin: 0, ...MOMENTUM_DEFAULTS, ...saved };
    if (!MARKETS.some(([k]) => k === this.state.market)) this.state.market = 'us';
    this.sort = migratePreset(this.state, this.state.sort || null); // column clicked by the user (else the idea's own order)

    this.el.querySelector('#sc-close').addEventListener('click', () => this.close());
    this.resolutionEl.addEventListener('change', () => this.setReplayResolution(this.resolutionEl.value));
    this.el.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('change', (e) => this.onChange(e));
    this.el.addEventListener('keydown', (e) => this.onKey(e));
    const handle = this.el.querySelector('.ed-resize');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const move = (ev) => this.setHeight(window.innerHeight - ev.clientY - 28);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.dispatchEvent(new Event('resize')); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    this.setHeight(store.get('screenerHeight', 430), false);
    this.renderSub();
  }

  /** The title bar's note: which market, and how to use the table. */
  renderSub() {
    const sub = this.el.querySelector('.sc-sub');
    const m = this.state.market;
    if (!sub) return;

    this.resolutionEl.hidden = !(this.replayPoint?.mode === 'intraday' && m === 'us');
    this.resolutionEl.value = this.replayResolution;

    if (this.replayPoint && m === 'us') {
      const date = this.data?.snapshotDate || this.replayPoint.date || '';
      const at = this.data?.snapshotAt;
      const stamp = Number.isFinite(at)
        ? `${date} ${instantText(at * 1000, 'America/New_York', locale)}`.trim()
        : date;
      sub.textContent = stamp ? `${t('app.status.replay')} · ${stamp}` : t('app.status.replay');
      return;
    }
    sub.textContent = m === 'us' ? t('app.sc.sub') : `${marketName(m)} · ${t('sc.subHint')}`;
  }

  showScanning() {
    const m = this.state.market;
    const status = this.el.querySelector('.sc-updated');
    status.title = status.textContent = '';
    this.body.innerHTML = m === 'us'
      ? `<div class="st-empty"><b>${t('sc.scanning')}</b><span>${t('sc.scanningBody')}</span></div>`
      : `<div class="st-empty"><b>${esc(marketName(m))}</b><span>${esc(t('hm.loadingMarket', { market: marketName(m) }))}</span></div>`;
  }

  stopLoadStatus() {
    clearInterval(this.loadStatusTimer);
    this.loadStatusTimer = null;
    for (const el of this.el.querySelectorAll('.sc-loading')) el.classList.remove('sc-loading');
  }

  showLoadStatus(request) {
    this.stopLoadStatus();
    const paint = () => {
      if (this.request !== request || !this.isOpen) return;
      const seconds = Math.max(0, Math.floor((Date.now() - request.started) / 1000));
      const point = this.replayPoint;
      const target = point
        ? point.mode === 'intraday'
          ? `${this.replayResolution} · ${point.date} · ${instantText(point.at * 1000, 'America/New_York', locale)}`
          : point.date
        : '';
      const status = this.data ? this.el.querySelector('.sc-updated') : this.body.querySelector('.st-empty span');
      if (status) {
        status.textContent = [this.data ? t('sc.scanning') : t('sc.scanningBody'), target, seconds ? `${seconds}s` : ''].filter(Boolean).join(' · ');
        status.title = status.textContent;
        status.classList.add('sc-loading');
      }
    };
    paint();
    this.loadStatusTimer = setInterval(paint, 1000);
  }

  abortLoad(reason = 'superseded') {
    const request = this.request;
    if (!request) return;
    request.cancelled = reason;
    request.controller.abort();
    if (this.request === request) this.request = null;
    this.stopLoadStatus();
  }

  get isOpen() { return !this.el.hidden; }

  setHeight(h, save = true) {
    const height = Math.round(Math.max(220, Math.min(window.innerHeight * 0.85, h)));
    this.el.style.height = `${height}px`;
    if (save) store.set('screenerHeight', height);
  }

  async open() {
    this.el.hidden = false;
    document.body.classList.add('screener-open');
    window.dispatchEvent(new Event('resize'));
    if ((await dataMode()) !== 'server') {
      this.body.innerHTML = `<div class="st-empty"><b>${t('sc.desktopOnly')}</b>
        <span>${t('sc.desktopOnlyBody')}</span></div>`;
      return;
    }
    if (!this.data) this.showScanning();
    this.load();
  }

  close() {
    this.el.hidden = true;
    document.body.classList.remove('screener-open');
    clearTimeout(this.timer);
    this.abortLoad('closed');
    window.dispatchEvent(new Event('resize'));
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }

  replayKey(point = this.replayPoint) {
    return replayScreenerSpec(point, this.replayResolution)?.key || null;
  }

  replayRequest(point = this.replayPoint) {
    return replayScreenerSpec(point, this.replayResolution);
  }

  setReplayResolution(value) {
    const next = value === '1m' ? '1m' : '5m';
    if (next === this.replayResolution) return;
    this.replayResolution = next;
    store.set('screenerReplayResolution', next);
    this.resolutionEl.value = next;
    if (this.replayPoint?.mode !== 'intraday') return;

    this.selected = -1;
    this.limit = ROWS;
    this.renderSub();
    if (this.isOpen) {
      if (!this.data) this.showScanning();
      this.load();
    }
  }

  setReplayPoint(point) {
    const next = point?.mode === 'eod' && point.date
      ? point
      : point?.mode === 'intraday' && point.date && Number.isFinite(point.at) && Number.isFinite(point.sec)
        ? point : null;
    const oldKey = this.replayKey(this.replayPoint);

    if (next && !this.replayPoint) {
      this.replayRestore = { state: { ...this.state }, sort: this.sort };
      const saved = store.get('screenerReplayFilters', null);
      if (saved) {
        this.state = { ...this.state, ...MOMENTUM_DEFAULTS, ...saved, market: 'us' };
        this.sort = migratePreset(this.state, saved.sort || null);
      } else if (this.state.market !== 'us') {
        Object.assign(this.state, MOMENTUM_DEFAULTS, { market: 'us', sector: '', priceMin: 0 }, marketDefaults('us'));
        this.sort = null;
      }
    }

    this.replayPoint = next;
    if (next && ['earnings', 'premarket'].includes(this.state.idea)) {
      this.state.idea = 'gainers';
      Object.assign(this.state, MOMENTUM_DEFAULTS);
      this.sort = null;
    }
    if (next && this.sort?.[0] === 'pre') this.sort = null;
    if (!next && this.replayRestore) {
      this.state = this.replayRestore.state;
      this.sort = this.replayRestore.sort;
      this.replayRestore = null;
    }

    const newKey = this.replayKey(next);
    this.renderSub();
    if (oldKey === newKey) return;

    const preserveReplay = !!next && !!this.data?.replay;
    if (!preserveReplay) {
      this.data = null;
      this.dataKey = null;
    }
    this.selected = -1;
    this.limit = ROWS;
    if (this.isOpen) {
      if (!this.data) this.showScanning();
      this.load();
    }
  }

  async load() {
    clearTimeout(this.timer);
    if (!this.isOpen) return;

    const market = this.state.market;
    const spec = market === 'us' ? this.replayRequest() : null;
    const sourceKey = spec ? `replay:${spec.key}` : `live:${market}`;
    const currentKey = () => {
      const cur = this.state.market === 'us' ? this.replayRequest() : null;
      return cur ? `replay:${cur.key}` : `live:${this.state.market}`;
    };

    // Replay snapshots are immutable. Reopening the panel at the same point should use the table
    // already on screen instead of issuing another whole-market request.
    if (spec && this.dataKey === sourceKey) {
      // A failed/superseded update may have replaced only the status text. Restore the immutable
      // cached snapshot without touching the network.
      this.renderSub();
      this.render();
      return;
    }
    if (this.request?.key === sourceKey) return this.request.promise;

    // A changed replay point/resolution or live/replay switch makes the old request useless.
    // Abort it immediately instead of blocking every newer request behind one slow network call.
    this.abortLoad('superseded');
    const controller = new AbortController();
    const request = {
      key: sourceKey,
      controller,
      cancelled: null,
      timedOut: false,
      started: Date.now(),
      promise: null,
    };
    this.request = request;

    if (!this.data) this.showScanning();
    this.showLoadStatus(request);

    const timeout = setTimeout(() => {
      if (this.request !== request) return;
      request.timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    request.promise = (async () => {
      try {
        let j;
        if (spec) {
          j = await replayScreenerSnapshot(this.replayPoint, this.replayResolution, { signal: controller.signal });
        } else {
          const r = await fetch(apiUrl(`api/screener?market=${encodeURIComponent(market)}`), { signal: controller.signal });
          j = await r.json();
          if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
        }

        if (request.cancelled || this.request !== request || sourceKey !== currentKey()) return;

        this.data = j;
        this.dataKey = sourceKey;
        this.renderSub();
        this.render();
      } catch (e) {
        if (request.cancelled || this.request !== request || sourceKey !== currentKey()) return;
        const message = request.timedOut ? `${t('sc.loadError')} · ${Math.round(REQUEST_TIMEOUT_MS / 1000)}s` : (e.message || String(e));
        if (!this.data) {
          this.body.innerHTML = `<div class="st-empty"><b>${t('sc.loadError')}</b><span>${esc(message)}</span></div>`;
        } else {
          const status = this.el.querySelector('.sc-updated');
          if (status) status.title = status.textContent = message;
        }
      } finally {
        clearTimeout(timeout);
        if (this.request === request) {
          this.request = null;
          this.stopLoadStatus();
        }
      }

      if (!this.isOpen || request.cancelled) return;
      if (sourceKey !== currentKey()) {
        this.load();
        return;
      }
      if (spec) return;

      const busy = this.data && (this.data.tech.done < this.data.tech.total || this.data.adrBusy);
      this.timer = setTimeout(() => this.load(), busy ? 15000 : 60000);
    })();

    return request.promise;
  }

  save() {
    const state = { ...this.state, sort: this.sort };
    if (this.replayPoint) store.set('screenerReplayFilters', state);
    else store.set('screener', state);
  }

  onChange(e) {
    const k = e.target.dataset?.f;
    if (!k) return;
    if (k === 'preset') {
      if (e.target.value === 'none') {
        Object.assign(this.state, NO_PRESET);
        this.sort = null; this.limit = ROWS; this.selected = -1; this.save(); this.render();
        return;
      }
      const p = availablePresets(!!this.replayPoint).find((p) => p.id === e.target.value);
      if (!p || this.state.market !== 'us') { this.render(); return; }
      Object.assign(this.state, p.filters);
      this.sort = p.sort;
      this.limit = ROWS; this.selected = -1; this.save(); this.render();
      return;
    }
    if (k === 'market') {
      const m = e.target.value;
      Object.assign(this.state, MOMENTUM_DEFAULTS, { market: m, sector: '', priceMin: 0, idea: this.state.idea === 'premarket' ? 'gainers' : this.state.idea }, marketDefaults(m));
      this.sort = null;
      this.save();
      this.limit = ROWS;
      this.selected = -1;
      this.data = null;
      this.dataKey = null;
      this.renderSub();
      this.showScanning();
      this.load();
      return;
    }
    this.state[k] = ['sector', 'turnoverPeriod', 'emaRule', 'rank'].includes(k) ? e.target.value : Math.max(0, Number(e.target.value) || 0);
    this.save();
    this.selected = -1;
    this.render();
  }

  onClick(e) {
    if (e.target.closest('[data-advanced]')) {
      this.advancedOpen = !this.advancedOpen;
      this.render();
      return;
    }
    const idea = e.target.closest('[data-idea]');
    if (idea) {
      this.state.idea = idea.dataset.idea; Object.assign(this.state, MOMENTUM_DEFAULTS); this.sort = null; this.limit = ROWS; this.selected = -1;
      this.save(); this.render(); return;
    }
    const sector = e.target.closest('[data-sector]');
    if (sector) { this.state.sector = this.state.sector === sector.dataset.sector ? '' : sector.dataset.sector; this.save(); this.render(); return; }
    if (e.target.closest('[data-more]')) { this.limit = Infinity; this.render(); return; }
    const copy = e.target.closest('[data-copy]');
    if (copy) { this.copySymbols(copy); return; }
    const th = e.target.closest('[data-sort]');
    if (th) {
      const key = th.dataset.sort;
      const cur = this.sort || IDEAS.find((x) => x.id === this.state.idea).sort;
      this.sort = [key, cur[0] === key ? -cur[1] : key === 's' || key === 'sec' ? 1 : -1];
      this.save(); this.render();
      return;
    }
    const row = e.target.closest('[data-row]');
    if (row) this.pick(Number(row.dataset.row));
  }

  /** Copies every match's symbol (not just the drawn rows), one per line. */
  async copySymbols(btn) {
    const list = this.all.map((r) => r.s);
    if (!list.length) return;
    if (!(await copyText(list.join('\n'), btn))) return;
    btn.textContent = t('sc.copied', { n: list.length.toLocaleString(locale) });
    clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => { if (btn.isConnected) btn.textContent = t('sc.copy'); }, 1500);
  }

  onKey(e) {
    if (!e.target.closest('.sc-table-wrap') || !this.shown.length) return;
    const space = e.code === 'Space' && !e.altKey && !e.metaKey && (!e.ctrlKey || !e.shiftKey);
    const arrow = (e.key === 'ArrowDown' || e.key === 'ArrowUp')
      && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
    if (!space && !arrow) return;
    e.preventDefault();
    e.stopPropagation();
    const delta = space ? ((e.ctrlKey || e.shiftKey) ? -1 : 1) : (e.key === 'ArrowDown' ? 1 : -1);
    const next = Math.max(0, Math.min(this.shown.length - 1, this.selected + delta));
    this.pick(next);
  }

  pick(i) {
    const r = this.shown[i];
    if (!r) return;
    this.selected = i;
    this.body.querySelectorAll('[data-row]').forEach((el) => el.classList.toggle('active', Number(el.dataset.row) === i));
    this.body.querySelector(`[data-row="${i}"]`)?.scrollIntoView({ block: 'nearest' });
    // Holding an arrow key flips through rows quickly; load the chart once it settles.
    clearTimeout(this.pickTimer);
    const next = this.shown[i + 1];
    this.pickTimer = setTimeout(() => this.onPick(`YAHOO:${r.s}`, next ? `YAHOO:${next.s}` : null), 120);
  }

  render() {
    const d = this.data;
    if (!d || !this.isOpen) return;
    const st = this.state;
    const us = st.market === 'us';
    const ideas = IDEAS.filter((x) => !(d.replay && x.id === 'earnings') && !(x.id === 'premarket' && (!us || d.replay)));
    const columns = COLUMNS.filter(([key]) => (us || !['dv', 'dvWeek', 'dv20', 'volatilityWeek', 'fromOpen', 'pre'].includes(key)) && !(d.replay && key === 'pre'));
    const all = applyScreen(d.rows, { ...st, fx: d.replay ? null : d.fx === undefined ? 1 : d.fx }, this.sort);
    const capCur = d.capCur || 'USD';
    this.all = all;
    this.shown = all.slice(0, this.limit);
    const sort = this.sort || IDEAS.find((x) => x.id === st.idea).sort;
    const presets = availablePresets(d.replay);
    // Show one low-growth column when relevant, without widening the normal table.
    const lowKey = LOW_RANKS.includes(st.rank) ? st.rank : LOW_RANKS.includes(sort[0]) ? sort[0] : null;
    if (us && lowKey) columns.splice(columns.findIndex(([k]) => k === 'r1m'), 0,
      [lowKey, `From low ${[1, 3, 6][LOW_RANKS.indexOf(lowKey)]}M`]);
    if (us && (sort[0] === 'perf1m' || st.turnoverPeriod === 'dvWeek')) columns.splice(columns.findIndex(([k]) => k === 'r1m'), 0, ['perf1m', 'Perf 1M']);
    const activePreset = presets.find((p) => Object.entries(p.filters).every(([k, v]) => (d.replay && k === 'cap') || st[k] === v)
      && p.sort[0] === sort[0] && p.sort[1] === sort[1]);
    const neutral = Object.entries(NO_PRESET).every(([k, v]) => (d.replay && k === 'cap') || st[k] === v)
      && !this.sort;
    const presetValue = activePreset?.id || (neutral ? 'none' : 'custom');
    const sectors = [...new Set(d.rows.map((r) => r.sec).filter(Boolean))].sort();
    const active = this.getActiveSymbol?.();
    const i = d.insights;
    const breadth = i.up + i.down ? Math.round((i.up / (i.up + i.down)) * 100) : 50;
    const option = (list, cur) => list.map(([v, l]) => `<option value="${v}"${Number(cur) === v ? ' selected' : ''}>${st.strictVolume ? l.replace('≥', '>') : l}</option>`).join('');
    const selectOptions = (items, value) => items.map(([v, label]) => `<option value="${v}"${v === value ? ' selected' : ''}>${esc(label)}</option>`).join('');
    const sectorChip = (s) => `<button class="sc-sector${st.sector === s.sec ? ' on' : ''}" data-sector="${esc(s.sec)}" title="${esc(t('sc.sectorTitle', { up: s.up, down: s.down }))}">
        ${esc(sectorName(s.sec))} <b class="${cls(s.change)}">${pct(s.change)}</b></button>`;
    const cell = (r, key) => {
      switch (key) {
        case 's': {
          const code = tileCode(r.s, st.market);
          return `<td class="sc-sym" title="${esc([code !== r.s && r.s, r.n, r.sec && sectorName(r.sec), r.ind].filter(Boolean).join(' · '))}"><b>${esc(code)}</b><span>${esc(r.n || '')}</span></td>`;
        }
        case 'p': return `<td>${r.p != null ? r.p.toLocaleString(locale, { maximumFractionDigits: r.p < 1 ? 4 : 2, minimumFractionDigits: 2 }) : '—'}</td>`;
        case 'c': case 'd50': case 'd200': case 'h52': case 'perf1m': case 'r1m': case 'r3m': case 'r6m': case 'low1m': case 'low3m': case 'low6m': case 'fromOpen': case 'pre': return `<td class="${cls(r[key])}">${pct(r[key])}</td>`;
        case 'dv': case 'dvWeek': case 'dv20': return `<td>${r[key] == null ? '—' : '$' + formatVolume(r[key])}</td>`;
        case 'volatilityWeek': return `<td>${r[key] == null ? '—' : fixed(r[key], 1) + '%'}</td>`;
        case 'adr': return `<td>${r.adr != null ? `${fixed(r.adr, 1)}%` : '—'}</td>`;
        case 'rv': return `<td class="${r.rv >= 2 ? 'hot' : ''}">${r.rv != null ? `${fixed(r.rv, 2)}×` : '—'}</td>`;
        case 'v': return `<td>${r.v != null ? formatVolume(r.v) : '—'}</td>`;
        case 'm': return `<td>${fmtCap(r.m, capCur)}</td>`;
        case 'rsi': return `<td class="${r.rsi > 70 ? 'down' : r.rsi < 30 ? 'up' : ''}">${r.rsi != null ? r.rsi.toFixed(0) : '—'}</td>`;
        case 'sec': return `<td class="sc-sec">${esc(sectorName(r.sec))}</td>`;
        case 'sig': return `<td class="sc-tags">${r.sig.slice(0, 3).map((id) => tag(r, id)).join('')}</td>`;
        default: return '<td></td>';
      }
    };
    // Keep the table's scroll position and keyboard focus across refreshes.
    const oldWrap = this.body.querySelector('.sc-table-wrap');
    const scroll = oldWrap?.scrollTop || 0;
    const scrollSelectors = ['.sc-ideas', '.sc-filter-controls', '.sc-extra-filters', '.sc-table-wrap'];
    const offsets = scrollSelectors.map(sel => this.body.querySelector(sel)?.scrollLeft || 0);
    const focused = !!oldWrap && document.activeElement === oldWrap;
    const updated = d.replay ? '' : instantText(d.updated, appZone(), locale, true);
    const progress = !d.replay && d.tech.done < d.tech.total
      ? [t('sc.calcTrends', { done: d.tech.done.toLocaleString(locale), total: d.tech.total.toLocaleString(locale) })] : [];
    const rankKey = st.rank || ([...RANKS, 'perf1m'].includes(sort[0]) ? sort[0] : '');
    if (us && rankKey) progress.push(t('sc.momentum.rankCoverage', { known: d.rows.filter((r) => Number.isFinite(r[rankKey])).length.toLocaleString(locale), total: d.rows.length.toLocaleString(locale) }));
    const status = this.el.querySelector('.sc-updated');
    const statusText = [d.replay ? '' : `${d.limited ? `${t('sc.limited')} · ` : ''}${t('sc.updated', { time: updated })}`, ...progress].filter(Boolean).join(' · ');
    status.textContent = statusText;
    status.title = statusText;
    const advancedCount = [st.turnoverMin, st.emaRule, st.volatilityMin, st.openMoveMin, st.rank].filter(Boolean).length;
    const count = all.length > this.shown.length
      ? `${t('sc.matchesCapped', { n: all.length.toLocaleString(locale), max: this.shown.length })} <button class="sc-stat link" data-more>${t('sc.showAll')}</button>`
      : t('sc.matches', { n: all.length.toLocaleString(locale) });
    this.body.innerHTML = `
      <div class="sc-insights">
        <div class="sc-breadth" title="${esc(t('sc.breadthTitle'))}">
          <span class="up">${t('sc.up', { n: i.up.toLocaleString(locale) })}</span>
          <span class="sc-bar"><i style="width:${breadth}%"></i></span>
          <span class="down">${t('sc.down', { n: i.down.toLocaleString(locale) })}</span>
        </div>
        <span class="sc-stat" title="${esc(t('sc.above50Title'))}">${t('sc.above50')} <b>${i.above50 ?? '—'}%</b></span>
        <span class="sc-stat" title="${esc(t('sc.above200Title'))}">${t('sc.above200')} <b>${i.above200 ?? '—'}%</b></span>
        <button class="sc-stat link" data-idea="highs">${t('sc.highs')} <b class="up">${i.newHighs}</b></button>
        <button class="sc-stat link" data-idea="lows">${t('sc.lows')} <b class="down">${i.newLows}</b></button>
        <button class="sc-stat link" data-idea="unusual">${t('sc.idea.unusual')} <b>${i.unusualVolume}</b></button>
        ${d.replay ? '' : `<button class="sc-stat link" data-idea="earnings">${t('sc.idea.earnings')} <b>${i.earnings}</b></button>`}
      </div>
      <div class="sc-sectors">${i.sectors.slice(0, 4).map(sectorChip).join('')}<span class="sc-dots">…</span>${i.sectors.slice(-3).map(sectorChip).join('')}</div>
      <div class="sc-ideas" role="tablist">${ideas.map((x) => `<button data-idea="${x.id}" class="${x.id === st.idea ? 'on' : ''}" title="${esc(x.hint)}">${esc(x.label)}</button>`).join('')}</div>
      <div class="sc-filters">
        <div class="sc-filter-controls">
        ${us ? `<select class="select" data-f="preset" aria-label="${esc(t('sc.momentum.presets'))}" title="${esc(t('sc.momentum.presetHint'))}"><option value="none"${presetValue === 'none' ? ' selected' : ''}>${esc(t('sc.momentum.none'))}</option><option value="custom" disabled${presetValue === 'custom' ? ' selected' : ''}>${esc(t('sc.momentum.custom'))}</option>${PRESETS.map(p => `<option value="${p.id}"${presetValue === p.id ? ' selected' : ''}${d.replay && p.id === 'luk-premarket' ? ' disabled' : ''}>${esc(p.label + (d.replay && p.id === 'luk-premarket' ? ' (Live only)' : ''))}</option>`).join('')}</select>` : ''}
        <select class="select" data-f="market" aria-label="${esc(t('hm.market'))}" title="${esc(d.replay ? t('sc.momentum.replayUS') : t('hm.market'))}"${d.replay ? ' disabled' : ''}>${MARKETS.map(([k, name]) => `<option value="${k}"${k === st.market ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select>
        ${d.replay ? `<span class="muted" title="${esc(t('sc.momentum.capHint'))}">${esc(t('sc.momentum.capNA'))}</span>` : `<select class="select" data-f="cap" aria-label="${esc(t('sc.capLabel'))}">${option(CAPS, st.cap)}</select>`}
        <select class="select" data-f="vol" aria-label="${esc(t('sc.volLabel'))}" title="${esc(st.strictVolume ? t('sc.momentum.strictVol') : t('sc.volLabel'))}">${option(VOLS, st.vol)}</select>${st.strictVolume && st.vol ? '<span class="muted" title="' + esc(t('sc.momentum.strictVol')) + '">10D</span>' : ''}
        <label class="sc-price">ADR ${st.strictVolume ? '>' : '≥'} <input type="number" min="0" step="0.5" data-f="adrMin" value="${st.adrMin || ''}" placeholder="0"></label>
        <select class="select" data-f="sector" aria-label="${esc(t('sc.sectorLabel'))}"><option value="">${t('sc.allSectors')}</option>${sectors.map((s) => `<option value="${esc(s)}"${s === st.sector ? ' selected' : ''}>${esc(sectorName(s))}</option>`).join('')}</select>
        <label class="sc-price">${t('sc.priceMin')} <input type="number" min="0" step="1" data-f="priceMin" value="${Number(st.priceMin) || ''}" placeholder="0"></label>
        </div>
        ${us ? `<button class="sc-stat sc-advanced-toggle${advancedCount ? ' active' : ''}" data-advanced aria-expanded="${!!this.advancedOpen}" title="${esc(t('sc.momentum.advancedHint'))}">${esc(t('sc.momentum.advanced'))}${advancedCount ? ` · ${advancedCount}` : ''} ${this.advancedOpen ? '▴' : '▾'}</button>` : ''}
        <span class="muted sc-count">${count}</span>
        ${all.length ? `<button class="sc-stat link" data-copy title="${esc(t('sc.copyTitle', { n: all.length.toLocaleString(locale) }))}">${t('sc.copy')}</button>` : ''}
      </div>
      ${us && this.advancedOpen ? `<div class="sc-filters sc-extra-filters">
        <select class="select" data-f="turnoverPeriod" aria-label="${esc(t('sc.momentum.dvPeriod'))}" title="${esc(t('sc.momentum.dvHint'))}">${selectOptions([['dv','DV 1D'],['dvWeek','DV 1W'],['dv20','Avg DV 20D']], st.turnoverPeriod)}</select>
        <label class="sc-price" title="${esc(t('sc.momentum.dvHint'))}">${st.strictVolume ? '>' : '≥'} $<input type="number" min="0" step="5" data-f="turnoverMin" value="${Number(st.turnoverMin) || ''}" placeholder="0"> M</label>
        <select class="select" data-f="emaRule" aria-label="EMA" title="${esc(t('sc.momentum.emaHint'))}">${selectOptions([['','EMA: Any'],['21-50','Price ≥ EMA21 / > EMA50'],['leading','EMA 9 > 21 > 50']], st.emaRule)}</select>
        <label class="sc-price" title="${esc(t('sc.momentum.volHint'))}">Vol 1W ${st.strictVolume ? '>' : '≥'} <input type="number" min="0" step="0.5" data-f="volatilityMin" value="${Number(st.volatilityMin) || ''}" placeholder="0">%</label>
        <label class="sc-price" title="${esc(t('sc.momentum.openHint'))}">|Open Δ| > <input type="number" min="0" step="0.5" data-f="openMoveMin" value="${Number(st.openMoveMin) || ''}" placeholder="0">%</label>
        <select class="select" data-f="rank" aria-label="${esc(t('sc.momentum.rankHint'))}" title="${esc(t('sc.momentum.rankHint'))}">${selectOptions([['','Rank: Any'],['r1m','Top 2% · 1M'],['r3m','Top 2% · 3M'],['r6m','Top 2% · 6M'],['low1m','Top 2% · 1M low'],['low3m','Top 2% · 3M low'],['low6m','Top 2% · 6M low']], st.rank)}</select>
      </div>` : ''}
      <div class="sc-table-wrap" tabindex="0" aria-label="${esc(t('sc.tableLabel'))}">
        ${this.shown.length ? `<table class="sc-table">
          <thead><tr>${columns.map(([k, label]) => `<th data-sort="${k}" class="${sort[0] === k ? `sorted ${sort[1] > 0 ? 'asc' : 'desc'}` : ''}">${label}</th>`).join('')}</tr></thead>
          <tbody>${this.shown.map((r, n) => `<tr data-row="${n}" class="${r.s === active ? 'current ' : ''}${n === this.selected ? 'active' : ''}">${columns.map(([k]) => cell(r, k)).join('')}</tr>`).join('')}</tbody>
        </table>` : `<div class="st-empty"><b>${t('sc.noMatch')}</b><span>${t('sc.noMatchHint')}</span></div>`}
      </div>`;
    const wrap = this.body.querySelector('.sc-table-wrap');
    wrap.scrollTop = scroll;
    scrollSelectors.forEach((sel, n) => {
      const row = this.body.querySelector(sel);
      if (row) row.scrollLeft = offsets[n];
    });
    if (focused) wrap.focus({ preventScroll: true });
  }
}
