// Custom-fork self-update policy (desktop/updater.mjs). Run: node test/updater.test.mjs
// (Downloads remain testable only through an explicitly configured local/custom feed.)
import assert from 'node:assert/strict';
import { canSelfUpdate, setupUpdater } from '../desktop/updater.mjs';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok ${name}`); };

ok('the custom build never self-updates without an explicit custom feed', () => {
  assert.equal(canSelfUpdate({}), false);
  assert.equal(canSelfUpdate({ APPIMAGE: '/home/me/Wickline.AppImage' }), false);
  assert.equal(canSelfUpdate({ PORTABLE_EXECUTABLE_DIR: 'C:\\Users\\me\\Downloads' }), false);
});

ok('a developer can explicitly enable a custom/test update feed', () => {
  assert.equal(canSelfUpdate({ WICKLINE_UPDATE_FEED: 'http://127.0.0.1:9999/' }), true);
});

// setupUpdater with fakes: turning update checks off mid-download cancels it and stops the install at quit.
{
  process.env.WICKLINE_UPDATE_FEED = 'http://127.0.0.1:9999/';
  const handlers = new Map(), sent = [];
  const ipcMain = { handle: (name, fn) => handlers.set(name, fn) };
  let cancels = 0, downloads = 0;
  class CancellationToken { cancel() { cancels++; } }
  const listeners = {};
  const autoUpdater = {
    on: (ev, fn) => { listeners[ev] = fn; },
    setFeedURL() {},
    checkForUpdates: async () => ({ updateInfo: { version: '9.9.9' }, isUpdateAvailable: true }),
    downloadUpdate: () => { downloads++; return new Promise(() => {}); },
  };
  setupUpdater({
    ipcMain, isAppUrl: () => true,
    getWindow: () => ({ isDestroyed: () => false, webContents: { send: (c, s) => sent.push(s) } }),
    importUpdater: async () => ({ autoUpdater, CancellationToken }),
  });
  const ev = { senderFrame: { url: 'app://x' } };
  await handlers.get('update:download')(ev);
  ok('a download starts with install-at-quit on', () => {
    assert.equal(downloads, 1);
    assert.equal(autoUpdater.autoInstallOnAppQuit, true);
  });
  const r = await handlers.get('update:cancel')(ev);
  ok('opting out cancels the download and turns install-at-quit off', () => {
    assert.equal(r, true);
    assert.equal(cancels, 1);
    assert.equal(autoUpdater.autoInstallOnAppQuit, false);
    listeners['update-downloaded']({ version: '9.9.9' });
    assert.ok(!sent.some((s) => s.state === 'ready'), 'a late "downloaded" is ignored');
  });
  await handlers.get('update:download')(ev);
  ok('ticking the check on again downloads again, with install-at-quit back on', () => {
    assert.equal(downloads, 2);
    assert.equal(autoUpdater.autoInstallOnAppQuit, true);
  });
  delete process.env.WICKLINE_UPDATE_FEED;
}

console.log(`updater: ${n} checks passed`);
