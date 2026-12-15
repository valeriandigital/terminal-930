// Provider-independent shaping for IBKR's canonical UTC 1-minute bars.
// The chart still receives its normal exchange-time bar shape; larger intraday
// timeframes are derived from the exact same 1m source.

import { parseTf, aggregateSessions, sessionStart } from '../../public/js/timeframes.js';
import { nyOffset, inUsSession } from '../history-sources.mjs';

const DAY = 86400;

function chartMinutes(rawBars, prepost) {
  return (rawBars || [])
    .filter((b) => b && Number.isFinite(b.time) && inUsSession(b.time, !!prepost))
    .sort((a, b) => a.time - b.time)
    .map((b) => ({
      ...b,
      utcTime: b.time,
      time: b.time + nyOffset(b.time),
    }));
}

function grouped(minutes, tf, prepost) {
  if (tf.sec === 60) return minutes;
  const open = (prepost ? 4 : 9.5) * 3600;
  return aggregateSessions(minutes, tf.sec, {
    anchor: (t) => sessionStart(t, open),
    trimFirst: false,
    // The bucket is within one US trading session, so its UTC offset is the same as
    // the minute used to form it. Preserve the exact bucket start instant.
    utcAt: (chartTime, source) => source.utcTime + chartTime - source.time,
  });
}

export function ibkrChartBars(rawBars, tfId, prepost = false) {
  const tf = parseTf(tfId);
  if (!tf || tf.daily) return [];
  return grouped(chartMinutes(rawBars, prepost), tf, prepost);
}

/**
 * A reconnect seed must take ownership at a session boundary, never at the request's arbitrary
 * look-back instant. Drop the oldest returned New York day (it may be partial), then tell the chart
 * to remove every base-provider bar from the next session open even when IBKR has no trade there.
 */
export function ibkrChartSeed(rawBars, tfId, prepost = false) {
  const tf = parseTf(tfId);
  if (!tf || tf.daily) return { bars: [], replaceFrom: null };
  const minutes = chartMinutes(rawBars, prepost);
  if (!minutes.length) return { bars: [], replaceFrom: null };

  const days = [];
  for (const b of minutes) {
    const day = Math.floor(b.time / DAY);
    if (days.at(-1) !== day) days.push(day);
  }
  const boundaryDay = days[1] ?? days[0];
  const replaceFrom = boundaryDay * DAY + (prepost ? 4 : 9.5) * 3600;
  const accepted = minutes.filter((b) => b.time >= replaceFrom);
  return { bars: grouped(accepted, tf, prepost), replaceFrom };
}

export function ibkrLastChartBar(rawBars, tfId, prepost = false) {
  // 4h is the largest intraday timeframe in the normal toolbar. 600 one-minute
  // bars cover the current bucket with ample room across the RTH/extended boundary.
  const tail = (rawBars || []).slice(-600);
  const bars = ibkrChartBars(tail, tfId, prepost);
  return bars.at(-1) || null;
}
