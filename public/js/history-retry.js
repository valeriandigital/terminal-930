// History requests may fail temporarily. A retry belongs to the failing operation, not
// the whole chart load. Provider-specific throttling (429/418) remains in the feed.
export function transientHistoryError(error) {
  if (error?.name === 'AbortError' || error?.code === 'alpaca-auth' || error?.code === 'NEEDS_KEY') return false;
  if (/\b(?:HTTP|status)\s+(?:418|429)\b/i.test(error?.message || '')) return false;
  if (error?.status) return error.status === 408 || error.status >= 500;
  return error?.name === 'TimeoutError' || error instanceof TypeError || error?.code === 'network'
    || /network|timeout|timed out|fetch failed|unreachable|cannot reach|connection|HTTP 5\d\d/i.test(error?.message || '');
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function retryHistory(run, { signal, onRetry, delays = [1000, 3000], sleep = wait } = {}) {
  for (let attempt = 0;; attempt++) {
    signal?.throwIfAborted();
    try {
      const result = await run();
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (!transientHistoryError(error) || error?.historyRetried) throw error;
      if (attempt === delays.length) {
        // A feed may already have retried an individual page; don't multiply attempts above it.
        throw Object.assign(new Error(error.message, { cause: error }), { status: error.status, code: error.code, historyRetried: true });
      }
      onRetry?.(attempt + 2, delays.length + 1);
      await sleep(delays[attempt], signal);
    }
  }
}
