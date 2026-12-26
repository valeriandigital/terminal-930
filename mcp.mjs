#!/usr/bin/env node
// Stdio MCP launcher for Wickline (AGY, Codex, OpenCode, Claude Code, etc.).
// Auto-discovers the running Wickline server (desktop or `npm start`) via its local discovery
// file and forwards JSON-RPC 2.0 requests over localhost HTTP. Zero external dependencies.

import { readFileSync } from 'node:fs';
import readline from 'node:readline';
import { discoverServer, MCP_PROTOCOL_VERSION, TOOLS } from './lib/mcp.mjs';

const VERSION = (() => {
  try { return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version; }
  catch { return '0.0.0'; }
})();

function writeMessage(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

async function forwardToServer(msg) {
  const srv = discoverServer();
  if (!srv) return { offline: true };
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (srv.token) headers.Authorization = `Bearer ${srv.token}`;
  try {
    const r = await fetch(`${srv.url}/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(20000),
    });
    if (r.status === 202) return { empty: true };
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-json */ }
    if (!r.ok) {
      return { error: json?.error?.message || json?.error || `Wickline MCP HTTP ${r.status}` };
    }
    return { reply: json };
  } catch (e) {
    return { offline: true, cause: e?.message || String(e) };
  }
}

async function handleLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    writeMessage(rpcError(null, -32700, 'Parse error'));
    return;
  }

  const isNotification = msg && typeof msg === 'object' && msg.id === undefined;

  // Answer handshake, ping, and tools/list locally when Wickline isn't running yet so MCP
  // clients initialize cleanly and pick up Wickline automatically once the app opens.
  if (msg?.method === 'notifications/initialized' || msg?.method === 'notifications/cancelled') return;
  if (msg?.method === 'initialize') {
    writeMessage(rpcResult(msg.id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: { name: 'wickline', version: VERSION },
    }));
    return;
  }
  if (msg?.method === 'ping') {
    if (!isNotification) writeMessage(rpcResult(msg.id, {}));
    return;
  }
  if (msg?.method === 'tools/list') {
    writeMessage(rpcResult(msg.id, { tools: TOOLS }));
    return;
  }

  const res = await forwardToServer(msg);
  if (isNotification || res.empty) return;
  if (res.reply) {
    writeMessage(res.reply);
    return;
  }
  if (res.offline && msg?.method === 'tools/call') {
    writeMessage(rpcResult(msg.id, {
      content: [{
        type: 'text',
        text: JSON.stringify({
          error: 'Wickline is not running (or MCP is disabled). Start Wickline Desktop or `npm start` and try again.',
        }),
      }],
      isError: true,
    }));
    return;
  }
  writeMessage(rpcError(msg?.id ?? null, -32000, res.error || res.cause || 'Wickline server is not reachable'));
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  handleLine(line).catch((e) => {
    process.stderr.write(`[wickline-mcp] ${e?.stack || e}\n`);
  });
});
