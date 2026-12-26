// Offline Electron checks with real mouse input for the drawing features of 0.1.30: hiding every drawing,
// reversed fib levels, the footer's range buttons (#105), the visible range's high and low (#109), the
// pencil (#100), the fib extension and channel (#98), and drawings on indicator panes (#87).
// Run: npm run test:e2e:drawing-features. Optional screenshots: WICKLINE_DRAW_SHOTS=<directory>.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = fileURLToPath(import.meta.url);
const PARTS = ['hide', 'footer', 'pencil', 'fib', 'panes'];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!process.versions.electron) {
  const { createRequire } = await import('node:module');
  const { spawn } = await import('node:child_process');
  const { startServer } = await import('../server.mjs');
  const electron = createRequire(import.meta.url)('electron');
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    // Each part runs in its own hidden window with its own profile, all at the same time. A part's name on the
    // command line runs only that one.
    const only = process.argv[2];
    const codes = await Promise.all(PARTS.filter((p) => !only || p === only).map((part) => new Promise((resolve, reject) => {
      const profile = mkdtempSync(path.join(os.tmpdir(), 'wickline-draw-'));
      const child = spawn(electron, [file], {
        windowsHide: true,
        env: { ...process.env, WICKLINE_DRAW_PART: part, WICKLINE_DRAW_PROFILE: profile, WICKLINE_DRAW_ORIGIN: `http://127.0.0.1:${port}` },
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
      const timer = setTimeout(() => { child.kill(); }, 110000);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('exit', (c) => { clearTimeout(timer); console.log(`${part}${c == null ? ' (timed out)' : ''}\n${out.trim()}\n`); resolve(c); });
    })));
    assert.ok(codes.length && codes.every((c) => c === 0), 'drawing checks failed');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    server.close();
  }
} else {
  const { app, BrowserWindow, session } = await import('electron');
  app.setPath('userData', process.env.WICKLINE_DRAW_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_DRAW_ORIGIN;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      callback({ cancel: url.origin !== origin || (url.pathname.startsWith('/api/') && url.pathname !== '/api/health') });
    });
    const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false, offscreen: true } }); // offscreen: full frame rate while the display sleeps
    const errors = [];
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error' && !/Failed to load resource|ERR_ABORTED/.test(event.message)) errors.push(event.message);
    });
    let passed = 0, failed = 0, page = 0;
    const check = (name, ok, detail = '') => {
      if (ok) passed++; else failed++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` - ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
    };
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (condition) => {
      for (let i = 0; i < 150; i++) { if (await run(condition)) return; await wait(40); }
      throw new Error(`Timed out: ${condition}`);
    };
    const frames = () => run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))))');
    const V = 'window.__wickline.views()[0]';
    const open = async () => {
      await win.loadURL(`${origin}/?e2e&page=${++page}`);
      await until(`!!window.__wickline?.views().length && !!document.querySelector('.lg-toggle')`);
      await run(`(() => { const v = ${V};
        v.loadGen++; v.feed?.close(); v.feed = { close() {}, canLoadMore: false };
        v.bars = Array.from({length: 220}, (_, i) => ({time: 1700000000 + i * 86400, open: 100 + i * .12 + Math.sin(i / 5) * 6,
          high: 104 + i * .12 + Math.sin(i / 5) * 6, low: 97 + i * .12 + Math.sin(i / 5) * 6,
          close: 102 + i * .12 + Math.sin(i / 5) * 6, volume: 1000 + i * 20}));
        v.meta = { precision: 2, tzOffset: 0, name: 'Synthetic UI data' }; v.drawings.setContext(v.state.symbol, 3600); v.renderAll(true); v.updateTitle();
        v.showError(null); v.q('.overlay.loading').hidden = true; })()`);
      await frames();
    };
    const mouse = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
    const click = async (x, y) => { mouse('mouseMove', x, y); mouse('mouseDown', x, y); mouse('mouseUp', x, y); await wait(60); await frames(); };
    const drag = async (x1, y1, x2, y2) => {
      mouse('mouseMove', x1, y1); await wait(30); mouse('mouseDown', x1, y1);
      for (let k = 1; k <= 6; k++) { mouse('mouseMove', x1 + ((x2 - x1) * k) / 6, y1 + ((y2 - y1) * k) / 6, { modifiers: ['leftButtonDown'] }); await wait(20); }
      mouse('mouseUp', x2, y2); await wait(80); await frames();
    };
    const shot = async (name) => {
      if (!process.env.WICKLINE_DRAW_SHOTS) return;
      mkdirSync(process.env.WICKLINE_DRAW_SHOTS, { recursive: true });
      await frames(); await wait(150);
      writeFileSync(path.join(process.env.WICKLINE_DRAW_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    const drawings = () => run(`JSON.parse(JSON.stringify(${V}.drawings.items, (k, v) => (k.startsWith('_') ? undefined : v)))`);
    /** Page coordinates of a price-pane point given as fractions of its width and height. */
    const at = (fx, fy) => run(`(() => { const r = ${V}.chart.panes()[0].getHTMLElement().getBoundingClientRect(); const w = ${V}.chart.timeScale().width(); return [r.left + w * ${fx}, r.top + r.height * ${fy}]; })()`);
    const clickAt = async (fx, fy) => { const [x, y] = await at(fx, fy); await click(x, y); };
    const press = async (selector) => { await run(`document.querySelector(${JSON.stringify(selector)}).click()`); await wait(60); await frames(); };
    const key = async (keyCode, modifiers = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers }); await wait(60); await frames(); };
    /** Drags through page points given as fractions of the price pane, as a hand would draw. */
    const stroke = async (points) => {
      const px = []; for (const [fx, fy] of points) px.push(await at(fx, fy));
      mouse('mouseMove', ...px[0]); await wait(30); mouse('mouseDown', ...px[0]);
      for (const p of px.slice(1)) { mouse('mouseMove', ...p, { modifiers: ['leftButtonDown'] }); await wait(8); }
      mouse('mouseUp', ...px.at(-1)); await wait(80); await frames();
    };
    /** Picks a tool from its group's menu, as a user does the first time. */
    const pick = async (group, name) => { await press(`#toolbar [data-more="${group}"]`); await press(`[data-pick="${name}"]`); };
    const tool = async (name) => { await run(`document.querySelector('#toolbar [data-tool="${name}"]')?.click()`); await wait(60); await frames(); };
    const parts = {
      // --- hide all, reversed fib (#105) ---
      async hide() {
      await tool('fib');
      await clickAt(0.35, 0.75); await clickAt(0.7, 0.3);
      await tool('hline');
      await clickAt(0.5, 0.2);
      check('two drawings are on the chart', (await drawings()).map((d) => d.type).join(' ') === 'fib hline', await drawings());
      await press('#hide-drawings');
      check('the eye button hides them and says so', await run(`${V}.drawings.hidden && document.querySelector('#hide-drawings').title === 'Show all drawings' && document.querySelector('#hide-drawings').classList.contains('on')`));
      await shot('drawings-hidden');
      await clickAt(0.5, 0.2);
      check('a click where a drawing was selects nothing', await run(`${V}.drawings.selectedId === null`));
      await open();
      check('they are still hidden, and still saved, after a restart', await run(`${V}.drawings.hidden && ${V}.drawings.items.length === 2 && ${V}.drawings.priceAxisViews().length === 0`));
      await tool('trend');
      check('picking a tool brings them back', await run(`!${V}.drawings.hidden && document.querySelector('#hide-drawings').title === 'Hide all drawings' && localStorage.getItem('wickline.drawingsHidden') === 'false'`));
      await tool('cursor');
      const prices = () => run(`(() => { const l = ${V}.drawings; return l._fibGeometry(l.items.find((d) => d.type === 'fib'), 800).levels.map((x) => x.price); })()`);
      const normal = await prices();
      await run(`(() => { const l = ${V}.drawings; l.select(l.items.find((d) => d.type === 'fib').id); })()`);
      await press('.draw-bar [data-db="fib"]');
      await run(`[...document.querySelectorAll('.fib-panel label')].find((x) => x.textContent.trim() === 'Reverse levels').querySelector('input').click()`);
      await frames();
      const reversed = await prices();
      check('Reverse levels swaps 0 and 1', normal[0] === reversed.at(-1) && normal.at(-1) === reversed[0] && normal[0] !== normal.at(-1), { normal, reversed });
      await shot('fib-reversed');
      await run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      },
      async footer() {
      // --- the footer's range buttons (#105) ---
      check('the range buttons are there by default', await run(`document.querySelector('#range-row').getClientRects().length === 1`));
      await press('#settings-btn');
      await run(`document.querySelector('#set-range-bar').scrollIntoView({ block: 'center' })`);
      await shot('settings-range');
      await run(`document.querySelector('#set-range-bar').click()`);
      const reloaded = new Promise((r) => win.webContents.once('did-finish-load', r));
      await run(`document.querySelector('#settings-form').requestSubmit()`);
      await reloaded;
      await open();
      check('the setting removes them, and the footer stays', await run(`document.querySelector('#range-row').getClientRects().length === 0`));
      await shot('footer-without-range');
      await run(`localStorage.setItem('wickline.rangeBar', 'true')`);
      // --- high and low of the visible range (#109) ---
      const tags = () => run(`(() => { const v = ${V}, out = []; const ctx = new Proxy({}, { get: (_, k) => (...a) => { if (k === 'fillText') out.push([a[0], Math.round(a[1]), Math.round(a[2])]); }, set: () => true });
        const h = v.chart.panes()[0].getHeight(); v.rangeTags.draw({ useMediaCoordinateSpace: (f) => f({ context: ctx, mediaSize: { width: v.chart.timeScale().width(), height: h } }) }); return out; })()`);
      const expected = () => run(`(() => { const v = ${V}, r = v.chart.timeScale().getVisibleLogicalRange(); const l = v.bars.filter((b, i) => i >= Math.ceil(r.from - 0.5) && i <= Math.floor(r.to + 0.5)); return [Math.max(...l.map((b) => b.high)), Math.min(...l.map((b) => b.low))].map((x) => v.formatPrice(x)); })()`);
      check('the tags are off by default', (await tags()).length === 0);
      await press('#scale-opts');
      await run(`document.querySelector('.scale-menu [data-scale="visibleHL"]').click()`); await frames();
      await shot('high-low-menu');
      await run(`document.querySelector('.scale-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      const first = await tags(), want1 = await expected();
      check('turned on, they show the highest and lowest price on screen', first.length === 2 && first.every((x, k) => x[0] === want1[k]), { first, want1 });
      await run(`${V}.chart.timeScale().setVisibleLogicalRange({ from: 20, to: 70 })`); await frames();
      const second = await tags(), want2 = await expected();
      check('they follow the chart when it scrolls', second.every((x, k) => x[0] === want2[k]) && second[0][0] !== first[0][0], { second, want2 });
      await shot('high-low-tags');
      check('they are saved with the chart', await run(`JSON.stringify(${V}.state.lines)`) === '{"prevClose":false,"dayHL":false,"visibleHL":true}');
      },
      // --- the pencil (#100) ---
      async pencil() {
      const wave = Array.from({ length: 60 }, (_, i) => [0.2 + i * 0.006, 0.4 + Math.sin(i / 6) * 0.15]);
      await tool('pencil');
      await stroke(wave);
      const ink = (await drawings())[0];
      check('a drag with the pencil saves one stroke', ink?.type === 'pencil' && ink.pts.length > 8 && ink.pts.length < 60, ink?.pts?.length);
      check('the stroke follows the pointer', await run(`(() => { const v = ${V}, d = v.drawings.items[0]; const w = v.chart.timeScale().width(), h = v.chart.panes()[0].getHeight();
        const at = ${JSON.stringify(wave)}.map(([x, y]) => [x * w, y * h]); return at.every(([x, y]) => v.drawings._distance(d, x, y) < 3); })()`));
      await stroke([[0.65, 0.3], [0.7, 0.25], [0.75, 0.3]]);
      await clickAt(0.9, 0.8);
      check('the pencil stays on for the next stroke; a press without a move draws nothing', (await drawings()).length === 2 && await run(`${V}.drawings.tool === 'pencil'`));
      await key('Escape');
      check('Escape puts it away', await run(`${V}.drawings.tool === 'cursor' && document.querySelector('#toolbar [data-tool="cursor"]').classList.contains('on')`));
      const [px, py] = await at(...wave[30]);
      await click(px, py);
      check('a click on the stroke selects it', await run(`${V}.drawings.selectedId`) === ink.id);
      await shot('pencil');
      await run(`document.querySelectorAll('.draw-bar .db-colors button')[4].click()`); await frames();
      check('its color can be changed', (await drawings())[0].color !== ink.color, (await drawings())[0].color);
      await drag(px, py, px + 60, py + 40);
      const moved = (await drawings())[0];
      check('a drag moves the whole stroke', moved.pts.length === ink.pts.length && moved.pts.every((p, i) => p[0] > ink.pts[i][0] && p[1] < ink.pts[i][1]));
      await key('z', ['control']);
      check('undo puts it back', JSON.stringify((await drawings())[0].pts) === JSON.stringify(ink.pts));
      await open();
      check('strokes are saved with the chart', (await drawings()).length === 2 && (await drawings())[0].pts.length === ink.pts.length);
      await click(px, py); await key('Delete');
      check('Delete removes the selected stroke', (await drawings()).length === 1);
      },
      // --- fib extension and channel (#98) ---
      async fib() {
      await pick('fib', 'fibext');
      await clickAt(0.2, 0.8); await clickAt(0.4, 0.5); await clickAt(0.5, 0.65);
      const ext = (await drawings())[0];
      const levels = await run(`(() => { const l = ${V}.drawings; return l._fibGeometry(l.items[0], 900).levels.map((x) => [x.value, x.price]); })()`);
      const move = ext.p2.price - ext.p1.price;
      check('three clicks place an extension', ext.type === 'fibext' && !!ext.p3 && !('step' in ext));
      check('level 0 is C and level 1 is C plus the A-B move', levels[0][0] === 0 && Math.abs(levels[0][1] - ext.p3.price) < 1e-9
        && Math.abs(levels.find((l) => l[0] === 1)[1] - (ext.p3.price + move)) < 1e-9, levels);
      await press('.draw-bar [data-db="fib"]');
      check('its settings panel has its name and no reverse option', await run(`document.querySelector('.fib-panel .pop-title').textContent === 'Trend-based fib extension' && !document.querySelector('.fib-panel [data-key="reverse"]')`));
      await shot('fib-extension');
      await key('Escape');
      await key('Escape');
      await shot('fib-extension-levels');
      await run(`${V}.drawings.clearAll()`);
      await pick('fib', 'fibchannel');
      await clickAt(0.25, 0.7); await clickAt(0.65, 0.4); await clickAt(0.45, 0.25);
      const ch = await run(`(() => { const l = ${V}.drawings, d = l.items[0]; const g = l._fibChannel(d, 900); const y = l._y(d.p3.price), x = l._x(d.p3.time);
        const one = g.lines.find((q) => q.value === 1), half = g.lines.find((q) => q.value === 0.5), zero = g.lines[0];
        const yAt = (q) => q.y1 + (q.y2 - q.y1) * (x - q.x1) / (q.x2 - q.x1);
        return { type: d.type, through: Math.abs(yAt(one) - y), mid: Math.abs(yAt(half) - (yAt(one) + yAt(zero)) / 2), n: g.lines.length }; })()`);
      check('three clicks place a channel with level 1 through the third point', ch.type === 'fibchannel' && ch.through < 0.01 && ch.mid < 0.01 && ch.n === 7, ch);
      await shot('fib-channel');
      },
      async panes() {
      /** Page coordinates in the pane of the indicator with that name: a fraction of the width, and a value of the indicator. */
      const on = (key, fx, value) => run(`(() => { const v = ${V}, api = v.entryOfPane(${JSON.stringify(key)}).series[0].api, r = api.getPane().getHTMLElement().getBoundingClientRect();
        return [r.left + v.chart.timeScale().width() * ${fx}, r.top + api.priceToCoordinate(${value})]; })()`);
      const near = (a, b, by = 1.5) => Math.abs(a - b) < by;
      await pick('lines', 'trend');
      await click(...await on('rsi', 0.3, 40)); await click(...await on('rsi', 0.7, 60));
      let [d] = await drawings();
      check('two clicks on the RSI pane place a trendline in RSI values', d?.type === 'trend' && d.pane === 'rsi' && near(d.p1.price, 40) && near(d.p2.price, 60), d);
      await pick('lines', 'trend');
      await click(...await on('rsi', 0.2, 50)); await clickAt(0.5, 0.5);
      check('a click on the price pane does not finish it', (await drawings()).length === 1 && await run(`${V}.drawings.pending?.pane === 'rsi'`));
      await key('Escape'); await key('Escape');
      await pick('levels', 'hline');
      await click(...await on('rsi', 0.5, 70));
      await pick('lines', 'channel');
      await click(...await on('rsi', 0.1, 30)); await click(...await on('rsi', 0.35, 45)); await click(...await on('rsi', 0.2, 55));
      await pick('fib', 'fib');
      await click(...await on('rsi', 0.75, 35)); await click(...await on('rsi', 0.95, 65));
      const all = await drawings();
      check('horizontal line, channel and fib work there too', all.map((x) => x.type).join() === 'trend,hline,channel,fib' && all.every((x) => x.pane === 'rsi'), all.map((x) => [x.type, x.pane]));
      check('the horizontal line has its value on the RSI scale only', await run(`(() => { const l = ${V}.drawings; return l.axisViews('rsi').length === 1 && Math.abs(parseFloat(l.axisViews('rsi')[0].text()) - 70) < 1.5 && l.priceAxisViews().length === 0; })()`));
      await key('Escape');
      await shot('panes');

      const [hx, hy] = await on('rsi', 0.5, all[1].p1.price);
      await click(hx, hy);
      check('a click selects it and its bar has no price alert button', await run(`${V}.drawings.selected?.type === 'hline' && document.querySelector('.draw-bar').hidden === false && document.querySelector('.draw-bar [data-db="alert"]').hidden`));
      const [, to] = await on('rsi', 0.5, 80);
      await drag(hx + 60, hy, hx + 60, to);
      check('dragging moves it on the RSI scale', near((await drawings())[1].p1.price, 80), (await drawings())[1]);
      await key('Z', ['control']);
      check('undo puts it back', near((await drawings())[1].p1.price, 70), (await drawings())[1]);
      await run(`${V}.drawings.updateSelected({ locked: true })`);
      await drag(hx + 60, hy, hx + 60, to);
      check('a locked one stays where it is', near((await drawings())[1].p1.price, 70));
      await run(`${V}.drawings.updateSelected({ locked: undefined })`);
      await pick('positions', 'long');
      await click(...await on('rsi', 0.5, 50));
      check('a position tool draws nothing there and a message says why', (await drawings()).length === 4 && await run(`/works on the price chart only/.test(document.body.textContent)`));
      await key('Escape');

      await run(`${V}.addIndicator('macd')`); await wait(300); await frames();
      await run(`${V}.addIndicator('rsi')`); await wait(300); await frames();
      const names = () => run(`${V}.paneEntries().map((e) => ${V}.paneKey(e.inst))`);
      check('a second RSI has its own name', (await names()).join() === 'rsi,macd,rsi#2', await names());
      await pick('levels', 'hline');
      const [ax, ay] = await run(`(() => { const v = ${V}, r = v.entryOfPane('macd').series[0].api.getPane().getHTMLElement().getBoundingClientRect(); return [r.left + 200, r.top + r.height / 3]; })()`);
      await click(ax, ay);
      await pick('levels', 'hline');
      await click(...await on('rsi#2', 0.5, 50));
      const later = (await drawings()).slice(4);
      check('each pane keeps its own drawings', later.map((x) => x.pane).join() === 'macd,rsi#2', later);
      check('a value on the MACD pane has 4 decimals in the editor', await run(`${V}.panePrecision('macd') === 4`), await run(`${V}.panePrecision('macd')`));
      await key('Escape'); await shot('panes-three');

      const first = await run(`${V}.paneEntries()[0].inst.id`);
      await run(`${V}.removeIndicator(${JSON.stringify(first)})`); await wait(300); await frames();
      check('removing the first RSI leaves the name of the second', (await names()).join() === 'macd,rsi#2', await names());
      check('its drawings stay saved and are not on another pane', (await drawings()).filter((x) => x.pane === 'rsi').length === 4
        && await run(`(() => { const v = ${V}, y = v.entryOfPane('rsi#2').series[0].api.priceToCoordinate(70); return v.drawings.hitTest(300, y, { pane: 'rsi#2' }) === null; })()`));
      const back = await run(`${V}.addIndicator('rsi')`); await wait(300); await frames();
      check('adding it again brings them back', (await names()).join() === 'macd,rsi#2,rsi', [await names(), back]);
      const [ex, ey] = await on('rsi', 0.5, 70);
      const n = (await drawings()).length;
      mouse('mouseMove', ex, ey); mouse('mouseDown', ex, ey, { button: 'middle' }); await wait(60); mouse('mouseUp', ex, ey, { button: 'middle' }); await wait(80);
      check('a middle click erases one', (await drawings()).length === n - 1, [n, (await drawings()).length]);
      await run(`${V}.hooks.onChange?.(${V})`); await wait(1200);
      check('the names are saved with the layout', await run(`JSON.stringify(${V}.state.indicators.filter((i) => i.type === 'rsi').map((i) => i.nth ?? 1)) === '[2,1]'`));
      },
    };
    try {
      await open();
      await parts[process.env.WICKLINE_DRAW_PART]();
      check('no renderer errors', errors.length === 0, errors.join(' | '));
    } catch (error) {
      failed++;
      console.error(error);
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
