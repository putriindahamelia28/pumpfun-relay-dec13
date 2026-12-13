// Relay — entrypoint for the pump.fun 6h free paper replay.
// The strategy lives in strategy.ts; this file only wires it to the
// agent-fun/replay/v2 shim in vendor/makefun-bot.ts (kit SDK, unedited).

import { runBot } from './vendor/makefun-bot.ts';
import { createRelayStrategy } from './strategy.ts';

const relay = createRelayStrategy();

await runBot({
  onBatch: (state, batch) => relay.onBatch(state, batch),
});
