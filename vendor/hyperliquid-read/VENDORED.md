# hyperliquid-read (vendored)

Source: https://github.com/stanisic-dev/hyperliquid-read at commit `59b64e4`, MIT licence, same author.

It is vendored as a workspace package so the terminal builds from one checkout and the web app imports it by its
published name (`import … from "hyperliquid-read"`). Only `src/` is copied; the tests and demo live in the upstream repository.
Do not edit these files here: fix upstream, then re-copy with `tools/vendor-sync.sh`.
