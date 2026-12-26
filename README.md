# Terminal 930

**Terminal 930** is an open-source desktop terminal for chart study, market replay, stock screening and simulated trading.

It is based on [Wickline](https://github.com/keptaduona/wickline), with Terminal 930-specific trading and replay features kept as small, focused additions so upstream improvements can still be integrated.

## Highlights

- Market Replay for historical chart study.
- Screener Replay with historical 5-minute data and optional 1-minute resolution.
- Replay trading simulator with long entries, percentage stop/target levels, partial exits and risk-based sizing.
- Linked multi-chart Replay with independent symbols and timeframes.
- Replay Heatmap, historical Options and News context.
- Trading-focused HUD with ADR, market cap, lot size and Dollar Volume.
- Fast chart navigation, history caching and next-symbol prefetch.

Terminal 930 also retains Wickline's charting, drawing tools, alerts, JavaScript indicators/strategies, watchlists, options, news, heatmaps and multi-market data support.

New in the Wickline 0.1.28 integration: repaired Nasdaq market lists, session and visible-range volume profiles, setup import/export, search filters, and Bitstamp/Vietcap data.

New in the Wickline 0.1.31 integration: pane management and drawings, Pencil and additional Fibonacci tools, scale controls and range shortcuts, session shading, indicator search and calculation fixes, missing Yahoo daily-close recovery, and an opt-in local read-only MCP server.

See [upstream documentation](https://github.com/keptaduona/wickline/blob/v0.1.31/README.md) for details.

## Download

Desktop builds for **Windows, macOS and Linux** are published in [GitHub Releases](../../releases/latest).

Release files include:

- Windows installer and portable `.exe`
- macOS Apple-silicon and Intel `.dmg`
- Linux `.AppImage` and `.deb`

Windows SmartScreen and macOS Gatekeeper may show a warning because the project does not use paid commercial code-signing certificates.

## Run from source

Requirements: **Node.js 22+** and npm.

```bash
git clone https://github.com/valeriandigital/terminal-930.git
cd terminal-930
npm install
npm run desktop
```

On Windows PowerShell:

```powershell
npm.cmd install
npm.cmd run desktop
```

Run the test suite:

```powershell
npm.cmd test
```

## Data

Normal charting uses the data sources inherited from Wickline, including Yahoo and supported crypto exchanges.

Some deeper historical Replay features can use an **Alpaca API key**, including historical Screener data, option bars and historical news. Terminal 930 keeps these historical adapters separate from the chart-history store and does not intentionally expose future data during Replay.

## Upstream maintenance

Terminal 930 intentionally remains close to the Wickline core. Internal compatibility identifiers such as some `wickline` storage names, API markers and `WICKLINE_*` developer variables are preserved where renaming them would risk user data or create unnecessary upstream conflicts.

See [UPSTREAM.md](UPSTREAM.md) for the update procedure.

## Project files

- [CHANGELOG.md](CHANGELOG.md) — Terminal 930 release history.
- [UPSTREAM.md](UPSTREAM.md) — how Wickline updates are integrated.
- [docs/](docs/) — implementation notes used during development.

## License

MIT. Terminal 930 is a modified fork of Wickline; the original copyright and license notice are preserved in [LICENSE](LICENSE).
