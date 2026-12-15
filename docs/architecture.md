# Terminal 930 architecture

Terminal 930 extends Wickline without replacing its core architecture.

## Layers

```text
UI panels / charts
        |
        v
small orchestration in app.js
        |
        v
domain adapters / data owners
        |
        v
Wickline History + provider helpers
        |
        v
Yahoo / Alpaca / exchanges / other sources
```

The central rule is: **share identical data, not unrelated responsibilities**.

## Replay clock

A chart owns the Market Replay clock. `public/js/app.js` converts that clock into a small replay context and passes it to independent Replay consumers.

Consumers do not require one another to be open.

### Screener Replay

Main owners:

- `lib/screener-replay-data.mjs`
- `lib/screener-replay.mjs`
- `public/js/screener.js`

This is a whole-market workload. It loads a short session for thousands of stocks and keeps a small number of sessions in memory.

It intentionally does not use Chart History as its store.

### Replay Heatmap

Main modules:

- `public/js/replay-market.js`
- `public/js/heatmap.js`

Heatmap and Screener consume the same US Replay market snapshot when they need the same point. The browser shares one in-flight request and parsed snapshot.

Neither panel calls or owns the other panel.

Heatmap-only sizing stays in Heatmap.

### Replay Options

Main module:

- `lib/replay-options.mjs`

It reuses:

- the active underlying chart price when the active chart really is that underlying;
- the existing `lib/options.mjs` IV/Greeks/expected-move logic;
- the existing Alpaca request/pacing layer.

Option minute bars are cached in bounded time chunks and sliced at the Replay clock. Historical open interest is left unavailable when a trustworthy point-in-time value is not available.

### Replay News

Main module:

- `lib/replay-news.mjs`

Provider rows are cached by symbol/day and then sliced locally by the Replay clock.

A story is not shown before it was created, and a later-edited version is not shown before its update time.

### Chart History and scan prefetch

Chart history remains owned by Wickline History.

The one-next-symbol prefetch uses the same `History.window → ensureMonth` path that the real chart later uses. Background work can be promoted to foreground instead of making a second provider request.

The prefetch follows the list the user actually used to select the current symbol:

- Screener selection → warm the next Screener row.
- Watchlist selection → warm the next Watchlist row.
- Markets selection → warm the next Markets row.

Only one next symbol is warmed.

## Caches

Caches are deliberately local to the workload:

| Workload | Owner | Purpose |
| --- | --- | --- |
| Chart history | Wickline History store | Deep canonical history for one/few symbols |
| Screener Replay | ReplayScreenerData | Short whole-market sessions |
| Replay market snapshot | replay-market.js | Share Screener/Heatmap HTTP + JSON |
| Replay options | replay-options.mjs | Contract metadata and bounded option bars |
| Replay news | replay-news.mjs | One provider window per symbol/day |
| Live scan chart | existing chart prefetch | One next symbol |

A single global cache would make invalidation and upstream maintenance harder, not easier.

## Provider layer

Do not create a new Alpaca requester for each feature.

Historical adapters reuse `alpacaRequest` from `lib/history-sources.mjs`, including authentication, pacing and retry behavior.

The planned IBKR integration follows the same idea: an independent adapter boundary for current/live data, not a rewrite of historical storage.

## Upstream-friendly integration

Terminal 930-specific heavy logic should live in new/focused modules.

Existing Wickline modules should receive only the smallest integration changes required, typically:

- import;
- route;
- replay-context handoff;
- shared helper export.

See [../UPSTREAM.md](../UPSTREAM.md) before updating the Wickline core.
