// Offline Electron checks with real mouse input for the indicator panes (issue #105): saved heights,
// moving and maximizing, and what a restart brings back.
// Run: npm run test:e2e:panes. Optional screenshots: WICKLINE_PANE_SHOTS=<directory>.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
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
  const profile = mkdtempSync(path.join(os.tmpdir(), 'wickline-panes-'));
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(electron, [file], {
        windowsHide: true, stdio: 'inherit',
        env: { ...process.env, WICKLINE_PANE_PROFILE: profile, WICKLINE_PANE_ORIGIN: `http://127.0.0.1:${port}` },
      });
      const timer = setTimeout(() => { child.kill(); reject(new Error('timed out')); }, 120000);
      child.on('error', (error) => { clearTimeout(timer); reject(error); });
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    assert.equal(code, 0, 'pane checks failed');
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    server.close();
  }
} else {
  const { app, BrowserWindow, session } = await import('electron');
  app.setPath('userData', process.env.WICKLINE_PANE_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_PANE_ORIGIN;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      callback({ cancel: url.origin !== origin || (url.pathname.startsWith('/api/') && url.pathname !== '/api/health') });
    });
    const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false, offscreen: true } });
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
        v.meta = { precision: 2, tzOffset: 0, name: 'Synthetic UI data' }; v.renderAll(true); v.updateTitle();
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
      if (!process.env.WICKLINE_PANE_SHOTS) return;
      mkdirSync(process.env.WICKLINE_PANE_SHOTS, { recursive: true });
      await frames(); await wait(150);
      writeFileSync(path.join(process.env.WICKLINE_PANE_SHOTS, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    };
    /** Every pane top to bottom: { type, top, height, legend } (type 'price' for the first). */
    const panes = () => run(`(() => { const v = ${V}; return v.chart.panes().map((p) => {
      const r = p.getHTMLElement().getBoundingClientRect();
      const e = [...v.live.values()].find((x) => x.series?.length && !x.def.overlay && x.series[0].api.getPane().paneIndex() === p.paneIndex());
      const l = e?.paneLegend, lr = l?.getBoundingClientRect();
      return { type: e ? e.inst.type : 'price', left: r.left, top: r.top, height: r.height, width: r.width, legend: l && l.getClientRects().length ? lr.top - r.top : null };
    }); })()`);
    const types = async () => (await panes()).map((p) => p.type).join(' ');
    const press = async (type, act) => {
      await run(`[...${V}.live.values()].find((e) => e.inst.type === '${type}').row.querySelector('[data-act="${act}"]').click()`);
      await frames(); await wait(60);
    };
    /** Drags like drag() and reads every painted frame: how far a name was from its pane's top, and how often the pane moved. */
    const dragWatched = async (type, x1, y1, x2, y2, name) => {
      await run(`(() => { const v = ${V}, w = window.__dragWatch = { off: 0, tops: new Set(), on: true };
        const read = () => { if (!w.on) return;
          for (const e of v.live.values()) { if (!e.paneLegend) continue;
            const top = e.series[0].api.getPane().getHTMLElement().getBoundingClientRect().top;
            w.off = Math.max(w.off, Math.abs(e.paneLegend.getBoundingClientRect().top - top - 4));
            if (e.inst.type === '${type}') w.tops.add(Math.round(top)); }
          requestAnimationFrame(() => setTimeout(read)); };
        read(); })()`);
      mouse('mouseMove', x1, y1); await wait(30); mouse('mouseDown', x1, y1);
      for (let k = 1; k <= 12; k++) {
        mouse('mouseMove', x1 + ((x2 - x1) * k) / 12, y1 + ((y2 - y1) * k) / 12, { modifiers: ['leftButtonDown'] }); await wait(25);
        if (k === 6 && name) await shot(name);
      }
      await frames();
      const seen = await run('(() => { const w = window.__dragWatch; w.on = false; return { off: w.off, moves: w.tops.size }; })()');
      mouse('mouseUp', x2, y2); await wait(80); await frames();
      return seen;
    };
    const sizes = () => run(`Object.fromEntries(${V}.state.indicators.map((i) => [i.type, i.paneSize ?? null]))`);
    try {
      await open();
      let p = await panes();
      check('a new chart keeps the usual heights: RSI has 13% of the chart', p.length === 2 && p[1].type === 'rsi' && Math.abs(p[1].height / (p[0].height + p[1].height) - 0.13) < 0.01, p);

      // Drag the line above RSI up by 180 px, letting go outside the chart.
      const y = p[1].top - 1;
      await drag(p[1].left + 300, y, p[1].left + 300, y - 180);
      p = await panes();
      const s1 = await sizes();
      check('dragging the line above a pane makes it 180 px taller', p[1].height > 240, p);
      check('the height is saved with the indicator, not with the lines on the price pane', Math.abs(s1.rsi - p[1].height / p[0].height) < 0.01 && s1.ema === null && s1.volume === null, s1);
      check('the legend stays at the top of its pane', Math.abs(p[1].legend - 4) < 1.5, p);
      await run(`${V}.addIndicator('macd')`); await frames();
      p = await panes();
      // The names follow the line while the button is still down (they used to jump on release).
      const start = await panes();
      const down = await dragWatched('macd', p[2].left + 300, p[2].top - 1, p[2].left + 300, p[2].top + 89, 'drag-down');
      check('while a line is dragged down, every name stays at the top of its pane', down.moves >= 6 && down.off < 1.5, down);
      const low = await panes();
      const up = await dragWatched('macd', low[2].left + 300, low[2].top - 1, low[2].left + 300, start[2].top - 1, 'drag-up');
      check('...and while it is dragged back up', up.moves >= 6 && up.off < 1.5, up);
      p = await panes();
      check('the next indicator opens with the height last chosen', p.length === 3 && Math.abs(p[2].height - p[1].height) < 3, p);

      const acts = (type) => run(`[...[...${V}.live.values()].find((e) => e.inst.type === '${type}').row.querySelectorAll('[data-act]')].map((b) => b.dataset.act).join(' ')`);
      const rows = { ema: await acts('ema'), rsi: await acts('rsi'), macd: await acts('macd') };
      check('each row has only the arrows that lead somewhere', rows.ema === 'eye settings remove' && rows.rsi === 'eye pane-down pane-max settings remove' && rows.macd === 'eye pane-up pane-max settings remove', rows);
      /** Opacity of every row button on the chart, and the free space between the buttons of one row. */
      const buttons = (type) => run(`(() => { const all = [...${V}.live.values()].filter((e) => e.row), own = all.find((e) => e.inst.type === '${type}').row;
        const op = (row) => [...row.querySelectorAll('.lg-actions button')].map((b) => +getComputedStyle(b).opacity), r = [...own.querySelectorAll('.lg-actions button')].map((b) => b.getBoundingClientRect());
        return { own: op(own), others: all.filter((e) => e.row !== own).flatMap((e) => op(e.row)), gaps: r.slice(1).map((x, i) => Math.round(x.left - r[i].right)) }; })()`);
      const hoverName = async (type) => {
        const [x, y] = await run(`(() => { const r = [...${V}.live.values()].find((e) => e.inst.type === '${type}').row.querySelector('.lg-name').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
        mouse('mouseMove', x, y); await wait(250); await frames();
      };
      mouse('mouseMove', p[0].left + 400, p[0].top + 200); await wait(250); await frames();
      let b = await buttons('macd');
      check('away from the names no row shows a button, the X included', [...b.own, ...b.others].length > 8 && [...b.own, ...b.others].every((o) => o === 0), b);
      await run(`${V}.addIndicator('atr')`); await frames();
      for (const type of ['ema', 'rsi', 'macd', 'atr']) {
        await hoverName(type); b = await buttons(type);
        check(`hovering ${type} shows its buttons side by side and no others`, b.own.length > 2 && b.own.every((o) => o === 1) && b.others.every((o) => o === 0) && b.gaps.every((g) => g === 2), b);
        await shot(`hover-${type}`);
      }
      check('a pane in the middle has both arrows', await acts('macd') === 'eye pane-up pane-down pane-max settings remove');
      mouse('mouseMove', p[0].left + 400, p[0].top + 200); await wait(250); await shot('no-hover');
      await press('atr', 'remove'); p = await panes();
      await press('macd', 'pane-up');
      p = await panes();
      check('Move pane up swaps the two panes and the price pane stays first', p.map((x) => x.type).join(' ') === 'price macd rsi', p);
      check('each legend moved with its pane', p.slice(1).every((x) => Math.abs(x.legend - 4) < 1.5), p);
      const heights = p.map((x) => x.height);
      await shot('panes-moved');

      await press('macd', 'pane-max');
      p = await panes();
      check('Maximize lets one pane fill the chart', p[1].height > 0.97 * p.reduce((n, x) => n + x.height, 0) && p[0].height <= 2 && p[2].height <= 2, p);
      check('only its own legend is left, with a button to go back', p[1].legend !== null && p[2].legend === null && await run(`getComputedStyle(${V}.q('.legend')).display === 'none' && [...${V}.live.values()].find((e) => e.inst.type === 'macd').row.querySelector('[data-act="pane-max"]').title === 'Show all panes again'`), p);
      mouse('mouseMove', p[1].left + 400, p[1].top + 300); await wait(250); b = await buttons('macd');
      check('maximized, only the button to go back stays visible, right after the values', (await acts('macd')).startsWith('pane-max eye') && b.own[0] === 1 && b.own.slice(1).every((o) => o === 0), b);
      await shot('pane-maximized');
      await drag(p[1].left + 300, p[1].top, p[1].left + 300, p[1].top + 200);
      check('a drag over a folded line changes nothing', (await panes())[1].height === p[1].height);
      const before = JSON.stringify(await sizes());
      await run(`${V}.setChartType('bars')`); await frames(); await wait(60);
      check('the pane stays maximized when the series are rebuilt', (await panes())[1].height === p[1].height, await panes());
      await press('macd', 'pane-max');
      p = await panes();
      check('the same button brings back every pane with its height', p.every((x, k) => Math.abs(x.height - heights[k]) < 2) && JSON.stringify(await sizes()) === before, { p, heights });

      await press('macd', 'pane-max');
      await press('macd', 'remove');
      p = await panes();
      check('removing the maximized indicator brings back the others', p.length === 2 && p[0].height > 200 && p[1].height > 200, p);
      await run(`${V}.addIndicator('macd')`);
      await press('rsi', 'pane-max');
      await run(`${V}.addIndicator('atr')`); await frames();
      p = await panes();
      check('an indicator added while one is maximized can be seen', p.length === 4 && p.every((x) => x.height > 30), p);
      await press('atr', 'pane-up');
      await run(`${V}.setChartType('candles')`); await frames(); await wait(60);
      const last = await panes();
      check('the order stays when the series are rebuilt', last.map((x) => x.type).join(' ') === 'price rsi atr macd', last);

      // Drag the line between two indicator panes.
      await drag(last[3].left + 300, last[3].top - 1, last[3].left + 300, last[3].top + 60);
      p = await panes();
      check('the line between two indicator panes leaves the price pane alone', Math.abs(p[0].height - last[0].height) < 2 && p[3].height < last[3].height - 40, { p, last });
      const kept = p;
      await wait(500);
      await open();
      p = await panes();
      check('a reload brings back the order and every height', p.map((x) => x.type).join(' ') === 'price rsi atr macd' && p.every((x, k) => Math.abs(x.height - kept[k].height) < 3), { p, kept });

      // A small chart: the ratios hold.
      win.setContentSize(1000, 600); await wait(200); await frames();
      p = await panes();
      const ratio = (l) => l.map((x) => x.height / l[0].height);
      check('a smaller window keeps the proportions', ratio(p).every((r, k) => Math.abs(r - ratio(kept)[k]) < 0.05), { a: ratio(p), b: ratio(kept) });
      check('no renderer errors', errors.length === 0, errors.join(' | '));
    } catch (error) {
      failed++;
      console.error(error);
    }
    console.log(`\n${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
