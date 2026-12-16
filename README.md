[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/fengzhengshi-max/pump2-d16pm/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/fengzhengshi-max/pump2-d16pm/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

# Breadth-confirmed momentum scalper

Deterministic paper-trading bot for the Pump.fun 6H paper sprint (10 SOL paper
bankroll, ranked by net PnL). Paper money only; no real funds are traded.

Most fresh pump.fun curves die quietly. The ones that move usually show it
early as breadth: several distinct buyers pushing buy volume well past sell
volume while price climbs — not one wallet painting the chart. This bot buys a
coin once, early, only when that breadth is visible and price has risen
moderately (not already vertical), sizes each bet small and under the
per-order reserve cap, and leaves fast:

- take-profit, hard stop-loss, and a trailing exit off the peak gain;
- a time stop so dead money frees its position slot;
- an exit when sell flow takes over the recent window.

Rotating through many small round trips clears the minimum-coins guardrail
instead of betting the sprint on a few names. At most five positions are open
at once, each at most 0.35 SOL, so drawdown stays far from the cap.

No clock, no randomness, no network: decisions come only from the batch data,
so two runs produce identical orders.

## Run it

```sh
node main.ts
```

It speaks the `agent-fun/replay/v2` protocol on stdin/stdout (hello, then one
batch per slot, one reply of orders per batch) via the vendored SDK shim in
`vendor/makefun-bot.ts`. Requires Node 22.18 or later; nothing to install.
