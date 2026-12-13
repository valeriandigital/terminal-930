// The Paper trading panel: an order ticket, open positions, working orders, trade history and the
// account, for the simulated account in paper.js. Live paper trades fill against live prices
// (the charts' feeds plus a price stream for every symbol with a position or order). While a
// chart replays history, trading on it uses a separate practice account that fills on the
// replayed candles and is thrown away when the replay ends.

import { PaperAccount, PAPER_DEFAULTS, ORDER_TYPES } from './paper.js';
import { QuoteStream, displayTicker } from './datafeed.js';
import { $, esc, store, fixed } from './util.js';
import { t, locale } from './i18n.js';

const COLORS = { long: '#2EBD85', short: '#EC5246', sl: '#EC5246', tp: '#2EBD85', order: '#B07CFF' };
const REFRESH_MS = 250;
const MAX_REPLAY_TARGETS = 3;

const money = (v, sign = false) => {
  if (v == null || !Number.isFinite(v)) return '—';
  const s = Math.abs(v).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${v < 0 ? '−' : sign && v > 0 ? '+' : ''}${s}`;
};
const pct = (v) => (v == null || !Number.isFinite(v) ? '—' : `${v < 0 ? '−' : v > 0 ? '+' : ''}${fixed(Math.abs(v), 2)}%`);
const levelPct = (v) => {
  if (v == null || !Number.isFinite(v)) return '—';
  const n = Math.abs(v).toLocaleString(locale, { maximumFractionDigits: 1, useGrouping: false });
  return `${v < 0 ? '−' : v > 0 ? '+' : ''}${n}%`;
};
const cls = (v) => (v > 0 ? 'up' : v < 0 ? 'down' : '');
/** 0.5, 12, 1.23456789: up to 8 decimals, no trailing zeros. */
export const fmtQty = (q) => (Number.isFinite(q) ? Math.abs(q).toLocaleString(locale, { maximumFractionDigits: 8, useGrouping: false }) : '—');

/** Position size whose loss at stop is at most equity × riskPct, also capped by buying power. */
function riskPositionSize({ equity, riskPct, entry, stop, buyingPower = Infinity, wholeShares = false }) {
  if (![equity, riskPct, entry, stop].every(Number.isFinite) || equity <= 0 || riskPct <= 0 || entry <= 0 || stop <= 0 || stop >= entry) return 0;
  const byRisk = (equity * (riskPct / 100)) / (entry - stop);
  const byPower = Number.isFinite(buyingPower) ? Math.max(0, buyingPower) / entry : Infinity;
  const qty = Math.max(0, Math.min(byRisk, byPower));
  if (wholeShares) return Math.floor(qty + 1e-9);
  return qty > 0 ? Number(qty.toPrecision(8)) : 0;
}

function partialPositionQty(qty, pct, wholeShares) {
  const abs = Math.abs(qty);
  if (!(abs > 0) || !(pct > 0)) return 0;
  const part = pct >= 100 ? abs : abs * (pct / 100);
  if (wholeShares) return Math.round(part);
  return part > 0 ? Number(part.toPrecision(8)) : 0;
}

const wholeUnits = (view) => /^(EQUITY|ETF)$/i.test(String(view?.meta?.type || ''));
const initialPositionQty = (p) => Math.abs(p?.initialQty || p?.qty || 0);

/** A price with sensible decimals for its size. */
export const fmtPrice = (p) => {
  if (p == null || !Number.isFinite(p)) return '—';
  const d = p >= 1000 ? 2 : p >= 1 ? 2 : p >= 0.01 ? 4 : 8;
  return p.toLocaleString(locale, { minimumFractionDigits: d, maximumFractionDigits: d });
};
const fmtTime = (s) => (s == null ? '—' : new Date(s * 1000).toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
/** Why a trade closed (paper.js's fill reasons, kept in English there), as History shows it. */
const REASON = {
  Market: t('trade.reason.market'), Limit: t('trade.reason.limit'), Stop: t('trade.reason.stop'), Close: t('trade.reason.close'),
  'Stop loss': t('trade.reason.sl'), 'Take profit': t('trade.reason.tp'),
};
/** Why a stop or an order filled, in its toast: "Sold 1 AAPL at 190.00 (stop loss)." */
const WHY = { 'Stop loss': t('trade.why.sl'), 'Take profit': t('trade.why.tp'), Limit: t('trade.why.limit'), Stop: t('trade.why.stop') };
/** A text's key by side and order type: sideType('trade.line.', 'buy', 'stop') → 'trade.line.buyStop'. */
const sideType = (base, side, type) => `${base}${side === 'buy' ? 'buy' : 'sell'}${type === 'stop' ? 'Stop' : type === 'market' ? 'Market' : 'Limit'}`;

/** Chart lines are a pure projection of PaperAccount state, so timeframe changes cannot own them. */
export function paperLines(acct, symbol) {
  const lines = [];
  const p = acct.positions[symbol];
  if (p) {
    const long = p.qty > 0;
    const fromEntry = (price) => ((price - p.avg) / p.avg) * 100 * (long ? 1 : -1);
    lines.push({ id: `pos:${symbol}`, price: p.avg, color: long ? COLORS.long : COLORS.short, style: 'solid', drag: false,
      title: t(long ? 'trade.line.long' : 'trade.line.short', { qty: fmtQty(p.qty), pnl: money(acct.unrealized(symbol), true) }) });
    if (p.sl != null) lines.push({ id: `sl:${symbol}`, price: p.sl, color: COLORS.sl, style: 'large-dashed', drag: true,
      title: t('trade.line.sl', { pct: levelPct(fromEntry(p.sl)) }) });
    if (p.tp != null) lines.push({ id: `tp:${symbol}`, price: p.tp, color: COLORS.tp, style: 'large-dashed', drag: true,
      title: t('trade.line.tp', { pct: levelPct(fromEntry(p.tp)) }) });
  }
  for (const o of acct.orders) {
    if (o.symbol !== symbol) continue;
    const partialTp = o.reduceOnly && o.meta?.kind === 'replay-tp';
    const targetPct = partialTp && p ? ((o.price - p.avg) / p.avg) * 100 * (p.qty > 0 ? 1 : -1) : null;
    lines.push({ id: `ord:${o.id}`, price: o.price, color: partialTp ? COLORS.tp : COLORS.order, style: partialTp ? 'large-dashed' : 'dashed', drag: true,
      title: partialTp
        ? t('trade.line.partialTp', { pct: levelPct(targetPct) })
        : t(sideType('trade.line.', o.side, o.type), { qty: fmtQty(o.qty) }) });
  }
  return lines;
}

export class TradingPanel {
  /** evaluate: false in pop-out windows (only the main window fills live paper orders). */
  constructor({ getView, getViews, toast, onPick, evaluate = true }) {
    this.getView = getView;
    this.getViews = getViews;
    this.toast = toast;
    this.onPick = onPick;
    this.evaluate = evaluate;
    this.el = $('#trading');
    this.content = $('#tr-content');
    this.ticketEl = $('#tr-ticket');
    this.live = new PaperAccount({}, store.get('paper', null));
    const saved = store.get('paperTicket', {});
    this.ticket = { side: 'buy', type: 'market', qty: 1, price: '', sl: '', tp: '', useSl: false, useTp: false, ...saved };
    this.qtys = store.get('paperQty', {}); // symbol -> the last quantity traded (1 BTC and 1 share are very different)
    const savedRisk = Number(store.get('paperRiskPct', 0.5));
    const savedSl = Number(store.get('paperSlPct', 1));
    this.quickRiskPct = savedRisk > 0 && savedRisk <= 100 ? savedRisk : 0.5;
    this.quickSlPct = savedSl > 0 && savedSl < 100 ? savedSl : 1
    this.tab = 'positions';
    this.resetArmed = 0;
    this.lastRefresh = 0;
    this.refreshTimer = null;
    this.saveTimer = null;
    this.stream = evaluate ? new QuoteStream((full, q) => this.onQuote(full, q.price), { useCredits: true }) : null;
    this.streamed = new Set();

    this.el.querySelector('.st-tabs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-tr-tab]');
      if (!b) return;
      this.tab = b.dataset.trTab;
      this.render();
    });
    $('#tr-close').addEventListener('click', () => this.close());
    this.content.addEventListener('click', (e) => this.onTableClick(e));
    this.content.addEventListener('submit', (e) => { e.preventDefault(); this.saveSettings(); });
    this.ticketEl.addEventListener('submit', (e) => { e.preventDefault(); this.placeFromTicket(); });
    this.ticketEl.addEventListener('click', (e) => this.onTicketClick(e));
    this.ticketEl.addEventListener('input', (e) => this.onTicketInput(e));
    this.ticketEl.addEventListener('change', (e) => this.onTicketInput(e));
    for (const el of [this.ticketEl, this.content]) el.addEventListener('keydown', (e) => { if (e.key !== 'Escape') e.stopPropagation(); });
    const handle = this.el.querySelector('.ed-resize');
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const move = (ev) => this.setHeight(window.innerHeight - ev.clientY - 28);
      const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.dispatchEvent(new Event('resize')); };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
    this.setHeight(store.get('tradingHeight', 300), false);
    // Pop-out windows follow the main window's account.
    window.addEventListener('storage', (e) => {
      if (e.key !== 'wickline.paper') return;
      clearTimeout(this.saveTimer);
      this.live = new PaperAccount({}, store.get('paper', null));
      this.syncStream();
      this.refresh(true);
    });
    window.addEventListener('beforeunload', () => this.save(true));
    this.syncStream();
  }

  get isOpen() { return !this.el.hidden; }

  open() {
    this.el.hidden = false;
    document.body.classList.add('trading-open');
    window.dispatchEvent(new Event('resize'));
    this.renderTicket();
    this.refresh(true);
  }

  close() {
    this.el.hidden = true;
    document.body.classList.remove('trading-open');
    window.dispatchEvent(new Event('resize'));
    this.refresh(true);
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }

  setHeight(h, save = true) {
    const height = Math.round(Math.max(220, Math.min(window.innerHeight * 0.8, h)));
    this.el.style.height = `${height}px`;
    if (save) store.set('tradingHeight', height);
  }

  /** The account trades on this chart go to: its replay's practice account, or the paper account. */
  accountFor(view) { return view?.replay && view.replayAccount ? view.replayAccount : this.live; }
  get view() { return this.getView(); }
  get account() { return this.accountFor(this.view); }

  /**
   * Price used for a manual trade. Replay owns this market price separately from PaperAccount.last:
   * the account's last price is only an execution/P&L cursor and must never leak into a new entry.
   */
  priceOf(view) {
    if (!view?.feed) return undefined;
    const replayPx = view.replay?.price;
    return view.replay && Number.isFinite(replayPx) ? replayPx : view.lastBar?.close;
  }
  /** A price rounded to the decimals a chart of this symbol shows (77021.297 → 77021.30). */
  roundPrice(symbol, price) {
    const v = [this.view, ...this.getViews()].find((x) => x?.state.symbol === symbol && x.bars.length);
    const prec = v ? v.meta.precision ?? 2 : 2;
    // At least 4 significant digits, so a stop 1% away from $0.13 doesn't round onto the entry.
    const d = Math.min(10, Math.max(prec, 3 - Math.floor(Math.log10(Math.abs(price) || 1))));
    return Number(price.toFixed(d));
  }

  /**
   * The quantity to trade on a chart: the last one used for its symbol, else about 10% of equity
   * (0.1 BTC, 29 AAPL), so a first order is a sensible size.
   */
  qtyFor(view) {
    const sym = view?.state.symbol;
    if (this.qtys[sym] > 0) return this.qtys[sym];
    const px = this.priceOf(view);
    if (!(px > 0)) return 1;
    const q = (Math.max(0, this.accountFor(view).equity) * 0.1) / px;
    return q >= 1 ? Math.floor(q) : Number(q.toPrecision(1)) || 1;
  }

  /** "Now" for a manual replay order: the end of the same visible candle used by priceOf(). */
  timeOf(view) {
    if (view?.replay) {
      const priceTime = Number(view.replay.priceTime);
      if (Number.isFinite(priceTime)) return Math.floor(priceTime);
      const clock = Number(view.replay.clock);
      if (Number.isFinite(clock)) return Math.floor(clock);
    }
    return Math.floor(Date.now() / 1000);
  }

  setReplayEntryPrefs({ riskPct, slPct } = {}) {
    if (Number.isFinite(riskPct) && riskPct > 0 && riskPct <= 100) {
      this.quickRiskPct = riskPct;
      store.set('paperRiskPct', riskPct);
    }
    if (Number.isFinite(slPct) && slPct > 0 && slPct < 100) {
      this.quickSlPct = slPct;
      store.set('paperSlPct', slPct);
    }
  }

  replayTargets(acct, symbol) {
    return acct.orders.filter((o) => o.symbol === symbol && o.reduceOnly && o.meta?.kind === 'replay-tp');
  }

  replayTargetQty(view, pct, exceptId = null) {
    const acct = this.accountFor(view);
    const sym = view.state.symbol;
    const p = acct.positions[sym];
    if (!p) return 0;
    const reserved = this.replayTargets(acct, sym)
      .filter((o) => o.id !== exceptId)
      .reduce((sum, o) => sum + o.qty, 0);
    const available = Math.max(0, Math.abs(p.qty) - reserved);
    return Math.min(partialPositionQty(initialPositionQty(p), pct, wholeUnits(view)), available);
  }

  /** Keep replay exit orders allocated to no more shares than the position actually has. */
  normalizeReplayTargets(acct, symbol) {
    const p = acct.positions[symbol];
    let left = Math.abs(p?.qty || 0);
    for (const o of this.replayTargets(acct, symbol)) {
      if (!(left > 0)) { acct.cancelOrder(o.id); continue; }
      const qty = Number(Math.min(o.qty, left).toPrecision(8));
      if (!(qty > 0)) { acct.cancelOrder(o.id); continue; }
      o.qty = qty;
      left -= qty;
    }
  }

  replayTradeModel(view) {
    if (!view?.replay) return null;
    const acct = this.accountFor(view);
    const sym = view.state.symbol;
    const p = acct.positions[sym];
    const other = this.replayWorkElsewhere(view);
    if (other) {
      return {
        price: this.priceOf(view),
        position: {
          label: t('trade.quick.otherPosition', { symbol: displayTicker(other) }),
          pnl: '', pnlClass: '', foreign: true, can25: false, can50: false, targets: [],
        },
      };
    }
    if (p) {
      const current = Math.abs(p.qty);
      const initial = initialPositionQty(p);
      const u = acct.unrealized(sym);
      const targets = this.replayTargets(acct, sym).slice(0, MAX_REPLAY_TARGETS).map((o) => ({
        id: o.id,
        targetPct: ((o.price / p.avg) - 1) * 100,
        exitPct: initial > 0 ? Math.min(100, (o.qty / initial) * 100) : 0,
        qty: Math.min(o.qty, current),
      }));
      return {
        price: this.priceOf(view),
        position: {
          label: t('trade.quick.position', {
            side: t(p.qty > 0 ? 'common.long' : 'common.short'),
            qty: fmtQty(current), initial: fmtQty(initial), price: fmtPrice(p.avg),
          }),
          pnl: money(u, true), pnlClass: cls(u),
          stopPct: p.sl != null ? ((p.sl / p.avg) - 1) * 100 : null,
          targets,
          canAddTarget: targets.length < MAX_REPLAY_TARGETS && this.replayTargetQty(view, 100) > 0,
          can25: partialPositionQty(initial, 25, wholeUnits(view)) > 0,
          can50: partialPositionQty(initial, 50, wholeUnits(view)) > 0,
        },
      };
    }
    const entry = this.priceOf(view);
    const sl = Number.isFinite(entry) ? this.roundPrice(sym, entry * (1 - this.quickSlPct / 100)) : null;
    const equity = acct.equity;
    const buyingPower = Math.max(0, equity * acct.settings.leverage - acct.exposure());
    const qty = riskPositionSize({ equity, riskPct: this.quickRiskPct, entry, stop: sl, buyingPower, wholeShares: wholeUnits(view) });
    return {
      price: entry, riskPct: this.quickRiskPct, slPct: this.quickSlPct, qty,
      disabled: !(qty > 0 && Number.isFinite(sl) && sl > 0 && sl < entry),
    };
  }

  quickDraft(view, values) {
    if (!view?.replay) return;
    this.setReplayEntryPrefs({ riskPct: Number(values.riskPct), slPct: Number(values.slPct) });
    this.refresh(true);
  }

  quickRiskTrade(view, values = {}) {
    if (!view?.replay || this.replayWorkBlocked(view)) return;
    const entry = this.priceOf(view);
    const riskPct = Number(values.riskPct);
    const slPct = Math.abs(Number(values.slPct));
    if (!(riskPct > 0 && riskPct <= 100)) { this.toast(t('trade.toast.riskPct')); return; }
    if (!(slPct > 0 && slPct < 100 && Number.isFinite(entry))) { this.toast(t('trade.toast.slPct')); return; }
    this.setReplayEntryPrefs({ riskPct, slPct });
    const m = this.replayTradeModel(view);
    if (!(m?.qty > 0)) { this.toast(t('trade.toast.riskQty')); return; }
    const sl = this.roundPrice(view.state.symbol, entry * (1 - slPct / 100));
    this.place(view, { side: 'buy', type: 'market', qty: m.qty, sl });
  }

  quickStopPct(view, stopPct) {
    if (!view?.replay || this.replayWorkBlocked(view)) return;
    const acct = this.accountFor(view);
    const sym = view.state.symbol;
    const p = acct.positions[sym];
    if (!p || !Number.isFinite(stopPct)) return;
    const r = acct.setBracket(sym, { sl: this.roundPrice(sym, p.avg * (1 + stopPct / 100)) });
    if (!r.ok) this.toast(r.error); else this.changed(acct);
  }

  setReplayTarget(view, id, { targetPct, exitPct } = {}) {
    if (!view?.replay || this.replayWorkBlocked(view)) return false;
    const acct = this.accountFor(view);
    const sym = view.state.symbol;
    const p = acct.positions[sym];
    const targets = this.replayTargets(acct, sym);
    const order = id ? targets.find((o) => o.id === id) : null;
    targetPct = Number(targetPct);
    exitPct = Number(exitPct);
    if (!p || (id && !order) || (!id && targets.length >= MAX_REPLAY_TARGETS)) return false;
    if (!(targetPct > 0) || !(exitPct > 0 && exitPct <= 100)) {
      this.toast(t('trade.toast.targetValues'));
      return false;
    }

    const qty = this.replayTargetQty(view, exitPct, id);
    if (!(qty > 0)) return false;
    const price = this.roundPrice(sym, p.avg * (1 + targetPct / 100));
    const at = { price: this.priceOf(view), time: this.timeOf(view) };
    const res = id
      ? acct.modifyOrder(id, { qty, price }, at)
      : acct.placeOrder({ symbol: sym, side: 'sell', type: 'limit', qty, price, reduceOnly: true, meta: { kind: 'replay-tp' } }, at);
    if (!res.ok) { this.toast(res.error); return false; }
    if (res.fills.length) this.handleFills(acct, res.fills, true); else this.changed(acct);
    return true;
  }

  quickAddTarget(view, values) { return this.setReplayTarget(view, null, values); }
  quickUpdateTarget(view, id, values) { this.setReplayTarget(view, id, values); }

  quickRemoveTarget(view, id) {
    if (!view?.replay) return;
    const acct = this.accountFor(view);
    if (acct.cancelOrder(id)) this.changed(acct);
  }

  closePercent(view, pct) {
    if (!view) return;
    const acct = this.accountFor(view);
    const sym = view.state.symbol;
    const p = acct.positions[sym];
    if (!p) return;
    const qty = Math.min(Math.abs(p.qty), partialPositionQty(initialPositionQty(p), pct, wholeUnits(view)));
    if (!(qty > 0)) return;
    const r = acct.closePosition(sym, { price: this.priceOf(view), time: this.timeOf(view), qty });
    if (!r.ok) { this.toast(r.error); return; }
    this.handleFills(acct, r.fills);
  }

  // --- prices ------------------------------------------------------------------

  onQuote(full, price) {
    if (!this.live.hasWork(full) && !this.live.last[full]) return;
    this.handleFills(this.live, this.live.tick(full, price, Math.floor(Date.now() / 1000)));
  }

  /** A chart redrew with new data: its latest price moves the paper account (not while replaying). */
  onChartUpdate(view) {
    if (!this.evaluate || view.replay || !view.feed || !view.lastBar) return;
    const sym = view.state.symbol;
    if (this.streamed.has(sym)) { if (view === this.view) this.refresh(); return; }
    const fills = this.live.tick(sym, view.lastBar.close, Math.floor(Date.now() / 1000));
    if (fills.length) this.handleFills(this.live, fills);
    else if (this.live.positions[sym] || view === this.view) this.refresh();
  }

  /** Runs an interval through minute Replay data when available; null means use the visible bars. */
  replayMinuteFills(view, acct, symbol, end) {
    if (!acct.hasWork(symbol)) return null;
    const exact = view.replayExecutionBars?.(acct.clock ?? 0, end);
    if (!Array.isArray(exact)) return null;
    const fills = [];
    for (const b of exact) {
      const at = (Number.isFinite(b.utcTime) ? b.utcTime : view.barUtc(b)) + 60;
      if (at <= (acct.clock ?? 0) + 1) continue;
      fills.push(...acct.bar(symbol, b, at));
      acct.clock = Math.max(acct.clock ?? 0, at);
    }
    return fills;
  }

  /** Replay events from a chart: start a practice account, fill orders on each candle, sum up at the end. */
  onReplay(view, event, payload) {
    const sym = view.state.symbol;
    if (event === 'start') {
      const { balance, commission, slippage, leverage } = this.live.settings;
      view.replayAccount = new PaperAccount({ balance, commission, slippage, leverage });
      view.replayAccount.clock = view.replay.clock;
      this.toast(t('trade.toast.replayStart', { balance: money(balance) }));
    } else if (event === 'bar' && view.replayAccount) {
      const acct = view.replayAccount;
      const start = view.barUtc(payload);
      const end = view.replayBarEnd(payload) ?? (start + view.tf.sec);
      let fills = this.replayMinuteFills(view, acct, sym, end);
      if (fills == null) fills = start < (acct.clock ?? 0) - 1 ? acct.tick(sym, payload.close, end) : acct.bar(sym, payload, end);
      acct.clock = Math.max(acct.clock ?? 0, end);
      this.handleFills(acct, fills);
    } else if (event === 'bridge' && view.replayAccount) {
      const acct = view.replayAccount;
      const targetEnd = payload?.targetEnd ?? acct.clock ?? 0;
      let fills = this.replayMinuteFills(view, acct, sym, targetEnd);
      if (fills == null) {
        fills = [];
        for (const x of payload?.bars || []) {
          if (x.end <= (acct.clock ?? 0) + 1) continue;
          fills.push(...acct.bar(sym, x.bar, Math.min(x.end, targetEnd)));
          acct.clock = Math.max(acct.clock ?? 0, Math.min(x.end, targetEnd));
        }
      }
      acct.clock = Math.max(acct.clock ?? 0, targetEnd);
      this.handleFills(acct, fills);
    } else if (event === 'resume' && view.replayAccount) {
      const acct = view.replayAccount;
      if (acct.hasWork(sym)) view.ensureReplayExecution?.();
    } else if (event === 'stop') {
      const acct = view.replayAccount;
      view.replayAccount = null;
      if (payload) this.toast(payload);
      else if (acct && (acct.trades.length || Object.keys(acct.positions).length)) {
        const s = acct.stats();
        const open = Object.keys(acct.positions).length;
        const result = acct.equity - acct.settings.balance;
        const vars = { n: s.trades, win: s.winRate?.toFixed(0), open, result: money(result, true) };
        this.toast(t(!open ? 'trade.toast.replayDone' : s.trades ? 'trade.toast.replayDoneOpen' : 'trade.toast.replayDoneOnlyOpen', vars));
      }
    } else if (event === 'end') {
      this.toast(t('trade.toast.replayEnd'));
    } else if (event === 'notice') {
      this.toast(payload);
    }
    this.refresh(true);
  }

  replayWorkSymbols(view) {
    const acct = view?.replayAccount;
    if (!acct) return [];
    return [...new Set([...Object.keys(acct.positions), ...acct.orders.map((o) => o.symbol)])];
  }

  hasReplayWork(view) { return this.replayWorkSymbols(view).length > 0; }

  replayWorkElsewhere(view) {
    const current = view?.state.symbol;
    return this.replayWorkSymbols(view).find((sym) => sym !== current) || null;
  }

  replayWorkBlocked(view) {
    const other = this.replayWorkElsewhere(view);
    if (!other) return false;
    this.toast(t('trade.toast.replayReturnToSymbol', { symbol: displayTicker(other) }));
    return true;
  }

  canAdvanceReplay(view) { return !this.replayWorkBlocked(view); }

  canRestartReplay(view) {
    if (!this.hasReplayWork(view)) return true;
    this.toast(t('trade.toast.replayRestartLocked'));
    return false;
  }

  /** A chart changed symbol or timeframe, or became the active one. */
  onViewChange() { this.refresh(true); }

  /**
   * A new symbol (or into / out of a replay) on the active chart: the ticket takes that symbol's
   * quantity and fresh prices, once the chart has a price.
   */
  syncTicket() {
    const view = this.view;
    if (!view || !this.ticketEl.elements?.qty) return;
    const key = `${view.state.symbol}|${!!view.replay}`;
    if (key === this.ticketKey) return;
    if (!this.ticketPrefill(true)) return; // retry when the chart has a price
    this.ticketKey = key;
    this.ticket.qty = this.qtyFor(view);
    this.ticketEl.elements.qty.value = this.ticket.qty;
  }

  // --- orders ------------------------------------------------------------------

  /** The quantity to trade a symbol in (the active chart's by default). */
  setQty(q, sym = this.view?.state.symbol) {
    if (!(q > 0)) return;
    if (sym) { this.qtys[sym] = q; store.set('paperQty', this.qtys); }
    if (sym && sym !== this.view?.state.symbol) { this.refresh(true); return; }
    this.ticket.qty = q;
    this.saveTicket();
    const input = this.ticketEl.querySelector('[name="qty"]');
    if (input && document.activeElement !== input) input.value = q;
    this.refresh(true);
  }

  /** Buy / sell at the market from the chart's quick-trade buttons. */
  quickTrade(view, side, qty) {
    if (qty > 0) this.setQty(qty, view.state.symbol);
    this.place(view, { side, type: 'market', qty: qty > 0 ? qty : this.qtyFor(view) });
  }

  placeFromTicket() {
    const t = this.ticket;
    this.place(this.view, {
      side: t.side, type: t.type, qty: Number(t.qty), price: t.type === 'market' ? null : t.price,
      sl: t.useSl ? t.sl : null, tp: t.useTp ? t.tp : null,
    });
  }

  place(view, o) {
    if (!view) return false;
    if (view.replay && this.replayWorkBlocked(view)) return false;
    if (view.replayPick) { this.toast(t('trade.toast.pickStart')); return false; }
    if (!view.lastBar || !view.feed) { this.toast(t('trade.toast.waitChart')); return false; }
    const acct = this.accountFor(view);
    const res = acct.placeOrder({ ...o, symbol: view.state.symbol }, { price: this.priceOf(view), time: this.timeOf(view) });
    if (!res.ok) { this.toast(res.error); return false; }
    if (!res.fills.length) {
      this.toast(t(sideType('trade.toast.placed.', o.side, o.type), { qty: fmtQty(o.qty), symbol: displayTicker(view.state.symbol), price: fmtPrice(res.order.price) }));
      this.changed(acct);
    } else this.handleFills(acct, res.fills, true);
    if (view.replay && acct.hasWork(view.state.symbol)) view.ensureReplayExecution?.();
    return true;
  }

  /** A paper line was dragged on a chart: move the stop, target or order. */
  onDrag(view, id, price) {
    const acct = this.accountFor(view);
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    let res;
    if (kind === 'sl' || kind === 'tp') res = acct.setBracket(key, { [kind]: price });
    else if (kind === 'ord') res = acct.modifyOrder(key, { price }, { price: this.priceOf(view), time: this.timeOf(view) });
    if (res && !res.ok) this.toast(res.error);
    if (res?.fills?.length) this.handleFills(acct, res.fills, true);
    else this.changed(acct);
  }

  handleFills(acct, fills, quiet = false) {
    for (const sym of new Set(fills.map((f) => f.symbol).filter(Boolean))) this.normalizeReplayTargets(acct, sym);
    for (const f of fills) {
      // paper.js rejects a triggered order for one reason only: not enough buying power.
      if (f.rejected) { this.toast(t('trade.toast.rejected', { qty: fmtQty(f.order.qty), symbol: displayTicker(f.symbol) })); continue; }
      const why = WHY[f.reason]; // none for a market order or a close
      const vars = { qty: fmtQty(f.qty), symbol: displayTicker(f.symbol), price: fmtPrice(f.price), why };
      if (f.side === 'buy') this.toast(why ? t('trade.toast.boughtWhy', vars) : t('trade.toast.bought', vars));
      else this.toast(why ? t('trade.toast.soldWhy', vars) : t('trade.toast.sold', vars));
    }
    if (fills.length) this.changed(acct);
    else this.refresh();
  }

  /** Something in an account changed: save it, update the stream, panel and charts. */
  changed(acct) {
    if (acct === this.live) { this.save(); this.syncStream(); }
    this.refresh(true);
  }

  save(now = false) {
    if (!this.evaluate) return;
    clearTimeout(this.saveTimer);
    if (now) { store.set('paper', this.live.toJSON()); return; }
    this.saveTimer = setTimeout(() => store.set('paper', this.live.toJSON()), 300);
  }

  saveTicket() {
    const { side, type, qty, useSl, useTp } = this.ticket;
    store.set('paperTicket', { side, type, qty, useSl, useTp });
  }

  /** Live prices for every symbol with a paper position or order. */
  syncStream() {
    if (!this.stream) return;
    this.streamed = new Set([...Object.keys(this.live.positions), ...this.live.orders.map((o) => o.symbol)]);
    this.stream.setSymbols([...this.streamed]);
  }

  // --- drawing -----------------------------------------------------------------

  /** Redraws the panel and the charts' paper lines (at most every REFRESH_MS unless forced). */
  refresh(force = false) {
    if (!force) {
      if (this.refreshTimer) return;
      const wait = Math.max(0, REFRESH_MS - (performance.now() - this.lastRefresh));
      if (wait > 0) { this.refreshTimer = setTimeout(() => { this.refreshTimer = null; this.refresh(true); }, wait); return; }
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = null;
    this.lastRefresh = performance.now();
    const active = this.view;
    for (const v of this.getViews()) {
      if (v.replay?.linked) {
        v.setPaperLines([]);
        v.setPaperFills([]);
        v.setQuickTrade(false, null, null);
        continue;
      }
      const acct = this.accountFor(v);
      const sym = v.state.symbol;
      const replayModel = v.replay ? this.replayTradeModel(v) : null;
      const lines = paperLines(acct, sym);
      if (!this.evaluate && acct === this.live) for (const l of lines) l.drag = false;
      v.setPaperLines(lines);
      v.setPaperFills(acct.fills.filter((f) => f.symbol === sym).slice(-300));
      v.setQuickTrade((this.isOpen && v === active) || !!v.replay, this.qtyFor(v), replayModel);
    }
    if (this.isOpen) { this.syncTicket(); this.render(); this.updateTicket(); }
  }

  render() {
    const acct = this.account;
    const view = this.view;
    const replay = !!view?.replay;
    const n = { positions: Object.keys(acct.positions).length, orders: acct.orders.length, history: acct.trades.length };
    this.el.querySelectorAll('[data-tr-tab]').forEach((b) => {
      b.classList.toggle('on', b.dataset.trTab === this.tab);
      const c = n[b.dataset.trTab];
      const badge = b.querySelector('span');
      if (badge) badge.textContent = c || '';
    });
    $('#tr-account').innerHTML = `${replay ? `<span class="tr-badge" title="${esc(t('trade.badge.replayTip'))}">${esc(t('trade.badge.replay'))}</span>` : ''}
      <span>${esc(t('trade.equity'))} <b>${money(acct.equity)}</b></span>
      <span>${esc(t('trade.openPnl'))} <b class="${cls(acct.openPnl)}">${money(acct.openPnl, true)}</b></span>
      <span>${esc(t('trade.realized'))} <b class="${cls(acct.realized)}">${money(acct.realized, true)}</b></span>`;
    const html = this.tab === 'orders' ? this.ordersHtml(acct)
      : this.tab === 'history' ? this.historyHtml(acct)
        : this.tab === 'account' ? this.accountHtml(acct, replay)
          : this.positionsHtml(acct);
    // Don't redraw the settings form under the reader's cursor.
    if (this.tab === 'account' && this.content.querySelector('form') && this.content.contains(document.activeElement)) return;
    if (html !== this.lastHtml) { this.content.innerHTML = html; this.lastHtml = html; }
  }

  positionsHtml(acct) {
    const rows = Object.entries(acct.positions).map(([sym, p]) => {
      const last = acct.last[sym];
      const u = acct.unrealized(sym);
      const long = p.qty > 0;
      const bracket = (k, v) => (v != null
        ? `${fmtPrice(v)} <button class="tr-x" data-tr="clear-${k}" data-sym="${esc(sym)}" title="${esc(t('common.remove'))}">×</button>`
        : `<button class="tr-add" data-tr="add-${k}" data-sym="${esc(sym)}" title="${esc(k === 'sl' ? t('trade.addSlTip') : t('trade.addTpTip'))}">${esc(k === 'sl' ? t('trade.addSl') : t('trade.addTp'))}</button>`);
      return `<tr>
        <td><button class="tr-sym" data-tr="open" data-sym="${esc(sym)}">${esc(displayTicker(sym))}</button></td>
        <td class="${long ? 'up' : 'down'}">${esc(long ? t('common.long') : t('common.short'))}</td>
        <td class="num">${fmtQty(p.qty)}</td>
        <td class="num">${fmtPrice(p.avg)}</td>
        <td class="num">${fmtPrice(last)}</td>
        <td class="num ${cls(u)}">${money(u, true)}</td>
        <td class="num ${cls(u)}">${pct(((last - p.avg) / p.avg) * 100 * Math.sign(p.qty))}</td>
        <td class="num">${bracket('sl', p.sl)}</td>
        <td class="num">${bracket('tp', p.tp)}</td>
        <td class="act"><button class="tb-btn" data-tr="close" data-sym="${esc(sym)}">${esc(t('trade.closePos'))}</button></td>
      </tr>`;
    }).join('');
    if (!rows) return `<div class="st-empty"><b>${esc(t('trade.empty.positions'))}</b><span>${t('trade.empty.positionsHelp')}</span></div>`;
    return `<table class="tr-table"><thead><tr><th>${esc(t('common.symbol'))}</th><th>${esc(t('trade.col.side'))}</th><th class="num">${esc(t('trade.col.qty'))}</th><th class="num">${esc(t('trade.col.avg'))}</th><th class="num">${esc(t('common.last'))}</th>
      <th class="num">${esc(t('trade.col.pnl'))}</th><th class="num">%</th><th class="num">${esc(t('trade.sl'))}</th><th class="num">${esc(t('trade.tp'))}</th><th class="act">
      <button class="tb-btn" data-tr="close-all">${esc(t('trade.closeAll'))}</button></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  ordersHtml(acct) {
    const rows = acct.orders.map((o) => `<tr>
      <td><button class="tr-sym" data-tr="open" data-sym="${esc(o.symbol)}">${esc(displayTicker(o.symbol))}</button></td>
      <td class="${o.side === 'buy' ? 'up' : 'down'}">${esc(o.side === 'buy' ? t('common.buy') : t('common.sell'))}</td>
      <td>${esc(ORDER_TYPES[o.type])}</td>
      <td class="num">${fmtQty(o.qty)}</td>
      <td class="num">${fmtPrice(o.price)}</td>
      <td class="num">${fmtPrice(o.sl)}</td>
      <td class="num">${fmtPrice(o.tp)}</td>
      <td class="num">${fmtPrice(acct.last[o.symbol])}</td>
      <td class="act"><button class="tb-btn" data-tr="cancel" data-id="${esc(o.id)}">${esc(t('trade.cancelOrder'))}</button></td>
    </tr>`).join('');
    if (!rows) return `<div class="st-empty"><b>${esc(t('trade.empty.orders'))}</b><span>${esc(t('trade.empty.ordersHelp'))}</span></div>`;
    return `<table class="tr-table"><thead><tr><th>${esc(t('common.symbol'))}</th><th>${esc(t('trade.col.side'))}</th><th>${esc(t('trade.col.type'))}</th><th class="num">${esc(t('trade.col.qty'))}</th><th class="num">${esc(t('common.price'))}</th>
      <th class="num">${esc(t('trade.sl'))}</th><th class="num">${esc(t('trade.tp'))}</th><th class="num">${esc(t('common.last'))}</th><th class="act">
      <button class="tb-btn" data-tr="cancel-all">${esc(t('trade.cancelAll'))}</button></th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  historyHtml(acct) {
    const rows = [...acct.trades].reverse().slice(0, 300).map((x) => `<tr>
      <td>${fmtTime(x.exitTime)}</td>
      <td><button class="tr-sym" data-tr="open" data-sym="${esc(x.symbol)}">${esc(displayTicker(x.symbol))}</button></td>
      <td class="${x.side === 'long' ? 'up' : 'down'}">${esc(x.side === 'long' ? t('common.long') : t('common.short'))}</td>
      <td class="num">${fmtQty(x.qty)}</td>
      <td class="num">${fmtPrice(x.entry)}</td>
      <td class="num">${fmtPrice(x.exit)}</td>
      <td class="num ${cls(x.pnl)}">${money(x.pnl, true)}</td>
      <td class="num ${cls(x.pnl)}">${pct(x.pnlPct)}</td>
      <td>${esc(REASON[x.reason] || x.reason)}</td>
    </tr>`).join('');
    if (!rows) return `<div class="st-empty"><b>${esc(t('trade.empty.history'))}</b><span>${esc(t('trade.empty.historyHelp'))}</span></div>`;
    return `<table class="tr-table"><thead><tr><th>${esc(t('trade.col.closed'))}</th><th>${esc(t('common.symbol'))}</th><th>${esc(t('trade.col.side'))}</th><th class="num">${esc(t('trade.col.qty'))}</th><th class="num">${esc(t('trade.col.entry'))}</th>
      <th class="num">${esc(t('trade.col.exit'))}</th><th class="num">${esc(t('trade.col.pnl'))}</th><th class="num">%</th><th>${esc(t('trade.col.exitReason'))}</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  accountHtml(acct, replay) {
    const s = acct.stats();
    const st = acct.settings;
    const cell = (label, value, c = '') => `<div class="tr-stat"><span>${esc(label)}</span><b class="${c}">${value}</b></div>`;
    const ret = ((acct.equity - st.balance) / st.balance) * 100;
    const stats = `<div class="tr-stats">
      ${cell(t('trade.startBalance'), money(st.balance))}
      ${cell(t('trade.equity'), money(acct.equity))}
      ${cell(t('trade.return'), pct(ret), cls(ret))}
      ${cell(t('trade.cash'), money(acct.cash))}
      ${cell(t('trade.openPnl'), money(acct.openPnl, true), cls(acct.openPnl))}
      ${cell(t('trade.closedTrades'), s.trades)}
      ${cell(t('trade.winRate'), s.winRate == null ? '—' : `${fixed(s.winRate, 1)}%`)}
      ${cell(t('trade.profitFactor'), s.profitFactor == null ? '—' : s.profitFactor === Infinity ? '∞' : fixed(s.profitFactor, 2))}
      ${cell(t('trade.avgWinLoss'), `${money(s.avgWin)} / ${money(s.avgLoss)}`)}
    </div>`;
    if (replay) return `${stats}<p class="muted tr-note">${esc(t('trade.replayNote'))}</p>`;
    const armed = Date.now() - this.resetArmed < 3000;
    return `${stats}<form class="tr-settings">
      <label><span>${esc(t('trade.startBalance'))}</span><input name="balance" type="number" min="1" step="any" value="${st.balance}"></label>
      <label><span>${esc(t('trade.commission'))}</span><input name="commission" type="number" min="0" max="5" step="any" value="${st.commission}" title="${esc(t('trade.commissionTip'))}"></label>
      <label><span>${esc(t('trade.slippage'))}</span><input name="slippage" type="number" min="0" max="5" step="any" value="${st.slippage}" title="${esc(t('trade.slippageTip'))}"></label>
      <label><span>${esc(t('trade.leverage'))}</span><input name="leverage" type="number" min="1" max="100" step="any" value="${st.leverage}" title="${esc(t('trade.leverageTip'))}"></label>
      <button class="tb-btn" type="submit">${esc(t('trade.saveSettings'))}</button>
      <button class="tb-btn tr-reset${armed ? ' armed' : ''}" type="button" data-tr="reset">${esc(armed ? t('trade.resetConfirm') : t('trade.reset'))}</button>
    </form>
    <p class="muted tr-note">${esc(t('trade.currencyNote'))}</p>`;
  }

  saveSettings() {
    const f = this.content.querySelector('.tr-settings');
    if (!f) return;
    const v = (k, min, max) => { const x = Number(f.elements[k].value); return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : PAPER_DEFAULTS[k]; };
    const next = { balance: v('balance', 1, 1e12), commission: v('commission', 0, 5), slippage: v('slippage', 0, 5), leverage: v('leverage', 1, 100) };
    const balanceChanged = next.balance !== this.live.settings.balance;
    if (balanceChanged) {
      // A new starting balance moves the cash by the same amount (P&L so far is kept).
      this.live.cash += next.balance - this.live.settings.balance;
    }
    Object.assign(this.live.settings, next);
    this.toast(t('trade.toast.settingsSaved'));
    document.activeElement?.blur();
    this.changed(this.live);
  }

  onTableClick(e) {
    const b = e.target.closest('[data-tr]');
    if (!b) return;
    const view = this.view;
    const acct = this.account;
    const sym = b.dataset.sym;
    const act = b.dataset.tr;
    const at = (s) => ({ price: view?.state.symbol === s ? this.priceOf(view) : undefined, time: this.timeOf(view) });
    if (act === 'open') { this.onPick(sym); return; }
    if (view?.replayPick && acct !== this.live) { this.toast(t('trade.toast.pickStart')); return; }
    if (act === 'close') { const r = acct.closePosition(sym, at(sym)); if (!r.ok) this.toast(r.error); else this.handleFills(acct, r.fills); return; }
    if (act === 'close-all') { this.handleFills(acct, acct.closeAll({ time: this.timeOf(view) })); return; }
    if (act === 'cancel') { acct.cancelOrder(b.dataset.id); this.changed(acct); return; }
    if (act === 'cancel-all') { acct.cancelAll(); this.changed(acct); return; }
    if (act === 'clear-sl' || act === 'clear-tp') { acct.setBracket(sym, { [act.slice(6)]: null }); this.changed(acct); return; }
    if (act === 'add-sl' || act === 'add-tp') {
      const p = acct.positions[sym];
      const last = acct.last[sym] ?? p.avg;
      const away = (act === 'add-sl') === (p.qty > 0) ? 0.99 : 1.01; // 1% on the losing or winning side
      const r = acct.setBracket(sym, { [act.slice(4)]: this.roundPrice(sym, last * away) });
      if (!r.ok) this.toast(r.error);
      this.changed(acct);
      return;
    }
    if (act === 'reset') {
      if (Date.now() - this.resetArmed < 3000) {
        this.resetArmed = 0;
        this.live.reset();
        this.toast(t('trade.toast.reset', { balance: money(this.live.settings.balance) }));
        this.changed(this.live);
      } else {
        this.resetArmed = Date.now();
        this.render();
        setTimeout(() => this.render(), 3100);
      }
    }
  }

  // --- the order ticket --------------------------------------------------------

  renderTicket() {
    const tk = this.ticket;
    this.ticketEl.innerHTML = `
      <div class="tr-side" role="group" aria-label="${esc(t('trade.ticket.sideAria'))}">
        <button type="button" data-side="buy" class="${tk.side === 'buy' ? 'on' : ''}" aria-pressed="${tk.side === 'buy'}">${esc(t('common.buy'))}</button>
        <button type="button" data-side="sell" class="${tk.side === 'sell' ? 'on' : ''}" aria-pressed="${tk.side === 'sell'}">${esc(t('common.sell'))}</button>
      </div>
      <div class="tr-sym-line"><b class="tr-tk"></b><span class="tr-px muted"></span></div>
      <label><span>${esc(t('trade.col.type'))}</span><select name="type" class="select">${Object.entries(ORDER_TYPES).map(([k, l]) => `<option value="${k}"${tk.type === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      <label class="tr-price-row"><span>${esc(t('common.price'))}</span><input name="price" type="number" step="any" min="0" placeholder="${esc(t('common.price'))}"></label>
      <label><span>${esc(t('trade.qty'))}</span><input name="qty" type="number" step="any" min="0" value="${tk.qty}"></label>
      <div class="tr-sizes"><span class="muted tr-value"></span>${[10, 25, 50, 100].map((p) => `<button type="button" data-size="${p}" title="${esc(t('trade.ticket.ofEquity', { p }))}">${p}%</button>`).join('')}</div>
      <label class="tr-br"><input type="checkbox" name="useSl"${tk.useSl ? ' checked' : ''}><span>${esc(t('trade.sl'))}</span><input name="sl" type="number" step="any" min="0"><small class="tr-risk-sl"></small></label>
      <label class="tr-br"><input type="checkbox" name="useTp"${tk.useTp ? ' checked' : ''}><span>${esc(t('trade.tp'))}</span><input name="tp" type="number" step="any" min="0"><small class="tr-risk-tp"></small></label>
      <div class="tr-place-bar"><button type="submit" class="tr-place"></button></div>`;
    this.ticketKey = null;
    this.syncTicket();
    this.updateTicket();
  }

  /** Fills empty price fields from the chart's price (the entry, and 1% / 2% for the stops). */
  ticketPrefill(force = false) {
    const t = this.ticket;
    const px = this.priceOf(this.view);
    if (!Number.isFinite(px)) return false;
    const sym = this.view?.state.symbol;
    const round = (v) => this.roundPrice(sym, v);
    const f = this.ticketEl.elements;
    if (!f.price) return false;
    if (force || !t.price) { t.price = round(px); f.price.value = t.price; }
    const ref = t.type === 'market' ? px : Number(t.price) || px;
    const buy = t.side === 'buy';
    if (force || !t.sl) { t.sl = round(ref * (buy ? 0.99 : 1.01)); f.sl.value = t.sl; }
    if (force || !t.tp) { t.tp = round(ref * (buy ? 1.02 : 0.98)); f.tp.value = t.tp; }
    return true;
  }

  onTicketClick(e) {
    const side = e.target.closest('[data-side]')?.dataset.side;
    if (side && side !== this.ticket.side) {
      this.ticket.side = side;
      this.saveTicket();
      this.ticketEl.querySelectorAll('[data-side]').forEach((b) => {
        b.classList.toggle('on', b.dataset.side === side);
        b.setAttribute('aria-pressed', String(b.dataset.side === side));
      });
      this.ticketPrefill(true); // stops flip sides with the trade
      this.updateTicket();
      return;
    }
    const size = Number(e.target.closest('[data-size]')?.dataset.size);
    if (size) {
      const view = this.view;
      const px = this.priceOf(view);
      if (!Number.isFinite(px)) return;
      const acct = this.accountFor(view);
      const room = acct.equity * acct.settings.leverage * (size / 100);
      const q = room / px;
      this.setQty(Number(q >= 10 ? Math.floor(q) : q.toPrecision(4)));
      this.updateTicket();
    }
  }

  onTicketInput(e) {
    const { name, type, checked, value } = e.target;
    if (!name) return;
    this.ticket[name] = type === 'checkbox' ? checked : name === 'type' ? value : value;
    if (name === 'qty' && Number(value) > 0) this.setQty(Number(value));
    if (name === 'type') this.ticketPrefill(false);
    if (name === 'type' || name === 'useSl' || name === 'useTp' || name === 'qty') this.saveTicket();
    this.updateTicket();
  }

  /** The ticket's live parts: symbol and price, order value, risk and the button label. */
  updateTicket() {
    const f = this.ticketEl.elements;
    if (!f?.qty) return;
    const tk = this.ticket;
    const view = this.view;
    const acct = this.accountFor(view);
    const px = this.priceOf(view);
    const sym = view ? displayTicker(view.state.symbol) : '—';
    this.ticketEl.querySelector('.tr-tk').textContent = sym;
    this.ticketEl.querySelector('.tr-px').textContent = Number.isFinite(px) ? fmtPrice(px) : t('trade.loading');
    this.ticketEl.querySelector('.tr-price-row').hidden = tk.type === 'market';
    f.sl.disabled = !tk.useSl;
    f.tp.disabled = !tk.useTp;
    const qty = Number(tk.qty);
    const entry = tk.type === 'market' ? px : Number(tk.price);
    const value = qty * entry;
    this.ticketEl.querySelector('.tr-value').textContent = !(Number.isFinite(value) && value > 0) ? ''
      : acct.equity > 0 ? t('trade.ticket.valueOfEquity', { value: money(value), pct: ((value / acct.equity) * 100).toFixed(0) }) : `≈ ${money(value)}`;
    const dir = tk.side === 'buy' ? 1 : -1;
    const risk = (stop) => (Number(stop) > 0 && Number.isFinite(entry) && qty > 0 ? (Number(stop) - entry) * qty * dir : null);
    const sl = tk.useSl ? risk(tk.sl) : null;
    const tp = tk.useTp ? risk(tk.tp) : null;
    this.ticketEl.querySelector('.tr-risk-sl').textContent = sl == null ? '' : `${money(sl, true)}${acct.equity ? ` (${pct((sl / acct.equity) * 100)})` : ''}`;
    this.ticketEl.querySelector('.tr-risk-sl').className = `tr-risk-sl ${cls(sl)}`;
    this.ticketEl.querySelector('.tr-risk-tp').textContent = tp == null ? '' : `${money(tp, true)}${sl && sl < 0 ? ` · ${fixed(tp / -sl, 1)}R` : ''}`;
    this.ticketEl.querySelector('.tr-risk-tp').className = `tr-risk-tp ${cls(tp)}`;
    const btn = this.ticketEl.querySelector('.tr-place');
    btn.className = `tr-place ${tk.side}`;
    btn.textContent = t(sideType('trade.ticket.', tk.side, tk.type), { qty: fmtQty(qty) || '', symbol: sym, price: fmtPrice(Number(tk.price)) });
  }
}
