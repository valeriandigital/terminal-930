// Provider-independent shaping for IBKR's canonical UTC 1-minute bars.
// The chart still receives its normal exchange-time bar shape; larger intraday
// timeframes are derived from the exact same 1m source.

import { parseTf, aggregateSessions, sessionStart } from '../../public/js/timeframes.js';
import { nyOffset, inUsSession } from '../history-sources.mjs';

export function ibkrChartBars(rawBars, tfId, prepost = false) {
  const tf = parseTf(tfId);
  if (!tf || tf.daily) return [];

  const mins = (rawBars || [])
    .filter((b) => b && Number.isFinite(b.time) && inUsSession(b.time, !!prepost))
    .sort((a, b) => a.time - b.time)
    .map((b) => ({
      ...b,
      utcTime: b.time,
      time: b.time + nyOffset(b.time),
    }));

  if (tf.sec === 60) return mins;

  const open = (prepost ? 4 : 9.5) * 3600;
  return aggregateSessions(mins, tf.sec, {
    anchor: (t) => sessionStart(t, open),
    trimFirst: false,
    // The bucket is within one US trading session, so its UTC offset is the same as
    // the minute used to form it. Preserve the exact bucket start instant.
    utcAt: (chartTime, source) => source.utcTime + chartTime - source.time,
  });
}

export function ibkrLastChartBar(rawBars, tfId, prepost = false) {
  // 4h is the largest intraday timeframe in the normal toolbar. 600 one-minute
  // bars cover the current bucket with ample room across the RTH/extended boundary.
  const tail = (rawBars || []).slice(-600);
  const bars = ibkrChartBars(tail, tfId, prepost);
  return bars.at(-1) || null;
}
