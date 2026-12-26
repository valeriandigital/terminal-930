// Quick ranges for the footer (1D … ALL). Pure, so the spans and their timeframes are unit-tested
// without the chart (test/chart-range.test.mjs); ChartView.showRange does the loading and zooming.

/** The range buttons, shortest first. */
export const RANGES = ['1D', '7D', '1M', '3M', 'YTD', '1Y', '5Y', 'ALL'];

// Fixed spans in seconds: months count 30 days and years 365 (a chart range needs no calendar
// exactness); YTD is the one calendar range, and ALL is everything loaded.
const SPANS = {
  '1D': 86400, '7D': 7 * 86400, '1M': 30 * 86400, '3M': 90 * 86400, '1Y': 365 * 86400, '5Y': 5 * 365 * 86400,
};

/** The timeframe a range is read on: a day fits on minutes, years need days or weeks. */
export const RANGE_TF = {
  '1D': '1m', '7D': '5m', '1M': '30m', '3M': '1D', YTD: '1D', '1Y': '1D', '5Y': '1W', ALL: '1W',
};

/** Where a range starts (unix seconds), or null for ALL. `now` is the chart clock's now. */
export function rangeStart(id, now) {
  if (id === 'ALL') return null;
  if (id === 'YTD') { const d = new Date(now * 1000); return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000; }
  const span = SPANS[id];
  return now - (span || SPANS['1D']); // unknown ids behave like 1D (our own buttons cannot send one)
}
