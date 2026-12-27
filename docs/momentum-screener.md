# Momentum screener presets (experimental branch)

These presets only find research candidates. They do not predict setups or place orders.
Existing ideas, ADR20, share-volume semantics outside strategy presets, chart indicators and Replay data requests are unchanged.

## Presets

Martin Luk's [28 October 2026 stream](https://www.youtube.com/watch?v=iMBI3ZcQ6sU&t=4651s), with settings documented by a [fan page](https://martinluk.com/screeners/):

| Preset | Min cap (live only) | Avg share volume 10D | Dollar volume | Other filters | Sort |
| --- | --- | --- | --- | --- | --- |
| Luk Leader | $100M | 500K | 5D sum $300M | None | 1M descending |
| Luk Potent | $100M | None | 1D $50M | Price ≥ EMA21 and > EMA50; Vol 5D ≥3.5%; absolute change from open >0.5% | Daily change descending |
| Luk Premarket | $100M | 500K | 1D $50M | Vol 5D ≥3.5%; available PRE change | Premarket change descending |

The undocumented industry exclusions are not guessed. Leader deliberately has no compulsory ADR20 or minimum price. The 5-session metrics approximate the weekly TradingView fields; they are named explicitly, not represented as an exact TradingView calendar-week calculation. Threshold controls are inclusive except price > EMA50 and absolute change from open > threshold.

Qullamaggie's [original guide](https://qullamaggie.com/my-3-timeless-setups-that-have-made-me-tens-of-millions) describes the strongest 1–2% of stocks on each of 1, 3 and 6 months. Independent presets rank over **all available finite low-based growth values**, before applying the other filters (ties included, only positive returns). The additional ADR20 ≥5%, price ≥$5, 10-day average volume ≥500K and live cap ≥$300M are Terminal 930 study defaults, not claimed to be his exact current settings. The rank can be removed or changed in the filter row. The low-based scan is a documented variant (see [scanner reconstruction](https://tradingplaybooks.com/traders/qullamaggie/scanners) and [TC2000 discussion with stream timestamp](https://www.reddit.com/r/qullamaggie/comments/1er2ugm/)), not a claim that every stream uses the same formula. The 30–100% prior impulse in the original guide is a separate chart-pattern condition, not an additional preset filter.

The strategy filters and sorting are editable. Edited filters persist locally, separately for Live and Replay; the six built-in recipes are visible, with Premarket selectable only in Live. No preset resets to unfiltered All stocks. A named custom-preset manager is deliberately not included.

## Metric definitions and data

- Return 1M/3M/6M: 100 × (last visible close / close 21/63/126 trading bars earlier − 1). Missing history is null; never a zero return.
- From low 1M/3M/6M: 100 × (last visible close / minimum low of the last 22/67/126 visible daily bars − 1). The current partial regular-session bar is included if available; missing lows or insufficient history return null. Ordinary returns and Martin Leader are unchanged.
- EMA9/21/50: SMA seed followed by alpha=2/(n+1), the same formula as the chart EMA. The screener seed window and price feed may differ from a per-symbol chart.
- Dollar volume 1D: price × regular-session volume. On intraday Replay all data stop at the current completed bucket. 5D is the sum of daily price × volume over the most recent five visible daily bars, and Avg DV 20D is the arithmetic mean of the last 20 visible daily bars. These metrics include a partial current session if available, like the chart's current daily bar. They are turnover estimates, not the sum of individual trade values.
- Vol 5D: average of 100 × (daily high / daily low − 1) over five visible daily bars. TradingView's weekly volatility uses a calendar window, so holiday weeks can differ.
- Existing ADR20 stays untouched: existing live values may incorporate today's known H/L; intraday Replay uses completed sessions only.
- Presets with average share volume use genuine 10-day averages, not the normal screener's fallback to 3-month or current volume when the 10-day metric is missing.
- Live reuses the existing Yahoo spark closes, quote batch and ADR daily requests. The ADR cache now keeps up to 140 daily rows with daily dollar volume and low; its existing request fetches one year instead of three months. Old entries retain their valid range ratios and refresh in the existing bounded batches. No new history endpoint or preset-triggered downloads are introduced.
- Live close-to-close momentum coverage remains the existing 1,500-stock technical budget (out of up to 3,000); low-based coverage comes from the existing US ADR cache and regular-session quotes; ranks use actual available values and the UI displays coverage. Replay can use available histories across its entire frozen US universe. Quotes or history may be missing/stale, including initial live warm-up; null fields do not pass an enabled strategy filter.
- Historical capitalization is unavailable and intentionally ignored (the UI shows N/A). Replay remains US-listed only. Premarket is live only; current replay bars are regular-session data, so its preset is visible but disabled in Replay. The first regular-session bucket still uses the existing 1m/5m clock.
- Replay's current-universe survivorship bias, data provider differences and corporate actions remain existing limitations. No live fundamentals enter historical rows.
