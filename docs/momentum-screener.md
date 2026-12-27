# Momentum screener presets (experimental branch)

These presets find research candidates, not entry signals or orders. Live and Replay use the same strategy calculations over visible regular-session bars. Existing ideas, chart indicators and chart HUD ADR are not changed.

## Presets

Martin Luk's [own February 2025 description](https://tradingresourcehub.substack.com/p/martin-luk-283-usic-2024-key-lessons/comments) and [28 October 2026 stream](https://www.youtube.com/watch?v=iMBI3ZcQ6sU&t=4651s), with settings documented by a [fan page](https://martinluk.com/screeners/):

| Preset | Cap (live only) | Avg share volume 10D | Dollar volume | Other filters | Sort |
| --- | --- | --- | --- | --- | --- |
| Luk Leader | >$100M | >500K | 1W >$300M | None | Perf 1M descending |
| Luk Potent | >$100M | None | 1D >$50M | Price ≥ EMA21 and > EMA50; Vol 1W >3.5%; absolute change from open >0.5% | Daily change descending |
| Luk Premarket | >$100M | >500K | 1D >$50M | Vol 1W >3.5%; available PRE change | Premarket change descending |

The undocumented industry exclusions are not guessed. Leader has no compulsory ADR20 or minimum price. Premarket uses the last available regular-session dollar volume and weekly volatility, not invented premarket volume. TradingView and Yahoo may differ in data availability, adjusted prices and provider session definitions.

Qullamaggie's [original guide](https://qullamaggie.com/my-3-timeless-setups-that-have-made-me-tens-of-millions) describes the strongest 1–2% of stocks on each of 1, 3 and 6 months. Independent presets rank over **all available finite low-based growth values**, before applying liquidity and ADR (ties included, only positive returns). Windows 22/67/126 sessions, ADR20 >5%, daily dollar volume >$10M are a documented TC2000 scan variant (see [scanner reconstruction](https://tradingplaybooks.com/traders/qullamaggie/scanners) and [TC2000 discussion with stream timestamp](https://www.reddit.com/r/qullamaggie/comments/1er2ugm/)), not a claim that every stream uses this exact recipe. The liquidity and ADR thresholds are editable. No additional minimum price, capitalization or average share volume is imposed. The 30–100% prior impulse in the original guide is a separate chart-pattern condition, not an additional preset filter.

The strategy filters and sorting are editable, saved separately for Live and Replay. No preset resets to unfiltered All stocks. Unchanged older saved recipes migrate to the corrected settings; the old custom DV 5D field becomes calendar DV 1W. The six built-in recipes remain visible, with Premarket selectable only in Live. A custom-preset manager is deliberately not included.

## Metric definitions and data

- Ordinary return 1M/3M/6M: 100 × (last visible close / close 21/63/126 trading bars earlier − 1). Missing history is null; never a zero return.
- Martin Perf 1M: 100 × (last visible close / opening price of the session on or immediately before 30 calendar days ago − 1), separate from ordinary 1M. See TradingView's [Performance](https://www.tradingview.com/support/solutions/43000636536-how-is-performance-calculated-in-the-screener/).
- From low 1M/3M/6M: 100 × (last visible close / minimum low of the last 22/67/126 visible daily bars − 1). The current partial regular-session bar is included if available; missing lows or insufficient history return null.
- EMA9/21/50: SMA seed followed by alpha=2/(n+1), the same formula as the chart EMA. The screener seed window and price feed may differ from the chart.
- Dollar volume 1D: price × regular-session volume. On intraday Replay all data stop at the current completed bucket. DV 1W: current weekly close × volume of the current exchange calendar week (Monday onwards), not the sum of daily dollar volumes. Avg DV 20D: mean of the last 20 visible daily price × volume values. These are turnover estimates, not the sum of individual trade values.
- Vol 1W ([TradingView formula](https://www.tradingview.com/support/solutions/43000635876-how-is-volatility-calculated-in-the-screener/)): mean of 100 × (daily high / daily low − 1) across daily bars in the last seven calendar days, using session dates; intraday timestamp boundaries may differ from TradingView's implementation. Not ADR20.
- Screener ADR20 follows the [Qullamaggie FAQ](https://qullamaggie.com/faq/): mean of the last 20 H/L ratios, minus 1, ×100. Includes the known current session, not a future daily high or low; compare thresholds before display rounding. Chart HUD retains its existing prior-completed-session convention in intraday Replay.
- Live reuses the existing Yahoo quote batch, spark technicals and ADR daily requests. The cache keeps up to 260 daily rows (the existing request already fetches a year). Old entries retain their range ratios and refresh in existing bounded batches. No new history endpoint or preset-triggered downloads. Dated daily history must match the preceding quote close to prevent duplicate or stale sessions from corrupting strategy metrics.
- Live ordinary technical coverage remains subject to existing spark budgets; low-based and calendar metric coverage depends on the US daily cache and valid quotes. Ranks use actual available values and coverage is displayed. Replay uses available historical bars; missing data is not treated as zero.
- Historical capitalization is unavailable and intentionally ignored (UI shows N/A). Replay remains US-listed only. Premarket is live only. The first regular-session bucket still uses the existing 1m/5m clock.
- The available US universe is capped at 3,000 listings by current capitalization, not a point-in-time common-stock list; survivorship bias, data provider differences and corporate actions remain limitations. No live fundamentals enter historical rows.
