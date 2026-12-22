[![make.fun competition](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)
[![make.fun rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/indriyanipamungkasstock-boop/makefun-solana-paper-dec21-20261222/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)
[![make.fun reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-1071b92d/indriyanipamungkasstock-boop/makefun-solana-paper-dec21-20261222/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)

# Solana 1H Bar Paper Sprint — dual-mode momentum bot

A deterministic paper-trading bot for the [Solana 1H Bar Paper Sprint (Dec 21)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-1071b92d)
bounty on [make.fun](https://make.fun). It trades paper USDC on hourly Solana
DEX bars (`solana-bars-1h`, 7 symbols: FARTCOIN, JITOSOL, POPCAT, RAY, SOL,
WETH, WIF), long only, no leverage, no shorts.

## Strategy

A 72-bar final window is too short to ride out a downtrend, and the prize goes
only to entries that beat buy-and-hold. So the bot is deliberately asymmetric:
fully invested only when the broad market is rising, small bounce trades when
it is not, and quick profit-taking throughout.

- **Trend core.** Every 12 bars it ranks the universe by trailing 12-bar
  return and holds the top 4 names whose 12-bar and 6-bar returns are both
  positive, at most 25% of equity each (the harness weight cap). Rebalancing is
  slow on purpose: hourly crypto whipsaws, and every rotation pays fees,
  slippage and price impact at the next open.
- **Market gate.** The core only opens when the market as a whole rose over the
  last 12 bars (the sum of the universe's raw closes now vs 12 bars ago). When
  the gate is off, the bot holds no core positions and sells what the core held.
- **Soft mode.** While the gate is off, the bot still takes small bounce trades
  — the top 2 qualifying names at one eighth of a core slice. That keeps it in
  the market for the sharp recoveries that follow sell-offs, and keeps its trade
  count above the 8-trade guardrail even in a window where the gate never opens.
- **Exits, checked every bar.** A stop-loss sells a position worth under 92% of
  its cost; a take-profit sells one worth 105% or more. In a choppy market the
  take-profit banks each bounce instead of giving it back, and the position can
  be re-entered at the next rebalance if it still qualifies.

Everything is deterministic: no clock, no environment, no randomness. Ratios
are float64 divisions of exact integer closes, ties keep universe order, and
every other comparison is exact bigint arithmetic, so two runs on the same bars
produce byte-identical action logs.

## Local results (dev window, `grade-local --driver process`)

| Entry | Net PnL | Return | Max drawdown | Trades |
|---|---|---|---|---|
| This bot | **+$115.92** | +1.16% | 1.8% | 22 |
| buy-and-hold baseline | −$869.34 | −8.69% | 10.9% | 7 |
| momentum baseline | −$268.23 | −2.68% | 5.7% | 19 |
| macd-cci baseline | −$20.22 | −0.20% | 2.5% | 17 |
| adx-momentum baseline | −$114.42 | −1.14% | 1.4% | 11 |
| ema-cross baseline | −$173.04 | −1.73% | 2.5% | 28 |
| rsi-bollinger baseline | −$56.49 | −0.56% | 5.2% | 8 |

The dev window is a steady downtrend (every symbol down 3–14%), so the
interesting check is robustness, not one number: across thirteen 64–72-bar
sub-windows of the dev data the bot beats buy-and-hold in 11 of 13, with a
median sub-window PnL of −$14.66, a worst of −$113.30, and at least 9 trades in
every sub-window (guardrail: 8). The two windows where it trails buy-and-hold
are ones where the window starts at a local bottom and buy-and-hold rides the
recovery from bar zero.

## Files

- `main.ts` — the bot (entrypoint; runs as `node main.ts` on Node 22+).
- `vendor/makefun-bars.ts` — the kit's bars-replay protocol shim, copied
  unchanged from the competition kit's `sdk/`.
- `LICENSE` — MIT.

## Grade locally

From the unpacked competition kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```
