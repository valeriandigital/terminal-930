# Changelog

All notable Terminal 930 changes are recorded here.

Terminal 930 uses semantic versioning for its own releases. Wickline upstream versions are tracked separately in [UPSTREAM.md](UPSTREAM.md).

## 1.1.0 — 2026-12-26

- Integrated Wickline 0.1.29–0.1.31, including independent indicator-pane sizing, reordering and maximization, drawing on indicator panes, Pencil, additional Fibonacci tools, reversed Fibonacci levels and hiding drawings.
- Added quick chart ranges, price-scale controls, visible high/low labels and optional US extended-session shading.
- Adopted Yahoo missing daily-close recovery and pre-market quote fixes, corrected HMA/CMO/Supertrend calculations and improved indicator search.
- Added the optional local read-only MCP server (off by default), with Terminal 930 data-directory support.
- Preserved Terminal 930 replay, trading, screener, caching, viewport, right-drag measurement, four-corner rectangle and packaging behavior. Quick chart ranges return to latest data rather than retaining a historical window.
- Added regression coverage for quick ranges and stale loads. Release verification requires all six desktop installers.

## 1.0.4 — 2026-12-22

- Resize rectangles by dragging any of their four corners, while preserving the original two-point storage format.
- Use the existing drawing toolbar for rectangle border thickness and solid, dashed or dotted styles. The default border is now 2 px, including saved rectangles without an explicit width.

## 1.0.3 — 2026-12-22

- Keep the chart viewport stable when switching timeframes, including when the selected historical date requires additional bars.
- Preserve the visible chart range when older history loads, and prevent stale loading state from affecting a newer chart request.
- Fix right-drag measurement after interacting with toolbar or Market Replay controls; measurement remains armed when a button loses focus.
- Extend regression tests for historical viewport stability and measurement focus handling.

## 1.0.2 — 2026-12-22

- Integrated Wickline 0.1.28, including Nasdaq market-list and news fixes using Electron Chromium networking, security fixes, Volume Profile indicators, setup import/export and search improvements.
- Preserve the latest or historical right edge when changing chart timeframes, including during an early historical page prepend.
- Retain Terminal 930 replay, trading, cache, branding and release configuration; setup imports preserve local trading-risk preferences.

## 1.0.1 — 2026-12-15

- Added the Terminal 930 application icon and consistent desktop window branding.
- Kept Terminal 930 user data separate from upstream Wickline so both apps can run side by side.
- Fixed SHA-256 checksum rendering in GitHub release notes.

## 1.0.0 — 2026-12-14

First Terminal 930 release.

### Trading and Replay

- Market Replay workflow tuned for historical stock study.
- Replay trading simulator with long entries, percentage stop/target levels, partial exits and risk-based sizing.
- Correct stop-loss/take-profit fills when a level is touched inside a candle.
- Entry/exit markers synchronized across timeframes.
- Linked multi-chart Replay with one leading clock and independent symbols/timeframes.
- Screener Replay with historical 5-minute data and optional 1-minute resolution.
- Replay Heatmap sharing the same market snapshot as Screener without panel dependency.
- Replay Options using historical option bars, existing IV/Greeks/expected-move calculations and strict no-future-data handling.
- Replay News limited to news known by the replay clock.
- One-next-symbol Replay chart prefetch for Screener, Watchlist and Markets using the canonical History cache.

### Chart workflow

- ADR, market cap, lot size and dollar-volume HUD.
- Session-open markers for intraday charts.
- Right-drag measurement and simplified drawing deletion.
- Floating Replay/trading controls and loading-state improvements.
- Hot symbol cache and history loading optimizations.

### Architecture

- Replay consumers remain independent and receive a shared replay context instead of depending on one another.
- Whole-market Replay data and chart History stay separate by workload.
- Shared Alpaca authentication/pacing is reused by historical adapters.
- Custom logic is kept in focused modules with small Wickline integration points for easier upstream updates.

### Project

- Product identity changed to **Terminal 930**.
- Application version starts at **1.0.0**.
- Release/update infrastructure points to Terminal 930 GitHub Releases.
- Added explicit upstream maintenance and architecture documentation.
