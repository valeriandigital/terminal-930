// Setups file (#82) in real, hidden Electron windows, one fresh profile per computer:
//   export: profile A gets a saved layout, a watchlist, a drawing, an indicator and a changed setting,
//           then exports them to a file (with its own API key and server address, which must stay out);
//   import: profile B, with other setups and a saver armed to write its old state during the reload,
//           imports the file; after the reload all five are there and B's old state is gone;
//   refuse: profile C gets bad files (__proto__, constructor, newer, too big) and one with an unknown
//           key, apiBase and an API key, which are left out.
// Run: npm run test:e2e:setups. No live market data: every request off the local app is cancelled.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const file = fileURLToPath(import.meta.url);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!process.versions.electron) {
  const { createRequire } = await import('node:module');
  const { spawn } = await import('node:child_process');
  const { startServer } = await import('../server.mjs');
  const electron = createRequire(import.meta.url)('electron');
  const tmp = (name) => mkdtempSync(path.join(os.tmpdir(), `wickline-setups-${name}-`));
  const exported = path.join(tmp('file'), 'setups.json');
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    for (const phase of ['export', 'import', 'refuse']) {
      const code = await new Promise((resolve, reject) => {
        const env = { ...process.env, WICKLINE_SU_PROFILE: tmp(phase), WICKLINE_SU_ORIGIN: `http://127.0.0.1:${port}`, WICKLINE_SU_FILE: exported };
        delete env.ELECTRON_RUN_AS_NODE;
        delete env.NODE_OPTIONS;
        const child = spawn(electron, [file, phase], { windowsHide: true, stdio: 'inherit', env });
        const timer = setTimeout(() => { child.kill(); reject(new Error(`${phase} timed out`)); }, 120000);
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
      });
      assert.equal(code, 0, `${phase} failed`);
    }
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.closeAllConnections();
    server.close();
  }
} else {
  const { app, BrowserWindow, session } = await import('electron');
  const { isSetupKey, EXCLUDED } = await import(pathToFileURL(path.join(path.dirname(file), '..', 'public', 'js', 'setups.js')).href);
  const phase = process.argv.at(-1);
  app.setPath('userData', process.env.WICKLINE_SU_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_SU_ORIGIN;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const u = new URL(details.url);
      callback({ cancel: !['blob:', 'data:'].includes(u.protocol) && (u.origin !== origin || (u.pathname.startsWith('/api/') && u.pathname !== '/api/health')) });
    });
    let failed = 0, passed = 0;
    const check = (name, ok, detail = '') => {
      if (ok) passed++; else failed++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
    };
    const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (code, ms = 4000) => {
      for (let t = 0; t < ms; t += 40) { try { if (await run(code)) return true; } catch { /* reloading */ } await wait(40); }
      return false;
    };
    // Bars without the network; native popups are counted (there must be none: the app asks in its own dialog).
    const FIXTURE = `(() => {
      window.__native ??= 0;
      window.alert = window.confirm = window.prompt = () => { window.__native++; return false; };
      for (const v of window.__wickline.views()) {
        v.loadGen++; v.feed?.close(); v.feed = { close() {}, canLoadMore: false };
        v.bars = Array.from({ length: 200 }, (_, i) => ({ time: 1700000000 + i * 86400, open: 100 + i, high: 104 + i, low: 98 + i, close: 102 + i, volume: 1000 }));
        v.meta = { precision: 2, tzOffset: 0 }; v.drawings.setContext(v.state.symbol, v.tf.sec);
        v.renderAll(true); v.showError(null); v.q('.overlay.loading').hidden = true;
      }
      window.V = () => window.__wickline.views();
      return true;
    })()`;
    const ready = async () => {
      if (!await until(`!!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 10000)) throw new Error('The app did not initialize');
      await run(FIXTURE);
      await wait(150);
    };
    const open = async (hash) => { await win.loadURL(`${origin}/?e2e${hash}`); await ready(); };
    const pointer = async (selector) => {
      const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      win.webContents.focus();
      for (const type of ['mouseMove', 'mouseDown', 'mouseUp']) win.webContents.sendInputEvent({ type, x: Math.round(p.x), y: Math.round(p.y), button: 'left', clickCount: 1 });
      await wait(80);
    };
    const typeText = async (text) => {
      for (const ch of text) win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
      await wait(60);
    };
    const saved = (key) => run(`JSON.parse(localStorage.getItem(${JSON.stringify(`wickline.${key}`)}))`);
    const status = () => run(`(() => { const s = document.querySelector('#set-status'); return { text: s.textContent, bad: s.classList.contains('bad') }; })()`);
    const confirmText = () => run(`document.querySelector('.confirm-modal #confirm-msg')?.textContent ?? ''`);
    // The file input gets the file as if picked (no file dialog is ever opened).
    const pick = (name, text, size = 0) => run(`(() => {
      const f = ${size} ? new File([new Uint8Array(${size})], ${JSON.stringify(name)}) : new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, { type: 'application/json' });
      const dt = new DataTransfer(); dt.items.add(f);
      const input = document.querySelector('#set-import-file');
      input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      return true;
    })()`);
    const openSettings = () => run(`document.querySelector('#settings-btn').click(); !document.querySelector('#settings-modal').hidden`);
    const setupsFile = (data, head = {}) => JSON.stringify({ app: 'wickline', kind: 'setups', version: 1, exported: '2026-12-16T10:00:00.000Z', appVersion: null, data, ...head });

    try {
      if (phase === 'export') {
        await open('#s=YAHOO:AAPL&tf=1D');
        // This computer's own key and server address: they must stay out of the file.
        await run(`localStorage.setItem('wickline.tdKey', '"a-test-key"'); localStorage.setItem('wickline.apiBase', '"http://127.0.0.1:9"')`);
        // 1. a layout: two charts, saved under a name
        await pointer('#layout-btn');
        await run(`document.querySelector('#layout-menu [data-layout="2h"]').click()`);
        await run(FIXTURE);
        await pointer('#layout-btn');
        await run(`document.querySelector('#layout-menu .tpl-save input').focus()`);
        await typeText('Two charts');
        for (const type of ['keyDown', 'char', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode: type === 'char' ? '\r' : 'Return' });
        await wait(100);
        await run(`document.querySelector('#layout-menu').hidden = true`);
        // 2. a watchlist
        await run(`(() => {
          document.querySelector('.side-tabs [data-tab="watchlist"]')?.click();
          document.querySelector('#wl-list-new').click();
          const name = document.querySelector('#wl-list-name');
          name.value = 'Swing';
          name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        })()`);
        // 3. a drawing, 4. an indicator, 5. a setting (light theme)
        await run(`V()[0].drawings.setTool('hline'); V()[0].drawings.handleClick({ point: { x: 200, y: 200 } }); V()[0].drawings.select(null)`);
        await run(`V()[0].setIndicators([{ type: 'ema', params: { length: 50, source: 'close' } }])`);
        await run(`document.querySelector('#theme-btn').click()`);
        await wait(400); // the workspace saver
        check('profile A has the five setups', (await saved('savedLayouts'))?.some((l) => l.name === 'Two charts')
          && (await saved('watchlists'))?.some((l) => l.name === 'Swing') && (await saved('drawings.YAHOO:AAPL'))?.length === 1
          && (await saved('workspace'))?.charts[0].indicators.some((i) => i.type === 'ema') && await saved('theme') === 'light');

        const keys = await run(`Object.keys(localStorage)`);
        const loose = keys.filter((k) => !isSetupKey(k) && !Object.hasOwn(EXCLUDED, k));
        check('every key the app saved is in EXPORTED or EXCLUDED', !loose.length, loose.join(', '));

        const download = new Promise((resolve) => {
          session.defaultSession.once('will-download', (e, item) => {
            item.setSavePath(process.env.WICKLINE_SU_FILE); // no Save dialog
            item.once('done', (ev, state) => resolve({ state, name: item.getFilename() }));
          });
        });
        await openSettings();
        check('the settings dialog has Export setups and Import setups', await run(`document.querySelector('#set-export').textContent === 'Export setups'
          && document.querySelector('#set-import').textContent === 'Import setups' && document.querySelector('#set-import-file').type === 'file'`));
        await run(`document.querySelector('#set-export').click()`);
        const got = await Promise.race([download, wait(8000).then(() => ({ state: 'timeout' }))]);
        check('Export setups downloads wickline-setups-YYYY-MM-DD.json', got.state === 'completed' && /^wickline-setups-\d{4}-\d{2}-\d{2}\.json$/.test(got.name), `${got.state} ${got.name}`);
        check('the dialog says the file is ready', (await status()).text === `File ready: ${got.name}`);
        const f = JSON.parse(readFileSync(process.env.WICKLINE_SU_FILE, 'utf8'));
        check('the file has the header', f.app === 'wickline' && f.kind === 'setups' && f.version === 1
          && new Date(f.exported).toISOString() === f.exported && 'appVersion' in f && Object.keys(f).join() === 'app,kind,version,exported,appVersion,data');
        const d = f.data;
        check('the file has the layout, watchlist, drawing, indicator and setting', d['wickline.workspace']?.layout === '2h'
          && d['wickline.savedLayouts']?.some((l) => l.name === 'Two charts') && d['wickline.watchlists']?.some((l) => l.name === 'Swing')
          && d['wickline.drawings.YAHOO:AAPL']?.length === 1 && d['wickline.workspace'].charts[0].indicators.some((i) => i.type === 'ema' && i.params.length === 50)
          && d['wickline.theme'] === 'light');
        check('the file has no API key, server address, cache or view state', !Object.keys(d).some((k) => !isSetupKey(k))
          && !('wickline.tdKey' in d) && !('wickline.apiBase' in d) && !('wickline.paint' in d) && !('wickline.sideTab' in d)
          && !JSON.stringify(f).includes('a-test-key'));
      } else if (phase === 'import') {
        const text = readFileSync(process.env.WICKLINE_SU_FILE, 'utf8');
        await open('#s=YAHOO:SPY&tf=1h');
        // Profile B's own setups, which the import replaces, and its own key, which stays.
        await run(`localStorage.setItem('wickline.tdKey', '"b-test-key"')`);
        await run(`V()[0].setIndicators([{ type: 'rsi', params: { length: 7, source: 'close' } }])`);
        await run(`V()[0].drawings.setTool('hline'); V()[0].drawings.handleClick({ point: { x: 200, y: 300 } }); V()[0].drawings.select(null)`);
        await wait(400);
        check('profile B starts with its own setups', (await saved('drawings.YAHOO:SPY'))?.length === 1 && await saved('theme') !== 'light');

        await openSettings();
        await run(`(() => { window.__picked = null; const real = HTMLInputElement.prototype.click;
          HTMLInputElement.prototype.click = function () { window.__picked = this.id; }; // no file dialog
          document.querySelector('#set-import').click(); HTMLInputElement.prototype.click = real; })()`);
        check('Import setups opens the file picker', await run(`window.__picked`) === 'set-import-file');

        // Savers that would put B's old state back during the reload: a beforeunload / pagehide
        // handler and timers writing through the app's own store, the drawings and the workspace saver.
        await run(`(async () => {
          const { store } = await import('/js/util.js');
          window.__stale = () => {
            store.set('theme', 'dark');
            store.set('workspace', { layout: '1', active: 0, charts: [{ symbol: 'YAHOO:SPY', tf: '1h' }] });
            store.set('watchlists', [{ id: 'wl1', name: 'Stale', list: [], collapsed: [] }]);
            try { V()[0].setChartType('bars'); V()[0].drawings.setTool('hline'); V()[0].drawings.handleClick({ point: { x: 150, y: 150 } }); } catch {}
          };
          addEventListener('beforeunload', window.__stale);
          addEventListener('pagehide', window.__stale);
          window.__oldPage = true;
          return true;
        })()`);
        await pick('wickline-setups-2026-12-16.json', text);
        const ask = await until(`!!document.querySelector('.confirm-modal [data-confirm="yes"]')`) ? await confirmText() : '';
        check('import asks first, naming the file and warning that scripts are code', ask.includes('wickline-setups-2026-12-16.json')
          && ask.includes('Scripts in the file are code from whoever made it: import only files you trust.')
          && await run(`document.querySelector('.confirm-modal [data-confirm="yes"]').textContent`) === 'Import and replace', ask);
        await run(`setTimeout(() => {
          V()[0].setChartType('line'); // the workspace saver's 150 ms timer is running
          setTimeout(window.__stale, 0); setTimeout(window.__stale, 30);
          document.querySelector('.confirm-modal [data-confirm="yes"]').click();
        }, 20); true`);
        const reloaded = await until(`!window.__oldPage && !!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 15000);
        check('the page reloads after the import', reloaded);
        await run(FIXTURE);
        await wait(300);
        check('the saved layout and the two-chart grid are there', await run(`V().length`) === 2 && (await saved('workspace')).layout === '2h'
          && (await saved('savedLayouts')).some((l) => l.name === 'Two charts'));
        await pointer('#layout-btn');
        check('the Layout menu lists the saved layout', await run(`[...document.querySelectorAll('#layout-menu .tpl-name')].map((e) => e.textContent).join()`) === 'Two charts');
        await run(`document.querySelector('#layout-menu').hidden = true`);
        check('the watchlist is there, and the stale one is not', (await run(`[...document.querySelectorAll('#wl-list option')].map((o) => o.textContent)`)).includes('Swing')
          && !(await saved('watchlists')).some((l) => l.name === 'Stale'));
        check('the drawing is there; B\'s own drawings are gone', (await saved('drawings.YAHOO:AAPL'))?.length === 1 && await saved('drawings.YAHOO:SPY') === null
          && await run(`V()[0].drawings.items.length`) === 1);
        check('the indicator is there, B\'s is gone', await run(`V()[0].state.indicators.some((i) => i.type === 'ema' && i.params.length === 50) && !V()[0].state.indicators.some((i) => i.type === 'rsi')`));
        check('the setting is there (light theme)', await saved('theme') === 'light' && await run(`document.documentElement.dataset.theme`) === 'light');
        check('the imported chart is shown, not the old address #s=YAHOO:SPY&tf=1h', await run(`V()[0].state.symbol === 'YAHOO:AAPL' && V()[0].state.tf === '1D' && V()[0].state.chartType !== 'bars'`)
          && !(await run('location.hash')).includes('SPY'), await run(`V()[0].state.symbol + ' ' + V()[0].state.tf + ' ' + location.hash`));
        check('B keeps its own API key; A\'s key and server address did not come along', await saved('tdKey') === 'b-test-key' && await saved('apiBase') === null);
        check('a notice says the setups were imported', await until(`document.querySelector('#toast').textContent === 'Setups imported.' && !document.querySelector('#toast').hidden`));
      } else {
        await open('#s=YAHOO:AAPL&tf=1D');
        await openSettings();
        const refused = async (name, text, message, size = 0) => {
          await run(`document.querySelector('#set-status').textContent = ''`);
          await pick(name, text, size);
          await until(`!!document.querySelector('#set-status').textContent`);
          const s = await status();
          check(`${name} is refused: "${message}"`, s.bad && s.text === message && !await run(`!!document.querySelector('.confirm-modal')`), s.text);
        };
        const BAD = 'That isn\'t a Wickline setups file, or it is damaged.';
        await refused('proto.json', setupsFile({ 'wickline.theme': 'light', x: 1 }).replace('"x"', '"__proto__"'), BAD);
        await refused('constructor.json', setupsFile({ 'wickline.workspace': { layout: '1', charts: [{ constructor: { prototype: { polluted: 1 } } }] } }), BAD);
        await refused('wrong-type.json', setupsFile({ 'wickline.theme': '<img src=x onerror=alert(1)>' }), BAD);
        await refused('notes.txt', 'hello', BAD);
        await refused('newer.json', setupsFile({ 'wickline.theme': 'light' }, { version: 2 }), 'That file comes from a newer version of Wickline. Update the app, then import it.');
        await refused('only-secrets.json', setupsFile({ 'wickline.apiBase': 'http://127.0.0.1:9', 'wickline.tdKey': 'x' }), 'That file has no setups in it.');
        await refused('huge.json', '', 'That file is too big for a setups file.', 21 * 1024 * 1024);
        check('nothing was polluted or changed', await run(`({}).polluted === undefined && Object.prototype.polluted === undefined`)
          && await saved('theme') !== 'light' && await saved('apiBase') === null);

        // Unknown keys, apiBase, an API key and a proxy setting are left out; the rest imports.
        const mixed = setupsFile({ 'wickline.theme': 'light', 'wickline.apiBase': 'http://127.0.0.1:9', 'wickline.tdKey': 'not-a-real-key', 'wickline.proxy': { mode: 'manual' }, 'wickline.whatever': 1 });
        await pick('mixed.json', mixed);
        await until(`!!document.querySelector('.confirm-modal [data-confirm="no"]')`);
        check('the dialog counts what is left out', (await confirmText()).endsWith('Left out (not setups, or not valid): 4.'), await confirmText());
        await run(`document.querySelector('.confirm-modal [data-confirm="no"]').click()`);
        await wait(100);
        check('Cancel changes nothing', await saved('theme') !== 'light' && !await run(`!!document.querySelector('.confirm-modal')`));
        await run(`window.__oldPage = true`);
        await pick('mixed.json', mixed);
        await until(`!!document.querySelector('.confirm-modal [data-confirm="yes"]')`);
        await run(`setTimeout(() => document.querySelector('.confirm-modal [data-confirm="yes"]').click(), 20); true`);
        await until(`!window.__oldPage && !!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 15000);
        await run(FIXTURE);
        check('the theme imports; apiBase, the key, the proxy and the unknown key do not', await saved('theme') === 'light' && await saved('apiBase') === null
          && await saved('tdKey') === null && await saved('proxy') === null && await saved('whatever') === null);

        // Markup in every name a shared file can carry is shown as text, never as markup.
        const X = '<b class="xss-probe">x</b><img class="xss-probe" src="x">';
        const hostile = JSON.parse(readFileSync(process.env.WICKLINE_SU_FILE, 'utf8'));
        const hd = hostile.data;
        hd['wickline.savedLayouts'][0].name = X;
        for (const l of hd['wickline.watchlists']) { l.name = X; l.list = [X, 'YAHOO:MSFT']; }
        hd['wickline.workspace'].charts[1].symbol = X;
        hd['wickline.scripts'] = [{ id: 'probe', name: X, code: '// probe' },
          { id: 'fake', name: 'Fake official', code: '// probe', community: { id: 'x', author: X } }];
        hd['wickline.alerts'] = [{ id: 'a1', symbol: X, condition: 'cross', price: 150, message: X, active: true, created: 1 }];
        await openSettings();
        await run(`window.__oldPage = true`);
        await pick('hostile.json', JSON.stringify(hostile));
        await until(`!!document.querySelector('.confirm-modal [data-confirm="yes"]')`);
        await run(`setTimeout(() => document.querySelector('.confirm-modal [data-confirm="yes"]').click(), 20); true`);
        await until(`!window.__oldPage && !!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 15000);
        await run(FIXTURE);
        await wait(300);
        const probes = () => run(`document.querySelectorAll('.xss-probe').length`);
        let found = await probes();
        await pointer('#layout-btn');
        found += await probes();
        await run(`document.querySelector('#layout-menu').hidden = true; document.querySelector('.side-tabs [data-tab="alerts"]').click()`);
        await wait(100);
        found += await probes();
        await run(`document.querySelector('#ind-btn').click()`);
        for (const cat of await run(`[...document.querySelectorAll('#ind-cats [data-cat]')].map((b) => b.dataset.cat)`)) {
          await run(`document.querySelector('#ind-cats [data-cat="${cat}"]').click()`);
          await wait(60);
          found += await probes();
        }
        check('names from a shared file show as text, not markup', found === 0
          && await run(`document.body.textContent.includes('<b class="xss-probe">')`), `${found} injected elements`);
        check('a shared script can\'t pass as a library one', !(await saved('scripts')).find((s) => s.id === 'fake').community);
      }
      check('no native popups', await run(`window.__native`) === 0);
    } catch (e) {
      failed++;
      console.error(e);
    }
    console.log(`setups ${phase}: ${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
