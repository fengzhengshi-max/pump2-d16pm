// Breadth-confirmed momentum scalper for the Pump.fun 6H paper sprint.
//
// Protocol shape: after the hello message, every batch carries this slot's events,
// fills and account; the reply is the orders decided on that batch (they fill a
// couple of slots later, so slippage limits matter). Paper money only.
//
// Idea: most fresh pump.fun curves die quietly, but the ones that move usually
// show it early as *breadth* — several distinct buyers pushing buy volume well
// past sell volume while price climbs, not one wallet painting the chart. So we
// only buy a coin once, early, when that breadth is visible and price has risen
// moderately (not already vertical), size each bet small against the 10 SOL
// bankroll and under the per-order reserve cap, and leave fast: hard stop,
// take-profit, trailing exit off the peak, a time stop, and an exit when sell
// flow takes over. Rotating through many small round trips also clears the
// minimum-coins guardrail instead of betting the sprint on a few names.
// Deterministic: no clock, no randomness, no network — only batch data.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const MAX_STAKE = 350_000_000n; // 0.35 SOL per coin
const MIN_STAKE = 40_000_000n; // 0.04 SOL: comfortably above the 0.01 round-trip floor
const WINDOW = 120; // slots of flow we judge momentum on (~48s)
const BUY_SLIPPAGE_BPS = 1000;
const SELL_SLIPPAGE_BPS = 2000;

interface Flow {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Coin {
  firstPrice: number;
  trades: number;
  flow: Flow[];
  entered: boolean;
  entrySlot: number;
  peakGain: number;
}

const coins = new Map<string, Coin>();

function priceOf(vQuote: bigint, vToken: bigint): number {
  return vToken > 0n ? Number(vQuote) / Number(vToken) : 0;
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    const touched = new Set<string>();

    // Fold this batch's trades into per-coin flow history.
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      let c = coins.get(e.mint);
      if (!c) {
        c = { firstPrice: price, trades: 0, flow: [], entered: false, entrySlot: -1, peakGain: 0 };
        coins.set(e.mint, c);
      }
      c.trades += 1;
      c.flow.push({
        slot: e.slot,
        buy: e.is_buy,
        sol: Number(BigInt(e.quote_amount)) / SOL,
        user: e.user,
        price,
      });
      while (c.flow.length > 0 && c.flow[0].slot < slot - WINDOW) c.flow.shift();
      touched.add(e.mint);
    }

    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // --- exits first: free the position slots before looking for entries ---
    for (const [mint, pos] of state.positions) {
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (!curve || curve.complete || pos.cost_lamports === 0n) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const value = Number(pos.token_amount) * price;
      const gain = value / Number(pos.cost_lamports) - 1;
      if (c) {
        if (c.entrySlot < 0) c.entrySlot = slot;
        if (gain > c.peakGain) c.peakGain = gain;
      }
      const held = c && c.entrySlot >= 0 ? slot - c.entrySlot : 0;
      let sellVol = 0;
      let buyVol = 0;
      if (c) {
        for (const f of c.flow) {
          if (f.buy) buyVol += f.sol;
          else sellVol += f.sol;
        }
      }
      const exit =
        gain >= 0.9 || // take profit
        gain <= -0.28 || // hard stop
        (c !== undefined && c.peakGain >= 0.35 && gain <= c.peakGain - 0.25) || // trailing
        (held > 1200 && gain < 0.15) || // time stop: dead money leaves
        held > 3000 || // never ride a coin for the whole sprint
        (held > 200 && gain < 0.05 && sellVol > buyVol * 1.5 && sellVol > 0.3); // flow flipped
      if (exit && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
        pendingMints.add(mint);
      }
    }

    // --- entries: rank this batch's touched coins by breadth-confirmed momentum ---
    let freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    // Sells decided above do not free a slot until they fill, so freeSlots is
    // intentionally not increased for them.
    let freeCash = state.freeCashLamports();
    const tx = state.txFeeLamports();

    interface Candidate {
      mint: string;
      score: number;
      stake: bigint;
    }
    const candidates: Candidate[] = [];

    for (const mint of touched) {
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (!c || !curve || curve.complete || c.entered) continue;
      if (state.positions.has(mint) || pendingMints.has(mint)) continue;
      if (c.trades < 10) continue;
      const age = curve.created_slot === null ? 9999 : slot - curve.created_slot;
      if (age < 20 || age > 2500) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol < 1.5 || realSol > 70) continue;

      let buyVol = 0;
      let sellVol = 0;
      let buys = 0;
      const buyers = new Set<string>();
      for (const f of c.flow) {
        if (f.buy) {
          buyVol += f.sol;
          buys += 1;
          buyers.add(f.user);
        } else {
          sellVol += f.sol;
        }
      }
      if (buys < 4 || buyers.size < 3) continue;
      if (buyVol < 0.8 || buyVol < sellVol * 2.2 + 0.3) continue;

      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const windowStart = c.flow.length > 0 ? c.flow[0].price : price;
      if (windowStart <= 0 || c.firstPrice <= 0) continue;
      const windowGain = price / windowStart - 1;
      if (windowGain < 0.08 || windowGain > 1.8) continue; // moving, not vertical
      if (price / c.firstPrice > 4) continue; // already ran: chasing tops loses

      const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
      const stake = cap < MAX_STAKE ? cap : MAX_STAKE;
      if (stake < MIN_STAKE) continue;

      const score = buyers.size * 2 + Math.min(buyVol, 10) + windowGain * 5 - sellVol;
      candidates.push({ mint, score, stake });
    }

    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    for (const cand of candidates) {
      if (freeSlots <= 0 || orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (freeCash < cand.stake + tx) break;
      const c = coins.get(cand.mint);
      if (c) {
        c.entered = true;
        c.entrySlot = slot;
        c.peakGain = 0;
      }
      orders.push({
        side: 'buy',
        mint: cand.mint,
        quote_lamports: cand.stake,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
      });
      freeCash -= cand.stake + tx;
      freeSlots -= 1;
    }

    return orders;
  },
});
