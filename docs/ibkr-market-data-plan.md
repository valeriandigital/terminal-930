# IBKR market data integration plan

> Terminal 930 is based on the Wickline core. This plan describes a Terminal 930 adapter and does not propose replacing the upstream historical architecture.

Status: **experimental provider + UI implemented on `feat/ibkr-live-data`; persistence/handoff pending live validation**  
Decision date: **2026-12-12**  
Implementation started: **2026-12-15**  
Scope: Terminal 930, US stocks and ETFs, live/intraday market data.

Validation/setup instructions: [ibkr-live-data-test.md](./ibkr-live-data-test.md).

This document fixes the architectural decision for adding Interactive Brokers market data without replacing Terminal 930's existing deep-history and Market Replay pipeline.

## Goal

Add a replaceable live/recent-data provider layer so Terminal 930 can use Interactive Brokers for accurate current US equity bars while preserving the existing Alpaca/Yahoo history system and Market Replay.

The integration must:

- keep the chart/replay core provider-agnostic;
- preserve existing drawings, watchlists and symbol identity;
- avoid mixing Yahoo/Alpaca and IBKR OHLC inside the same bar;
- avoid silently rewriting bars that were already used for live trading/drawings;
- keep deep history and Replay working even when TWS/IB Gateway is offline;
- make IBKR replaceable later by another provider without another chart-core rewrite.

## Final decision

Do **not** replace all Terminal 930 data with IBKR.

Use a hybrid timeline:

```text
deep history / old Replay                 recent history + live
Alpaca SIP + existing local history       IBKR TRADES + local persistence
-------------------------------|---------------------------------------->
                               ^
                      immutable handoff boundary
```

For US stocks/ETFs:

1. Existing Alpaca/local history remains the source before the handoff boundary.
2. On the first successful IBKR activation for a symbol, backfill several complete recent trading sessions from IBKR.
3. Choose the start of the oldest accepted IBKR session as that symbol's **handoff boundary**.
4. From that boundary forward, IBKR becomes authoritative for that symbol.
5. Closed IBKR bars are persisted locally.
6. The boundary does **not** roll forward every few days. The IBKR-owned region grows forward over time.
7. Yahoo/Alpaca must never automatically replace already persisted IBKR bars after the handoff.

The initial overlap target is **5 trading sessions**, but this is a policy/default, not an architectural constant. The adapter may request more calendar days until it has the desired number of actual sessions.

## Why this is the chosen model

### Why not Yahoo history + only the current IBKR minute

Different providers can produce slightly different OHLC/volume because of trade filtering, corrections and aggregation. A live IBKR wick followed later by a Yahoo/Alpaca replacement can move a trendline or AVWAP anchor.

Therefore the live provider must own a complete recent block, not only the current one or two bars.

### Why not move all history to IBKR

IBKR can return historical bars, but it explicitly says it is not a specialized historical-data provider and that historical data can be filtered, adjusted and changed over time.

Terminal 930 already has a better deep-history path for our use case:

- Alpaca 1-minute US stock/ETF history since 2016;
- SIP feed for historical bars;
- local persistent history store;
- Market Replay support;
- automatic grouping to larger intraday timeframes.

There is no reason to replace this working part.

### Why the handoff is permanent

A rolling "last 5 days = IBKR, older = Alpaca" window is **not acceptable**.

If a bar is IBKR today and becomes Alpaca six days later, its high/low/volume may change and saved drawings can visually move.

Five sessions are only the initial backfill. Once a timestamp is inside the authoritative IBKR segment, it stays there unless the user explicitly rebuilds/deletes that history or a corporate action requires a rebuild.

## Current Terminal 930 behavior that must be preserved

As of 2026-12-12:

- `public/js/datafeed.js` already exposes one feed contract to the chart and creates provider-specific feeds through `createFeed()`.
- US stocks/ETFs currently enter through `YahooFeed`.
- `YahooFeed` uses downloaded history for older intraday bars and Market Replay when local history is available.
- `lib/history.mjs` and `lib/history-store.mjs` already maintain persistent provider-keyed history.
- `server.mjs` already routes US equity/ETF historical requests to Alpaca when an Alpaca key exists.
- `lib/history-sources.mjs` already requests Alpaca with:
  - `feed=sip`;
  - `adjustment=split`;
  - 1-minute bars;
  - a free-plan cutoff outside the latest ~15 minutes.
- Alpaca is currently limited to eligible USD US stocks/ETFs; other Yahoo instrument classes continue through their existing paths.

Do not rewrite this history subsystem merely to add IBKR.

## Provider architecture

IBKR must be an adapter, not chart logic.

Conceptually:

```text
Chart / Replay
     |
Stock feed / market-data router
     |
     +-- existing historical provider path
     |      +-- Alpaca SIP / local history
     |      +-- Yahoo fallback where already used
     |
     +-- recent/live provider
            +-- Yahoo (current default)
            +-- IBKR
            +-- future provider
```

The chart should continue consuming the same normalized bar shape and feed lifecycle it already understands.

Do not add IBKR-specific branches to `chart-view.js`.

IBKR socket/session logic belongs behind a server-side provider module. `server.mjs` should only expose/register the provider endpoints; it should not become a large IBKR implementation file.

A future structure can be similar to:

```text
lib/market-data/
  router.mjs
  ibkr.mjs
  merge.mjs
```

Exact filenames are not mandatory. The separation is.

## Symbol identity

Do **not** turn an existing stock into a new logical symbol such as `IBKR:AAPL` just because its live provider changed.

Keep the existing canonical Terminal 930 symbol identity so:

- drawings stay attached to the same symbol;
- watchlists do not duplicate;
- existing Alpaca history remains reachable;
- changing the live provider does not create a second AAPL.

Live/recent provider selection is a property of the data pipeline, not the ticker identity.

## Provider contract

The provider abstraction should cover capabilities, not hard-code IBKR behavior.

At minimum a recent/live US-equity provider needs equivalents of:

- connection/health status;
- capability check for an instrument;
- recent historical 1-minute bars;
- subscription to the current 1-minute bar;
- cancellation/close;
- explicit error/disconnect state.

The normalized output must be provider-independent.

The exact IBKR client library is an implementation detail. If a third-party Node client is used, it must stay completely inside the IBKR adapter so it can later be replaced by another library or a small official-API bridge without touching chart code.

## Canonical recent interval

For the first implementation, use **1-minute TRADES bars as the canonical IBKR series**.

Reason:

- 1m is required directly for entry work;
- 5m/15m/30m/1h/2h/4h can be derived with Terminal 930's existing grouping/session logic;
- switching timeframes does not require opening a separate IBKR subscription per timeframe;
- all intraday timeframes derive from the same underlying IBKR bars;
- the same stored 1m series can be used by Market Replay.

Do not maintain separate authoritative 1m and 5m stores from IBKR unless a real problem proves this necessary.

Initial implementation scope is intraday US stocks/ETFs. Daily/weekly/monthly history should remain on the existing path until we deliberately verify and extend the same model for higher timeframes.

## IBKR request model

For the initial implementation, prefer TWS API historical bars with:

- `whatToShow = TRADES`;
- `barSize = 1 min`;
- `formatDate = 2` (epoch time);
- `keepUpToDate = true` for the live subscription;
- `exchange = SMART` with proper contract disambiguation/primary exchange;
- `useRTH` selected from Terminal 930's session mode.

IBKR documents that `keepUpToDate=true` first returns historical bars and then updates the unfinished bar approximately every 4-6 seconds.

This is preferable to building 1m bars ourselves from ticks for v1.

If later we need faster-than-bar updates, tick-by-tick or 5-second bars can be added inside the same adapter without changing the chart/provider contract.

## Session rules

Never cut the provider boundary by UTC midnight or the user's local timezone.

Use the instrument/exchange session in New York time and existing Terminal 930 session logic.

For v1:

- Regular session: 09:30-16:00 ET.
- Extended session: 04:00-20:00 ET.
- Existing Alpaca BOATS overnight data (20:00-04:00) remains a separate existing feature and is **not automatically redefined as IBKR data** in v1.

The handoff boundary must be the beginning of a complete session, never the middle of a minute or the middle of a trading day.

DST must be handled through timezone-aware/exchange-time logic, never fixed UTC offsets.

## First activation / handoff algorithm

For an eligible symbol with IBKR selected and no existing IBKR handoff:

1. Load the chart's deep/old history through the current Terminal 930 path.
2. Ask IBKR for enough recent 1m history to obtain the target number of complete trading sessions (initial default: 5).
3. Normalize timestamps/session membership.
4. Choose the start of the oldest accepted IBKR session as the handoff.
5. Drop base-provider bars at or after that handoff from the final composed series.
6. Insert only IBKR bars at/after the handoff.
7. Persist completed IBKR bars and the handoff metadata.
8. Start/continue the IBKR live subscription.
9. Keep the current unfinished bar in memory; finalize/persist it only once the next bar starts or a reliable finalization event is known.

No OHLC blending is allowed. A timestamp belongs to one source.

## Normal startup after handoff

For a symbol that already has an IBKR handoff:

1. Load old history before the handoff from the existing deep-history pipeline.
2. Load persisted IBKR bars from the handoff forward.
3. Ask IBKR for a recent overlap around the current session to fill gaps caused by downtime.
4. Existing persisted closed IBKR bars win over automatic replacements.
5. Fresh IBKR historical data fills missing timestamps.
6. Start the live `keepUpToDate` subscription.
7. Current forming bar comes from the live subscription.

The recent overlap is for gap repair, **not** permission to rewrite the whole stored IBKR segment every launch.

## Disconnect and reconnect behavior

If IBKR is the selected live provider and disconnects:

- keep displaying existing deep history and persisted IBKR bars;
- clearly show `IBKR disconnected` / stale status;
- do **not** silently switch live bars back to Yahoo;
- do not fabricate bars;
- reconnect with backoff;
- after reconnect, request an overlap and fill missing completed bars before resuming live.

A live-provider fallback may be added later only as an explicit user option. It must never happen invisibly.

This is important because silently showing Yahoo while the UI still appears to be IBKR would be worse than showing no fresh bar.

## Bar finality and persistence

The live forming bar may update repeatedly.

When a newer 1m timestamp arrives:

- the previous live bar becomes finalized;
- persist it to the IBKR history series;
- never let Yahoo/Alpaca automatically overwrite it later.

If the connection drops while a bar is still forming:

- do not mark the unfinished in-memory version as final;
- repair it from IBKR historical data on reconnect.

This preserves the bars the trader actually saw while avoiding half-built candles after a disconnect.

## Corporate actions exception

"Never rewrite IBKR bars" has one necessary exception: corporate actions, especially splits.

IBKR `TRADES` historical data is split-adjusted but not dividend-adjusted. Alpaca history is already requested with `adjustment=split`, so both sides are aligned on split policy.

If a split makes persisted pre-split IBKR bars incompatible with newly adjusted history:

- invalidate/rebuild the affected symbol's relevant local segment from split-adjusted data;
- do not preserve obviously stale pre-split prices merely for visual stability;
- treat this as an explicit data migration, not normal background rewriting.

Drawings across a real split may require adjustment; that cannot be solved correctly by keeping economically wrong pre-split prices.

## Deep history and Market Replay

Deep history remains unchanged:

- existing local history store;
- Alpaca SIP 1m history for eligible US stocks/ETFs;
- Yahoo/store behavior for instruments where Alpaca is not applicable.

Market Replay must read the **composed authoritative timeline**:

```text
before handoff -> existing history (normally Alpaca/local)
after handoff  -> persisted IBKR bars
```

Replay must be able to cross the handoff session without duplicates, gaps or a partially mixed candle.

Replay never needs a live TWS connection for bars that have already been persisted.

## Other instruments

Do not make IBKR a global replacement for all Terminal 930 data in v1.

Initial IBKR live scope:

- US stocks;
- US ETFs.

Keep existing providers for:

- indices;
- forex;
- bonds;
- funds;
- futures;
- crypto;
- other current Terminal 930 instruments.

The provider interface should remain capability-based so IBKR or another adapter can support more instrument classes later without changing the architecture.

## UI/settings

Use a **single provider selector**, not independent Yahoo/IBKR checkboxes.

Example:

```text
US stocks live data
  Yahoo Finance
  Interactive Brokers
```

When IBKR is selected, its settings can include:

- host (default local);
- port;
- client ID;
- connection status;
- test connection.

The user must always be able to switch back explicitly to Yahoo.

Switching providers must not change the canonical symbol IDs or delete history.

## Switching to another provider later

The design must support replacing IBKR with another adapter.

Do not assume that one provider owns all history forever.

Think in terms of **authoritative provider epochs/segments**:

```text
Alpaca history | IBKR segment | future provider segment
```

A provider change is an explicit handoff. The previous authoritative segment is not silently rewritten.

If a new provider is intentionally allowed to backfill/replace several recent sessions, that is a one-time migration and should be explicit because OHLC differences may move existing drawings.

## Storage rule

Persisted live-provider bars are not merely a disposable hot cache: they preserve the exact authoritative timeline used for trading and drawings.

Therefore they should not be silently removed by an ordinary cache eviction policy if doing so would cause those timestamps to fall back to another provider with different OHLC.

When implementation starts, verify how the existing history cap/LRU should treat authoritative IBKR segments. If they can be evicted, the UI/storage layer must make the consequence explicit or protect them separately.

## Data-quality rules

- Never average, merge or choose high/low across two providers for the same completed bar.
- Never let a delayed Yahoo refresh replace an IBKR bar.
- Deduplicate by normalized bar start timestamp.
- Use one session/bucketing rule for all derived timeframes.
- Preserve volume from the authoritative provider.
- Do not invent missing zero-volume bars.
- Keep provider provenance available for debugging/status even if provenance is stored at series/segment level rather than on every bar.

IBKR warns that historical data is filtered for some trade types and may differ from real-time data; therefore exact equality with Yahoo/Alpaca must never be assumed.

## IBKR account/data prerequisites to verify at implementation time

Current official IBKR information as of 2026-12-12:

- API use requires an eligible funded IBKR account; IBKR Lite does not support the API.
- API market data normally requires paid market-data subscriptions.
- For a Non-Professional subscriber, the US L1 networks are currently:
  - NYSE Network A: USD 1.50/month;
  - Network B (NYSE American/BATS/ARCA/IEX/regionals): USD 1.50/month;
  - NASDAQ Network C: USD 1.50/month;
  - total: USD 4.50/month.
- IBKR currently requires USD 500 equivalent minimum equity for ordinary individual accounts to maintain market-data subscriptions.
- Market Data API access/acknowledgement must be enabled in Client Portal.

Prices and entitlement rules can change. Re-check them immediately before implementation/subscription.

Use a read-only API connection for Terminal 930. Order placement is out of scope.

## Important correction from the planning discussion

Do not design around the claim that IBKR limits all 1m/5m history to "60 requests per 10 minutes".

IBKR's current documentation lists that specific pacing rule under **small bars of 30 seconds or less**. General API throttling still exists and the adapter must pace responsibly, but the 60/10 rule is not the reason we keep Alpaca for 1m deep history.

We keep Alpaca because it is already integrated, persistent, replay-friendly and better suited to deep historical backfill.

## Implementation phases

### Phase 1 - Provider boundary, no behavior change

- Define a provider-neutral recent/live interface.
- Keep Yahoo as the default implementation.
- Keep symbol identity unchanged.
- Do not touch chart rendering logic.

### Phase 2 - IBKR server adapter

- Add local TWS/IB Gateway connection.
- Add health/status.
- Resolve US stock/ETF contracts safely.
- Implement recent 1m `TRADES` history.
- Implement 1m `keepUpToDate` subscription.
- Implement cancellation and reconnect.
- Keep all IBKR-specific dependencies inside the adapter.

### Phase 3 - Immutable handoff + persistence

- Add per-symbol handoff metadata.
- Persist finalized IBKR 1m bars.
- Compose Alpaca/old history before handoff with IBKR after handoff.
- Fill gaps on reconnect without automatically rewriting stored closed bars.
- Ensure Market Replay reads the same composed timeline.

### Phase 4 - Settings/UI

- Add provider selector.
- Add IBKR connection settings/status.
- No silent fallback.

### Phase 5 - Validation

Only after the data path is stable, consider extending IBKR support to additional instrument types or higher-timeframe canonical data.

## Acceptance checklist

Before calling the integration complete, manually verify at least:

- liquid NASDAQ stock during RTH;
- NYSE-listed stock;
- thinner stock with wider prints;
- premarket with Extended Hours enabled;
- 09:29 -> 09:30 ET transition;
- 15:59 -> 16:00 ET transition;
- after-hours;
- repeated symbol switching;
- 1m -> 5m -> 15m -> 1h and back without changing historical OHLC;
- app restart during a session;
- TWS disconnect/reconnect;
- TWS not running at startup;
- weekend startup;
- provider switch Yahoo -> IBKR -> Yahoo;
- no duplicate/missing bar at the handoff;
- drawings remain aligned after restart;
- Market Replay before the handoff;
- Market Replay after the handoff;
- Market Replay crossing the handoff;
- split-adjusted symbol after a corporate action.

During initial rollout, compare several sessions side-by-side with the same symbol in TWS, especially around the open.

## Non-goals for v1

- order placement through Terminal 930;
- Level 2/order book;
- replacing the entire Terminal 930 historical stack;
- replacing Alpaca history;
- making IBKR the provider for every asset class;
- tick-by-tick chart construction;
- automatic invisible provider fallback;
- rewriting `chart-view.js` around IBKR.

## Official references checked for this decision

Interactive Brokers:

- Historical Bars / `keepUpToDate`: https://www.interactivebrokers.com/docs/tws-api/doc/md/historical-bars
- Market Data Limitations: https://www.interactivebrokers.com/docs/tws-api/doc/md/market-data-limitations
- Market Data Pricing: https://www.interactivebrokers.com/en/pricing/market-data-pricing.php
- API market-data requirements: https://www.interactivebrokers.com/docs/market-data/requirements
- IBKR Lite API restriction: https://www.interactivebrokers.com/support/faq/content/use-api-ibkr-lite-account-76128095

Alpaca:

- Market Data API plans/history: https://docs.alpaca.markets/docs/about-market-data-api
- Historical stock bars: https://docs.alpaca.markets/reference/stockbarsingle-1
- Market Data FAQ / bar aggregation: https://docs.alpaca.markets/docs/market-data-faq

## One-sentence implementation rule

**Keep Terminal 930's existing Alpaca/local history and Replay; add IBKR as a replaceable recent/live US-equity provider with a per-symbol, session-aligned, non-rolling handoff, persist finalized IBKR 1m bars, and never silently replace those bars with Yahoo/Alpaca later.**
