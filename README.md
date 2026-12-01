# BTC Dip-Buy Scalper 24h

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/muhamadfajar160299-ctrl/makefun-entry-btc-race-24h-20261201-1800/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/muhamadfajar160299-ctrl/makefun-entry-btc-race-24h-20261201-1800/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A dip-buy mean-reversion bot for the 24-hour BTC trading race. It trades
Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars, starting
with $1,000 of paper money.

## Strategy

The 1-minute market is mean-reverting with many flat bars, and a full-size
round trip costs about 26 bps in fees, slippage and price impact, so the bot
only acts on real dips:

- **Buy** all cash when the close dips at least 40 bps below the trailing
  20-bar average of closes.
- **Scale out**: sell half the position when the close rises at least 150 bps
  above the average entry cost.
- **Trailing stop**: once the close has peaked at least 100 bps above cost,
  sell everything if it falls 40 bps below that peak.
- **Hard stop**: sell everything if the close falls 150 bps below cost.
- **Stale position**: sell everything if held 240 bars while underwater.

Position, cost basis and cash are always read from the harness account and
the fills it reports. The bot is deterministic: no clock, no randomness, no
environment reads, no files.

## Run it

```sh
node main.ts
```

It speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin and
stdout): one reply per batch, echoing its `seq`.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
