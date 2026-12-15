// Interactive Brokers recent/live US-equity adapter.
//
// Keeps all TWS/IB Gateway protocol details out of the chart and server routing.
// One shared 1-minute TRADES subscription is opened per symbol/session mode and
// fanned out to every chart that needs it.
//
// This first integration is deliberately read-only. Order placement is not exposed.

const DEFAULT_CONFIG = Object.freeze({ host: '127.0.0.1', port: 7497, clientId: 930 });
const CONNECT_TIMEOUT = 8000;
const RECONNECT_MIN = 1500;
const RECONNECT_MAX = 15000;

const cleanConfig = (value = {}) => ({
  host: String(value.host || DEFAULT_CONFIG.host).trim().slice(0, 200) || DEFAULT_CONFIG.host,
  port: Number.isInteger(Number(value.port)) && Number(value.port) > 0 && Number(value.port) <= 65535
    ? Number(value.port) : DEFAULT_CONFIG.port,
  clientId: Number.isInteger(Number(value.clientId)) && Number(value.clientId) >= 0 && Number(value.clientId) <= 2147483647
    ? Number(value.clientId) : DEFAULT_CONFIG.clientId,
});

const normalizeSymbol = (symbol) => {
  const s = String(symbol || '').trim().toUpperCase();
  if (!/^[A-Z0-9.-]{1,20}$/.test(s)) throw Object.assign(new Error('Unsupported IBKR symbol'), { status: 400 });
  // IBKR uses a space for the common US class-share form (BRK B, BF B).
  return s.replace(/^([A-Z]{1,5})-([A-Z])$/, '$1 $2');
};

const normalizedBar = (time, open, high, low, close, volume) => {
  const t = Number(time);
  if (!Number.isFinite(t) || t <= 0) return null;
  const nums = [open, high, low, close].map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return {
    time: Math.floor(t),
    open: nums[0],
    high: nums[1],
    low: nums[2],
    close: nums[3],
    volume: Number.isFinite(Number(volume)) && Number(volume) > 0 ? Number(volume) : 0,
  };
};

export class IbkrMarketData {
  constructor(config = {}) {
    this.config = cleanConfig(config);
    this.apiModule = null;
    this.ib = null;
    this.connecting = null;
    this.connected = false;
    this.lastError = null;
    this.serverVersion = null;
    this.nextReqId = 930000;
    this.subscriptions = new Map(); // symbol|RTH -> shared subscription
    this.byReqId = new Map();
    this.reconnectTimer = null;
    this.reconnectDelay = RECONNECT_MIN;
    this.shuttingDown = false;
  }

  configure(config = {}) {
    const next = cleanConfig(config);
    if (JSON.stringify(next) === JSON.stringify(this.config)) return false;
    this.config = next;
    this._dropConnection('configuration changed');
    if (this.subscriptions.size) this._scheduleReconnect(0);
    return true;
  }

  status() {
    return {
      state: this.lastError ? 'error' : this.connected ? 'connected' : this.connecting ? 'connecting' : 'disconnected',
      connected: this.connected,
      host: this.config.host,
      port: this.config.port,
      clientId: this.config.clientId,
      ...(this.serverVersion != null ? { serverVersion: this.serverVersion } : {}),
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  async testConnection() {
    await this.ensureConnected();
    return this.status();
  }

  /** Connects and proves that API market-data entitlement works, not merely that the socket opened. */
  async testMarketData({ symbol = 'AAPL', timeoutMs = 30000 } = {}) {
    await this.ensureConnected();
    return new Promise((resolve, reject) => {
      let done = false;
      let unsubscribe = () => {};
      const finish = (error, bars = null) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        unsubscribe();
        if (error) reject(error);
        else resolve({ ...this.status(), marketData: true, symbol, bars: bars?.length || 0 });
      };
      const timer = setTimeout(() => finish(new Error(`IBKR connected, but no ${symbol} market data arrived`)), timeoutMs);
      unsubscribe = this.subscribe(symbol, {
        useRTH: true,
        onSeed: ({ bars }) => finish(null, bars),
        onError: ({ error, code }) => finish(Object.assign(new Error(error || 'IBKR market data error'), { code })),
      });
    });
  }

  async ensureConnected() {
    if (this.connected && this.ib) return this.ib;
    if (this.connecting) return this.connecting;

    this.connecting = (async () => {
      const mod = this.apiModule ||= await import('@stoqey/ib');
      const api = mod.default && typeof mod.default === 'object' ? { ...mod.default, ...mod } : mod;
      const { IBApi, EventName } = api;
      if (!IBApi || !EventName) throw new Error('Unsupported @stoqey/ib module');
      const ib = new IBApi({
        host: this.config.host,
        port: this.config.port,
        clientId: this.config.clientId,
      });

      this.ib = ib;
      this.connected = false;
      this.lastError = null;

      let settled = false;
      let timeout;
      const connected = new Promise((resolve, reject) => {
        timeout = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error(`IBKR connection timed out at ${this.config.host}:${this.config.port}`));
        }, CONNECT_TIMEOUT);

        ib.once(EventName.connected, () => {
          this.connected = true;
          this.lastError = null;
          this.reconnectDelay = RECONNECT_MIN;
          this._emitAllStatus('connected');
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve(ib);
          }
        });

        ib.on(EventName.server, (version) => {
          if (Number.isFinite(Number(version))) this.serverVersion = Number(version);
        });

        ib.on(EventName.disconnected, () => {
          if (ib !== this.ib) return;
          this.connected = false;
          this.connecting = null;
          for (const sub of this.subscriptions.values()) {
            if (sub.reqId != null) this.byReqId.delete(sub.reqId);
            sub.reqId = null;
            clearTimeout(sub.seedTimer);
            sub.seedTimer = null;
          }
          this._emitAllStatus('disconnected');
          if (!this.shuttingDown && this.subscriptions.size) this._scheduleReconnect();
        });

        ib.on(EventName.error, (error, code, reqId) => {
          const message = error?.message || String(error || 'IBKR error');
          const ncode = Number(code);

          // IBKR keeps the local socket alive during some server/farm interruptions. Make those
          // visible to the chart, and re-request subscriptions when IBKR explicitly says data was lost.
          if (ncode === 1100) {
            this.lastError = `${message} (IBKR 1100)`;
            this._emitAllStatus('error', this.lastError);
            return;
          }
          if (ncode === 1101) {
            this.lastError = null;
            for (const sub of this.subscriptions.values()) {
              if (sub.reqId != null) this.byReqId.delete(sub.reqId);
              sub.reqId = null;
              sub.seeded = false;
              clearTimeout(sub.seedTimer);
              sub.seedTimer = null;
              this._notify(sub, 'status', { state: 'connecting' });
              this._startSubscription(sub).catch(() => {});
            }
            return;
          }
          if (ncode === 1102) {
            this.lastError = null;
            this._emitAllStatus('connected');
            return;
          }
          if (ncode === 2103 || ncode === 2105) {
            this.lastError = `${message} (IBKR ${ncode})`;
            this._emitAllStatus('error', this.lastError);
            return;
          }
          if (ncode === 2104 || ncode === 2106) {
            this.lastError = null;
            this._emitAllStatus('connected');
            return;
          }

          // Other informational farm messages are useful in TWS logs but should not turn a healthy stream red.
          const informational = new Set([2107, 2108, 2158]);
          const sub = this.byReqId.get(Number(reqId));
          if (sub && !informational.has(ncode)) {
            sub.lastError = `${message}${ncode ? ` (IBKR ${ncode})` : ''}`;
            this._notify(sub, 'error', { error: sub.lastError, code: ncode || null });

            // A bust event deactivates the historical keepUpToDate subscription. Re-seed it.
            if (ncode === 10225) {
              this.byReqId.delete(sub.reqId);
              sub.reqId = null;
              sub.seeded = false;
              this._startSubscription(sub).catch(() => {});
            }
          }
          if (!sub && !informational.has(ncode)) {
            this.lastError = `${message}${ncode ? ` (IBKR ${ncode})` : ''}`;
          }
        });

        ib.on(EventName.historicalData, (reqId, time, open, high, low, close, volume) => {
          const sub = this.byReqId.get(Number(reqId));
          if (!sub) return;
          const bar = normalizedBar(time, open, high, low, close, volume);
          if (!bar) {
            // The classic socket protocol marks the end of the historical seed with a
            // non-numeric "finished-..." time. Newer clients may simply go quiet instead,
            // so we also have the debounce below.
            this._flushSeed(sub);
            return;
          }
          sub.bars.set(bar.time, bar);
          this._scheduleSeed(sub);
        });

        ib.on(EventName.historicalDataUpdate, (reqId, time, open, high, low, close, volume) => {
          const sub = this.byReqId.get(Number(reqId));
          if (!sub) return;
          const bar = normalizedBar(time, open, high, low, close, volume);
          if (!bar) return;
          if (!sub.seeded) this._flushSeed(sub);
          sub.bars.set(bar.time, bar);
          sub.lastUpdate = Date.now();
          sub.lastError = null;
          this._trimBars(sub);
          this._notify(sub, 'bar', { bar, bars: [...sub.bars.values()] });
          this._notify(sub, 'status', { state: 'live' });
        });
      });

      try {
        ib.connect();
        return await connected;
      } catch (e) {
        clearTimeout(timeout);
        if (ib === this.ib) {
          this.lastError = e?.message || String(e);
          this.connected = false;
          try { ib.disconnect(); } catch {}
          this.ib = null;
          this._emitAllStatus('error', this.lastError);
        }
        throw e;
      }
    })();

    try {
      return await this.connecting;
    } finally {
      if (!this.connected) this.connecting = null;
    }
  }

  subscribe(symbol, { useRTH = false, onSeed = null, onBar = null, onStatus = null, onError = null } = {}) {
    const normalized = normalizeSymbol(symbol);
    const key = `${normalized}|${useRTH ? 'rth' : 'ext'}`;
    let sub = this.subscriptions.get(key);
    if (!sub) {
      sub = {
        key,
        symbol: normalized,
        useRTH: !!useRTH,
        reqId: null,
        bars: new Map(),
        listeners: new Set(),
        seeded: false,
        seedTimer: null,
        lastUpdate: null,
        lastError: null,
      };
      this.subscriptions.set(key, sub);
    }

    const listener = { onSeed, onBar, onStatus, onError };
    sub.listeners.add(listener);
    if (sub.seeded && sub.bars.size) {
      const seededBars = [...sub.bars.values()].sort((a, b) => a.time - b.time);
      queueMicrotask(() => {
        if (!sub.listeners.has(listener)) return;
        onSeed?.({ bars: seededBars });
        const error = sub.lastError || this.lastError;
        onStatus?.(error
          ? { state: 'error', error }
          : { state: this.connected ? 'ready' : 'disconnected' });
      });
    } else {
      onStatus?.({ state: 'connecting' });
    }

    this._startSubscription(sub).catch((e) => {
      if (!sub.listeners.has(listener)) return;
      const error = e?.message || String(e);
      sub.lastError = error;
      onError?.({ error });
      onStatus?.({ state: 'error', error });
    });

    return () => {
      sub.listeners.delete(listener);
      if (sub.listeners.size) return;
      clearTimeout(sub.seedTimer);
      if (sub.reqId != null) {
        this.byReqId.delete(sub.reqId);
        try { this.ib?.cancelHistoricalData(sub.reqId); } catch {}
      }
      this.subscriptions.delete(key);
      if (!this.subscriptions.size) clearTimeout(this.reconnectTimer);
    };
  }

  async _startSubscription(sub) {
    await this.ensureConnected();
    if (!sub.listeners.size || sub.reqId != null) return;

    sub.reqId = this.nextReqId++;
    sub.seeded = false;
    sub.lastError = null;
    sub.bars.clear();
    this.byReqId.set(sub.reqId, sub);
    this._notify(sub, 'status', { state: 'connecting' });

    const contract = {
      symbol: sub.symbol,
      secType: 'STK',
      exchange: 'SMART',
      currency: 'USD',
    };

    // Two calendar weeks leave several complete sessions after the arbitrary first partial day is
    // discarded at the handoff. Phase 3 will persist that boundary instead of rebuilding it at start.
    this.ib.reqHistoricalData(
      sub.reqId,
      contract,
      '',
      '2 W',
      '1 min',
      'TRADES',
      sub.useRTH ? 1 : 0,
      2,
      true,
    );
  }

  _scheduleSeed(sub) {
    clearTimeout(sub.seedTimer);
    sub.seedTimer = setTimeout(() => this._flushSeed(sub), 5000);
  }

  _flushSeed(sub) {
    clearTimeout(sub.seedTimer);
    sub.seedTimer = null;
    if (sub.seeded || !sub.bars.size) return;
    sub.seeded = true;
    this._trimBars(sub);
    const bars = [...sub.bars.values()].sort((a, b) => a.time - b.time);
    this._notify(sub, 'seed', { bars });
    this._notify(sub, 'status', { state: 'ready' });
  }

  _trimBars(sub) {
    // Two weeks of 1m data is small, but keep a hard guard so a long-running desktop session
    // cannot grow without bound if IBKR ever changes the seed semantics.
    const max = 12000;
    while (sub.bars.size > max) sub.bars.delete(sub.bars.keys().next().value);
  }

  _notify(sub, type, payload) {
    for (const listener of sub.listeners) {
      try {
        if (type === 'seed') listener.onSeed?.(payload);
        else if (type === 'bar') listener.onBar?.(payload);
        else if (type === 'status') listener.onStatus?.(payload);
        else if (type === 'error') listener.onError?.(payload);
      } catch { /* one chart must not break the shared stream */ }
    }
  }

  _emitAllStatus(state, error = null) {
    for (const sub of this.subscriptions.values()) this._notify(sub, 'status', { state, ...(error ? { error } : {}) });
  }

  _scheduleReconnect(delay = this.reconnectDelay) {
    if (this.shuttingDown || this.reconnectTimer || !this.subscriptions.size) return;
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      try {
        await this.ensureConnected();
        for (const sub of this.subscriptions.values()) this._startSubscription(sub).catch(() => {});
      } catch {
        this.reconnectDelay = Math.min(RECONNECT_MAX, Math.max(RECONNECT_MIN, this.reconnectDelay * 2));
        this._scheduleReconnect();
      }
    }, Math.max(0, delay));
  }

  _dropConnection(reason = null) {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.connected = false;
    this.connecting = null;
    if (reason) this.lastError = null;
    for (const sub of this.subscriptions.values()) {
      clearTimeout(sub.seedTimer);
      sub.seedTimer = null;
      sub.reqId = null;
      sub.seeded = false;
    }
    this.byReqId.clear();
    const ib = this.ib;
    this.ib = null;
    try { ib?.disconnect(); } catch {}
  }

  close() {
    this.shuttingDown = true;
    clearTimeout(this.reconnectTimer);
    for (const sub of this.subscriptions.values()) clearTimeout(sub.seedTimer);
    this.subscriptions.clear();
    this.byReqId.clear();
    this._dropConnection();
  }
}

export const ibkrDefaults = () => ({ ...DEFAULT_CONFIG });
export const ibkrContractSymbol = normalizeSymbol;
