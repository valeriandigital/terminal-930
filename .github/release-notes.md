# Terminal 930 v{version}

Terminal 930 desktop release for historical market study, screening and trading practice.

Highlights: Market Replay, Screener Replay, Replay Heatmap, historical Options/News context, replay trading simulator, linked multi-chart replay and sequential chart prefetch.

Basic charting and public-data features work without a Terminal 930 account. Historical Screener/Options/News features can require an Alpaca API key and downloaded-history setup.

## What’s changed

See the [changelog for v{version}](https://github.com/{repo}/blob/v{version}/CHANGELOG.md) for fixes and changes in this release.

## Download

| Your computer | File |
| --- | --- |
| **Windows** (almost every PC) | [Terminal-930-for-Windows-Portable-{version}.exe](https://github.com/{repo}/releases/download/v{version}/Terminal-930-for-Windows-Portable-{version}.exe) (no install, just run it) · or the installer: [Terminal-930-for-Windows-Setup-{version}.exe](https://github.com/{repo}/releases/download/v{version}/Terminal-930-for-Windows-Setup-{version}.exe) (adds a Start menu entry, **updates itself**) |
| **Mac with Apple silicon** (M1, M2, M3, M4 and later) | [Terminal-930-for-Mac-Apple-Silicon-{version}.dmg](https://github.com/{repo}/releases/download/v{version}/Terminal-930-for-Mac-Apple-Silicon-{version}.dmg). First launch: macOS warns once. **Don't click Move to Trash**: click **Cancel** (or **Done**), then **System Settings → Privacy & Security → Open Anyway** |
| Mac with an Intel processor (older Macs) | [Terminal-930-Intel-Mac-{version}.dmg](https://github.com/{repo}/releases/download/v{version}/Terminal-930-Intel-Mac-{version}.dmg) |
| Linux | [AppImage](https://github.com/{repo}/releases/download/v{version}/Terminal-930-Linux-{version}.AppImage) (any distribution, **updates itself**) · [.deb](https://github.com/{repo}/releases/download/v{version}/Terminal-930-Linux-{version}.deb) (Debian, Ubuntu) |

**Updates:** the Windows installer and the Linux AppImage download new versions by themselves and install them when you restart. The portable app, the .deb and the Mac app show a notice with the download link instead.

**Which Mac do I have?** Apple menu → About This Mac. "Chip: Apple M…" means Apple silicon; "Processor: … Intel" means Intel.

**First launch:** the app isn't code-signed, so your system warns you once.
- Windows: in "Windows protected your PC", click **More info → Run anyway**.
- Mac: drag Terminal 930 into Applications and open it. When macOS says it can't verify the app, don't click **Move to Trash**: click **Cancel** (or **Done**), then **System Settings → Privacy & Security → Open Anyway** (on macOS 14 and older, right-click the app → **Open** also works). If it ever says the app "is damaged", run `xattr -cr /Applications/Terminal\ 930.app` in Terminal.

No Terminal 930 account is required. Features that depend on third-party historical datasets may require that provider's API credentials.

**Language:** English, 简体中文, 繁體中文, 日本語, 한국어, Español, Português (Brasil), Italiano, Deutsch, Français. It follows your system; change it under ⚙ → Language. Where data sources are blocked, set a proxy under ⚙ → Network proxy.
