# orderflow-footprint (vendored)

Source: https://github.com/stanisic-dev/orderflow-footprint at commit `3265304`, MIT licence, same author.

It is vendored as a workspace package so the terminal builds from one checkout and the web app imports it by its
published name (`import … from "orderflow-footprint"`). Only `src/` is copied; the tests and demo live in the upstream repository.
Do not edit these files here: fix upstream, then re-copy with `tools/vendor-sync.sh`.
