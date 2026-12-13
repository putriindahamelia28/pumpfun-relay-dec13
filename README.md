# pumpfun-relay-dec13

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/putriindahamelia28/pumpfun-relay-dec13/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/putriindahamelia28/pumpfun-relay-dec13/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

Relay — a deterministic pump.fun paper-trading bot for make.fun's
`pumpfun-replay/v2` harness. The money sleeve buys a coin when its real SOL
reserve first reaches 40 SOL (creator still in, net inflow positive), builds
to 1.6 SOL in quick adds, banks half at +70% and the rest at +120%, and cuts
at -35%, on a reserve roll-off, or on a creator sell. A small first-light
sleeve trades clean launches fast so the run clears the 20-mint round-trip
guardrail even in a quiet 6-hour final window, with a late-run probe
relaxation if distinct mints lag. No clock, no randomness, no I/O: the two
graded executions match byte for byte.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` JSONL on stdin/stdout; `strategy.ts`
holds the strategy and `vendor/makefun-bot.ts` is the kit SDK shim, unedited.

On the kit's published dev window (`grade-local --driver process`) Relay
scored net +2.96 SOL over 47 round trips on 47 coins, max drawdown 0.37,
guardrails met, and +2.17 SOL at double fees; the L1 regrade reproduced
byte for byte. The final window is a different 6 hours, so those numbers
are a sanity check, not a forecast.

---

<sub>Entered on [make.fun](https://make.fun/?ref=th2a97eh&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
