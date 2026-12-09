# Security

## What this app touches

market-terminal is a static site. It opens public, unauthenticated market-data WebSockets of Binance USD-M, Bybit and
Hyperliquid, plus one public REST order-book snapshot from Binance, directly from your browser. It has no backend, no
accounts, no cookies and no API keys, and it sends nothing anywhere else. The only thing it stores is your layout and
settings in `localStorage`.

## Reporting a problem

If you find a security issue (for example a way to make the page run script from market data, or a dependency
vulnerability that affects the build), email **stanisic.dev@gmail.com** with steps to reproduce. Please do not open a
public issue for it first. I will answer within a few days and credit you in the changelog if you want.

## Practices

- Venue payloads are treated as untrusted: they are parsed into numbers before use, and every string that reaches
  the DOM goes through an escaping helper.
- `npm audit` runs in CI; the release workflow builds from the lockfile with `npm ci`.
- The production container serves static files from nginx with a restrictive Content-Security-Policy that only allows
  connections to the three venues.
