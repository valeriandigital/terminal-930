# Updating the Wickline core

Terminal 930 is intentionally maintained as a fork of [keptaduona/wickline](https://github.com/keptaduona/wickline).

The goal is to keep the original Wickline core recognizable and put Terminal 930-specific behavior in focused modules and small integration points. Do not refactor upstream code only to make it look like custom code.

## v1.0.0 compatibility point

- Upstream project: `keptaduona/wickline`
- Wickline version: `0.1.24`
- Upstream `main` observed during v1.0.0 release preparation: `1e5c948e1421aa1a403988a92a49c928dd064345`
- Terminal 930 repository: `valeriandigital/terminal-930`

This commit is a compatibility reference, not a permanent pin. Wickline may move ahead after the Terminal 930 release.

Community-script compatibility is tracked separately in `public/js/script-version.js` as `WICKLINE_COMPAT_VERSION`. Terminal 930 v1.0.0 reports Wickline script API compatibility **0.1.24** even though the Terminal 930 product version is 1.0.0. Raise this value only after the corresponding Wickline script API has actually been integrated and tested.

## Local Git setup

Add the original project once:

```bash
git remote add upstream https://github.com/keptaduona/wickline.git
git fetch upstream
```

Check it later:

```bash
git remote -v
git fetch upstream
git log --oneline --decorate main..upstream/main
```

## Update procedure

1. Start from a clean, current Terminal 930 `main`.
2. Create a dedicated branch, for example:
   ```bash
   git switch main
   git pull --ff-only
   git switch -c update/wickline-0.x.y
   ```
3. Fetch upstream:
   ```bash
   git fetch upstream
   ```
4. Review upstream changes before merging them. Pay special attention to files that Terminal 930 intentionally touches:
   - `public/js/app.js`
   - `server.mjs`
   - `public/js/screener.js`
   - `public/js/heatmap.js`
   - `public/js/options.js`
   - `public/js/news.js`
   - `lib/history.mjs`
   - `lib/history-sources.mjs`
   - desktop/release metadata.
5. Merge upstream on the update branch:
   ```bash
   git merge upstream/main
   ```
6. Resolve conflicts by preserving upstream behavior first, then re-applying the smallest Terminal 930 integration point.
7. Run:
   ```bash
   npm test
   npm run desktop
   ```
8. Manually test Live, Market Replay, Screener Replay, Heatmap Replay, Options Replay, News Replay, Replay trading and multi-chart synchronization.
9. Only then merge the update branch into Terminal 930 `main`.

## Rules for custom code

Prefer this order:

1. reuse an existing Wickline function;
2. reuse an existing data owner/cache;
3. reuse provider authentication/rate limiting;
4. create a small independent adapter only when the workload or data is genuinely different.

Avoid:

- making one UI panel depend on another panel being open;
- creating a second provider requester/rate limiter;
- merging chart History and whole-market Screener history into one store;
- moving Terminal 930-specific calculations into generic upstream rows unless the generic layer actually owns that concept;
- broad rewrites of upstream modules for naming/style alone.

## Internal compatibility identifiers

Some internal names still contain `wickline` or `WICKLINE_...` on purpose. Examples include storage namespaces, request headers and developer environment variables.

Do not rename these mechanically. They are low-level compatibility details and changing them can invalidate user data or create unnecessary upstream conflicts. User-facing branding remains Terminal 930.
