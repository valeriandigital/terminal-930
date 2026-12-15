# Terminal 930

**Terminal 930** is an open-source desktop trading and market-replay terminal focused on fast stock study, screening and practice.

The name comes from the US regular-session open at **09:30 New York time**.

Terminal 930 is built on top of [Wickline](https://github.com/keptaduona/wickline) and keeps the upstream architecture intentionally close so useful Wickline changes can continue to be integrated.

> **Version 1.0.0** · desktop-first · Windows, macOS and Linux · MIT licensed

## What Terminal 930 adds

Terminal 930 keeps Wickline's charting, indicators, scripting and multi-market foundation, and adds a workflow aimed at historical stock study:

- **Market Replay** with stable timeframe/symbol switching and linked multi-chart replay.
- **Replay trading simulator** with long entries, stop loss, take profit, partial exits and risk-based sizing.
- **Screener Replay** for historical US-stock scans with 5-minute data and optional 1-minute resolution.
- **Replay Heatmap** synchronized to the market replay point.
- **Replay Options** using historical Alpaca option data, with IV/Greeks/expected move calculated by the existing options engine.
- **Replay News** limited to information known at the replay clock.
- **Sequential chart prefetch** when scanning Screener, Watchlist or Markets, reusing the normal History cache.
- **Multi-chart replay synchronization** while each chart keeps its own symbol and timeframe.
- **Trading-study HUD** including ADR, market cap, lot size and dollar volume.
- **EMA/SMA workflow**, Dollar Volume pane and Anchored VWAP improvements.
- **Fast chart UX**: session markers, right-drag measurement, quick drawing deletion, replay-aware loading and hot symbol cache.

The project also retains Wickline's charts, drawing tools, alerts, strategy tester, JavaScript indicators/strategies, community scripts, options, news, heatmaps, watchlists and multi-market data support.

## Install

### Desktop release

Download the latest build from [GitHub Releases](https://github.com/valeriandigital/terminal-930/releases/latest).

Release files are named:

- **Windows installer:** `Terminal-930-for-Windows-Setup-x.y.z.exe`
- **Windows portable:** `Terminal-930-for-Windows-Portable-x.y.z.exe`
- **Mac Apple silicon:** `Terminal-930-for-Mac-Apple-Silicon-x.y.z.dmg`
- **Mac Intel:** `Terminal-930-Intel-Mac-x.y.z.dmg`
- **Linux:** `Terminal-930-Linux-x.y.z.AppImage` or `.deb`

The installed Windows build and Linux AppImage can update themselves from **Terminal 930 releases**. Portable Windows, macOS and `.deb` builds show an update notice with a release link.

### Run from source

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

Terminal 930 intentionally reuses Wickline's existing data and History architecture instead of introducing a second global data layer.

Core sources include Yahoo and supported crypto exchanges. Downloaded historical stock data can use Alpaca when configured. Historical Replay consumers share data where the dataset is genuinely the same, but remain independent UI features.

Some advanced historical features need an **Alpaca API key**:

- deep/downloaded intraday stock history;
- historical Screener Replay data;
- historical option bars used by Replay Options;
- historical Alpaca news used by Replay News.

Replay Options deliberately does **not** substitute today's open interest for historical OI. When a point-in-time value is not available, it is shown as unavailable instead of leaking future information.

## Replay architecture

A single chart owns the replay clock. The application converts that clock into a small replay context and independent consumers use their own appropriate data owners:

```text
Chart Replay clock
        |
        v
    replayPoint
   /    |    |    \
Screener Heatmap Options News
```

Important rules:

- a panel never requires another panel to be open;
- identical market snapshots are shared;
- chart history and whole-market screener history stay separate because their workloads are different;
- provider authentication, pacing and low-level helpers are reused;
- closed panels do not continuously fetch historical data;
- future information is never intentionally mixed into a replay point.

See [docs/architecture.md](docs/architecture.md) for the implementation map.

## Updating the Wickline core

Terminal 930 remains a GitHub fork on purpose. Custom features are kept in focused modules and small integration points so upstream changes can still be brought in.

The current upstream compatibility target for v1.0.0 is **Wickline 0.1.24**. At release preparation, upstream `main` was at commit `1e5c948e1421aa1a403988a92a49c928dd064345`.

See [UPSTREAM.md](UPSTREAM.md) before merging a new Wickline release.

## Project documentation

- [Architecture](docs/architecture.md)
- [Screener Replay](docs/screener-replay.md)
- [IBKR market-data adapter plan](docs/ibkr-market-data-plan.md)
- [Changelog](CHANGELOG.md)
- [Upstream update policy](UPSTREAM.md)
- [Community scripts](community/README.md)

- Community scripts currently use the shared Wickline Community repository so scripts stay compatible with both projects.

## Roadmap

The next major integration is a dedicated **Interactive Brokers market-data adapter** for current/live stock data while historical storage remains independent. Other providers can be added behind the same adapter boundary when useful.

Terminal 930 is a research and simulation tool. It does not place real brokerage orders in v1.0.0.

## Code signing policy and privacy

Release binaries are built by GitHub Actions from the public repository. Releases include SHA-256 checksums.

- Windows builds are not backed by a paid code-signing certificate, so SmartScreen may warn on first launch.
- macOS builds are ad-hoc signed rather than Apple-notarized; macOS may require **Privacy & Security → Open Anyway** on first launch.
- Market data is requested from the configured/public providers over the user's own connection.
- Terminal 930 does not require an account with this project and does not run the trading simulator in the cloud.

## Wickline attribution

Terminal 930 is a modified fork of **Wickline** by the Wickline contributors.

The original project: https://github.com/keptaduona/wickline

Wickline and Terminal 930 are distributed under the **MIT License**. The original copyright and license notice are preserved in [LICENSE](LICENSE).

The project intentionally retains some internal Wickline-compatible identifiers (for example storage/header/environment namespaces) where changing them would add migration risk or make upstream integration harder. These are implementation details; the user-facing product is Terminal 930.

Community-script `requires` values continue to use the Wickline script API version line. Terminal 930 tracks that compatibility separately from its own 1.x product version, so a newer Terminal 930 release never falsely claims support for a Wickline script API that has not been merged yet.

## License

MIT. See [LICENSE](LICENSE).
