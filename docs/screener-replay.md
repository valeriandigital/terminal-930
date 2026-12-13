# Screener Replay

Historical screener replay reuses the existing Screener UI and follows Market Replay without changing the live screener.

## Replay modes

- A daily chart uses an EOD snapshot including the selected replay candle (that session is already fully visible). No intraday market data is fetched.
- An intraday chart uses the replay clock and the Screener Replay resolution selected in the panel.
- The panel exposes `5m` (default) and `1m`. The selection affects only the whole-market screener, not the chart timeframe.

The 5-minute mode stays on the prior EOD state until the first complete 5-minute bar, then updates at 09:35, 09:40, 09:45, etc. The 1-minute mode updates on every completed regular-session minute.

## Data ownership

- `lib/screener-replay-data.mjs`: whole-market replay history, cache and prefetch.
- `lib/screener-replay.mjs`: pure row calculations.
- `lib/history.mjs`: per-chart downloaded history on disk.
- `public/js/chart-view.js`: the replay clock and currently visible chart.
- `public/js/screener.js`: replay resolution and presentation.

Chart history and screener history remain separate because their workloads are different: one symbol with deep reusable history vs. thousands of symbols at one replay resolution. They share the same Alpaca request limiter.

While Replay is active, an intraday chart goes directly to the downloaded-history window around the replay clock. It does not first fetch today's Yahoo intraday chart, warm the latest months, run the Yahoo 29-day backfill, or open a live stream. The chart History store keeps one canonical Alpaca 1-minute series per symbol and builds 5m/15m/30m from it, so timeframe switches reuse the same downloaded months instead of creating per-timeframe history caches.

## Cache rules

Daily history is one rolling 400-day working window (450 days retained). Nearby replay dates extend only the missing edge. A jump to a non-overlapping date discards the old window and fetches the new 400-day window directly; it never downloads all years in between.

Intraday cache is keyed by `date + resolution`:

- `5m`: up to 3 sessions.
- `1m`: up to 2 sessions because a full one-minute US session is much heavier.

Only the selected resolution is fetched. There is no mixed “first five minutes at 1m, then 5m” path.

After a snapshot settles, the next session is prefetched at background priority. EOD mode prefetches daily data only. Intraday mode prefetches only its selected resolution. If the user moves elsewhere, irrelevant background intraday jobs are aborted. If the user moves into the day already being prefetched, that same job is promoted instead of duplicated.

## Request priority

The shared Alpaca limiter reserves capacity for foreground work. Whole-market background prefetch also runs at concurrency 1, so it cannot fan out like an active request.

## Replay clock

Changing symbol or timeframe must not change the replay clock. If a new symbol has no chart data at the replay date, the chart stays at the same replay point and shows no historical candle instead of jumping to that symbol's first modern bar.

For intraday charts, bar UTC timestamps are used when available, which avoids historical DST errors from applying today's New York offset to an old bar.

## No future leak

The cache may contain later bars and a prefetched next day; calculations may not.

- Daily bars are cut strictly before the replay trading date.
- Intraday state is selected at or before the canonical replay bucket.
- ADR20 uses only the last 20 completed daily sessions.
- Current partial-session high/low/volume never enters ADR20.

## Known limitation

The replay universe is the current top-3000 US stock list, frozen for the lifetime of the app process so a live universe refresh cannot invalidate the historical cache. This still has present-day selection / survivorship bias.

Ticker reuse and corporate identity are also imperfect because the universe metadata is current. Alpaca historical bars support symbol mapping for corporate renames, but a ticker later reused by an unrelated issuer can still have ambiguous historical identity. Replay therefore never changes the clock to “follow” a newly listed current issuer.
