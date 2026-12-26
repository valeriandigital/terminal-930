# Maintaining Terminal 930

Terminal 930 is maintained as a fork of [keptaduona/wickline](https://github.com/keptaduona/wickline).

Keep upstream code recognizable and keep Terminal 930-specific behavior in focused modules or small integration points. Do not rename or refactor Wickline internals only for branding.

## Upstream baseline

- Wickline compatibility version: `0.1.31`
- Recorded upstream commit: `4778e478ab10ae72c0f67db1cb9a124f99da699a`
- Terminal 930 repository: `valeriandigital/terminal-930`

The current Terminal 930 history records that upstream commit as a parent. New upstream work can therefore be reviewed from that point forward instead of repeatedly revisiting older fork divergence.

The script API compatibility version is tracked separately in `public/js/script-version.js`. Change it only when the matching Wickline scripting API changes are actually integrated and tested. No scripting API version changed in Wickline 0.1.29–0.1.31.


## Updating from Wickline

Add the upstream remote once:

```bash
git remote add upstream https://github.com/keptaduona/wickline.git
git fetch upstream
```

For each update:

```bash
git fetch upstream
git log --oneline main..upstream/main
git switch -c maintenance/upstream-update
git merge --no-ff <verified-upstream-release-tag>
```

Resolve conflicts by preserving upstream behavior first, then re-applying the smallest Terminal 930 integration. Run:

```bash
npm test
npm run desktop
```

Manually check Live charts, Market Replay, Screener Replay, Replay trading and multi-chart synchronization. Merge the tested branch into `main`, then delete the temporary branch.

Do not use GitHub's **Sync fork** button for routine updates: review and test upstream changes on a temporary branch first.

## Releasing a new Terminal 930 version

Update `CHANGELOG.md` first, then from a clean `main` run one of:

```bash
npm version patch
npm version minor
npm version major
```

`npm version` updates `package.json` and `package-lock.json`, creates the version commit and creates the matching `vX.Y.Z` tag.

Push the commit and tag:

```bash
git push origin main --follow-tags
```

The release workflow verifies that the tag matches `package.json`, runs the test suite, builds Windows/macOS/Linux packages, adds checksums and publishes the GitHub Release only after all build jobs pass.

Ordinary pushes to `main` run tests and compile the desktop packages for verification but do not publish a release or keep build artifacts. When an authenticated Git client cannot create a tag, a deliberate final commit named exactly `Release Terminal 930 vX.Y.Z [publish release]` pushed to `main` also starts the release workflow. The version must match the package and lock file; Actions tests first, creates the tag at the tested commit (never moves an existing tag), builds all platforms and publishes only when all six installers are present.

## Compatibility identifiers

Some internal names still contain `wickline` or `WICKLINE_*` on purpose, including storage namespaces, server markers, migration paths and developer/test variables.

Do not rename these mechanically. User-facing branding is Terminal 930; internal compatibility names stay unchanged unless there is a concrete technical reason to migrate them.
