# Screener Replay

Historical screener replay is an additive layer around the existing live screener and Market Replay.

## Boundaries

- `public/js/chart-view.js` is not modified.
- Live `GET /api/screener` keeps its existing behavior.
- The UI reuses the existing `Screener` table, filters and row selection.
- `app.js` is the only bridge between chart replay state and the screener.
- Historical calculations live in `lib/screener-replay.mjs`.
- Historical market data reuses the existing Alpaca credentials and request pacing in `lib/history-sources.mjs`.

## Time semantics

The screener follows `ChartView.replayClock()`, the same replay clock Wickline uses when a symbol or timeframe changes. That UTC instant is converted with Wickline's existing time-zone helper to the `America/New_York` trading date before requesting the US historical snapshot.

For an intraday replay on day D, the historical screener uses the last fully completed daily session before D. The Alpaca range ends one second before that cutoff, so date parsing cannot accidentally include D's daily bar.

This is intentional. Using the full daily bar for D while replay is still inside D would leak the future high, low, close and volume.

Therefore, during intraday replay on D, Change, Gap, Volume and other daily-session metrics describe the last completed session. D's own gap, pre-market move and partial session volume are not part of this first EOD replay mode.

The API is:

`GET /api/screener/replay?before=YYYY-MM-DD`

The response includes `snapshotDate`, which is the latest completed market session actually present in the historical data.

## Historical fields

Calculated from historical daily OHLCV only:

- price and daily change
- volume and 10-day relative volume
- ADR20
- SMA50 / SMA200 distance and trend signals
- RSI and 1w / 1m / 3m returns
- 20-day and 52-week high/low signals
- gaps and market breadth

Not supplied in replay:

- historical market cap
- historical earnings calendar
- analyst ratings

The market-cap filter is therefore disabled in replay and the Earnings screen is hidden.

## Data

Replay uses Alpaca's multi-symbol historical daily bars with split adjustment. Requests share the same credentials and 190/minute limiter already used by chart history. Concurrent requests for the same replay date share one job, and completed results are cached in memory for five replay dates.

Split adjustment intentionally matches Wickline's existing Alpaca chart history. Percentage-based metrics remain comparable with the chart, but an absolute historical price filter is therefore applied to split-adjusted prices rather than the raw nominal price that was printed before a later split.

## Known limitation

The first version uses the same current top-3000 US stock universe as the live screener. Historical calculations themselves do not use current price, volume or market cap, but the universe has survivorship / present-day selection bias. Symbol names and sector metadata also come from the current Nasdaq list, so historical sector membership is not point-in-time.

That is acceptable for visual setup training, but it is not a point-in-time institutional backtest. A future point-in-time universe can replace the universe provider without changing Market Replay, the screener UI or the historical calculations.
