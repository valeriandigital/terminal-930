// Watchlist checks in real Electron windows (#58 #56 #55 #91): arrow keys in the watchlist and Markets,
// pasting a list of symbols, several named lists with the old list migrated, the % change sort, and
// the Change column with its own sort. A second process checks that the lists and the shown list
// survive a restart. Run: npm run test:e2e:watchlists. Symbol search and Yahoo quotes are answered
// by a stub; no live market data is used.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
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
  const profile = mkdtempSync(path.join(os.tmpdir(), 'wickline-watchlists-'));
  const { server, port } = await startServer({ port: 0, host: '127.0.0.1' });
  try {
    for (const phase of ['exercise', 'restore']) {
      const code = await new Promise((resolve, reject) => {
        const child = spawn(electron, [file, phase], {
          windowsHide: true, stdio: 'inherit',
          env: { ...process.env, WICKLINE_WL_PROFILE: profile, WICKLINE_WL_ORIGIN: `http://127.0.0.1:${port}` },
        });
        const timer = setTimeout(() => { child.kill(); reject(new Error(`${phase} timed out`)); }, 120000);
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('exit', (code) => { clearTimeout(timer); resolve(code); });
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
  const { app, BrowserWindow, session, clipboard } = await import('electron');
  app.setPath('userData', process.env.WICKLINE_WL_PROFILE);
  app.commandLine.appendSwitch('lang', 'en-US');
  app.on('window-all-closed', () => {});
  app.whenReady().then(async () => {
    const origin = process.env.WICKLINE_WL_ORIGIN;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      const u = new URL(details.url);
      callback({ cancel: u.origin !== origin || (u.pathname.startsWith('/api/') && u.pathname !== '/api/health') });
    });
    let failed = 0, passed = 0;
    const check = (name, ok, detail = '') => {
      if (ok) passed++; else failed++;
      console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
    };
    const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { backgroundThrottling: false } });
    const run = (code) => win.webContents.executeJavaScript(code);
    const until = async (code, ms = 3000) => {
      for (let t = 0; t < ms; t += 30) { if (await run(code)) return true; await wait(30); }
      return false;
    };
    // Symbol search and Yahoo quotes answer from fixed tables; native popups are counted (there must be none).
    // Quotes: [price, previous close, decimals]. By change AAPL > NVDA > MSFT, by % NVDA > AAPL > MSFT.
    const STUB = `(() => {
      const names = { AAPL: 'Apple Inc.', MSFT: 'Microsoft', TSLA: 'Tesla', NVDA: 'NVIDIA', AMD: 'Advanced Micro Devices' };
      const quotes = { AAPL: [200, 195, 2], MSFT: [400, 410, 2], NVDA: [100, 97, 2], TSLA: [250.1234, 250, 4], IBM: [220, 220.004, 2], AMD: [120, 118, 2] };
      const real = window.fetch;
      window.fetch = (u, o) => {
        const qm = /api\\/yahoo\\/quotes\\?symbols=([^&]*)/.exec(String(u?.url ?? u));
        if (qm) {
          const rows = decodeURIComponent(qm[1]).split(',').filter((s) => quotes[s]).map((s) => {
            const [price, prevClose, precision] = quotes[s];
            return { symbol: s, name: names[s] || s, price, prevClose, change: ((price - prevClose) / prevClose) * 100, precision };
          });
          return Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }));
        }
        const m = /api\\/yahoo\\/search\\?q=([^&]*)/.exec(String(u?.url ?? u));
        if (!m) return real(u, o);
        const q = decodeURIComponent(m[1]).toUpperCase();
        const row = (symbol, name) => ({ symbol, name, exchange: 'NMS', type: 'Equity', quoteType: 'EQUITY' });
        const rows = q === 'FOO' ? [row('FOOD', 'Foodstuff')] : names[q] ? [row(q, names[q])] : [];
        return Promise.resolve(new Response(JSON.stringify(rows), { status: 200, headers: { 'content-type': 'application/json' } }));
      };
      window.__native = 0;
      window.alert = window.confirm = window.prompt = () => { window.__native++; };
    })()`;
    let page = 0;
    const open = async () => {
      await win.loadURL(`${origin}/?e2e&page=${++page}#s=YAHOO:SPY&tf=1D`);
      if (!await until(`!!window.__wickline?.views().length && !!document.querySelector('#wl-list option')`, 6000)) throw new Error('The app did not initialize');
      await run(STUB);
    };
    const saved = (key) => run(`JSON.parse(localStorage.getItem('wickline.${key}'))`);
    const symbol = () => run(`window.__wickline.views()[0].state.symbol`);
    const rowSyms = () => run(`[...document.querySelectorAll('#wl-rows .wl-row')].map((r) => r.dataset.sym)`);
    const options = () => run(`[...document.querySelectorAll('#wl-list option')].map((o) => o.textContent)`);
    const toastText = () => run(`document.querySelector('#toast').hidden ? '' : document.querySelector('#toast').textContent`);
    const mouse = (type, x, y) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
    const click = async (selector) => {
      const p = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 30), y: r.y + r.height / 2 }; })()`);
      win.webContents.focus();
      mouse('mouseDown', p.x, p.y); mouse('mouseUp', p.x, p.y);
      await wait(80);
    };
    const key = async (keyCode, times = 1) => {
      win.webContents.focus();
      for (let i = 0; i < times; i++) for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode });
      await wait(80);
    };
    const pickList = (id) => run(`(() => { const s = document.querySelector('#wl-list'); s.value = ${JSON.stringify(id)}; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    const nameList = async (name) => {
      await until(`!document.querySelector('#wl-list-name').hidden && document.activeElement === document.querySelector('#wl-list-name')`);
      await run(`document.querySelector('#wl-list-name').select()`);
      win.webContents.insertText(name);
      await key('Enter');
    };
    const pasteInto = async (text) => {
      await click('#wl-add');
      await until(`!document.querySelector('#search-modal').hidden`);
      clipboard.writeText(text);
      win.webContents.paste();
    };
    const LEGACY = ['YAHOO:AAPL', 'YAHOO:MSFT', 'YAHOO:NVDA', '§Crypto', 'BINANCE:BTCUSDT', 'BINANCE:ETHUSDT', '§Old', 'YAHOO:IBM'];
    try {
      await open();
      if (process.argv.at(-1) === 'restore') {
        check('a restart keeps every list and the shown one', JSON.stringify(await options()) === '["Main","Tech"]'
          && await run(`document.querySelector('#wl-list').value`) === 'wl2'
          && JSON.stringify(await rowSyms()) === '["YAHOO:NVDA","YAHOO:AMD"]');
        await click('#wl-rows .wl-row .wl-sym');
        const before = await symbol();
        await click('#wl-list-del');
        check('delete asks in the in-app dialog', await until(`document.querySelector('#confirm-msg')?.textContent === 'Delete the watchlist "Tech"?'`));
        await key('Down');
        check('arrow keys are ignored while a dialog is open', await symbol() === before);
        await click('[data-confirm="no"]');
        check('cancel keeps the list', (await saved('watchlists')).length === 2 && (await options()).length === 2);
        await click('#wl-list-del');
        await until(`!!document.querySelector('[data-confirm="yes"]')`);
        await click('[data-confirm="yes"]');
        await until(`document.querySelectorAll('#wl-list option').length === 1`);
        const lists = await saved('watchlists');
        check('confirming deletes the list and shows the one next to it', lists.length === 1 && lists[0].name === 'Main'
          && await saved('watchlistActive') === 'wl1' && JSON.stringify(await rowSyms()) === JSON.stringify([...LEGACY.filter((s) => !s.startsWith('§')), 'YAHOO:TSLA'])
          && await run(`document.querySelector('#wl-list-del').disabled`));
        check('the old key mirrors the shown list', JSON.stringify(await saved('watchlist')) === JSON.stringify(lists[0].list));
      } else {
        // An old profile: one saved list with sections, one of them collapsed.
        await run(`localStorage.clear(); localStorage.setItem('wickline.watchlist', ${JSON.stringify(JSON.stringify(LEGACY))}); localStorage.setItem('wickline.watchlistCollapsed', '["Old"]')`);
        await open();
        const lists = await saved('watchlists');
        check('the old watchlist becomes "Watchlist 1" with its sections', JSON.stringify(lists) === JSON.stringify([{ id: 'wl1', name: 'Watchlist 1', list: LEGACY, collapsed: ['Old'] }])
          && await saved('watchlistActive') === 'wl1' && JSON.stringify(await options()) === '["Watchlist 1"]');
        check('one list cannot be deleted', await run(`document.querySelector('#wl-list-del').disabled`));

        // #58: arrow keys in the watchlist.
        await click('.side-tabs [data-tab="watchlist"]');
        await click('#wl-rows .wl-row[data-sym="YAHOO:AAPL"] .wl-sym');
        check('a click opens the row', await symbol() === 'YAHOO:AAPL');
        await key('Down');
        check('↓ opens the next symbol', await symbol() === 'YAHOO:MSFT' && await run(`document.querySelector('#wl-rows .wl-row.active').dataset.sym`) === 'YAHOO:MSFT');
        await key('Down', 2);
        check('↓ steps over a section heading', await symbol() === 'BINANCE:BTCUSDT');
        await key('Down', 3);
        check('↓ skips rows in a collapsed section and stops at the end', await symbol() === 'BINANCE:ETHUSDT');
        await key('Up');
        check('↑ opens the previous symbol', await symbol() === 'BINANCE:BTCUSDT');
        await click('#wl-list-rename');
        await key('Down');
        check('arrow keys are ignored while typing', await symbol() === 'BINANCE:BTCUSDT');
        await key('Escape');
        check('Escape cancels a rename', await run(`document.querySelector('#wl-list-name').hidden`) && (await options())[0] === 'Watchlist 1');

        // #58: arrow keys in Markets, with the row kept in view.
        await click('.side-tabs [data-tab="markets"]');
        await run(`(() => { const s = document.querySelector('#mk-group'); s.value = 'us'; s.dispatchEvent(new Event('change')); })()`);
        await until(`document.querySelectorAll('#mk-rows .wl-row').length > 10`);
        await click('#mk-rows .wl-row[style*="top:0px"]');
        const first = await run(`document.querySelector('#mk-rows .wl-row[style*="top:0px"]').dataset.sym`);
        check('a Markets click opens the row', await symbol() === first);
        await key('Down', 20);
        const row = await run(`(() => { const r = document.querySelector('#mk-rows .wl-row.active'), box = document.querySelector('#mk-rows').getBoundingClientRect(), b = r?.getBoundingClientRect();
          return r && { sym: r.dataset.sym, top: r.style.top, inView: b.top >= box.top - 1 && b.bottom <= box.bottom + 1 }; })()`);
        check('↓ walks the Markets list and scrolls the row into view', row?.top === `${20 * 42}px` && row.inView && await symbol() === row.sym, JSON.stringify(row));
        await key('Up');
        check('↑ in Markets', await run(`document.querySelector('#mk-rows .wl-row.active').style.top`) === `${19 * 42}px`);
        await click('.side-tabs [data-tab="watchlist"]');

        // #56: paste several symbols.
        await pasteInto('AAPL, MSFT\nFOO; TSLA');
        check('a pasted list adds every symbol found, in one notice', await until(`document.querySelector('#toast').textContent.startsWith('Added')`, 8000)
          && await toastText() === 'Added 1 symbol. 2 were already in the list. Not found: FOO', await toastText());
        check('the new symbol goes at the end; repeats are skipped', JSON.stringify((await saved('watchlists'))[0].list) === JSON.stringify([...LEGACY, 'YAHOO:TSLA'])
          && await run(`document.querySelector('#search-modal').hidden`));
        await click('#wl-add');
        await until(`!document.querySelector('#search-modal').hidden`);
        win.webContents.insertText('NVDA TSLA');
        check('a typed list shows one "add all" row', await until(`document.querySelector('#search-results .sr-list')?.textContent.includes('Press Enter to add 2 symbols')`));
        await key('Enter');
        check('Enter adds the typed list', await until(`document.querySelector('#toast').textContent === 'No symbols added. 2 were already in the list.'`, 8000));

        // #55: several lists.
        await click('#wl-list-new');
        await nameList('Tech');
        check('a new list is created, named and shown empty', JSON.stringify(await options()) === '["Watchlist 1","Tech"]'
          && await run(`document.querySelector('#wl-list').value`) === 'wl2' && (await rowSyms()).length === 0
          && !await run(`document.querySelector('#wl-list-del').disabled`));
        await pasteInto('NVDA, AMD');
        await until(`document.querySelector('#toast').textContent === 'Added 2 symbols.'`, 8000);
        check('symbols go into the shown list only', JSON.stringify((await saved('watchlists'))[1].list) === '["YAHOO:NVDA","YAHOO:AMD"]'
          && (await saved('watchlists'))[0].list.length === LEGACY.length + 1);
        await pickList('wl1');
        check('switching shows the other list', JSON.stringify(await rowSyms()) === JSON.stringify([...LEGACY.filter((s) => !s.startsWith('§')), 'YAHOO:TSLA'])
          && await saved('watchlistActive') === 'wl1');
        await click('#wl-list-rename');
        await nameList('Main');
        check('rename', JSON.stringify(await options()) === '["Main","Tech"]' && (await saved('watchlists'))[0].name === 'Main');

        // #55: the % change sort is a view only.
        const order = JSON.stringify(await saved('watchlists'));
        const modes = [];
        for (let i = 0; i < 3; i++) {
          await click('#wl-sort');
          modes.push(`${await run(`document.querySelector('#wl-sort').dataset.sort ?? ''`)}:${await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`)}`);
        }
        check('the % change header cycles high to low, low to high, own order', modes.join() === 'desc:true,asc:true,:false', modes.join());
        check('sorting never rewrites the saved order', JSON.stringify(await saved('watchlists')) === order);

        // #91: the Change column, to each symbol's own decimals, and its sort (one column at a time).
        const cells = () => run(`Object.fromEntries([...document.querySelectorAll('#wl-rows .wl-row')].map((r) => [r.dataset.sym.split(':')[1], r.querySelector('.wl-abs').textContent + ' ' + r.querySelector('.wl-abs').className]))`);
        const heads = () => run(`['#wl-sort-abs', '#wl-sort'].map((s) => { const h = document.querySelector(s); return (h.dataset.sort ?? '') + h.querySelector('.wl-sort-arrow').textContent; }).join('|')`);
        const top = async () => (await rowSyms()).slice(0, 3).map((s) => s.split(':')[1]).join();
        await until(`document.querySelector('#wl-rows .wl-row[data-sym="YAHOO:AAPL"] .wl-abs').textContent !== '—'`, 8000);
        const c = await cells();
        check('the Change column: + and green up, red down, the symbol\'s own decimals, a plain zero, — without a quote',
          c.AAPL === '+5.00 wl-abs up' && c.MSFT === '-10.00 wl-abs down' && c.NVDA === '+3.00 wl-abs up' && c.TSLA === '+0.1234 wl-abs up'
          && c.IBM === '0.00 wl-abs' && c.BTCUSDT === '— wl-abs', JSON.stringify(c));
        const fit = await run(`(() => {
          const panel = document.querySelector('.watchlist').getBoundingClientRect().width;
          const right = (el) => Math.round(el.getBoundingClientRect().right);
          const row = document.querySelector('#wl-rows .wl-row[data-sym="YAHOO:AAPL"]');
          const over = [...document.querySelectorAll('#wl-rows .wl-row:not([hidden]) :is(.wl-price, .wl-abs, .wl-chg)')].filter((e) => e.scrollWidth > e.clientWidth).length;
          return { panel, over, abs: right(document.querySelector('#wl-sort-abs')) - right(row.querySelector('.wl-abs')), pct: right(document.querySelector('#wl-sort')) - right(row.querySelector('.wl-chg')),
            label: document.querySelector('#wl-sort-abs').textContent, tip: document.querySelector('#wl-sort-abs').title };
        })()`);
        check('the Change header sits over its column in the 310px panel, no value cut', fit.panel === 310 && fit.over === 0 && Math.abs(fit.abs) <= 1 && Math.abs(fit.pct) <= 1
          && fit.label === 'Chg' && fit.tip.startsWith('Sort by change'), JSON.stringify(fit));
        const steps = [];
        for (const head of ['#wl-sort-abs', '#wl-sort-abs', '#wl-sort', '#wl-sort-abs', '#wl-sort-abs', '#wl-sort-abs']) {
          await click(head);
          steps.push(`${await top()}/${await heads()}/${await run(`document.querySelector('#wl-rows').classList.contains('wl-sorted')`)}`);
        }
        check('the Change header sorts by the amount; % change takes over; one arrow at a time', JSON.stringify(steps) === JSON.stringify([
          'AAPL,NVDA,MSFT/desc▼|/true', // change, high to low
          'MSFT,NVDA,AAPL/asc▲|/true', // low to high
          'NVDA,AAPL,MSFT/|desc▼/true', // % change starts high to low, Change's arrow goes
          'AAPL,NVDA,MSFT/desc▼|/true', // back to Change: high to low again
          'MSFT,NVDA,AAPL/asc▲|/true',
          'AAPL,MSFT,NVDA/|/false', // own order
        ]), JSON.stringify(steps));
        check('sorting by change never rewrites the saved order', JSON.stringify(await saved('watchlists')) === order);
        await pickList('wl2');
        check('the shown list is saved', await saved('watchlistActive') === 'wl2' && JSON.stringify(await saved('watchlist')) === '["YAHOO:NVDA","YAHOO:AMD"]');
      }
      check('no native popups', await run(`window.__native`) === 0);
    } catch (e) {
      failed++;
      console.error(e);
    }
    console.log(`watchlists ${process.argv.at(-1)}: ${passed} passed, ${failed} failed`);
    app.exit(failed ? 1 : 0);
  });
}
