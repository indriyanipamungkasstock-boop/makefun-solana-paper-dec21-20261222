// Dual-mode paper-trading bot for the Solana 1H Bar Paper Sprint (Dec 21).
//
// Idea: a 72-bar final window is too short to ride out a downtrend, and the prize
// goes only to entries that beat buy-and-hold. So the bot is deliberately
// asymmetric: it is fully invested only when the broad market is rising, trades
// small bounce positions when it is not, and banks winners quickly.
//
//   - Trend core: every 12 bars, rank the universe by trailing 12-bar return and
//     hold the top 4 names whose 12-bar and 6-bar returns are both positive, at
//     most 25% of equity each (the harness weight cap). Rebalancing is slow on
//     purpose: hourly crypto whipsaws, and every rotation pays fees, slippage and
//     impact at the next open.
//   - Market gate: the core only opens when the market as a whole rose over the
//     last 12 bars. The gate reads the sum of the universe's raw closes now
//     against 12 bars ago; when it is off, the bot holds no core positions and
//     sells whatever the core held.
//   - Soft mode: while the gate is off, the bot still takes small bounce trades
//     (top 2 qualifying names at one eighth of a core slice). That keeps the bot
//     in the market for the sharp recoveries that follow sell-offs, and keeps its
//     trade count above the 8-trade guardrail even in a window where the gate
//     never opens.
//   - Exits, checked on every bar: a stop-loss sells a position worth under 92%
//     of its cost, and a take-profit sells one worth 105% or more. The
//     take-profit matters more than it looks: in a choppy market it banks each
//     bounce instead of giving it back, and the position can be re-entered at the
//     next rebalance if it still qualifies.
//
// Everything is deterministic: no clock, no environment, no randomness. Ratios
// are float64 divisions of exact integer closes (every close is below 2^53, so
// the conversion is exact), ties keep universe order because Array.sort is
// stable, and every other comparison is exact bigint arithmetic. Two runs on the
// same bars therefore produce byte-identical action logs.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

// --- strategy constants (tuned on the dev window; see README) ---
const LOOKBACK_BARS = 12; // ranking + market-gate lookback
const SHORT_BARS = 6; // a name must also be up over this many bars to enter
const REBALANCE_BARS = 12; // bars between rotations
const TOP_N = 4; // core names held at most
const SOFT_N = 2; // bounce names held at most while the gate is off
const SOFT_NUM = 1n; // soft slices are SOFT_NUM / SOFT_DEN of a core slice
const SOFT_DEN = 8n;
const STOP_NUM = 92n; // stop-loss: sell under 92% of cost
const STOP_DEN = 100n;
const TAKE_NUM = 105n; // take-profit: sell at 105% of cost or more
const TAKE_DEN = 100n;
const MAX_SLIPPAGE_BPS = 100;

/** One symbol's closes by batch seq (null before its first bar, or on a gap). */
const history = new Map<string, (bigint | null)[]>();
/** The next rebalance bar; the first one is the first bar with a full lookback. */
let nextRebalance = LOOKBACK_BARS;
/** Target names not yet bought (cash was short, or a sell filled after the buy). */
let pending: { symbol: string; num: bigint; den: bigint }[] = [];

/** True when the market as a whole rose over the last `bars` bars. */
function marketUp(state: BarsState, seq: number, bars: number): boolean {
  if (seq - bars < 0) return false;
  let now = 0n;
  let then = 0n;
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol)!;
    const cNow = closes[seq];
    const cThen = closes[seq - bars];
    if (cNow === null || cNow === undefined || cThen === null || cThen === undefined) return false;
    now += cNow;
    then += cThen;
  }
  return now > then;
}

/** The universe ranked by trailing LOOKBACK_BARS return, best first, as ratios. */
function ranked(state: BarsState, seq: number): { symbol: string; ratio: number }[] {
  const out: { symbol: string; ratio: number }[] = [];
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol)!;
    const now = closes[seq];
    const then = closes[seq - LOOKBACK_BARS];
    const short = closes[seq - SHORT_BARS];
    if (now === null || now === undefined || then === null || then === undefined) continue;
    if (short === null || short === undefined) continue;
    if (now <= then || now <= short) continue;
    out.push({ symbol, ratio: Number(now) / Number(then) });
  }
  out.sort((a, b) => b.ratio - a.ratio);
  return out;
}

await runBars({
  onBatch(state, batch) {
    // Record this batch's closes first, so every rule below reads them. A
    // symbol with no bar on this batch records null, not its stale close, so
    // a gap never reads as a flat bar in the lookbacks.
    const present = new Set(batch.bars.map((b) => b.symbol));
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(present.has(symbol) ? state.close(symbol) : null);
      history.set(symbol, closes);
    }
    // Warm-up batches build history only; any order on one would be rejected.
    if (state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const orders: OrderInput[] = [];

    // Exits, read on every bar: the stop-loss and the take-profit.
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (held === undefined) continue;
      const value = state.value(symbol, held.qty);
      if (value * STOP_DEN < held.cost * STOP_NUM || value * TAKE_DEN >= held.cost * TAKE_NUM) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    // Rotation, every REBALANCE_BARS bars once the lookback is full.
    let target: { symbol: string; num: bigint; den: bigint }[] | null = null;
    if (batch.seq >= nextRebalance) {
      nextRebalance = batch.seq + REBALANCE_BARS;
      const names = ranked(state, batch.seq);
      if (marketUp(state, batch.seq, LOOKBACK_BARS)) {
        target = names.slice(0, TOP_N).map((x) => ({ symbol: x.symbol, num: 1n, den: 1n }));
      } else {
        target = names.slice(0, SOFT_N).map((x) => ({ symbol: x.symbol, num: SOFT_NUM, den: SOFT_DEN }));
      }
      const wanted = new Set(target.map((t) => t.symbol));
      for (const { symbol } of state.hello.symbols) {
        const held = state.positions.get(symbol);
        if (held !== undefined && !wanted.has(symbol)) {
          const already = orders.some((o) => o.side === 'sell' && o.symbol === symbol);
          if (!already) orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      pending = target.filter((t) => !state.positions.has(t.symbol));
    }

    // Buys: the pending names, sized from the cash this reply can still spend.
    // A sell's proceeds land at the next open and never fund a buy of this reply,
    // so a name the cash cannot cover stays pending and is retried next bar.
    if (pending.length > 0) {
      if (target !== null) {
        const wanted = new Set(target.map((t) => t.symbol));
        pending = pending.filter((p) => wanted.has(p.symbol));
      }
      if (pending.length > 0) {
        const slot = state.equity / BigInt(TOP_N);
        const byWeight = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
        const base = slot < byWeight ? slot : byWeight;
        let cash = state.cash;
        const still: { symbol: string; num: bigint; den: bigint }[] = [];
        for (const p of pending) {
          if (state.positions.has(p.symbol)) continue;
          let slice = (base * p.num) / p.den;
          if (slice > cash) slice = cash;
          if (slice === 0n || slice < BigInt(fees.min_notional_quote_units)) {
            still.push(p);
            continue;
          }
          const buy: BuyInput = { side: 'buy', symbol: p.symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIPPAGE_BPS };
          orders.push(buy);
          cash -= slice;
        }
        pending = still;
      }
    }

    return orders.slice(0, caps.max_orders_per_bar);
  },
});
