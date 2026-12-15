# Updating the Wickline core

Terminal 930 is maintained as a fork of [keptaduona/wickline](https://github.com/keptaduona/wickline).

The rule is simple: keep upstream code recognizable and keep Terminal 930-specific behavior in focused modules or small integration points. Do not rename or refactor upstream internals only for branding.

## Current compatibility point

- Wickline version: `0.1.24`
- Upstream reference used for Terminal 930 v1.0.0: `1e5c948e1421aa1a403988a92a49c928dd064345`
- Terminal 930 repository: `valeriandigital/terminal-930`

The script API compatibility version is tracked separately in `public/js/script-version.js`. Raise it only after the matching Wickline scripting changes have actually been integrated and tested.

## Git setup

Add the upstream repository once:

```bash
git remote add upstream https://github.com/keptaduona/wickline.git
git fetch upstream
```

Check new upstream work:

```bash
git fetch upstream
git log --oneline main..upstream/main
```

## Update procedure

1. Start from a clean Terminal 930 `main`.
2. Create one temporary update branch.
3. Fetch and review `upstream/main`.
4. Merge upstream on that branch.
5. Resolve conflicts by preserving upstream behavior first, then re-applying the smallest Terminal 930 integration.
6. Run `npm test` and `npm run desktop`.
7. Manually check Live charts, Market Replay, Screener Replay, Replay trading and multi-chart synchronization.
8. Merge the tested update branch into `main` and delete the temporary branch.

## Integration rules

Prefer, in order:

1. existing Wickline functions;
2. existing data owners and caches;
3. existing provider authentication and pacing;
4. a small independent adapter only when the workload is genuinely different.

Avoid broad upstream rewrites, duplicate provider requesters, unnecessary global caches, or UI panels depending on another panel being open.

## Compatibility identifiers

Some internal names still contain `wickline` or `WICKLINE_*` on purpose. Examples include storage namespaces, server detection markers, test/developer variables and migration paths.

Do not rename these mechanically. User-facing branding is Terminal 930; internal compatibility names stay unchanged unless there is a concrete technical reason to migrate them.
