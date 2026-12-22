// Themed select menus (js/themed-select.js) in a real, hidden Electron window placed offscreen:
//   every select the app shows, panel by panel (header, watchlist, markets, alerts, search, script
//   editor, settings, screener, heatmap, news, strategy tester, trading, replay, drawing label editor,
//   volume profile): a trusted left press is cancelled and opens the themed menu under the select, a
//   pick fires one input and one change with the option's value, each opening key (Down, Up, Enter,
//   Space, Alt+Down, F4) opens it, Escape closes only the menu, and the operating system's list never
//   opens. After each panel opens, a guard lists every select on the page and fails on any the menu
//   does not serve. Then: the keys of an open menu, and the menu closing on re-render, hide, outside
//   press, scroll, resize and blur. Last, screenshots of six open menus in the dark and light themes
//   (and the closed look of the selects without the .select class) go to WICKLINE_TS_SHOTS.
// Run: npm run test:e2e:selects. No live market data: every request off the local app is cancelled,
// and the screener and market lists get fixtures.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(import.meta.url);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!process.versions.electron) {
  const { createRequire } = await import('node:module');
  const { spawn } = await import('node:child_process');
  const { startServer } = await import('../server.mjs');
  const electron = createRequire(import.meta.url)('electron');
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    const code = await new Promise((resolve, reject) => {
      const env = {
        ...process.env,
        WICKLINE_TS_PROFILE: mkdtempSync(path.join(os.tmpdir(), 'wickline-selects-')),
        WICKLINE_TS_ORIGIN: `http://127.0.0.1:${port}`,
        WICKLINE_TS_SHOTS: process.env.WICKLINE_TS_SHOTS || path.join(os.tmpdir(), 'wickline-select-shots'),
      };
      delete env.ELECTRON_RUN_AS_NODE;
      delete env.NODE_OPTIONS;
      const child = spawn(electron, [file, 'run'], { windowsHide: true, stdio: 'inherit', env });
      const timer = setTimeout(() => { child.kill(); reject(new Error('timed out')); }, 600000);
      child.on('error', (e) => { clearTimeout(timer); reject(e); });
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    assert.equal(code, 0, 'themed selects failed');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    server.close();
  }
} else {
  const { app, BrowserWindow, session } = await import('electron');
  app.setPath('userData', process.env.WICKLINE_TS_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_TS_ORIGIN;
    const SHOTS = process.env.WICKLINE_TS_SHOTS;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const u = new URL(details.url);
      callback({ cancel: !['blob:', 'data:'].includes(u.protocol) && (u.origin !== origin || (u.pathname.startsWith('/api/') && u.pathname !== '/api/health')) });
    });
    let failed = 0, passed = 0;
    const check = (name, ok, detail = '') => {
      if (ok) passed++; else failed++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` - ${detail}` : ''}`);
    };
    // Hidden and offscreen: a native list that still opened would land off the screen too.
    const win = new BrowserWindow({ x: -10000, y: -10000, width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
    const bounds = win.getBounds();
    if (bounds.x > -5000 || bounds.y > -5000 || win.isVisible()) {
      console.log(`  FAIL the test window is hidden and offscreen - ${JSON.stringify(bounds)}`);
      app.exit(1);
      return;
    }
    const J = JSON.stringify;
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (code, ms = 4000) => {
      for (let t = 0; t < ms; t += 40) { try { if (await run(code)) return true; } catch { /* reloading */ } await wait(40); }
      return false;
    };
    const send = (ev) => win.webContents.sendInputEvent(ev);
    const mouseAt = async ({ x, y }) => {
      x = Math.round(x); y = Math.round(y);
      send({ type: 'mouseMove', x, y });
      send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
      await wait(60);
    };
    const press = async (keyCode, { modifiers = [], char = null } = {}) => {
      send({ type: 'keyDown', keyCode, modifiers });
      if (char) send({ type: 'char', keyCode: char, modifiers });
      send({ type: 'keyUp', keyCode, modifiers });
      await wait(40);
    };

    // Bars without the network, no native popups or notifications.
    const FIXTURE = `(() => {
      window.__native ??= 0;
      window.alert = window.confirm = window.prompt = () => { window.__native++; return false; };
      window.Notification = class { static permission = 'denied'; static requestPermission() { return Promise.resolve('denied'); } };
      for (const v of window.__wickline.views()) {
        v.loadGen++; v.feed?.close(); v.feed = { close() {}, canLoadMore: false };
        v.bars = Array.from({ length: 200 }, (_, i) => ({ time: 1700000000 + i * 86400, open: 100 + i, high: 104 + i, low: 98 + i, close: 102 + i, volume: 1000 }));
        v.meta = { precision: 2, tzOffset: 0 }; v.drawings.setContext(v.state.symbol, v.tf.sec);
        v.renderAll(true); v.showError(null); v.q('.overlay.loading').hidden = true;
      }
      window.V = () => window.__wickline.views();
      return true;
    })()`;
    // The screener and the US stock list from fixtures (the requests would leave the app).
    const SECTORS = ['Technology', 'Energy', 'Financial Services', 'Healthcare', 'Industrials'];
    const ROWS = Array.from({ length: 40 }, (_, i) => ({
      s: `T${i}`, n: `Test company ${i}`, sec: SECTORS[i % SECTORS.length], ind: 'Test', p: 10 + i, c: (i % 7) - 3, m: (i + 1) * 3e9,
      v: 1e6 + i * 1e4, av: 1e6, rv: 1 + (i % 3) / 2, d50: i % 5 - 2, d200: i % 9 - 4, h52: -i, r1m: i % 11 - 5, rsi: 30 + i, gap: 0.5, sig: [],
    }));
    const SCREENER = {
      rows: ROWS, updated: Date.now(), fx: 1, capCur: 'USD', tech: { done: 1, total: 1 },
      insights: { up: 20, down: 20, above50: 50, above200: 50, newHighs: 1, newLows: 1, unusualVolume: 2, earnings: 0, sectors: SECTORS.map((sec, i) => ({ sec, up: 4, down: 4, change: i - 2 })) },
    };
    const UNIVERSE = ROWS.map((r) => ({ s: r.s, n: r.n, p: r.p, c: r.c, m: r.m, sec: r.sec }));
    const HELPER = `(async () => {
      const real = window.fetch;
      const answer = (body) => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
      window.fetch = (input, init) => {
        const u = String(input?.url ?? input);
        if (u.includes('api/screener?market=')) return answer(${J(SCREENER)});
        if (u.includes('api/universe/us-stocks')) return answer(${J(UNIVERSE)});
        return real(input, init);
      };
      const ts = await import('/js/themed-select.js');
      const desc = (s) => {
        if (s.id) return '#' + s.id;
        const host = s.parentElement?.closest('[id]');
        const own = s.name ? 'name=' + s.name : s.dataset.f ? 'f=' + s.dataset.f : s.dataset.vp ? 'vp=' + s.dataset.vp
          : s.dataset.pe ? 'pe=' + s.dataset.pe : s.dataset.rp ? 'rp=' + s.dataset.rp : '.' + [...s.classList].filter((c) => c !== 'ts-open').join('.');
        const box = s.closest('.vp-panel') ? 'vp-panel' : s.closest('.point-editor') ? 'point-editor' : s.closest('.replay-bar') ? 'replay-bar' : host?.id || 'body';
        return box + '>' + own;
      };
      const shown = (el) => el.isConnected && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const rec = { md: [], change: [], input: [] };
      // What happened while a menu was held open for a screenshot.
      const held = { sel: null, log: [] };
      const note = (e) => { if (held.sel) held.log.push(e.type + ':' + (e.target === window || e.target === document ? 'window' : e.target.tagName + '.' + String(e.target.className).slice(0, 30))); };
      for (const t of ['scroll', 'resize', 'blur', 'focusout']) addEventListener(t, note, true);
      addEventListener('mousedown', (e) => { if (e.target.tagName === 'SELECT') rec.md.push({ d: desc(e.target), dp: e.defaultPrevented, trusted: e.isTrusted }); }, true);
      document.addEventListener('change', (e) => { if (e.target.tagName === 'SELECT') rec.change.push({ d: desc(e.target), v: e.target.value, bubbles: e.bubbles }); }, true);
      document.addEventListener('input', (e) => { if (e.target.tagName === 'SELECT') rec.input.push({ d: desc(e.target), v: e.target.value, bubbles: e.bubbles }); }, true);
      const box = (r, pad = 24) => {
        const x = Math.max(0, Math.floor(r.left - pad)), y = Math.max(0, Math.floor(r.top - pad));
        return { x, y, width: Math.min(innerWidth, Math.ceil(r.right + pad)) - x, height: Math.min(innerHeight, Math.ceil(r.bottom + pad)) - y };
      };
      // Scroll and resize events wait for the next frame (about one a second in a hidden window).
      const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      window.__ts = {
        ts, desc, rec, frame,
        all: () => [...document.querySelectorAll('select')].map((s) => ({ d: desc(s), shown: shown(s), handled: ts.handles(s) })),
        find: (d) => [...document.querySelectorAll('select')].find((s) => desc(s) === d && shown(s)) || null,
        reset() { rec.md.length = 0; rec.change.length = 0; rec.input.length = 0; },
        async prep(d) {
          ts.closeMenu();
          const s = this.find(d);
          if (!s) return null;
          let r = s.getBoundingClientRect();
          let scrolled = false;
          const at = (q) => { const h = document.elementFromPoint(q.left + Math.min(q.width / 2, 30), q.top + q.height / 2); return h === s || s.contains(h); };
          if (r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth || !at(r)) { // off the window, or scrolled out of its box
            s.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
            scrolled = true;
            await frame(); // its scroll event comes with the next frame
            r = s.getBoundingClientRect();
          }
          const x = r.left + Math.min(r.width / 2, 30), y = r.top + r.height / 2;
          const hit = document.elementFromPoint(x, y);
          this.reset();
          return { x, y, scrolled, hit: hit === s || s.contains(hit), over: hit ? hit.tagName + '.' + hit.className + ' at ' + JSON.stringify([Math.round(x), Math.round(y), innerWidth, innerHeight, Math.round(r.top), Math.round(r.bottom)]) : null, value: s.value };
        },
        state(d) {
          const o = ts.openState();
          const s = this.find(d);
          const m = o?.menu;
          const r = m?.getBoundingClientRect();
          const sr = s?.getBoundingClientRect();
          const act = s?.getAttribute('aria-activedescendant');
          const on = m?.querySelector('[role=option].on');
          return {
            open: !!o, owner: o ? desc(o.select) : null, same: !!o && o.select === s,
            visible: !!m && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight + 1 && r.left >= 0 && r.right <= innerWidth + 1,
            wide: !!m && !!sr && r.width >= sr.width - 1,
            under: !!m && !!sr && (Math.abs(r.top - sr.bottom) < 12 || Math.abs(r.bottom - sr.top) < 12),
            aria: !!m && m.getAttribute('role') === 'listbox' && s?.getAttribute('aria-expanded') === 'true' && s.getAttribute('aria-controls') === m.id
              && (!act || document.getElementById(act)?.getAttribute('role') === 'option'),
            focus: !!s && document.activeElement === s,
            rows: m ? m.querySelectorAll('[role=option]').length : 0, groups: m ? m.querySelectorAll('.ts-group').length : 0,
            active: o ? o.active : -1, activeLabel: act ? document.getElementById(act)?.textContent.trim() : null,
            onInView: !on || (on.offsetTop >= m.scrollTop - 1 && on.offsetTop + on.offsetHeight <= m.scrollTop + m.clientHeight + 1),
            value: s?.value ?? null,
          };
        },
        target() {
          const o = ts.openState();
          if (!o) return null;
          const s = o.select;
          const rows = [...o.menu.querySelectorAll('[role=option]')];
          const items = ts.menuItems(s).options;
          const cur = items.findIndex((i) => i.index === s.selectedIndex);
          let k = -1;
          for (let i = cur + 1; i < items.length && k < 0; i++) if (!items[i].disabled) k = i;
          for (let i = cur - 1; i >= 0 && k < 0; i--) if (!items[i].disabled) k = i;
          if (k < 0) return null;
          rows[k].scrollIntoView({ block: 'nearest' });
          const r = rows[k].getBoundingClientRect();
          return { k, value: s.options[items[k].index].value, label: items[k].label, x: r.left + r.width / 2, y: r.top + r.height / 2 };
        },
        rowAt(k) { const r = ts.openState()?.menu.querySelectorAll('[role=option]')[k]?.getBoundingClientRect(); return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null; },
        menuShot(d) {
          const s = this.find(d), m = ts.openState()?.menu;
          if (!s || !m) return null;
          const a = s.getBoundingClientRect(), b = m.getBoundingClientRect();
          return box({ left: Math.min(a.left, b.left), top: Math.min(a.top, b.top), right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom) });
        },
        hold(d) { held.sel = this.find(d); held.log.length = 0; return true; },
        held() {
          const s = held.sel, o = ts.openState(); held.sel = null;
          const m = o?.menu, r = m?.getBoundingClientRect();
          const h = r && document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 40));
          return { open: !!o && o.select === s, top: !!h && m.contains(h), over: h && !m.contains(h) ? h.tagName + '.' + String(h.className).slice(0, 40) : null,
            opacity: m ? getComputedStyle(m).opacity : null, anim: m ? m.getAnimations().map((a) => a.playState + ':' + a.currentTime) : null,
            connected: !!s?.isConnected, shown: !!s && shown(s), log: held.log.slice(0, 12) };
        },
        elShot(sel) { const el = document.querySelector(sel); return el && shown(el) ? box(el.getBoundingClientRect(), 12) : null; },
      };
      return true;
    })()`;

    const tested = new Map(); // descriptor -> passed
    // One select, start to end: press, menu, pick, opening keys, Escape, no native list.
    async function exercise(d) {
      if (tested.has(d)) return;
      tested.set(d, false);
      const bad = [];
      const p = await run(`__ts.prep(${J(d)})`);
      if (!p) { check(`${d}: shown`, false, 'not on the page'); return; }
      if (!p.hit) bad.push(`covered by ${p.over}`);
      win.webContents.focus();
      await mouseAt(p);
      const opened = await until(`__ts.state(${J(d)}).same`, 2000);
      const s = await run(`__ts.state(${J(d)})`);
      const md = await run(`__ts.rec.md.slice()`);
      if (!(md.length === 1 && md[0].dp && md[0].trusted)) bad.push(`press not cancelled ${J(md)}`);
      if (!opened || !s.visible || !s.wide || !s.under || !s.aria || !s.focus || !s.rows || !s.onInView) bad.push(`menu ${J(s)}`);
      const tgt = await run(`__ts.target()`);
      if (!tgt) bad.push('no other option to pick');
      else {
        await mouseAt(tgt);
        await until(`__ts.rec.change.length > 0`, 2000);
        await wait(150);
        const r = await run(`({ change: __ts.rec.change.slice(), input: __ts.rec.input.slice(), open: !!__ts.ts.openState() })`);
        if (!(r.change.length === 1 && r.input.length === 1 && r.change[0].v === tgt.value && r.change[0].d === d && r.change[0].bubbles && !r.open)) bad.push(`pick ${tgt.value}: ${J(r)}`);
      }
      const KEYS = [['ArrowDown', 'Down'], ['ArrowUp', 'Up'], ['Enter', 'Return', '\r'], ['Space', 'Space', ' '], ['Alt+ArrowDown', 'Down', null, ['alt']], ['F4', 'F4']];
      for (const [name, keyCode, char, modifiers = []] of KEYS) {
        const before = await run(`(() => { const s = __ts.find(${J(d)}); if (!s) return null; __ts.ts.closeMenu(); s.focus({ preventScroll: true }); __ts.reset(); return s.value; })()`);
        if (before === null) { bad.push(`${name}: the select is gone`); break; }
        win.webContents.focus();
        await press(keyCode, { modifiers, char });
        const keyOpened = await until(`__ts.state(${J(d)}).same`, 1500);
        const st = await run(`__ts.state(${J(d)})`);
        const events = await run(`__ts.rec.change.length + __ts.rec.input.length`);
        if (!keyOpened || !st.visible || st.value !== before || events) bad.push(`${name}: ${J({ keyOpened, st, events })}`);
        await press('Escape');
        const closed = await until(`!__ts.ts.openState()`, 1500);
        const still = await run(`!!__ts.find(${J(d)}) && document.activeElement === __ts.find(${J(d)})`);
        if (!closed || !still) bad.push(`${name}, Escape: ${J({ closed, still })}`);
      }
      await wait(1000); // :open settles late
      if (await run(`__ts.find(${J(d)})?.matches(':open') ?? false`)) bad.push('the native list is open');
      check(`${d}: press cancelled, themed menu, one change on pick, 6 opening keys, Escape`, !bad.length, bad.join(' | '));
      tested.set(d, !bad.length);
    }
    // After a panel opens: every select is one the menu serves; each shown one is exercised.
    async function guard(panel, order = []) {
      await run(`__ts.frame().then(() => true)`); // events the panel's opening queued (a focus scroll, a resize) come first
      const all = await run(`__ts.all()`);
      const unhandled = all.filter((s) => !s.handled);
      check(`${panel}: the ${all.length} selects on the page are all served by the themed menu`, !unhandled.length, J(unhandled));
      for (const d of order) await exercise(d);
      for (const s of await run(`__ts.all()`)) if (s.shown && !tested.has(s.d)) await exercise(s.d);
    }
    const panelOpen = (sel) => until(`(() => { const el = document.querySelector(${J(sel)}); return !!el && !el.hidden; })()`, 6000);

    try {
      await win.loadURL(`${origin}/?e2e#s=YAHOO:AAPL&tf=1D`);
      if (!await until(`!!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 15000)) throw new Error('The app did not initialize');
      await run(FIXTURE);
      await run(HELPER);
      await wait(200);
      check('the window is hidden and offscreen', !win.isVisible() && win.getBounds().x <= -5000, J(win.getBounds()));

      // Header and watchlist (a second list, so there is another option to pick).
      await run(`(() => {
        document.querySelector('.side-tabs [data-tab="watchlist"]').click();
        document.querySelector('#wl-list-new').click();
        const name = document.querySelector('#wl-list-name');
        name.value = 'Second';
        name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        return true;
      })()`);
      await wait(150);
      await guard('header and watchlist', ['#chart-type', '#wl-list']);

      // Open-menu keys, on the header's chart type and the long time zone list further down.
      {
        const d = '#chart-type';
        await run(`(() => { const s = __ts.find('#chart-type'); s.value = s.options[0].value; s.dispatchEvent(new Event('change', { bubbles: true }));
          const off = document.createElement('option'); off.value = 'off'; off.textContent = 'Off option'; off.disabled = true; off.id = 'ts-off';
          s.insertBefore(off, s.options[1]); s.focus(); __ts.reset(); return true; })()`);
        win.webContents.focus();
        await press('Down');
        await until(`__ts.state('#chart-type').same`, 1500);
        const s0 = await run(`__ts.state('#chart-type')`);
        await press('Down');
        const s1 = await run(`__ts.state('#chart-type')`);
        check('Down skips a disabled option', s0.active === 0 && s1.active === 2, J([s0.active, s1.active]));
        const offAt = await run(`__ts.rowAt(1)`);
        await mouseAt(offAt);
        check('a disabled option cannot be picked', await run(`!!__ts.ts.openState() && __ts.rec.change.length === 0`));
        await press('5');
        await press('q');
        await wait(200);
        check('digits and letters in an open menu open neither the interval box nor search', await run(`document.querySelector('.ivl-box')?.hidden !== false && document.querySelector('#search-modal').hidden && !!__ts.ts.openState()`));
        await press('Escape');
        await run(`document.querySelector('#ts-off').remove(); true`);
        check(`${d}: Escape closed the menu`, await until(`!__ts.ts.openState()`, 1000));
      }

      // Markets: the sector filter shows once the stock list is in.
      // The list loaded at start, before the fixture: load it again.
      await run(`document.querySelector('.side-tabs [data-tab="markets"]').click(); document.querySelector('#mk-group').dispatchEvent(new Event('change')); true`);
      check('markets: the sector filter is shown', await until(`!!__ts.find('#mk-sector')`, 6000));
      await guard('markets', ['#mk-sector', '#mk-sort']);
      {
        const p = await run(`__ts.prep('#mk-group')`);
        await mouseAt(p);
        await until(`__ts.state('#mk-group').same`, 1500);
        const s = await run(`__ts.state('#mk-group')`);
        check('#mk-group: option groups show with their labels', s.groups >= 2 && await run(`[...__ts.ts.openState().menu.querySelectorAll('.ts-group-label')].every((l) => l.textContent.trim())`), J(s));
        await run(`__ts.ts.closeMenu(); true`);
      }
      await guard('markets', ['#mk-group']);

      // Alerts: the new-alert dialog, then the line settings of the alert it made.
      await run(`document.querySelector('#alert-btn').click(); true`);
      await panelOpen('#alert-modal');
      await guard('alert dialog', ['#al-cond', '#al-line-style']);
      await run(`document.querySelector('#al-price').value = '99999'; document.querySelector('#alert-form').requestSubmit(); true`);
      await run(`document.querySelector('.side-tabs [data-tab="alerts"]').click(); true`);
      await until(`!!document.querySelector('#al-rows [data-al="line"]')`);
      await run(`document.querySelector('#al-rows [data-al="line"]').click(); true`);
      await panelOpen('#alert-line-modal');
      await guard('alert line dialog', ['#al-edit-line-style']);
      await run(`document.querySelector('#alert-line-modal .close').click(); true`);

      // Symbol search.
      await run(`document.querySelector('#symbol-btn').click(); true`);
      await panelOpen('#search-modal');
      await guard('search', ['#search-venue']);
      await run(`document.querySelector('#search-modal').querySelector('.close') ? document.querySelector('#search-modal .close').click() : document.querySelector('#search-modal').hidden = true; true`);
      await until(`document.querySelector('#search-modal').hidden`, 1500);

      // Script editor, with two strategies saved (the strategy tester below puts them on the chart).
      await run(`(async () => {
        const { scriptStore, TEMPLATES } = await import('/js/scripts.js');
        window.__strategies = TEMPLATES.filter((x) => /\\bstrategy\\(/.test(x.code)).slice(0, 2).map((tpl) => scriptStore.save({ name: tpl.name || tpl.label, code: tpl.code }));
        return true;
      })()`);
      await run(`document.querySelector('#ed-btn').click(); true`);
      await until(`!!__ts.find('#ed-scripts')`, 4000);
      await guard('script editor', ['#ed-scripts']);
      await run(`document.querySelector('#ed-btn').click(); true`);

      // Settings (the proxy row shows in the desktop app only, history with the app's server).
      await run(`document.querySelector('#settings-btn').click(); true`);
      await panelOpen('#settings-modal');
      await run(`document.querySelector('#set-proxy').hidden = false; document.querySelector('#set-history').hidden = false; true`);
      await guard('settings', ['#set-lang', '#set-tz', '#set-hist-cap', '#set-proxy-mode']);
      {
        // Keys of an open menu on the long time zone list.
        if (!await run(`__ts.prep('#set-tz')`)) throw new Error('the settings dialog closed');
        // Sixty more entries make it a long list (the app's own has about a dozen).
        await run(`(() => { const s = __ts.find('#set-tz'); window.__tzValue = s.value;
          for (let i = 0; i < 60; i++) s.add(new Option('Test zone ' + String(i).padStart(2, '0'), 'test-' + i));
          s.selectedIndex = Math.floor(s.options.length / 2); s.focus(); __ts.reset(); return true; })()`);
        win.webContents.focus();
        await press('Down');
        await until(`__ts.state('#set-tz').same`, 1500);
        const s0 = await run(`__ts.state('#set-tz')`);
        const mid = await run(`__ts.ts.menuItems(__ts.find('#set-tz')).options.findIndex((o) => o.index === __ts.find('#set-tz').selectedIndex)`);
        check('#set-tz: a long list scrolls, with the selected option in view', s0.rows > 30 && s0.active === mid && s0.onInView
          && await run(`(() => { const m = __ts.ts.openState().menu; return m.scrollHeight > m.clientHeight && m.scrollTop > 0; })()`), J(s0));
        const steps = [];
        let endInView = false;
        for (const key of ['Down', 'Up', 'End', 'Home', 'PageDown']) {
          await press(key);
          steps.push((await run(`__ts.state('#set-tz')`)).active);
          if (key === 'End') endInView = await run(`(() => { const m = __ts.ts.openState().menu; return m.scrollTop + m.clientHeight >= m.scrollHeight - 2; })()`);
        }
        const n = s0.rows;
        check('Down, Up, End, Home and PageDown move the active option', J(steps) === J([mid + 1, mid, n - 1, 0, 10]), J(steps));
        check('End scrolls the last option into view', endInView);
        check('moving in an open menu changes nothing yet', await run(`__ts.rec.change.length === 0 && __ts.rec.input.length === 0`));
        const want = await run(`__ts.find('#set-tz').options[__ts.ts.menuItems(__ts.find('#set-tz')).options[__ts.ts.openState().active].index].value`);
        await press('Space', { char: ' ' });
        check('Space picks the active option (one change)', await until(`__ts.rec.change.length === 1`, 1000) && await run(`__ts.rec.change[0].v === ${J(want)} && !__ts.ts.openState()`));
        await run(`__ts.reset(); true`);
        await press('Down');
        await until(`!!__ts.ts.openState()`, 1000);
        await press('Up');
        await press('Return', { char: '\r' });
        check('Enter picks the active option (one change)', await until(`__ts.rec.change.length === 1`, 1000) && await run(`!__ts.ts.openState()`));
        await press('Down');
        await until(`!!__ts.ts.openState()`, 1000);
        await press('Tab');
        check('Tab closes the menu', await until(`!__ts.ts.openState()`, 1000));
        await run(`(() => { const s = document.querySelector('#set-tz'); [...s.options].filter((o) => o.value.startsWith('test-')).forEach((o) => o.remove()); s.value = window.__tzValue; return true; })()`);

        // Typeahead, on the language list (its names start with letters).
        await run(`(() => { const s = __ts.find('#set-lang'); s.focus(); __ts.reset(); return true; })()`);
        await press('Down');
        await until(`__ts.state('#set-lang').same`, 1000);
        const word = await run(`(() => { const o = __ts.ts.menuItems(__ts.find('#set-lang')).options.filter((x) => /^[a-z]{2}/i.test(x.label)); return o[o.length - 1].label.slice(0, 2).toLowerCase(); })()`);
        for (const ch of word) await press(ch);
        const typed = await run(`__ts.state('#set-lang')`);
        check(`typing "${word}" moves to an option starting with it`, !!typed.activeLabel?.toLowerCase().startsWith(word), J(typed.activeLabel));
        await press('Escape');
        check('Escape after typing picks nothing', await until(`!__ts.ts.openState()`, 1000) && await run(`__ts.rec.change.length === 0`));
        await run(`document.querySelector('#set-tz').focus(); true`);

        // Closing: outside press, scroll, resize, blur, hidden.
        const openTz = async () => { await run(`__ts.ts.closeMenu(); __ts.ts.openMenu(__ts.find('#set-tz')); true`); return run(`!!__ts.ts.openState()`); };
        await openTz();
        const title = await run(`(() => { const r = document.querySelector('#settings-modal .modal-head span')?.getBoundingClientRect(); return r ? { x: r.left + 10, y: r.top + r.height / 2 } : null; })()`);
        if (title) await mouseAt(title);
        check('an outside press closes the menu, not the dialog', !!title && await until(`!__ts.ts.openState()`, 1000) && await run(`!document.querySelector('#settings-modal').hidden`), J(title));
        await openTz();
        await run(`__ts.find('#set-tz').parentElement.closest('.modal-body, .modal, form, div').dispatchEvent(new Event('scroll')); true`);
        check('a scroll around the select closes the menu', await until(`!__ts.ts.openState()`, 1000));
        await openTz();
        await run(`window.dispatchEvent(new Event('resize')); true`);
        check('a resize closes the menu', await until(`!__ts.ts.openState()`, 1000));
        await openTz();
        await run(`window.dispatchEvent(new Event('blur')); true`);
        check('leaving the window closes the menu', await until(`!__ts.ts.openState()`, 1000));
        await openTz();
        await run(`document.querySelector('#settings-modal').hidden = true; true`);
        check('hiding the dialog closes the menu', await until(`!__ts.ts.openState() && !document.querySelector('.ts-menu')`, 1000));
      }

      // Screener (from the fixture): its filters, and a re-render that replaces them.
      await run(`document.querySelector('#sc-btn').click(); true`);
      check('screener: the filters are shown', await until(`!!document.querySelector('.sc-filters select')`, 6000));
      const sc = await run(`[...document.querySelectorAll('.sc-filters select')].map(__ts.desc)`);
      const scOrder = ['sector', 'cap', 'vol', 'market'].map((f) => sc.find((d) => d.endsWith(`f=${f}`))).filter(Boolean);
      await guard('screener', scOrder);
      await until(`!!document.querySelector('.sc-filters select')`, 6000);
      {
        const d = scOrder[1];
        await run(`__ts.ts.openMenu(__ts.find(${J(d)})); true`);
        await run(`document.querySelector('.sc-ideas button:not(.on)').click(); true`);
        check('a panel re-render that removes the select closes the menu', await until(`!__ts.ts.openState() && !document.querySelector('.ts-menu')`, 1500));
      }
      await run(`document.querySelector('#sc-btn').click(); true`);

      // Heatmap: market (two groups) and size.
      await run(`document.querySelector('#hm-btn').click(); true`);
      await until(`!!document.querySelector('#hm-tools select')`, 4000);
      await guard('heatmap', ['hm-tools>f=top', 'hm-tools>f=market']);
      await run(`document.querySelector('#hm-btn').click(); true`);

      // News: region, then the earnings calendar's size filter.
      await run(`document.querySelector('#nw-btn').click(); true`);
      await until(`!!document.querySelector('#news select[data-f="region"]')`, 6000);
      await guard('news');
      await run(`document.querySelector('#news [data-cal="earnings"]')?.click(); true`);
      await until(`!!document.querySelector('#news select[data-f="minCap"]')`, 4000);
      await guard('news calendar');
      await run(`document.querySelector('#nw-btn').click(); true`);

      // Strategy tester: properties, strategy, range mode.
      await run(`window.__strategies.forEach((id) => V()[0].addScript(id)); true`);
      await until(`document.body.classList.contains('tester-open')`, 15000);
      if (!await run(`document.body.classList.contains('tester-open')`)) await run(`document.querySelector('#st-btn').click(); true`);
      await until(`document.querySelectorAll('#st-select option').length >= 2 && !document.querySelector('#st-select').disabled`, 15000);
      await run(`document.querySelector('[data-st-tab="properties"]').click(); true`);
      check('strategy tester: the properties form is shown', await until(`!!document.querySelector('form.st-props select')`, 15000), await run(`document.querySelector('#tester').innerText.slice(0, 300)`));
      const stProps = await run(`[...document.querySelectorAll('form.st-props select')].map(__ts.desc)`);
      const stRange = await run(`__ts.desc(document.querySelector('.st-range-mode'))`);
      await guard('strategy tester', [...stProps, '#st-select', stRange].filter(Boolean));
      await run(`(() => { const s = document.querySelector('.st-range-mode'); if (s.value !== 'chart') { s.value = 'chart'; s.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
      await run(`document.querySelector('#st-btn').click(); true`);

      // Trading ticket.
      await run(`document.querySelector('#tr-btn').click(); true`);
      await until(`!!document.querySelector('#trading select[name="type"]')`, 4000);
      await guard('trading');
      await run(`document.querySelector('#tr-btn').click(); true`);

      // Replay speed.
      await run(`V()[0].startReplay(150); true`);
      await until(`!!__ts.find('replay-bar>rp=speed')`, 4000);
      await guard('replay', ['replay-bar>rp=speed']);
      await run(`V()[0].stopReplay(); true`);
      await run(FIXTURE);

      // Drawing label editor (a horizontal line), then a volume profile's settings.
      await run(`(() => { const v = V()[0]; v.drawings.setTool('hline'); v.drawings.handleClick({ point: { x: 300, y: 300 } });
        v.openPointEditorFor(v.drawings.selected, { x: 500, y: 200 }); return true; })()`);
      await until(`!!__ts.find('point-editor>pe=labelPos')`, 4000);
      await guard('drawing label editor', ['point-editor>pe=labelPos']);
      await run(`(() => { const v = V()[0]; v.drawings.setTool('vprofile'); v.drawings.handleClick({ point: { x: 200, y: 300 } }); v.drawings.handleClick({ point: { x: 600, y: 300 } });
        v.toggleVpPanel(v.q('.draw-bar [data-db="fib"]')); return true; })()`);
      await until(`!!__ts.find('vp-panel>vp=placement')`, 4000);
      await guard('volume profile', ['vp-panel>vp=placement', 'vp-panel>vp=volume', 'vp-panel>vp=distribution', 'vp-panel>vp=rowMode']);

      const EXPECTED = ['#chart-type', '#wl-list', '#mk-group', '#mk-sort', '#mk-sector', '#al-cond', '#al-line-style', '#al-edit-line-style', '#search-venue',
        '#ed-scripts', '#set-lang', '#set-tz', '#set-hist-cap', '#set-proxy-mode', '#st-select', 'replay-bar>rp=speed', 'point-editor>pe=labelPos',
        'vp-panel>vp=placement', 'vp-panel>vp=rowMode', 'vp-panel>vp=volume', 'vp-panel>vp=distribution', 'hm-tools>f=top', 'hm-tools>f=market'];
      const seen = [...tested.keys()];
      const extra = { screener: scOrder.length === 4, 'tester properties': stProps.length === 2, 'tester range': !!stRange && tested.has(stRange),
        'news region': seen.some((d) => d.endsWith('f=region')), 'news size': seen.some((d) => d.endsWith('f=minCap')), trading: seen.some((d) => d.endsWith('name=type')) };
      const missing = [...EXPECTED.filter((d) => !tested.has(d)), ...Object.entries(extra).filter(([, ok]) => !ok).map(([k]) => k)];
      console.log(`  selects exercised (${seen.length}): ${seen.join(', ')}`);
      check(`every select in the app was reached (${seen.length})`, !missing.length, `missing: ${missing.join(', ')}`);
      check('every select reached passed', [...tested.values()].every(Boolean), seen.filter((d) => !tested.get(d)).join(', '));
      await run(`document.querySelector('.vp-panel') && V()[0].toggleVpPanel(V()[0].q('.draw-bar [data-db="fib"]')); true`);

      // Screenshots, dark then light. Captures from a hidden window can return an older frame,
      // so the menu's fade-in is off here and each capture is taken twice (below).
      mkdirSync(SHOTS, { recursive: true });
      await run(`document.head.insertAdjacentHTML('beforeend', '<style>.ts-menu { animation: none !important; }</style>'); true`);
      const capture = async (name, rect) => {
        if (!rect) { check(`screenshot ${name}`, false, 'nothing to capture'); return; }
        // The hidden window draws about once a second, and a capture can return the frame from
        // before the last change: wait, draw, take one capture to wake it, draw again, keep the second.
        await wait(2500);
        await run(`__ts.frame().then(() => true)`);
        await win.webContents.capturePage(rect);
        await wait(1000);
        await run(`__ts.frame().then(() => true)`);
        const img = await win.webContents.capturePage(rect);
        writeFileSync(path.join(SHOTS, `${name}.png`), img.toPNG());
      };
      const menuShot = async (name, d) => {
        const p = await run(`__ts.prep(${J(d)})`);
        if (!p) { check(`screenshot ${name}`, false, `${d} not shown`); return; }
        await mouseAt(p);
        await until(`__ts.state(${J(d)}).same`, 2000);
        await run(`__ts.hold(${J(d)})`);
        await capture(name, await run(`__ts.menuShot(${J(d)})`));
        const h = await run(`__ts.held()`);
        check(`${name} menu open and on top when captured`, h.open && h.top, JSON.stringify(h));
        await run(`__ts.ts.closeMenu(); true`);
      };
      for (const theme of ['dark', 'light']) {
        if (await run(`(document.documentElement.dataset.theme || 'dark') !== ${J(theme)}`)) await run(`document.querySelector('#theme-btn').click(); true`);
        await until(`(document.documentElement.dataset.theme || 'dark') === ${J(theme)}`, 2000);
        await run(FIXTURE);
        await menuShot(`${theme}-chart-type`, '#chart-type');
        await run(`document.querySelector('.side-tabs [data-tab="markets"]').click();
          (() => { const g = document.querySelector('#mk-group'); if (g.value !== 'all:us-stocks') { g.value = 'all:us-stocks'; g.dispatchEvent(new Event('change', { bubbles: true })); } })(); true`);
        await until(`!!__ts.find('#mk-sector')`, 6000);
        await menuShot(`${theme}-mk-sector`, '#mk-sector');
        await run(`document.querySelector('#symbol-btn').click(); true`);
        await panelOpen('#search-modal');
        await menuShot(`${theme}-search-venue`, '#search-venue');
        await run(`document.querySelector('#search-modal .close') ? document.querySelector('#search-modal .close').click() : document.querySelector('#search-modal').hidden = true; true`);
        await run(`document.querySelector('#settings-btn').click(); true`);
        await panelOpen('#settings-modal');
        await menuShot(`${theme}-set-tz`, '#set-tz');
        await run(`document.querySelector('#settings-modal .close').click(); true`);
        await run(`document.querySelector('#sc-btn').click(); true`);
        await until(`!!document.querySelector('.sc-filters select')`, 6000);
        await menuShot(`${theme}-screener-market`, scOrder[3]);
        await run(`document.querySelector('#sc-btn').click(); true`);
        await run(`document.querySelector('#st-btn').click(); true`);
        await run(`document.querySelector('[data-st-tab="properties"]').click(); true`);
        await until(`!!document.querySelector('form.st-props select')`, 8000);
        await menuShot(`${theme}-tester-sizeType`, stProps[0]);
        await capture(`${theme}-closed-tester-props`, await run(`__ts.elShot('form.st-props')`));
        await run(`document.querySelector('#st-btn').click(); true`);
        // The closed look of the selects without the .select class.
        await run(`V()[0].startReplay(150); true`);
        await capture(`${theme}-closed-replay`, await run(`__ts.elShot('.replay-bar')`));
        await run(`V()[0].stopReplay(); true`);
        await run(FIXTURE);
        await run(`(() => { const v = V()[0]; const d = v.drawings.items.find((x) => x.type === 'hline'); v.drawings.select(d.id); v.openPointEditorFor(d, { x: 500, y: 200 }); return true; })()`);
        await capture(`${theme}-closed-point-editor`, await run(`__ts.elShot('.point-editor')`));
        await run(`(() => { const v = V()[0]; const d = v.drawings.items.find((x) => x.type === 'vprofile'); v.drawings.select(d.id); v.toggleVpPanel(v.q('.draw-bar [data-db="fib"]')); return true; })()`);
        await capture(`${theme}-closed-vp-panel`, await run(`__ts.elShot('.vp-panel')`));
        await run(`V()[0].toggleVpPanel(V()[0].q('.draw-bar [data-db="fib"]')); V()[0].drawings.select(null); true`);
      }
      console.log(`  screenshots: ${SHOTS}`);
      check('no native popups', await run(`window.__native`) === 0);
    } catch (e) {
      failed++;
      console.error(e);
    }
    console.log(`themed selects: ${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
