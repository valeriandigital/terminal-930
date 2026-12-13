// Self-update is disabled by default in this custom fork so an official Wickline release can never
// replace the custom build. The app still shows upstream release notices. Developers can explicitly
// enable self-update with WICKLINE_UPDATE_FEED for a local/custom release feed.
//
// The page decides when: its update check (which the user can turn off) finds a newer version and,
// where this works, asks for it here. The page's calls:
//   update:supported → whether this copy can update itself
//   update:download  → starts downloading; progress and the end come back as update:status events
//   update:cancel    → the user turned update checks off: stops the download and the install at quit
//   update:install   → restarts into the new version (it also installs when the app is closed)
// Nothing here may stop the app from starting: the updater is loaded only when asked for.

import electron from 'electron'; // the whole module: plain Node (the unit tests) has no named exports for it

/** Self-update exists only when a developer explicitly supplies a custom feed. */
export function canSelfUpdate(env = process.env) {
  return !!env.WICKLINE_UPDATE_FEED;
}

export function setupUpdater({ ipcMain, isAppUrl, getWindow, importUpdater = () => import('electron-updater') }) {
  let updater = null;
  let status = { state: 'idle' };
  let cancelToken = null;
  let CancellationToken = null;
  let cancelled = false; // the user opted out: the aborted download's error is not news
  const send = (s) => {
    status = s;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.webContents.send('update:status', s);
  };

  const load = async () => {
    if (updater) return updater;
    const mod = await importUpdater();
    CancellationToken = mod.CancellationToken ?? mod.default?.CancellationToken;
    updater = mod.autoUpdater ?? mod.default?.autoUpdater;
    updater.autoDownload = false; // only when the page asks (its update check is on)
    updater.autoInstallOnAppQuit = true;
    updater.logger = null;
    // Never fall back to the official Wickline feed: that would replace this fork with upstream.
    const feed = process.env.WICKLINE_UPDATE_FEED;
    if (!feed) throw new Error('Self-update feed is not configured');
    updater.forceDevUpdateConfig = true;
    updater.setFeedURL({ provider: 'generic', url: feed });
    updater.on('download-progress', (p) => !cancelled && send({ ...status, state: 'downloading', percent: Math.floor(p.percent || 0) }));
    updater.on('update-downloaded', (info) => !cancelled && send({ state: 'ready', version: info.version }));
    updater.on('error', (e) => !cancelled && send({ ...status, state: 'error', error: String(e?.message || e).split('\n')[0].slice(0, 200) }));
    return updater;
  };

  const fromApp = (e) => isAppUrl(e.senderFrame?.url || '');

  ipcMain.handle('update:supported', (e) => fromApp(e) && canSelfUpdate());

  ipcMain.handle('update:download', async (e) => {
    if (!fromApp(e) || !canSelfUpdate()) return { state: 'unsupported' };
    if (status.state === 'downloading' || status.state === 'ready') return status;
    try {
      const u = await load();
      const r = await u.checkForUpdates();
      const version = r?.updateInfo?.version;
      if (!version || r.isUpdateAvailable === false) { send({ state: 'none' }); return status; }
      send({ state: 'downloading', version, percent: 0 });
      u.autoInstallOnAppQuit = true; // back on if the user opted out earlier and ticked the check again
      cancelled = false;
      cancelToken = CancellationToken ? new CancellationToken() : null;
      u.downloadUpdate(cancelToken ?? undefined).catch((err) => !cancelled && send({ ...status, state: 'error', error: String(err?.message || err).split('\n')[0].slice(0, 200) }));
    } catch (err) {
      send({ state: 'error', error: String(err?.message || err).split('\n')[0].slice(0, 200) });
    }
    return status;
  });

  ipcMain.handle('update:cancel', (e) => {
    if (!fromApp(e)) return false;
    if (updater) {
      updater.autoInstallOnAppQuit = false; // otherwise a finished download still installs when the app closes
      cancelled = true;
      cancelToken?.cancel();
    }
    cancelToken = null;
    send({ state: 'idle' });
    return true;
  });

  ipcMain.handle('update:install', (e) => {
    if (!fromApp(e) || status.state !== 'ready' || !updater) return false;
    setImmediate(() => updater.quitAndInstall(true, true)); // quietly, then start the new version
    return true;
  });
}
