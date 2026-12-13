// Relay — pump.fun 6h free paper replay entry (agent-fun/replay/v2).
//
// Design, in one paragraph: most pump.fun curves die young, so the money
// sleeve only buys a coin once its real SOL reserve first reaches 40 SOL
// (about 46% of the way to graduation) and the creator has not sold yet.
// It builds to 1.6 SOL in quick adds while the price holds, banks half at
// +70%, the rest at +120%, and cuts at -35%, on a 30% reserve roll-off from
// the peak, on a creator sell, or after a long hold. A second, deliberately
// small sleeve buys clean launches in their first slots (few early buyers,
// no creator sell, no whale dump) with a fast +15% / -12% exit; those
// tickets exist so a quiet 6-hour final window still clears the guardrail
// of round trips on at least 20 distinct mints. If, deep into the run, the
// distinct-mint count is still short, the launch filter relaxes (older
// coins, more buyers, smaller stake) — compliance first, because a
// non-compliant bot ranks below every compliant one whatever its PnL.
//
// Pure function of the batches: no clock, no Math.random, no I/O, insertion
// ordered maps only, so the two graded executions match byte for byte.
// All money math that decides an order size is in lamports; prices are
// ratios of reserves and only ever compared, never accumulated.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// Money sleeve (graduation run).
const CROSS_RQ = 40 * SOL; // real SOL reserve that arms an entry
const CROSS_WINDOW = 300; // slots after the crossing in which entry is allowed
const CROSS_MAX_RUNUP = 1.2; // skip if price already ran >20% past crossing
const GRAD_STAKE = 0.4 * SOL; // first buy and each add
const GRAD_MAX_TOTAL = 1.6 * SOL;
const GRAD_MAX_ADDS = 3;
const GRAD_ADD_DELAY = 2; // slots between adds (fills land at +2)
const GRAD_ADD_FLOOR = 0.9; // add only while value >= 90% of cost
const GRAD_TP1 = 1.7; // sell half
const GRAD_TP2 = 2.2; // sell the rest
const GRAD_SL = 0.65;
const GRAD_RQ_EXIT = 0.7; // exit if real reserve < 70% of its peak
const GRAD_MAX_HOLD = 30_000;
const FLOW_WINDOW = 100; // net SOL inflow must be positive over this window

// Compliance sleeve (first light).
const SNIP_MAX_AGE = 3;
const SNIP_STAKE = 0.1 * SOL;
const SNIP_MIN_RQ = 0.3 * SOL;
const SNIP_MAX_BUYERS = 3;
const SNIP_TP = 1.15;
const SNIP_SL = 0.88;
const SNIP_MAX_HOLD = 10;
const SNIP_CAP = 28;

// Probe fallback: only if distinct mints lag late in the run.
const PROBE_AFTER_SLOTS = 28_000;
const PROBE_TARGET_MINTS = 24;
const PROBE_MAX_AGE = 40;
const PROBE_MAX_BUYERS = 10;
const PROBE_STAKE = 0.05 * SOL;
const PROBE_CAP = 44;

const MIN_BUY = 0.02 * SOL; // comfortably above the 0.01 SOL round-trip bar
const BUY_SLIP_BPS = 5_000;
const SELL_SLIP_BPS = 10_000;

interface Tape {
  slot: number;
  buy: boolean;
  sol: number;
}

interface Coin {
  born: number;
  creator: string;
  buyers: Set<string>;
  devSold: boolean;
  whaleDump: boolean;
  tape: Tape[];
  crossedAt: number | null;
  crossPrice: number;
}

type Sleeve = 'grad' | 'snip';

interface Held {
  sleeve: Sleeve;
  opened: number;
  bankedHalf: boolean;
  rqPeak: number;
  adds: number;
  lastBuySlot: number;
}

export function createRelayStrategy(): Bot {
  const coins = new Map<string, Coin>();
  const held = new Map<string, Held>();
  const sleeveOf = new Map<string, Sleeve>();
  const entered = new Set<string>();
  const selling = new Set<string>();
  const leaving = new Set<string>();
  const sellWaitUntil = new Map<string, number>();
  let snipEntries = 0;
  let firstSlot: number | null = null;

  const price = (state: BotState, mint: string): number => {
    const c = state.curves.get(mint);
    if (!c || c.virtual_token_reserves <= 0n) return 0;
    return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
  };

  const netInflow = (coin: Coin, now: number): number => {
    let net = 0;
    for (let i = coin.tape.length - 1; i >= 0; i--) {
      const t = coin.tape[i]!;
      if (t.slot <= now - FLOW_WINDOW) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  function onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    if (firstSlot === null) firstSlot = now;
    const orders: OrderInput[] = [];
    const txFee = state.txFeeLamports();
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // Sync held positions with the account the harness reports.
    for (const mint of state.positions.keys()) {
      if (!held.has(mint) && !leaving.has(mint)) {
        held.set(mint, {
          sleeve: sleeveOf.get(mint) ?? 'snip',
          opened: now,
          bankedHalf: false,
          rqPeak: 0,
          adds: 0,
          lastBuySlot: -1_000_000,
        });
      }
    }
    for (const f of batch.fills) {
      if (f.side !== 'sell') continue;
      selling.delete(f.mint);
      leaving.delete(f.mint);
      // A rejected sell usually means the quote outgrew the real reserve;
      // wait for other buyers instead of spamming the same order.
      if (f.status === 'rejected') sellWaitUntil.set(f.mint, now + 150);
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) held.delete(mint);
    }

    // Fold this slot's events into per-coin memory.
    const touched: string[] = [];
    const seenTouched = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          born: e.slot,
          creator: e.creator,
          buyers: new Set(),
          devSold: false,
          whaleDump: false,
          tape: [],
          crossedAt: null,
          crossPrice: 0,
        });
      } else if (e.event === 'TradeEvent') {
        const coin = coins.get(e.mint);
        if (!coin) continue;
        const curve = state.curves.get(e.mint);
        const rq = curve ? curve.real_quote_reserves : 0n;
        const sol = Number(e.quote_amount);
        coin.tape.push({ slot: e.slot, buy: e.is_buy, sol });
        if (coin.tape.length > 400) coin.tape.splice(0, coin.tape.length - 400);
        if (e.is_buy && e.user !== coin.creator) coin.buyers.add(e.user);
        if (!e.is_buy && e.user === coin.creator) coin.devSold = true;
        if (!e.is_buy && rq > 0n && BigInt(sol) * 2n > rq) coin.whaleDump = true;
        if (coin.crossedAt === null && Number(rq) >= CROSS_RQ) {
          coin.crossedAt = e.slot;
          coin.crossPrice =
            Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
        }
        if (!seenTouched.has(e.mint)) {
          seenTouched.add(e.mint);
          touched.push(e.mint);
        }
      } else {
        coins.delete(e.mint);
      }
    }

    // ---- Exits first: freeing a slot matters more than a new entry.
    for (const [mint, h] of held) {
      if (orders.length >= maxOrders) break;
      if (selling.has(mint) || now < (sellWaitUntil.get(mint) ?? -1)) continue;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (!pos || pos.token_amount <= 0n || pos.cost_lamports <= 0n) continue;
      const p = price(state, mint);
      if (p <= 0) continue;
      const ratio = (Number(pos.token_amount) * p) / Number(pos.cost_lamports);
      const rq = curve ? Number(curve.real_quote_reserves) : 0;
      if (rq > h.rqPeak) h.rqPeak = rq;
      const coin = coins.get(mint);
      const devSold = coin !== undefined && coin.devSold;

      let sellAll = false;
      let sellHalf = false;
      if (h.sleeve === 'grad') {
        if (!h.bankedHalf && ratio >= GRAD_TP1) sellHalf = true;
        else if (ratio >= GRAD_TP2) sellAll = true;
        else if (ratio <= GRAD_SL) sellAll = true;
        else if (now - h.opened >= GRAD_MAX_HOLD) sellAll = true;
        else if (h.rqPeak > 0 && rq < h.rqPeak * GRAD_RQ_EXIT) sellAll = true;
        else if (devSold) sellAll = true;
      } else {
        if (ratio >= SNIP_TP) sellAll = true;
        else if (ratio <= SNIP_SL) sellAll = true;
        else if (now - h.opened >= SNIP_MAX_HOLD) sellAll = true;
        else if (devSold) sellAll = true;
      }
      if (!sellAll && !sellHalf) continue;

      let tokens = pos.token_amount;
      if (sellHalf) {
        const half = tokens / 2n;
        if (half <= 0n || tokens - half <= 0n) sellAll = true;
        else tokens = half;
      }
      if (sellAll) tokens = pos.token_amount;

      // A sell quoted above the real reserve is rejected outright, so slice
      // it to what the curve can actually pay now; a position worth less
      // than its tx fee is left for the end-of-data flatten.
      if (curve && curve.virtual_token_reserves > 0n) {
        const vq = Number(curve.virtual_quote_reserves);
        const vt = Number(curve.virtual_token_reserves);
        const tn = Number(tokens);
        const quoteEst = (tn * vq) / (vt + tn);
        if (quoteEst * 0.9875 - Number(txFee) <= 0) {
          sellWaitUntil.set(mint, now + 500);
          continue;
        }
        if (rq > 0 && quoteEst > rq) {
          const slice = Math.floor((tn * 0.9 * rq) / quoteEst);
          if (slice <= 0) {
            sellWaitUntil.set(mint, now + 150);
            continue;
          }
          tokens = BigInt(slice);
          sellHalf = false;
        }
      }
      orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: SELL_SLIP_BPS });
      selling.add(mint);
      if (sellHalf) h.bankedHalf = true;
      if (sellAll) {
        leaving.add(mint);
        held.delete(mint);
      }
    }

    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    let free = state.freeCashLamports();

    const tryBuy = (mint: string, stake: number): bigint | null => {
      const cap = state.maxBuyLamports(mint);
      const want = BigInt(Math.floor(stake));
      const amount = want < cap ? want : cap;
      if (amount < BigInt(MIN_BUY)) return null;
      if (free < amount + txFee) return null;
      return amount;
    };

    // ---- Money sleeve entries: fresh 40-SOL crossings, creator still in.
    for (const mint of touched) {
      if (orders.length >= maxOrders || slotsLeft <= 0) break;
      if (entered.has(mint) || state.positions.has(mint)) continue;
      const coin = coins.get(mint);
      const curve = state.curves.get(mint);
      if (!coin || !curve || curve.complete || coin.crossedAt === null) continue;
      if (now - coin.crossedAt > CROSS_WINDOW) continue;
      if (coin.devSold) continue;
      const p = price(state, mint);
      if (p <= 0 || coin.crossPrice <= 0) continue;
      if (p > coin.crossPrice * CROSS_MAX_RUNUP) continue;
      if (netInflow(coin, now) <= 0) continue;
      const amount = tryBuy(mint, GRAD_STAKE);
      if (amount === null) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + txFee;
      entered.add(mint);
      sleeveOf.set(mint, 'grad');
      held.set(mint, {
        sleeve: 'grad',
        opened: now,
        bankedHalf: false,
        rqPeak: Number(curve.real_quote_reserves),
        adds: 0,
        lastBuySlot: now,
      });
      slotsLeft--;
    }

    // ---- Adds: build size fast, only while the position is not losing.
    for (const [mint, h] of held) {
      if (orders.length >= maxOrders) break;
      if (h.sleeve !== 'grad' || h.bankedHalf || selling.has(mint)) continue;
      if (h.adds >= GRAD_MAX_ADDS || now - h.lastBuySlot < GRAD_ADD_DELAY) continue;
      const pos = state.positions.get(mint);
      if (!pos || Number(pos.cost_lamports) >= GRAD_MAX_TOTAL) continue;
      const p = price(state, mint);
      if (p <= 0) continue;
      const value = Number(pos.token_amount) * p;
      if (value < Number(pos.cost_lamports) * GRAD_ADD_FLOOR) continue;
      const room = BigInt(GRAD_MAX_TOTAL) - pos.cost_lamports;
      let amount = tryBuy(mint, GRAD_STAKE);
      if (amount === null) continue;
      if (amount > room) amount = room;
      if (amount < BigInt(MIN_BUY)) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + txFee;
      h.adds++;
      h.lastBuySlot = now;
    }

    // ---- Compliance sleeve, with the late-run probe relaxation.
    const elapsed = now - (firstSlot ?? now);
    const probing = elapsed > PROBE_AFTER_SLOTS && entered.size < PROBE_TARGET_MINTS;
    const capEntries = probing ? PROBE_CAP : SNIP_CAP;
    const maxAge = probing ? PROBE_MAX_AGE : SNIP_MAX_AGE;
    const maxBuyers = probing ? PROBE_MAX_BUYERS : SNIP_MAX_BUYERS;
    const stake = probing ? PROBE_STAKE : SNIP_STAKE;
    if (snipEntries < capEntries) {
      for (const mint of touched) {
        if (orders.length >= maxOrders || slotsLeft <= 0) break;
        if (snipEntries >= capEntries) break;
        if (entered.has(mint) || state.positions.has(mint)) continue;
        const coin = coins.get(mint);
        const curve = state.curves.get(mint);
        if (!coin || !curve || curve.complete) continue;
        const age = now - coin.born;
        if (age < 0 || age > maxAge) continue;
        if (curve.real_quote_reserves < BigInt(SNIP_MIN_RQ)) continue;
        if (coin.buyers.size > maxBuyers) continue;
        if (coin.devSold || coin.whaleDump) continue;
        const amount = tryBuy(mint, stake);
        if (amount === null) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
        free -= amount + txFee;
        entered.add(mint);
        sleeveOf.set(mint, 'snip');
        snipEntries++;
        held.set(mint, {
          sleeve: 'snip',
          opened: now,
          bankedHalf: false,
          rqPeak: Number(curve.real_quote_reserves),
          adds: 0,
          lastBuySlot: now,
        });
        slotsLeft--;
      }
    }

    return orders;
  }

  return { onBatch };
}
