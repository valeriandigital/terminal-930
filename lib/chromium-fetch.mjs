// Requests to sites that turn away Node's own fetch when it runs inside Electron. Since December
// 2026 Nasdaq leaves those requests without an answer, so each one ends in a timeout; Japan Today
// and the Reserve Bank of Australia answer them with HTTP 403. Chromium's network stack gets
// through, so the desktop app asks these sites through Electron's net.fetch. It uses the default
// session, which desktop/proxy.mjs keeps on the app's Network proxy setting. `npm start` and
// scripts/update-data.mjs run in plain Node, where fetch works.

const SITES = /(^|\.)(nasdaq\.com|japantoday\.com|rba\.gov\.au)$/;

let electron; // the `electron` module in the app's main process, null anywhere else

async function electronNet() {
  if (electron === undefined) {
    electron = null;
    if (process.versions.electron) {
      try { electron = await import('electron'); } catch { /* Electron running as plain Node */ }
    }
  }
  return electron?.app?.isReady?.() && electron.net?.fetch ? electron.net : null;
}

/** Whether a URL belongs to a site that needs Chromium's network stack in the desktop app. */
export const needsChromium = (url) => SITES.test(new URL(url).hostname);

/** fetch(), through Chromium for the sites above when running in the app (no cookies sent or kept). */
export async function siteFetch(url, init = {}) {
  const net = needsChromium(url) ? await electronNet() : null;
  return net ? net.fetch(url, { ...init, credentials: 'omit', cache: 'no-store' }) : fetch(url, init);
}
