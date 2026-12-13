# Screener Replay

Historical screener replay is an additive layer around the existing live screener and Market Replay.

## Boundaries

- `public/js/chart-view.js` is not modified.
- Live `GET /api/screener` keeps its existing behavior.
- The UI reuses the existing `Screener` table, filters and row selection.
- `app.js` is the only bridge between chart replay state and the screener.
- Historical calculations stay pure in `lib/screener-replay.mjs`.
- Historical market data and cache orchestration live in `lib/screener-replay-data.mjs`.
- Alpaca requests reuse the existing credentials and global request limiter in `lib/history-sources.mjs`.

## Replay clock

The API is `GET /api/screener/replay?at=<UTC seconds>`.

For the first five regular-session minutes the screener uses completed 1-minute bars. From 09:35 New York time onward it updates on completed 5-minute bars: 09:31, 09:32, 09:33, 09:34, 09:35, then 09:40, 09:45 and so on.

## No future leak

The cache may hold the rest of the historical day and a prefetched next session; calculations may not.

- Daily bars are cut strictly before the replay trading date.
- Intraday state is selected at or before the replay bucket.
- ADR20 uses only the last 20 completed daily sessions.
- Current partial-session high, low or volume never enters ADR20.

## Cache and prefetch

- One rolling daily cache loads the 400-day lookback once and only extends the missing edge when the replay moves.
- An LRU keeps three intraday sessions. A session contains cumulative 1-minute states for the first five minutes and cumulative 5-minute states for the regular session.
- Bulk requests use 500-symbol batches. Background prefetch is capped below the foreground Alpaca budget; if the user moves into that day while prefetch is running, the same job is promoted instead of duplicated.
- After a snapshot is built, the next trading session is prefetched quietly. Weekends are skipped; empty weekdays such as holidays are skipped while looking for the next session.
- Completed response bodies have a small LRU so moving back to a recently viewed point avoids rebuilding the table.

## Replay fields

Historical price, change, volume, relative volume, ADR20, SMA50/SMA200 distance, RSI, 1w/1m/3m returns, highs/lows, gaps and breadth are calculated from historical OHLCV only.

Historical market cap and analyst ratings are not supplied. The market-cap filter stays disabled in replay.

## Known limitation

Replay still uses the current top-3000 US stock universe, so it has survivorship / present-day selection bias. It is suitable for visual setup training, not a point-in-time institutional backtest.
