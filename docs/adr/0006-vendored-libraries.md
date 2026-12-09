# 6. Vendor my two small libraries instead of publishing them first

- Status: accepted
- Date: 2026-12-09

## Context

The footprint math comes from my `orderflow-footprint` library and the Hyperliquid socket with backoff from
`hyperliquid-read`. Neither is published to npm yet. A git dependency would make installs depend on another
repository's build step.

## Decision

Copy their `src/` into `vendor/<name>` as workspace packages, with a `VENDORED.md` stating the source commit, and a
`tools/vendor-sync.sh` script that refreshes them. The vendored code is excluded from lint and coverage here; it is
tested in its own repository.

## Consequences

- `npm ci` works offline from the lockfile and the monorepo builds in one step.
- Changes to the vendored code go upstream first and are pulled back with the sync script.
- When the libraries are published, the workspace entries become normal dependencies without code changes.
