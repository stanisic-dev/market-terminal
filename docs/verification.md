# Live verification

Before tagging 1.0.0 I ran the production build against the real venue streams in headless Chromium for three
minutes (BTC, heat source "All venues", 1440 × 900), sampling the app state every 15 seconds.

| check | result |
| --- | --- |
| time from page load to all three venues live with a valid book | 2.3 s |
| sequence gaps (Binance `pu`, Bybit `u`) over 3 minutes | 0 / 0 |
| page errors and console errors | none |
| median feed lag (arrival − exchange time) | Binance ~160 ms, Bybit ~136 ms, Hyperliquid ~380 ms |
| spread | Binance 0.02 bps, Bybit 0.02 bps, Hyperliquid 0.20 bps (BTC tick sizes) |
| heatmap frame time | ~1 ms typical |
| heatmap columns after 3 minutes | 1555 (one per 100 ms) |

The same build was also served from the Docker image with its Content-Security-Policy; all three venues connected
within the first sample.

Lag depends on where you are: it includes the network path from the exchange to your browser.
