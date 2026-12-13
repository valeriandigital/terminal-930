# Screener Replay

Historical screener replay reuses the existing Screener UI and follows Market Replay without changing the live screener.

## Replay modes

- A daily chart uses an EOD snapshot including the selected replay candle (that session is already fully visible). No intraday market data is fetched.
- An intraday chart uses the replay clock and the Screener Replay resolution selected in the panel.
- The panel exposes `5m` (default) and `1m`. The selection affects only the whole-market screener, not the chart timeframe, and is persisted locally until the user changes it.

The 5-minute mode stays on the prior EOD state until the first complete 5-minute bar, then updates at 09:35, 09:40, 09:45, etc. The 1-minute mode updates on every completed regular-session minute.

## Data ownership

- `lib/screener-replay-data.mjs`: whole-market replay history and cache.
- `lib/screener-replay.mjs`: pure row calculations.
- `lib/history.mjs`: per-chart downloaded history on disk.
- `public/js/chart-view.js`: the replay clock and currently visible chart.
- `public/js/screener.js`: replay resolution and presentation.

Chart history and screener history remain separate because their workloads are different: one symbol with deep reusable history vs. thousands of symbols at one replay resolution. They share the same Alpaca request limiter.

While Replay is active, an intraday chart goes directly to the downloaded-history window around the replay clock. For stocks opened from Replay Screener, it also reuses the already-loaded screener metadata instead of fetching today's Yahoo intraday chart just to learn the timezone/type. An arbitrary symbol that has never been seen by Yahoo or the replay universe may still need that one metadata lookup. Replay does not warm the latest months, run the Yahoo 29-day backfill, or open a live stream. The chart History store keeps one canonical Alpaca 1-minute series per symbol and builds 5m/15m/30m from it, so timeframe switches reuse the same downloaded months instead of creating per-timeframe history caches.

Replay windows are sized by the underlying minute-history budget, not by a fixed number of visible candles. A 1m chart asks for 5000 replay bars, while 5m asks for 1000; both therefore request about the same amount of canonical 1m history. This prevents a 1m → 5m switch from downloading roughly five times more source data just to preserve an arbitrary 5000-candle window. Larger intraday timeframes keep a 500-bar minimum so there is still useful context and room to step forward.

A chart feed that is still loading is tracked separately from the active feed. Changing symbol/timeframe or destroying the chart closes that pending feed; its browser history request is aborted, the local server propagates the cancellation into `History.window/older`, and the existing shared-month waiter logic stops the Alpaca download when nobody else still needs it. An already-aborted caller cannot start new month work.

## Cache rules

Daily history is one rolling 400-day working window (450 days retained). Nearby replay dates extend only the missing edge. A jump to a non-overlapping date discards the old window and fetches the new 400-day window directly; it never downloads all years in between.

Intraday cache is keyed by `date + resolution`:

- `5m`: up to 3 sessions.
- `1m`: up to 2 sessions because one-minute data is much heavier.

Before the first completed intraday bucket, Replay still shows the prior EOD state and does not fetch intraday market data. The first actual intraday snapshot loads the complete regular session once. Every later replay point on the same date and Screener resolution is calculated from that cached session, so stepping backward/forward or changing the chart's intraday timeframe does not fetch more whole-market data. The selected Screener resolution is the only one fetched; chart timeframes such as 2m, 10m, 15m or 1h do not create Screener caches of their own.

Daily history and the selected intraday session are independent and start together when that first intraday snapshot is needed. They still share the same Alpaca limiter, so provider pacing remains the single request-rate authority.

Whole-market replay data is on-demand only. There is no partial-session loader, next-date prefetch or detached background scan. Closing the panel cannot start more replay work. Recently loaded dates stay in the small intraday LRU above.

## Request priority

The shared Alpaca limiter reserves capacity for foreground work. Quiet per-chart History prefetches use background priority instead of competing with an active Replay Screener request. Alpaca 429 responses are retried only for a bounded period; they cannot leave a replay request waiting forever.

## UI and request lifecycle

The panel fetches data only while it is open. Closing it aborts the browser request, and replay steps while it is closed do not start new screener scans. An already-started shared server scan may finish and populate the cache instead of throwing away useful work, but closing the panel never starts a next-date/background scan. When the replay point or resolution changes, an obsolete browser request is cancelled immediately instead of blocking the newest request.

Once a replay table is visible, moving to the next 1m/5m bucket keeps that table on screen until the replacement snapshot arrives. The status line shows the target replay point and elapsed seconds, so replay stepping does not flash the full-panel “Scanning…” placeholder. The same target/time state is shown on the first cold scan. A client request also has a finite timeout instead of waiting indefinitely.

Replay snapshots already loaded for the exact point are reused without another network request.

## Shared replay point

`app.js` derives one market-wide replay point from the active Replay chart and routes it through `syncReplayConsumers()`. Screener is the current historical consumer. Future Replay-aware panels should consume the same point instead of deriving their own clocks or tying themselves to the chart timeframe.

Multi-chart Replay uses that same clock model. One chart is the leader and owns Replay/trading controls; linked charts are read-only followers that keep their own symbol and timeframe, reuse the normal per-chart Replay history loader, and reveal only bars completed by the leader's visible snapshot clock. A coarse leader therefore cannot expose hidden sub-bar time through a finer follower. Followers do not create extra Replay trading accounts. Adding panes while Replay sync is active links them to the current leader; if a layout change removes the leader, the remaining followers return to live data instead of keeping an orphaned replay.

US Heatmap can eventually reuse the historical Screener rows for the same replay point rather than downloading a second copy of whole-market bars. Historical News/Calendar need an archive-capable data source first; live RSS/calendar responses must not be presented as historical just because Replay is active.

## Replay clock

Changing symbol or timeframe keeps the exact internal replay clock. If a new symbol has no chart data at the replay date, the chart stays at the same replay point and shows no historical candle instead of jumping to that symbol's first modern bar.

After a switch to a coarser timeframe, the exact internal clock can temporarily sit inside the next candle (for example 10:03 after switching from 1m to 5m while the last completed 5m candle ends at 10:00). Market-wide snapshots such as Screener use the completed candle boundary in that one-sub-bar case, so they cannot see 10:01–10:03 before the 5m chart does. A genuine missing/halted symbol bar does not move the market-wide clock backwards.

For intraday charts and replay paper fills, explicit bar UTC timestamps are used when available, which avoids historical DST errors from applying today's New York offset to an old bar.

## No future leak

The selected day's cache may contain later bars; calculations may not.

- Daily bars are cut strictly before the replay trading date.
- Intraday state is selected at or before the canonical replay bucket.
- ADR20 uses only the last 20 completed daily sessions.
- Current partial-session high/low/volume never enters ADR20.

## Known limitation

The replay universe is the current top-3000 US stock list, frozen for the lifetime of the app process so a live universe refresh cannot invalidate the historical cache. This still has present-day selection / survivorship bias.

Ticker reuse and corporate identity are also imperfect because the universe metadata is current. Alpaca historical bars support symbol mapping for corporate renames, but a ticker later reused by an unrelated issuer can still have ambiguous historical identity. Replay therefore never changes the clock to “follow” a newly listed current issuer.
