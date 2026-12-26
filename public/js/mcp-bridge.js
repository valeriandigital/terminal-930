// Read-only client bridge for the local MCP server (lib/mcp.mjs).
// Opens a same-origin SSE channel only while MCP is enabled in Settings,
// and computes snapshots strictly on demand when an agent calls a tool.

import { apiUrl, hasMcp } from './env.js';

const HEADERS = { 'X-Wickline': '1' };

/** Whether the local server has MCP enabled (every call carries X-Wickline). */
export async function mcpEnabled() {
  try {
    const r = await fetch(apiUrl('api/mcp/settings'), { headers: HEADERS });
    const j = r.ok ? await r.json().catch(() => null) : null;
    return j?.enabled === true;
  } catch { return false; }
}

/** Turns MCP on or off on the local server; resolves to the resulting state. */
export async function setMcpEnabled(enabled) {
  const r = await fetch(apiUrl('api/mcp/settings'), {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !!enabled }),
  });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error(j?.error || `HTTP ${r.status}`), { status: r.status });
  return j?.enabled === true;
}

/** The entry for an MCP client's settings file, as text ready to paste; null when the server has none. */
export async function mcpSetupText() {
  const r = await fetch(apiUrl('api/mcp/setup'), { headers: HEADERS });
  const j = r.ok ? await r.json().catch(() => null) : null;
  return j?.setup ? JSON.stringify(j.setup, null, 2) : null;
}

function pickView(views, activeView, pane) {
  if (Number.isInteger(pane)) {
    const v = views[pane];
    if (!v || v.destroyed) throw new Error(`Pane ${pane} does not exist (open panes: ${views.length})`);
    return { view: v, index: pane };
  }
  const v = activeView || views[0];
  if (!v || v.destroyed) throw new Error('No active chart pane');
  return { view: v, index: Math.max(0, views.indexOf(v)) };
}

function summarizePane(v, index, activeView) {
  const last = v.lastBar || null;
  return {
    pane: index,
    active: v === activeView,
    symbol: v.state?.symbol || '',
    ticker: v.ticker || '',
    name: v.meta?.name || '',
    exchange: v.meta?.exchange || '',
    timeframe: v.state?.tf || '',
    chartType: v.state?.chartType || 'candles',
    logScale: (v.scaleModeApplied?.() || v.state?.scaleMode) === 'log' || (!v.state?.scaleMode && !!v.state?.logScale),
    status: v.status || 'unknown',
    barCount: v.bars?.length || 0,
    lastBar: last ? { time: last.time, open: last.open, high: last.high, low: last.low, close: last.close, volume: last.volume ?? null } : null,
    precision: v.meta?.precision ?? 2,
    tzOffset: v.meta?.tzOffset || 0,
    timeZone: v.tzZone || 'exchange',
    replay: !!v.replay,
    compares: Array.isArray(v.state?.compares) ? v.state.compares : [],
    indicatorCount: v.live?.size || 0,
    drawingCount: v.drawings?.items?.length || 0,
  };
}

function snapshotWorkspace(ctx) {
  const views = ctx.getViews();
  const activeView = ctx.getActiveView();
  const ws = ctx.getWorkspace();
  return {
    layout: ws?.layout || '1',
    activePane: Math.max(0, views.indexOf(activeView)),
    panes: views.map((v, i) => summarizePane(v, i, activeView)),
    watchlists: ctx.getWatchlists?.() || null,
  };
}

function snapshotBars(ctx, params = {}) {
  const { view: v, index } = pickView(ctx.getViews(), ctx.getActiveView(), params.pane);
  const bars = v.bars || [];
  const limit = Math.max(1, Math.min(500, Number(params.limit) || 100));
  const mode = params.range === 'recent' ? 'recent' : 'visible';
  let visibleLogicalRange = null;
  let slice = [];

  if (bars.length) {
    if (mode === 'visible') {
      const r = v.chart?.timeScale?.()?.getVisibleLogicalRange?.();
      if (r && Number.isFinite(r.from) && Number.isFinite(r.to)) {
        visibleLogicalRange = { from: r.from, to: r.to };
        const a = Math.max(0, Math.floor(r.from));
        const b = Math.min(bars.length - 1, Math.ceil(r.to));
        slice = a <= b ? bars.slice(a, b + 1) : [];
      } else {
        slice = bars.slice(-limit);
      }
    } else {
      slice = bars.slice(-limit);
    }
    if (slice.length > limit) slice = slice.slice(-limit);
  }

  return {
    source: 'ui',
    pane: index,
    symbol: v.state?.symbol || '',
    ticker: v.ticker || '',
    timeframe: v.state?.tf || '',
    range: mode,
    visibleLogicalRange,
    precision: v.meta?.precision ?? 2,
    tzOffset: v.meta?.tzOffset || 0,
    totalBars: bars.length,
    returnedBars: slice.length,
    bars: slice.map((b) => ({
      time: b.time,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      volume: b.volume ?? null,
    })),
  };
}

function snapshotIndicators(ctx, params = {}) {
  const { view: v, index } = pickView(ctx.getViews(), ctx.getActiveView(), params.pane);
  const limit = Math.max(1, Math.min(200, Number(params.limit) || 20));
  const bars = v.bars || [];
  const list = [];

  for (const entry of v.live?.values?.() || []) {
    const out = entry.out || {};
    const outLen = entry.outLen ?? bars.length;
    const plots = {};
    for (const [key, arr] of Object.entries(out)) {
      if (!Array.isArray(arr)) continue;
      const n = Math.min(arr.length, outLen);
      const start = Math.max(0, n - limit);
      const pts = [];
      for (let i = start; i < n; i++) {
        const val = arr[i];
        const num = typeof val === 'object' && val !== null ? val.value : val;
        if (num == null || (typeof num === 'number' && !Number.isFinite(num))) continue;
        pts.push({ time: bars[i]?.time ?? null, value: num });
      }
      plots[key] = pts;
    }
    list.push({
      id: entry.inst?.id || '',
      type: entry.inst?.type || '',
      name: entry.def?.name || entry.inst?.type || '',
      isScript: !!entry.script,
      scriptId: entry.inst?.scriptId || null,
      strategy: !!entry.def?.strategy,
      overlay: !!entry.def?.overlay,
      hidden: !!entry.inst?.hidden,
      params: entry.inst?.params || {},
      error: entry.error || null,
      plots,
      markersCount: entry.markerData?.length || 0,
      recentMarkers: (entry.markerData || []).slice(-10),
    });
  }

  return {
    pane: index,
    symbol: v.state?.symbol || '',
    timeframe: v.state?.tf || '',
    indicators: list,
  };
}

function snapshotAnnotations(ctx, params = {}) {
  const { view: v, index } = pickView(ctx.getViews(), ctx.getActiveView(), params.pane);
  const symbol = v.state?.symbol || '';
  // A pencil stroke holds hundreds of points: the count and the two ends say enough.
  const drawings = (v.drawings?.items || []).map(({ pts, ...d }) => (pts ? { ...d, pointCount: pts.length } : d));
  const allAlerts = ctx.getAlerts?.() || [];
  const alerts = params.allAlerts ? allAlerts : allAlerts.filter((a) => a.symbol === symbol);
  return {
    pane: index,
    symbol,
    drawings,
    alerts,
  };
}

function snapshotTrading(ctx, params = {}) {
  const { view: v, index } = pickView(ctx.getViews(), ctx.getActiveView(), params.pane);
  const tradesLimit = Math.max(1, Math.min(200, Number(params.tradesLimit) || 30));
  const acct = ctx.getTrading?.()?.live || null;
  const paper = acct ? {
    settings: acct.settings,
    cash: acct.cash,
    equity: acct.equity,
    openPnl: acct.openPnl,
    realized: acct.realized,
    stats: acct.stats(),
    positions: acct.positions,
    orders: acct.orders,
    tradeCount: acct.trades.length,
    recentTrades: acct.trades.slice(-tradesLimit),
  } : null;

  const activeStratId = v.state?.activeStrategy || null;
  const strategies = (v.strategies?.() || []).map((entry) => {
    const rg = v.rangeShown?.(entry);
    const report = rg ? rg.report : entry.report;
    return {
      id: entry.inst?.id || '',
      name: entry.def?.name || entry.inst?.scriptId || 'Strategy',
      active: entry.inst?.id === activeStratId,
      offChart: !!entry.offChart,
      source: rg ? 'range' : 'chart',
      metrics: report?.summary || null,
      tradeCount: report?.trades?.length || 0,
      recentTrades: (report?.trades || []).slice(-tradesLimit),
    };
  });

  return {
    pane: index,
    symbol: v.state?.symbol || '',
    timeframe: v.state?.tf || '',
    paper,
    strategies,
  };
}

/** Dispatches a single read-only RPC method against the live UI context. */
export function handleUiRpc(ctx, method, params = {}) {
  switch (method) {
    case 'get_workspace': return snapshotWorkspace(ctx);
    case 'get_bars': return snapshotBars(ctx, params);
    case 'get_indicators': return snapshotIndicators(ctx, params);
    case 'get_annotations': return snapshotAnnotations(ctx, params);
    case 'get_trading_state': return snapshotTrading(ctx, params);
    default: throw new Error(`Unknown UI RPC method: ${method}`);
  }
}

/** Controller for this tab's MCP SSE bridge: no EventSource exists until setEnabled(true). */
export function createMcpBridge(ctx) {
  const clientId = `${ctx.popout ? 'pop' : 'main'}-${Math.random().toString(36).slice(2, 10)}`;
  const url = `api/mcp/bridge?id=${encodeURIComponent(clientId)}&popout=${ctx.popout ? '1' : '0'}`;
  let es = null;

  const post = (endpoint, body) => fetch(endpoint, {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {});

  const onRpc = (ev) => {
    let req;
    try { req = JSON.parse(ev.data); } catch { return; }
    if (!req?.reqId || !req?.method) return;
    try {
      const result = handleUiRpc(ctx, req.method, req.params || {});
      post('api/mcp/reply', { reqId: req.reqId, result });
    } catch (e) {
      post('api/mcp/reply', { reqId: req.reqId, error: e?.message || String(e) });
    }
  };

  const syncFocus = () => {
    if (!es || typeof document === 'undefined') return;
    post('api/mcp/focus', { clientId, focused: document.hasFocus() && !document.hidden });
  };

  function setEnabled(on) {
    if (on && !es && hasMcp() && typeof EventSource !== 'undefined') {
      es = new EventSource(url);
      es.addEventListener('rpc', onRpc);
      syncFocus();
    } else if (!on && es) {
      es.close();
      es = null;
    }
    return !!es;
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', syncFocus);
    window.addEventListener('blur', syncFocus);
    window.addEventListener('beforeunload', () => setEnabled(false));
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', syncFocus);

  return { clientId, setEnabled, close: () => setEnabled(false) };
}

/** Connects this Wickline tab to the local server's MCP SSE bridge when enabled. */
export function initMcpBridge(ctx) {
  return createMcpBridge(ctx);
}
