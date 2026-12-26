// Local read-only MCP server (Streamable HTTP) and on-demand SSE bridge to open Wickline pages.

import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_RPC_TIMEOUT_MS = 4000;
const KEEPALIVE_MS = 25000;

export const TOOLS = [
  {
    name: 'get_workspace',
    description: 'Read the open Wickline workspace: layout, active pane, each pane symbol/timeframe/chart type/timezone/status/last price, and watchlists.',
    inputSchema: {
      type: 'object',
      properties: {
        clientId: { type: 'string', description: 'Optional UI window clientId; defaults to the active window.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_bars',
    description: 'Read OHLCV candles from a live chart pane (visible range or recent bars) or fetch bars from the local backend for any symbol and timeframe.',
    inputSchema: {
      type: 'object',
      properties: {
        pane: { type: 'integer', minimum: 0, description: 'Pane index (0-based). Defaults to the active pane.' },
        range: { type: 'string', enum: ['visible', 'recent'], description: 'visible: bars currently in view; recent: last N loaded bars. Default: visible.' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max bars to return (default 100, max 500).' },
        symbol: { type: 'string', description: 'Optional symbol (e.g. AAPL, BTC-USD) to query directly from the backend when not reading a pane.' },
        timeframe: { type: 'string', description: 'Timeframe for backend queries (e.g. 1m, 5m, 15m, 1h, 4h, 1D, 1W). Default: 1D.' },
        clientId: { type: 'string', description: 'Optional UI window clientId.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_indicators',
    description: 'Read active built-in indicators and user scripts on a chart pane, including parameters, notices/errors, and recent computed plot values.',
    inputSchema: {
      type: 'object',
      properties: {
        pane: { type: 'integer', minimum: 0, description: 'Pane index (0-based). Defaults to the active pane.' },
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Number of latest values per plot (default 20, max 200).' },
        clientId: { type: 'string', description: 'Optional UI window clientId.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_annotations',
    description: 'Read chart drawings (trendlines, horizontal levels, fibs, channels, AVWAP, volume profiles, pencil, text) and alerts. A drawing with a `pane` name sits on that indicator pane, so its prices are values of that indicator.',
    inputSchema: {
      type: 'object',
      properties: {
        pane: { type: 'integer', minimum: 0, description: 'Pane index (0-based). Defaults to the active pane.' },
        allAlerts: { type: 'boolean', description: 'If true, include alerts for all symbols instead of only the pane symbol.' },
        clientId: { type: 'string', description: 'Optional UI window clientId.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_trading_state',
    description: 'Read paper trading account state (equity, cash, open positions, working orders, recent trades) and strategy backtest metrics on the pane.',
    inputSchema: {
      type: 'object',
      properties: {
        pane: { type: 'integer', minimum: 0, description: 'Pane index (0-based) for strategy backtest results. Defaults to the active pane.' },
        tradesLimit: { type: 'integer', minimum: 1, maximum: 200, description: 'Max recent trades to include (default 30).' },
        clientId: { type: 'string', description: 'Optional UI window clientId.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'query_market',
    description: 'Query Wickline backend market endpoints directly (works even without an open UI): quotes, search, screener, options, heatmap, news, calendar, or cryptocap.',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['quotes', 'search', 'screener', 'options', 'heatmap', 'news', 'calendar', 'cryptocap'] },
        symbol: { type: 'string', description: 'Ticker symbol (for options, news, or single quote); for cryptocap, one of TOTAL, BTC.D, TOTAL2, TOTAL3, ETH.D, USDT.D.' },
        symbols: { type: 'array', items: { type: 'string' }, description: 'List of symbols (for quotes).' },
        query: { type: 'string', description: 'Search text (for search).' },
        market: { type: 'string', description: 'Market id (for screener or heatmap).' },
        expiration: { type: 'integer', description: 'Unix timestamp expiration (for options).' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max items to return for list actions (small defaults per action, e.g. screener 50, news 25, search 20).' },
      },
      additionalProperties: false,
    },
  },
];

const UI_TOOL_NAMES = new Set(['get_workspace', 'get_indicators', 'get_annotations', 'get_trading_state']);

/** True when a Host header targets loopback only (DNS rebinding guard). */
export function isLoopbackHost(hostHeader) {
  if (!hostHeader || typeof hostHeader !== 'string') return false;
  const h = hostHeader.trim().toLowerCase();
  return /^localhost(:\d+)?$/.test(h) || /^127\.0\.0\.1(:\d+)?$/.test(h) || /^\[::1\](:\d+)?$/.test(h);
}

/** True when a socket peer address is loopback. */
export function isLoopbackAddress(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

/** True for Wickline's own page: X-Wickline present and any Origin is this Host. */
export function isTrustedPage(req) {
  if (req.headers?.['x-wickline'] !== '1') return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = String(req.headers.host || '').toLowerCase();
  if (!host) return false;
  try { return new URL(origin).host.toLowerCase() === host; } catch { return false; }
}

/** True when an Origin header (if present) is a local origin matching loopback. */
export function isAllowedOrigin(originHeader) {
  if (!originHeader) return true;
  try {
    const u = new URL(originHeader);
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.host);
  } catch {
    return false;
  }
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolve(null);
      try { resolve(JSON.parse(raw)); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function sendNoCorsJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id, error: data !== undefined ? { code, message, data } : { code, message } };
}

function toolSuccess(data) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
}

function toolFailure(message) {
  return { content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true };
}

/** Candidate discovery file paths across `npm start` and Electron desktop builds. */
export function discoveryPaths() {
  const out = [];
  if (process.env.WICKLINE_MCP_FILE) out.push(process.env.WICKLINE_MCP_FILE);
  if (process.env.WICKLINE_DATA_DIR) out.push(path.join(process.env.WICKLINE_DATA_DIR, 'mcp.json'));
  const home = os.homedir();
  out.push(path.join(home, '.wickline', 'mcp.json'));
  if (process.platform === 'darwin') {
    out.push(path.join(home, 'Library', 'Application Support', 'Terminal 930', 'history', 'mcp.json'));
    out.push(path.join(home, 'Library', 'Application Support', 'Wickline', 'history', 'mcp.json'));
    out.push(path.join(home, 'Library', 'Application Support', 'wickline', 'history', 'mcp.json'));
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    out.push(path.join(appData, 'Terminal 930', 'history', 'mcp.json'));
    out.push(path.join(appData, 'Wickline', 'history', 'mcp.json'));
    out.push(path.join(appData, 'wickline', 'history', 'mcp.json'));
  } else {
    const xdg = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    out.push(path.join(xdg, 'Terminal 930', 'history', 'mcp.json'));
    out.push(path.join(xdg, 'Wickline', 'history', 'mcp.json'));
    out.push(path.join(xdg, 'wickline', 'history', 'mcp.json'));
  }
  return [...new Set(out)];
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/** Finds a live Wickline server's connection details from env vars or discovery files. */
export function discoverServer() {
  if (process.env.WICKLINE_URL) {
    return {
      url: process.env.WICKLINE_URL.replace(/\/+$/, ''),
      token: process.env.WICKLINE_MCP_TOKEN || '',
    };
  }
  let best = null;
  for (const file of discoveryPaths()) {
    if (!existsSync(file)) continue;
    try {
      const info = JSON.parse(readFileSync(file, 'utf8'));
      if (!info || !Number.isInteger(info.port) || !info.token) continue;
      if (!isPidAlive(info.pid)) continue;
      if (!best || (info.startedAt || 0) > (best.startedAt || 0)) {
        best = {
          url: `http://${info.host || '127.0.0.1'}:${info.port}`,
          token: info.token,
          pid: info.pid,
          startedAt: info.startedAt || 0,
          file,
        };
      }
    } catch { /* unreadable or stale */ }
  }
  return best;
}

/** Writes the discovery file (0600) and returns a cleanup callback. */
export function writeDiscoveryFile(dir, info) {
  if (!dir) return () => {};
  const file = path.join(dir, 'mcp.json');
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(info, null, 2), { mode: 0o600 });
  } catch {
    return () => {};
  }
  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    try {
      const cur = JSON.parse(readFileSync(file, 'utf8'));
      if (cur?.pid === info.pid && cur?.port === info.port) unlinkSync(file);
    } catch { /* already gone or replaced */ }
  };
}

/** Whether MCP was left enabled in dataDir (0600 mcp-settings.json); absent or unreadable means off. */
export function loadMcpEnabled(dataDir) {
  if (!dataDir) return false;
  try { return JSON.parse(readFileSync(path.join(dataDir, 'mcp-settings.json'), 'utf8'))?.enabled === true; }
  catch { return false; }
}

/** Persists the MCP enabled flag in dataDir (0600); without dataDir it lives only in memory. */
export function saveMcpEnabled(dataDir, enabled) {
  if (!dataDir) return false;
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path.join(dataDir, 'mcp-settings.json'), JSON.stringify({ enabled: !!enabled }, null, 2), { mode: 0o600 });
    return true;
  } catch { return false; }
}

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Copies the stdio launcher (mcp.mjs and what it imports) into dataDir/mcp; returns its path there. */
function copyLauncher(dataDir) {
  const dir = path.join(dataDir, 'mcp');
  mkdirSync(path.join(dir, 'lib'), { recursive: true });
  for (const file of ['mcp.mjs', path.join('lib', 'mcp.mjs')]) writeFileSync(path.join(dir, file), readFileSync(path.join(ROOT, file)));
  const { version } = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'wickline-mcp', version, type: 'module' }, null, 2));
  return path.join(dir, 'mcp.mjs');
}

/**
 * The entry an MCP client needs to start the stdio launcher, as its settings file expects it.
 * From a source checkout that is the launcher itself. In the desktop app the launcher sits inside the
 * app's archive, where no other program can start it, so a copy goes into the data folder. The
 * installed app runs that copy itself (Electron acts as Node with ELECTRON_RUN_AS_NODE). A portable
 * .exe and an AppImage unpack to a temporary folder on every start, so they need an installed Node.
 */
export function clientSetup(dataDir, { electron = !!process.versions.electron, execPath = process.execPath, env = process.env } = {}) {
  let command = 'node', launcher = path.join(ROOT, 'mcp.mjs');
  const vars = dataDir ? { WICKLINE_DATA_DIR: dataDir } : {};
  if (electron) {
    if (!dataDir) return null;
    launcher = copyLauncher(dataDir);
    if (!env.PORTABLE_EXECUTABLE_FILE && !env.APPIMAGE) { command = execPath; vars.ELECTRON_RUN_AS_NODE = '1'; }
  }
  return { mcpServers: { wickline: { command, args: [launcher], env: vars } } };
}

const MARKET_LIST_LIMITS = {
  screener: { field: 'rows', def: 50, max: 500, total: 'totalRows' },
  heatmap: { field: 'rows', def: 50, max: 500, total: 'totalRows' },
  news: { field: 'stories', def: 25, max: 200, total: 'totalStories' },
  cryptocap: { field: 'bars', def: 100, max: 500, total: 'totalBars', tail: true },
};

/** Truncates a query_market result to `limit` (per-action defaults/caps), flagging total* + truncated when cut. */
export function applyMarketLimit(action, data, rawLimit) {
  const resolve = (def, max) => {
    const n = Number(rawLimit);
    return rawLimit != null && rawLimit !== '' && Number.isFinite(n) ? Math.max(1, Math.min(max, Math.floor(n))) : def;
  };
  if (action === 'quotes') {
    return Array.isArray(data) && rawLimit != null ? data.slice(0, resolve(500, 500)) : data;
  }
  if (action === 'search') {
    return Array.isArray(data) ? data.slice(0, resolve(20, 100)) : data;
  }
  if (action === 'options') {
    const lim = resolve(50, 500);
    const rows = data?.rows;
    if (!Array.isArray(rows) || rows.length <= lim) return data;
    let start = 0;
    const spot = data.stats?.spot;
    if (Number.isFinite(spot)) {
      let best = 0;
      let bestDist = Infinity;
      rows.forEach((r, i) => {
        const d = Math.abs(r?.strike - spot);
        if (d < bestDist) { bestDist = d; best = i; }
      });
      start = Math.max(0, Math.min(rows.length - lim, best - Math.floor(lim / 2)));
    }
    return { ...data, rows: rows.slice(start, start + lim), totalRows: rows.length, truncated: true };
  }
  if (action === 'calendar') {
    if (!data || typeof data !== 'object') return data;
    const lim = resolve(50, 250);
    const out = { ...data };
    let truncated = false;
    for (const [field, total] of [['econ', 'totalEcon'], ['earnings', 'totalEarnings']]) {
      const list = data[field];
      if (Array.isArray(list) && list.length > lim) {
        out[field] = list.slice(0, lim);
        out[total] = list.length;
        truncated = true;
      }
    }
    if (truncated) out.truncated = true;
    return truncated ? out : data;
  }
  const spec = MARKET_LIST_LIMITS[action];
  if (!spec) return data;
  const list = data?.[spec.field];
  if (!Array.isArray(list)) return data;
  const lim = resolve(spec.def, spec.max);
  if (list.length <= lim) return data;
  return {
    ...data,
    [spec.field]: spec.tail ? list.slice(-lim) : list.slice(0, lim),
    [spec.total]: list.length,
    truncated: true,
  };
}

/** On-demand SSE + POST RPC bridge to open Wickline browser/Electron tabs. */
export class UiBridge {
  constructor() {
    this.clients = new Map();
    this.pending = new Map();
    this.seq = 0;
  }

  connect(url, req, res) {
    const id = (url.searchParams.get('id') || '').trim() || `tab-${++this.seq}`;
    const popout = url.searchParams.get('popout') === '1';
    const prev = this.clients.get(id);
    if (prev) this.disconnect(id, prev);

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`event: ready\ndata: ${JSON.stringify({ clientId: id })}\n\n`);

    const client = {
      id,
      popout,
      res,
      focused: !popout,
      connectedAt: Date.now(),
      lastActiveAt: Date.now(),
      timer: setInterval(() => {
        try { res.write(': ping\n\n'); } catch { this.disconnect(id, client); }
      }, KEEPALIVE_MS),
    };
    client.timer.unref?.();
    this.clients.set(id, client);
    req.on('close', () => this.disconnect(id, client));
  }

  disconnect(id, client) {
    const cur = this.clients.get(id);
    if (!cur || (client && cur !== client)) return;
    clearInterval(cur.timer);
    this.clients.delete(id);
    try { cur.res.end(); } catch { /* already closed */ }
    for (const [reqId, p] of this.pending) {
      if (p.clientId === id) {
        clearTimeout(p.timer);
        this.pending.delete(reqId);
        p.reject(new Error('Wickline UI tab disconnected before replying'));
      }
    }
  }

  setFocus(id, focused) {
    const c = this.clients.get(id);
    if (!c) return false;
    c.focused = !!focused;
    c.lastActiveAt = Date.now();
    return true;
  }

  listClients() {
    return [...this.clients.values()].map((c) => ({
      clientId: c.id,
      popout: c.popout,
      focused: c.focused,
      connectedAt: c.connectedAt,
      lastActiveAt: c.lastActiveAt,
    }));
  }

  pickClient(clientId) {
    if (clientId) return this.clients.get(clientId) || null;
    const all = [...this.clients.values()];
    if (!all.length) return null;
    all.sort((a, b) => {
      if (a.focused !== b.focused) return a.focused ? -1 : 1;
      if (a.popout !== b.popout) return a.popout ? 1 : -1;
      return b.lastActiveAt - a.lastActiveAt;
    });
    return all[0];
  }

  request(method, params = {}, { clientId, timeoutMs = DEFAULT_RPC_TIMEOUT_MS } = {}) {
    const client = this.pickClient(clientId);
    if (!client) {
      return Promise.reject(new Error(
        clientId
          ? `Wickline UI window "${clientId}" is not connected`
          : 'No open Wickline UI tab is connected to the server',
      ));
    }
    const reqId = `r-${++this.seq}-${crypto.randomBytes(4).toString('hex')}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error(`Timed out waiting for Wickline UI reply (${method})`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(reqId, { clientId: client.id, resolve, reject, timer });
      try {
        client.res.write(`event: rpc\ndata: ${JSON.stringify({ reqId, method, params })}\n\n`);
      } catch {
        clearTimeout(timer);
        this.pending.delete(reqId);
        this.disconnect(client.id, client);
        reject(new Error('Failed to send request to Wickline UI tab'));
      }
    });
  }

  resolveReply(body) {
    const reqId = body?.reqId;
    if (typeof reqId !== 'string') return false;
    const p = this.pending.get(reqId);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(reqId);
    if (body.error) p.reject(new Error(String(body.error)));
    else p.resolve(body.result);
    return true;
  }

  close() {
    for (const [id, c] of [...this.clients]) this.disconnect(id, c);
  }
}

/** Creates an MCP handler bound to a running Wickline server instance (off unless enabled). */
export function createMcp({ version = '0.0.0', token = null, getBaseUrl, enabled = false, dataDir = null, serverInfo = null } = {}) {
  const authToken = token || process.env.WICKLINE_MCP_TOKEN || crypto.randomBytes(24).toString('hex');
  const bridge = new UiBridge();
  let isEnabled = !!enabled;
  let cleanupDiscovery = () => {};

  function writeDiscovery() {
    cleanupDiscovery();
    const info = typeof serverInfo === 'function' ? serverInfo() : serverInfo;
    if (!info?.port || !dataDir) return cleanupDiscovery;
    cleanupDiscovery = writeDiscoveryFile(dataDir, {
      host: info.host || '127.0.0.1',
      port: info.port,
      pid: info.pid || process.pid,
      version: info.version || version,
      startedAt: info.startedAt ?? Date.now(),
      token: authToken,
    });
    return cleanupDiscovery;
  }

  function setEnabled(next) {
    const want = !!next;
    if (dataDir) saveMcpEnabled(dataDir, want);
    isEnabled = want;
    if (want) writeDiscovery();
    else {
      cleanupDiscovery();
      bridge.close();
    }
    return isEnabled;
  }

  async function fetchBackend(pathname) {
    const base = getBaseUrl?.();
    if (!base) throw new Error('Wickline server base URL is not ready');
    const r = await fetch(`${base}${pathname}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    if (!r.ok) throw new Error(json?.error || `Backend HTTP ${r.status}`);
    return json;
  }

  async function runQueryMarket(args = {}) {
    const { action } = args;
    const qs = (entries) => {
      const q = new URLSearchParams(entries.filter(([, v]) => v != null && v !== ''));
      const s = q.toString();
      return s ? `?${s}` : '';
    };
    let data;
    if (action === 'quotes') {
      const list = Array.isArray(args.symbols) && args.symbols.length ? args.symbols : args.symbol ? [args.symbol] : [];
      if (!list.length) throw new Error('quotes requires symbol or symbols');
      data = await fetchBackend(`/api/yahoo/quotes${qs([['symbols', list.join(',')]])}`);
    } else if (action === 'search') {
      if (!args.query) throw new Error('search requires query');
      data = await fetchBackend(`/api/yahoo/search${qs([['q', args.query]])}`);
    } else if (action === 'screener') {
      data = await fetchBackend(`/api/screener${qs([['market', args.market]])}`);
    } else if (action === 'options') {
      if (!args.symbol) throw new Error('options requires symbol');
      data = await fetchBackend(`/api/options${qs([['symbol', args.symbol], ['expiry', Number.isFinite(args.expiration) ? String(args.expiration) : null]])}`);
    } else if (action === 'heatmap') {
      data = await fetchBackend(`/api/heatmap${qs([['market', args.market]])}`);
    } else if (action === 'news') {
      data = await fetchBackend(`/api/news${qs([['symbol', args.symbol]])}`);
    } else if (action === 'calendar') {
      data = await fetchBackend('/api/calendar');
    } else if (action === 'cryptocap') {
      data = await fetchBackend(`/api/cryptocap${qs([['id', args.symbol]])}`);
    } else {
      throw new Error(`Unknown market action: ${action}`);
    }
    return applyMarketLimit(action, data, args.limit);
  }

  async function runGetBars(args = {}) {
    const limit = Math.max(1, Math.min(500, Number(args.limit) || 100));
    if (args.symbol) {
      const q = new URLSearchParams({
        symbol: String(args.symbol).trim(),
        tf: String(args.timeframe || '1D').trim(),
      });
      const data = await fetchBackend(`/api/yahoo/chart?${q}`);
      const bars = Array.isArray(data?.bars) ? data.bars : [];
      return {
        source: 'backend',
        symbol: data?.meta?.symbol || args.symbol,
        timeframe: args.timeframe || '1D',
        meta: data?.meta || {},
        totalBars: bars.length,
        bars: bars.slice(-limit),
      };
    }
    return bridge.request('get_bars', {
      pane: args.pane,
      range: args.range === 'recent' ? 'recent' : 'visible',
      limit,
    }, { clientId: args.clientId });
  }

  async function callTool(name, args = {}) {
    if (name === 'query_market') return runQueryMarket(args);
    if (name === 'get_bars') return runGetBars(args);
    if (UI_TOOL_NAMES.has(name)) {
      const res = await bridge.request(name, args, { clientId: args.clientId });
      if (name === 'get_workspace' && res && typeof res === 'object') {
        return { ...res, connectedWindows: bridge.listClients() };
      }
      return res;
    }
    throw Object.assign(new Error(`Unknown tool: ${name}`), { rpcCode: -32602 });
  }

  async function handleJsonRpc(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return rpcError(msg?.id ?? null, -32600, 'Invalid JSON-RPC request');
    }
    const isNotification = msg.id === undefined;
    if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return null;
    }
    if (msg.method === 'initialize') {
      return rpcResult(msg.id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: 'wickline', version: version || '0.0.0' },
      });
    }
    if (msg.method === 'ping') {
      return isNotification ? null : rpcResult(msg.id, {});
    }
    if (msg.method === 'tools/list') {
      return rpcResult(msg.id, { tools: TOOLS });
    }
    if (msg.method === 'tools/call') {
      const { name, arguments: args } = msg.params || {};
      if (typeof name !== 'string' || !name) return rpcError(msg.id, -32602, 'Missing tool name');
      try {
        const result = await callTool(name, args && typeof args === 'object' ? args : {});
        return rpcResult(msg.id, toolSuccess(result));
      } catch (e) {
        if (e.rpcCode) return rpcError(msg.id, e.rpcCode, e.message);
        return rpcResult(msg.id, toolFailure(e.message || String(e)));
      }
    }
    if (isNotification) return null;
    return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }

  function checkAuth(req) {
    const auth = req.headers.authorization || '';
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const headerTok = typeof req.headers['x-wickline-token'] === 'string' ? req.headers['x-wickline-token'].trim() : '';
    const provided = bearer || headerTok;
    if (!provided || provided.length !== authToken.length) return false;
    return crypto.timingSafeEqual(Buffer.from(provided), Buffer.from(authToken));
  }

  async function handleHttp(url, req, res) {
    const remote = req.socket?.remoteAddress;
    if (!isLoopbackHost(req.headers.host) || (remote && !isLoopbackAddress(remote)) || !isAllowedOrigin(req.headers.origin)) {
      return sendNoCorsJson(res, 403, { error: 'Forbidden host or origin' });
    }

    if (url.pathname === '/api/mcp/settings') {
      if (!isTrustedPage(req)) return sendNoCorsJson(res, 403, { error: 'Forbidden' });
      if (req.method === 'GET') return sendNoCorsJson(res, 200, { enabled: isEnabled });
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      try {
        const body = await readJsonBody(req);
        if (typeof body?.enabled !== 'boolean') return sendNoCorsJson(res, 400, { error: 'enabled (boolean) required' });
        return sendNoCorsJson(res, 200, { enabled: setEnabled(body.enabled) });
      } catch (e) {
        return sendNoCorsJson(res, e.status || 400, { error: e.message });
      }
    }

    if (!isEnabled) return sendNoCorsJson(res, 404, { error: 'MCP is disabled' });

    if (url.pathname === '/api/mcp/setup') {
      if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
      if (!isTrustedPage(req)) return sendNoCorsJson(res, 403, { error: 'Forbidden' });
      try { return sendNoCorsJson(res, 200, { setup: clientSetup(dataDir) }); }
      catch (e) { return sendNoCorsJson(res, 500, { error: e.message }); }
    }

    if (url.pathname === '/api/mcp/bridge') {
      if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
      bridge.connect(url, req, res);
      return;
    }

    if (url.pathname === '/api/mcp/reply') {
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      if (!isTrustedPage(req)) return sendNoCorsJson(res, 403, { error: 'Forbidden' });
      try {
        const body = await readJsonBody(req);
        const ok = bridge.resolveReply(body);
        return sendNoCorsJson(res, ok ? 200 : 404, { ok });
      } catch (e) {
        return sendNoCorsJson(res, e.status || 400, { error: e.message });
      }
    }

    if (url.pathname === '/api/mcp/focus') {
      if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
      if (!isTrustedPage(req)) return sendNoCorsJson(res, 403, { error: 'Forbidden' });
      try {
        const body = await readJsonBody(req);
        const ok = bridge.setFocus(body?.clientId, body?.focused);
        return sendNoCorsJson(res, 200, { ok });
      } catch (e) {
        return sendNoCorsJson(res, e.status || 400, { error: e.message });
      }
    }

    if (url.pathname === '/mcp') {
      if (!checkAuth(req)) {
        return sendNoCorsJson(res, 401, { error: 'Unauthorized' });
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { Allow: 'POST' });
        return res.end();
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        return sendNoCorsJson(res, e.status || 400, rpcError(null, -32700, e.message));
      }
      if (Array.isArray(body)) {
        const replies = [];
        for (const item of body) {
          const r = await handleJsonRpc(item);
          if (r) replies.push(r);
        }
        if (!replies.length) { res.writeHead(202); return res.end(); }
        return sendNoCorsJson(res, 200, replies);
      }
      const reply = await handleJsonRpc(body);
      if (!reply) { res.writeHead(202); return res.end(); }
      return sendNoCorsJson(res, 200, reply);
    }

    return sendNoCorsJson(res, 404, { error: 'Not found' });
  }

  return {
    token: authToken,
    bridge,
    handleHttp,
    handleJsonRpc,
    setEnabled,
    writeDiscovery,
    get enabled() { return isEnabled; },
    close: () => { bridge.close(); cleanupDiscovery(); },
  };
}
