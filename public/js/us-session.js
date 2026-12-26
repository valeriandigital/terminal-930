// Which part of a US stock's trading day a bar belongs to. Times are New York wall-clock seconds, as
// the chart's bars have them. No browser-only imports: node runs this module in the unit test.

const HOUR = 3600, DAY = 86400;

/** Whether the US stock market closes at 13:00 that day: the Friday after Thanksgiving, Christmas Eve and July 3. */
export function closesEarly(t) {
  const d = new Date(t * 1000), month = d.getUTCMonth() + 1, date = d.getUTCDate(), weekday = d.getUTCDay();
  if (month === 11) return weekday === 5 && date >= 23 && date <= 29;
  // On a Friday the holiday itself is a Saturday, and the market is closed instead.
  return ((month === 12 && date === 24) || (month === 7 && date === 3)) && weekday >= 1 && weekday <= 4;
}

/** 'pre' (4:00-9:30), 'post' (the close to 20:00, to 17:00 after an early close), or null (the session, overnight). */
export function extendedPart(t) {
  const s = ((t % DAY) + DAY) % DAY;
  if (s >= 4 * HOUR && s < 9.5 * HOUR) return 'pre';
  const close = closesEarly(t) ? 13 : 16;
  return s >= close * HOUR && s < (close + 4) * HOUR ? 'post' : null;
}
