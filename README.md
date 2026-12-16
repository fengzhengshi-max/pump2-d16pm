[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/fengzhengshi-max/pump2-d16pm/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/fengzhengshi-max/pump2-d16pm/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

# Breadth-confirmed momentum scalper

Deterministic paper-trading bot for the Pump.fun 6H paper sprint (10 SOL paper
bankroll, ranked by net PnL). Paper money only; no real funds are traded.

Most fresh pump.fun curves die quietly, and chasing every early pump just
donates fees. This bot trades selectively and small, through two entry paths:

- momentum: a coin a few minutes old where at least six distinct buyers pushed
  buy volume well past sell volume and price rose moderately, without having
  already multiplied from launch;
- deep dip: an older coin that retraced most of its run but where buy flow
  has decisively returned.

A pacing fallback takes looser signals at tiny size if entries run behind the
rate needed to clear the minimum-coins guardrail. Buy orders carry a tight
slippage limit so the two-slot latency gap never makes us pay the top of a
pump. Exits are fast and mechanical: take-profit, hard stop-loss, a trailing
exit off the peak gain, a time stop, and leaving when sell flow takes over.

At most five positions are open at once, each at most 0.07 SOL of the 10 SOL
bankroll, so drawdown stays far from the cap.

No clock, no randomness, no network: decisions come only from the batch data,
so two runs produce identical orders.

## Run it

```sh
node main.ts
```

It speaks the `agent-fun/replay/v2` protocol on stdin/stdout (hello, then one
batch per slot, one reply of orders per batch) via the vendored SDK shim in
`vendor/makefun-bot.ts`. Requires Node 22.18 or later; nothing to install.
