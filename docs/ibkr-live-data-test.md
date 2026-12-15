# Testing Interactive Brokers live market data

Status: **experimental validation branch**  
Branch: `feat/ibkr-live-data`  
Terminal 930 base version: **1.0.1**  
Updated: **2026-12-15**

This branch is intentionally read-only. It does not expose IBKR order placement.

## What to subscribe to

For a non-professional user who needs consolidated real-time US stock/ETF data, subscribe à la carte to all three US equity L1 networks:

- **NYSE (Network A/CTA)** — USD 1.50/month
- **NYSE American, BATS, ARCA, IEX and Regional Exchanges (Network B)** — USD 1.50/month
- **NASDAQ (Network C/UTP)** — USD 1.50/month

Total: **USD 4.50/month**.

Do not buy the **US Equity and Options Add-On Streaming Bundle** just for this test. Although it is also USD 4.50/month, it requires the **US Securities Snapshot and Futures Value Bundle** base subscription.

Current IBKR references:
- https://www.interactivebrokers.com/support/faq/content/subscription-considerations-u-s-market-1136177958
- https://www.interactivebrokers.com/docs/market-data/popular-market-data-subscriptions
- https://www.interactivebrokers.com/en/pricing/market-data-pricing.php

Prices and eligibility can change; verify them in Client Portal before confirming the subscription.

## Subscribe in Client Portal

1. Log in to the **live funded account** in Client Portal.
2. Open **User menu -> Settings**.
3. Under **Trading Platform**, open **Market Data Subscriptions**.
4. Choose **Configure** next to Subscriptions.
5. Under United States / equities, subscribe to Network A, Network B and Network C above.
6. Complete/accept the **Market Data API Acknowledgement** and make sure API market-data access is enabled for the user.
7. Review and confirm.

IBKR requires an API-capable **IBKR Pro** account, the appropriate account funding/equity and exchange classification for paid market-data subscriptions. For a standard individual account the current minimum equity requirement is USD 500 (or equivalent), in addition to the subscription cost.

## If we test through Paper Trading

The subscription belongs to the live funded account. Share it with the paper user:

1. Client Portal (live account) -> **User menu -> Settings**.
2. Under Account Configuration open **Paper Trading Account**.
3. Set **Share real-time market data with your paper trading account?** to **Yes**.
4. Select the paper username and save.
5. Log out and back into the paper account.

IBKR says this change can take up to 24 working hours. If live and paper sessions request the same subscription simultaneously, run them on the same computer for the test; separate devices can cause the paper session to lose real-time data.

Reference:
https://www.interactivebrokers.com/support/faq/content/live-data-provided-paper-trading-26561453

## TWS setup

Paper TWS is the safest validation target.

1. Start **Trader Workstation** and log into **Paper Trading** for the first validation.
2. Open **File -> Global Configuration -> API -> Settings** (Classic TWS: Edit -> Global Configuration).
3. Check **Enable ActiveX and Socket Clients**.
4. Follow IBKR's current TWS API setup guidance and **uncheck Read-Only API** for this first connection test.
5. Verify **Socket Port**.
6. Optionally restrict connections to localhost / add `127.0.0.1` as a trusted address.

Terminal 930's IBKR adapter itself is still read-only: it contains no order-placement path. Testing through Paper TWS keeps the broker side safe while matching IBKR's current API connection instructions. After market-data validation we can separately verify whether the current TWS build serves all required data with the API Read-Only checkbox enabled before using a live session.

Default ports:

| Session | TWS | IB Gateway |
| --- | ---: | ---: |
| Paper | 7497 | 4002 |
| Live | 7496 | 4001 |

TWS saves API settings separately for live and paper users, so configure the session you actually run.

## Terminal 930 setup

From the repository:

```powershell
git fetch
git switch feat/ibkr-live-data
git pull
npm ci
npm.cmd run desktop
```

Then in Terminal 930:

1. Open **Settings -> Data sources**.
2. Under **US stocks live data**, choose **Interactive Brokers**.
3. For Paper TWS use:
   - Host: `127.0.0.1`
   - Port: `7497`
   - Client ID: `930`
4. Click **Test connection**.

The test is deliberately stronger than a TCP connection check: it asks IBKR for recent **AAPL 1-minute TRADES** data. A green result therefore confirms both the socket connection and usable market-data entitlement.

## What the branch currently does

- Existing Yahoo/Alpaca/local data remains the deep-history and Market Replay pipeline.
- For eligible live **USD US stocks/ETFs**, IBKR requests two calendar weeks of 1-minute `TRADES`,
  discards the oldest possibly partial New York session, and seeds the remaining complete-session block.
- The in-memory handoff starts exactly at 09:30 ET (RTH) or 04:00 ET (extended). From that boundary
  onward the chart removes the Yahoo/Alpaca tail and uses only IBKR bars; OHLCV is never blended and a
  newer base-provider bar is not retained ahead of a delayed IBKR seed.
- `keepUpToDate=true` keeps the unfinished 1-minute bar updated.
- 5m, 15m, 30m, 1h, 2h and 4h are derived from that same canonical 1-minute IBKR series.
- Regular-hours charts use 09:30-16:00 New York time.
- Extended-hours charts use 04:00-20:00 New York time.
- Multiple charts of the same symbol share one canonical IBKR subscription; RTH and extended-hours views are filtered from that same 1-minute stream.
- If IBKR disconnects, Terminal 930 reports an error/stale state instead of silently switching the live chart back to Yahoo.
- Daily/weekly/monthly charts and Market Replay are unchanged.
- The existing 20:00-04:00 overnight pipeline is not replaced by this first IBKR validation branch.
  Turn the separate **24/5** mode off while validating IBKR; the chart shows an error instead of
  silently claiming an IBKR live stream that does not cover the overnight session.

## Validation checklist before any merge to main

Use at least one symbol from each listing network, for example:

- Network C: AAPL or NVDA
- Network A: F or LLY
- Network B / ARCA: SPY

Check:

1. Closed 1m OHLCV against the same symbol in TWS.
2. Derived 5m bars against TWS.
3. RTH and extended-hours alignment.
4. Symbol/timeframe switching.
5. Two or more charts showing the same symbol on different timeframes.
6. Close TWS deliberately: Terminal 930 should show a data error, not switch providers silently.
7. Restart TWS: the stream should reconnect and reseed.
8. Keep the app open through several completed bars and confirm that closed bars do not repaint.

## What is deliberately not finished yet

This branch is for proving data quality and operational reliability before we make IBKR authoritative in production.

The permanent local **handoff boundary** described in `docs/ibkr-market-data-plan.md` is not enabled yet. During this validation stage, Terminal 930 establishes a fresh session-aligned in-memory boundary whenever a live subscription starts. The chart replaces its whole recent tail at that boundary rather than merging providers bar-by-bar. Once the live test is successful, the next step is to persist closed IBKR bars locally and make that per-symbol boundary immutable across launches.

Also, `keepUpToDate` is bar streaming rather than tick-by-tick Time & Sales. IBKR updates the unfinished bar every few seconds. That is ideal for validating stable chart candles, but it is not intended to reproduce every individual trade at sub-second timing. If later we need tick-accurate entry monitoring, add a separate tick-by-tick layer without changing the historical/replay architecture.

## Common failures

- **Could not connect / 502**: TWS or Gateway is not running, API socket access is disabled, wrong port, or local firewall/trusted-IP settings block it.
- **Requested market data is not subscribed / 354**: the username does not have the required data entitlement.
- **API data requires subscription / 10089, 10091, 2188**: the subscription shown in TWS does not extend to the requested API data, or current historical data requires an additional entitlement.
- **No market data during competing session / 10197**: live/paper session conflict; check where both sessions are running.
- **Client ID already in use / 326**: another API process is using client ID 930; choose another ID in Terminal 930.
