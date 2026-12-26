import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applyMarketLimit, clientSetup, discoverServer, isAllowedOrigin, isLoopbackAddress, isLoopbackHost, MCP_PROTOCOL_VERSION, TOOLS } from '../lib/mcp.mjs';
import { createMcpBridge, handleUiRpc } from '../public/js/mcp-bridge.js';
import { startServer } from '../server.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function makeFakeContext() {
  const bars = [
    { time: 1700000000, open: 100, high: 105, low: 99, close: 104, volume: 1000 },
    { time: 1700003600, open: 104, high: 108, low: 103, close: 107, volume: 1200 },
    { time: 1700007200, open: 107, high: 110, low: 106, close: 109, volume: 900 },
    { time: 1700010800, open: 109, high: 112, low: 108, close: 111, volume: 1500 },
  ];
  const live = new Map([
    ['ind-1', {
      inst: { id: 'ind-1', type: 'sma', params: { period: 2 }, hidden: false },
      def: { name: 'SMA', overlay: true, strategy: false },
      out: { sma: [null, 105.5, 108, 110] },
      outLen: 4,
      markerData: [],
      error: 'script boom',
    }],
    ['strat-1', {
      inst: { id: 'strat-1', type: 'script', scriptId: 'my-strat', params: { fast: 5 }, hidden: false },
      def: { name: 'My Strategy', overlay: true, strategy: true },
      script: { id: 'my-strat' },
      out: { signal: [0, 1, 1, 0] },
      outLen: 4,
      markerData: [{ time: 1700003600, position: 'belowBar', shape: 'arrowUp', text: 'Buy' }],
      report: { summary: { netProfit: 420, winRate: 66.7 }, trades: [{ side: 'long', pnl: 420 }] },
    }],
  ]);
  const view = {
    destroyed: false,
    state: { symbol: 'yahoo:AAPL', tf: '1h', chartType: 'candles', logScale: false, compares: [], activeStrategy: 'strat-1' },
    ticker: 'AAPL',
    meta: { name: 'Apple Inc.', exchange: 'NASDAQ', precision: 2, tzOffset: -18000 },
    status: 'live',
    bars,
    lastBar: bars[bars.length - 1],
    tzZone: 'America/New_York',
    replay: null,
    live,
    drawings: { items: [{ id: 'd-1', type: 'hline', p1: { time: 1700000000, price: 105 }, color: '#ff0' }] },
    chart: { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 1, to: 3 }) }) },
    strategies: () => [live.get('strat-1')],
    rangeShown: () => null,
  };
  return {
    getViews: () => [view],
    getActiveView: () => view,
    getWorkspace: () => ({ layout: '1', active: 0 }),
    getAlerts: () => [
      { id: 'a-1', symbol: 'yahoo:AAPL', condition: 'above', price: 115 },
      { id: 'a-2', symbol: 'yahoo:MSFT', condition: 'below', price: 350 },
    ],
    getTrading: () => ({
      live: {
        settings: { balance: 100000 },
        cash: 95000,
        equity: 101200,
        openPnl: 6200,
        realized: -5000,
        stats: () => ({ trades: 1, winRate: 100, net: 250 }),
        positions: { 'yahoo:AAPL': { qty: 10, avg: 100 } },
        orders: [],
        trades: [{ symbol: 'yahoo:AAPL', pnl: 250 }],
      },
    }),
    getWatchlists: () => ({ active: 'default', lists: [{ id: 'default', name: 'Main', items: ['yahoo:AAPL'] }] }),
  };
}

function mcpPost(port, token, body, extraHeaders = {}) {
  return fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });
}

function openSseClient(port, clientId, ctx) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/api/mcp/bridge?id=${encodeURIComponent(clientId)}&popout=0`, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`SSE HTTP ${res.statusCode}`));
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let event = 'message';
          let data = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (event === 'ready') resolve({ close: () => req.destroy() });
          if (event === 'rpc' && data) {
            const rpc = JSON.parse(data);
            let payload;
            try { payload = { reqId: rpc.reqId, result: handleUiRpc(ctx, rpc.method, rpc.params) }; }
            catch (e) { payload = { reqId: rpc.reqId, error: e.message }; }
            fetch(`http://127.0.0.1:${port}/api/mcp/reply`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-Wickline': '1' },
              body: JSON.stringify(payload),
            }).catch(() => {});
          }
        }
      });
    });
    req.on('error', reject);
  });
}

test('host and origin loopback guards block DNS rebinding', () => {
  assert.equal(isLoopbackHost('127.0.0.1:41573'), true);
  assert.equal(isLoopbackHost('localhost:5173'), true);
  assert.equal(isLoopbackHost('[::1]:5173'), true);
  assert.equal(isLoopbackHost('evil.example.com'), false);
  assert.equal(isLoopbackHost('127.0.0.1.evil.com'), false);
  assert.equal(isAllowedOrigin(undefined), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:41573'), true);
  assert.equal(isAllowedOrigin('https://evil.example.com'), false);
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.10'), false);
});

test('applyMarketLimit truncates query_market lists with per-action defaults and caps', () => {
  const rows = Array.from({ length: 80 }, (_, i) => ({ s: `S${i}` }));
  const screener = applyMarketLimit('screener', { rows, insights: { total: 80 } });
  assert.equal(screener.rows.length, 50);
  assert.equal(screener.totalRows, 80);
  assert.equal(screener.truncated, true);

  const small = applyMarketLimit('screener', { rows: rows.slice(0, 3) });
  assert.equal(small.rows.length, 3);
  assert.equal(small.truncated, undefined);
  assert.equal(small.totalRows, undefined);

  const capped = applyMarketLimit('heatmap', { rows: Array.from({ length: 600 }, () => ({})) }, 9999);
  assert.equal(capped.rows.length, 500);
  assert.equal(capped.totalRows, 600);

  const optRows = Array.from({ length: 101 }, (_, i) => ({ strike: i }));
  const opts = applyMarketLimit('options', { rows: optRows, stats: { spot: 80 } }, 10);
  assert.equal(opts.rows.length, 10);
  assert.equal(opts.rows[0].strike, 75);
  assert.equal(opts.rows[opts.rows.length - 1].strike, 84);
  assert.equal(opts.totalRows, 101);
  assert.equal(opts.truncated, true);

  const news = applyMarketLimit('news', { stories: Array.from({ length: 30 }, () => ({})) });
  assert.equal(news.stories.length, 25);
  assert.equal(news.totalStories, 30);

  const cal = applyMarketLimit('calendar', {
    econ: Array.from({ length: 60 }, () => ({})),
    earnings: Array.from({ length: 60 }, () => ({})),
  }, 10);
  assert.equal(cal.econ.length, 10);
  assert.equal(cal.earnings.length, 10);
  assert.equal(cal.totalEcon, 60);
  assert.equal(cal.totalEarnings, 60);
  assert.equal(cal.truncated, true);

  const cap = applyMarketLimit('cryptocap', { bars: Array.from({ length: 150 }, (_, i) => ({ i })) });
  assert.equal(cap.bars.length, 100);
  assert.equal(cap.bars[0].i, 50);
  assert.equal(cap.totalBars, 150);

  const search = applyMarketLimit('search', Array.from({ length: 30 }, (_, i) => ({ i })));
  assert.equal(search.length, 20);
  assert.equal(applyMarketLimit('quotes', [1, 2, 3], 2).length, 2);
  assert.equal(applyMarketLimit('quotes', [1, 2, 3]).length, 3);

  const tool = TOOLS.find((t) => t.name === 'query_market');
  assert.equal(tool.inputSchema.properties.limit.type, 'integer');
});

test('bridge controller stays inert without a local MCP server or EventSource', () => {
  const bridge = createMcpBridge({ popout: false, getViews: () => [], getActiveView: () => null });
  assert.match(bridge.clientId, /^main-/);
  assert.equal(bridge.setEnabled(false), false);
  assert.equal(bridge.setEnabled(true), false);
  bridge.close();
});

test('handleUiRpc returns compact read-only snapshots for all UI tools', () => {
  const ctx = makeFakeContext();

  const ws = handleUiRpc(ctx, 'get_workspace');
  assert.equal(ws.layout, '1');
  assert.equal(ws.activePane, 0);
  assert.equal(ws.panes[0].ticker, 'AAPL');
  assert.equal(ws.panes[0].lastBar.close, 111);

  const visibleBars = handleUiRpc(ctx, 'get_bars', { range: 'visible', limit: 10 });
  assert.equal(visibleBars.returnedBars, 3);
  assert.equal(visibleBars.bars[0].close, 107);
  assert.equal(visibleBars.bars[2].close, 111);

  const inds = handleUiRpc(ctx, 'get_indicators', { limit: 2 });
  assert.equal(inds.indicators.length, 2);
  assert.deepEqual(inds.indicators[0].plots.sma.map((p) => p.value), [108, 110]);
  assert.equal(inds.indicators[1].markersCount, 1);
  assert.equal(inds.indicators[0].error, 'script boom');
  assert.equal(inds.indicators[1].error, null);

  const ann = handleUiRpc(ctx, 'get_annotations');
  assert.equal(ann.drawings.length, 1);
  assert.equal(ann.alerts.length, 1);
  assert.equal(ann.alerts[0].id, 'a-1');
  assert.equal(handleUiRpc(ctx, 'get_annotations', { allAlerts: true }).alerts.length, 2);

  const trading = handleUiRpc(ctx, 'get_trading_state');
  assert.equal(trading.paper.equity, 101200);
  assert.equal(trading.strategies.length, 1);
  assert.equal(trading.strategies[0].metrics.netProfit, 420);
});

test('MCP HTTP endpoint, auth, discovery file, SSE UI bridge, and stdio launcher work end-to-end', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'wickline-mcp-test-'));
  const { server, port, mcp } = await startServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir, mcp: true });
  const mcpFile = path.join(tmpDir, 'mcp.json');
  let sse = null;

  try {
    // 1. Health advertises mcp and discovery file is written with 0600 permissions
    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    assert.ok(health.features.includes('mcp'));
    assert.equal(existsSync(mcpFile), true);
    if (process.platform !== 'win32') {
      assert.equal(statSync(mcpFile).mode & 0o777, 0o600);
    }

    const prevEnv = process.env.WICKLINE_MCP_FILE;
    process.env.WICKLINE_MCP_FILE = mcpFile;
    try {
      const found = discoverServer();
      assert.equal(found.url, `http://127.0.0.1:${port}`);
      assert.equal(found.token, mcp.token);
    } finally {
      if (prevEnv === undefined) delete process.env.WICKLINE_MCP_FILE;
      else process.env.WICKLINE_MCP_FILE = prevEnv;
    }

    // 2. Auth and Origin checks
    assert.equal((await mcpPost(port, '', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    assert.equal((await mcpPost(port, 'wrong-token', { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 401);
    assert.equal((await mcpPost(port, mcp.token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.example' })).status, 403);

    // 3. Handshake, notification, ping, tools/list
    const init = await (await mcpPost(port, mcp.token, { jsonrpc: '2.0', id: 1, method: 'initialize' })).json();
    assert.equal(init.result.protocolVersion, MCP_PROTOCOL_VERSION);
    assert.equal(init.result.serverInfo.name, 'wickline');

    const notif = await mcpPost(port, mcp.token, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(notif.status, 202);

    const list = await (await mcpPost(port, mcp.token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    assert.equal(list.result.tools.length, TOOLS.length);

    // 4. Calling a UI tool without an open tab returns an isError tool result cleanly
    const noUi = await (await mcpPost(port, mcp.token, {
      jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_workspace', arguments: {} },
    })).json();
    assert.equal(noUi.result.isError, true);

    // 5. Connect simulated UI tab over SSE and query it via MCP HTTP
    const ctx = makeFakeContext();
    sse = await openSseClient(port, 'test-tab-1', ctx);

    const wsRes = await (await mcpPost(port, mcp.token, {
      jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_workspace', arguments: {} },
    })).json();
    assert.equal(wsRes.result.isError, undefined);
    const wsData = JSON.parse(wsRes.result.content[0].text);
    assert.equal(wsData.panes[0].ticker, 'AAPL');
    assert.equal(wsData.connectedWindows.length, 1);
    assert.equal(wsData.connectedWindows[0].clientId, 'test-tab-1');

    // query_market forwards server param names: cryptocap id=, options expiry=
    const capRes = await (await mcpPost(port, mcp.token, {
      jsonrpc: '2.0', id: 40, method: 'tools/call', params: { name: 'query_market', arguments: { action: 'cryptocap', symbol: 'NOPE' } },
    })).json();
    assert.equal(capRes.result.isError, true);
    assert.match(JSON.parse(capRes.result.content[0].text).error, /CRYPTOCAP:NOPE/);

    const optRes = await (await mcpPost(port, mcp.token, {
      jsonrpc: '2.0', id: 41, method: 'tools/call', params: { name: 'query_market', arguments: { action: 'options', symbol: 'NVDA', expiration: -1 } },
    })).json();
    assert.equal(optRes.result.isError, true);
    assert.equal(JSON.parse(optRes.result.content[0].text).error, 'bad expiry');

    // 6. Test stdio launcher (mcp.mjs) talking to this running server
    const child = spawn(process.execPath, [path.join(ROOT, 'mcp.mjs')], {
      env: { ...process.env, WICKLINE_MCP_FILE: mcpFile },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const replies = [];
    await new Promise((resolve, reject) => {
      let buf = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        let i;
        while ((i = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) replies.push(JSON.parse(line));
          if (replies.length === 3) resolve();
        }
      });
      child.on('error', reject);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize' })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/list' })}\n`);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'get_indicators', arguments: { limit: 2 } } })}\n`);
    });
    child.kill();

    assert.equal(replies[0].id, 10);
    assert.equal(replies[0].result.serverInfo.name, 'wickline');
    assert.equal(replies[1].id, 11);
    assert.equal(replies[1].result.tools.length, TOOLS.length);
    assert.equal(replies[2].id, 12);
    const indData = JSON.parse(replies[2].result.content[0].text);
    assert.equal(indData.indicators[0].name, 'SMA');
  } finally {
    sse?.close();
    await new Promise((r) => server.close(r));
    assert.equal(existsSync(mcpFile), false);
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('MCP is off by default and toggles on/off live through /api/mcp/settings', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'wickline-mcp-off-test-'));
  const prevEnv = process.env.WICKLINE_MCP;
  delete process.env.WICKLINE_MCP;
  const settings = (port, init = {}) => fetch(`http://127.0.0.1:${port}/api/mcp/settings`, init);
  const trusted = { headers: { 'Content-Type': 'application/json', 'X-Wickline': '1' } };
  let started;
  try {
    started = await startServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir });
    const { server, port, mcp } = started;
    assert.equal(mcp.enabled, false);
    assert.equal(existsSync(path.join(tmpDir, 'mcp.json')), false);
    assert.equal((await mcpPost(port, mcp.token, { jsonrpc: '2.0', id: 1, method: 'ping' })).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/mcp/bridge?id=x`)).status, 404);

    const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json();
    assert.ok(health.features.includes('mcp'));

    assert.equal((await (await settings(port, trusted)).json()).enabled, false);
    assert.equal((await settings(port)).status, 403);

    const crossPort = await settings(port, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Wickline': '1', Origin: `http://127.0.0.1:${port + 9}` },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(crossPort.status, 403);
    assert.equal(mcp.enabled, false);

    const badBody = await settings(port, { method: 'POST', ...trusted, body: JSON.stringify({}) });
    assert.equal(badBody.status, 400);

    const on = await settings(port, { method: 'POST', ...trusted, body: JSON.stringify({ enabled: true }) });
    assert.equal((await on.json()).enabled, true);
    assert.equal(mcp.enabled, true);
    assert.equal(JSON.parse(readFileSync(path.join(tmpDir, 'mcp-settings.json'), 'utf8')).enabled, true);
    if (process.platform !== 'win32') {
      assert.equal(statSync(path.join(tmpDir, 'mcp-settings.json')).mode & 0o777, 0o600);
      assert.equal(statSync(path.join(tmpDir, 'mcp.json')).mode & 0o777, 0o600);
    }
    const ping = await (await mcpPost(port, mcp.token, { jsonrpc: '2.0', id: 2, method: 'ping' })).json();
    assert.deepEqual(ping.result, {});

    const replyNoHeader = await fetch(`http://127.0.0.1:${port}/api/mcp/reply`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reqId: 'x' }),
    });
    assert.equal(replyNoHeader.status, 403);

    const off = await settings(port, { method: 'POST', ...trusted, body: JSON.stringify({ enabled: false }) });
    assert.equal((await off.json()).enabled, false);
    assert.equal(existsSync(path.join(tmpDir, 'mcp.json')), false);
    assert.equal((await mcpPost(port, mcp.token, { jsonrpc: '2.0', id: 3, method: 'ping' })).status, 404);

    // Re-enable, then a fresh server on the same dataDir starts enabled from the saved flag.
    await settings(port, { method: 'POST', ...trusted, body: JSON.stringify({ enabled: true }) });
    await new Promise((r) => server.close(r));
    started = await startServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir });
    assert.equal(started.mcp.enabled, true);
    assert.equal(existsSync(path.join(tmpDir, 'mcp.json')), true);
    const ping2 = await (await mcpPost(started.port, started.mcp.token, { jsonrpc: '2.0', id: 4, method: 'ping' })).json();
    assert.deepEqual(ping2.result, {});
  } finally {
    if (started) await new Promise((r) => started.server.close(r));
    if (prevEnv === undefined) delete process.env.WICKLINE_MCP;
    else process.env.WICKLINE_MCP = prevEnv;
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Copy setup: a launcher copied out of the app reaches the running server', async () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'wickline-mcp-setup-test-'));
  const { server, port, mcp } = await startServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir, mcp: true });
  try {
    const url = `http://127.0.0.1:${port}/api/mcp/setup`;
    assert.equal((await fetch(url)).status, 403, 'only the app\'s own page may ask');
    const source = (await (await fetch(url, { headers: { 'X-Wickline': '1' } })).json()).setup.mcpServers.wickline;
    assert.deepEqual(source, { command: 'node', args: [path.join(ROOT, 'mcp.mjs')], env: { WICKLINE_DATA_DIR: tmpDir } });
    assert.ok(!JSON.stringify(source).includes(mcp.token), 'the token stays out of it');

    const portable = clientSetup(tmpDir, { electron: true, execPath: 'C:\\Temp\\x\\Wickline.exe', env: { PORTABLE_EXECUTABLE_FILE: 'D:\\Wickline.exe' } }).mcpServers.wickline;
    assert.equal(portable.command, 'node');
    assert.equal(portable.env.ELECTRON_RUN_AS_NODE, undefined);
    const installed = clientSetup(tmpDir, { electron: true, execPath: process.execPath, env: {} }).mcpServers.wickline;
    assert.equal(installed.command, process.execPath);
    assert.equal(installed.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(installed.args[0], path.join(tmpDir, 'mcp', 'mcp.mjs'));

    const child = spawn(installed.command, installed.args, { env: { ...process.env, WICKLINE_MCP_FILE: '', ...installed.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    try {
      const line = new Promise((resolve) => { child.stdout.once('data', (d) => resolve(String(d))); });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_workspace', arguments: {} } })}\n`);
      const reply = JSON.parse(await line);
      assert.equal(reply.id, 7);
      assert.match(reply.result.content[0].text, /No open Wickline UI tab/, 'it reached this server, which has no page open');
    } finally { child.kill(); }
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
