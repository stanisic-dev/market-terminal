#!/usr/bin/env sh
# Re-copy the vendored packages from sibling checkouts: tools/vendor-sync.sh ../orderflow-footprint ../hyperliquid-read
set -eu
for src in "$@"; do
  name=$(basename "$src")
  rm -rf "vendor/$name/src"
  cp -r "$src/src" "vendor/$name/src"
  echo "synced $name @ $(git -C "$src" rev-parse --short HEAD)"
done
