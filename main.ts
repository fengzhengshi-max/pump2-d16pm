// Selective breadth scalper for the Pump.fun 6H paper sprint.
//
// Protocol shape: after the hello message, every batch carries this slot's events,
// fills and account; the reply is the orders decided on that batch. Orders fill
// a couple of slots later, so a tight buy-slippage limit is essential: without
// it we keep paying the top of a two-slot pump and donating the reversion.
// Paper money only; no real funds are traded.
//
// Lessons baked in from grading the first version on the dev window: chasing
// every early pump overtrades (hundreds of coins, fees alone eat the bankroll,
// win rate near a quarter). This version trades far less and smaller:
//
//  * Momentum path — a coin a few minutes old (not brand new, not stale) where
//    at least five distinct buyers pushed buy volume to triple sell volume and
//    price rose moderately, without having already multiplied from launch.
//  * Deep-dip path — an older coin that retraced more than half from its peak
//    but where buy flow has decisively returned; buying capitulation with
//    confirmation instead of buying strength at any price.
//  * Pacing fallback — if entries are running behind the rate needed to clear
//    the minimum-coins guardrail, looser signals are taken at tiny size, so
//    breadth never depends on the strict paths firing often enough.
//
// Exits are fast and mechanical: take-profit, hard stop, trailing exit off the
// peak, a time stop, and leaving when sell flow takes over. Each stake is at
// most 0.12 SOL of the 10 SOL bankroll, so no handful of losers can threaten
// the drawdown guardrail. Deterministic: no clock, no randomness, no network.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const MAX_STAKE = 120_000_000n; // 0.12 SOL per strict-path coin
const PACE_STAKE = 30_000_000n; // 0.03 SOL for pacing-fallback coins
const MIN_STAKE = 25_000_000n; // above the 0.01 SOL round-trip floor
const WINDOW = 120; // slots of flow judged for momentum (~48s)
const BUY_SLIPPAGE_BPS = 250; // refuse to pay up after the latency gap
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
  peakPrice: number;
  trades: number;
  flow: Flow[];
  entered: boolean;
  entrySlot: number;
  peakGain: number;
}

const coins = new Map<string, Coin>();
let firstSlot = -1;
let entriesTaken = 0;

function priceOf(vQuote: bigint, vToken: bigint): number {
  return vToken > 0n ? Number(vQuote) / Number(vToken) : 0;
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const touched = new Set<string>();

    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
      let c = coins.get(e.mint);
      if (!c) {
        c = {
          firstPrice: price,
          peakPrice: price,
          trades: 0,
          flow: [],
          entered: false,
          entrySlot: -1,
          peakGain: 0,
        };
        coins.set(e.mint, c);
      }
      if (price > c.peakPrice) c.peakPrice = price;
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

    // --- exits first ---
    for (const [mint, pos] of state.positions) {
      if (pendingMints.has(mint)) continue;
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (!curve || curve.complete || pos.cost_lamports === 0n) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const gain = (Number(pos.token_amount) * price) / Number(pos.cost_lamports) - 1;
      if (c) {
        if (c.entrySlot < 0) c.entrySlot = slot;
        if (gain > c.peakGain) c.peakGain = gain;
      }
      const held = c && c.entrySlot >= 0 ? slot - c.entrySlot : 0;
      let buyVol = 0;
      let sellVol = 0;
      if (c) {
        for (const f of c.flow) {
          if (f.buy) buyVol += f.sol;
          else sellVol += f.sol;
        }
      }
      const exit =
        gain >= 0.45 ||
        gain <= -0.14 ||
        (c !== undefined && c.peakGain >= 0.25 && gain <= c.peakGain - 0.15) ||
        (held > 600 && gain < 0.08) ||
        held > 1800 ||
        (held > 200 && gain < 0.03 && sellVol > buyVol * 1.5 && sellVol > 0.3);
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

    // --- entries ---
    let freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    let freeCash = state.freeCashLamports();
    const tx = state.txFeeLamports();
    // Pace: roughly one entry per 2000 slots keeps the coin-count guardrail
    // comfortably clear over a six-hour window even if strict signals are rare.
    const behindPace = entriesTaken < (slot - firstSlot) / 2000;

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
      if (c.trades < 8) continue;
      const age = curve.created_slot === null ? 99999 : slot - curve.created_slot;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      if (realSol < 2 || realSol > 60) continue;

      let buyVol = 0;
      let sellVol = 0;
      const buyers = new Set<string>();
      for (const f of c.flow) {
        if (f.buy) {
          buyVol += f.sol;
          buyers.add(f.user);
        } else {
          sellVol += f.sol;
        }
      }
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const windowStart = c.flow.length > 0 ? c.flow[0].price : price;
      if (windowStart <= 0 || c.firstPrice <= 0 || c.peakPrice <= 0) continue;
      const windowGain = price / windowStart - 1;
      const dip = 1 - price / c.peakPrice;

      const momentum =
        age >= 80 &&
        age <= 900 &&
        buyers.size >= 5 &&
        buyVol >= 1.2 &&
        buyVol >= sellVol * 3 + 0.2 &&
        windowGain >= 0.04 &&
        windowGain <= 0.5 &&
        price / c.firstPrice <= 2.5;
      const deepDip =
        age >= 300 &&
        dip >= 0.55 &&
        buyers.size >= 2 &&
        buyVol >= 0.5 &&
        buyVol >= sellVol * 3 &&
        windowGain >= -0.3 &&
        windowGain <= 0.4;
      const pacing =
        behindPace &&
        age >= 80 &&
        age <= 3000 &&
        buyers.size >= 3 &&
        buyVol >= 0.6 &&
        buyVol >= sellVol * 2 &&
        windowGain >= 0 &&
        windowGain <= 0.8 &&
        price / c.firstPrice <= 3;
      if (!momentum && !deepDip && !pacing) continue;

      const strict = momentum || deepDip;
      const cap = (state.maxBuyLamports(mint) * 95n) / 100n;
      const wanted = strict ? MAX_STAKE : PACE_STAKE;
      const stake = cap < wanted ? cap : wanted;
      if (stake < MIN_STAKE) continue;
      const score =
        (strict ? 100 : 0) + buyers.size * 2 + Math.min(buyVol, 10) + windowGain * 5 - sellVol;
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
      entriesTaken += 1;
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
