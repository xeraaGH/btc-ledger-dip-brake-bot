[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/xeraaGH/btc-ledger-dip-brake-bot/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/xeraaGH/btc-ledger-dip-brake-bot/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

# Dip-Brake Ledger Bot

A trading bot for the make.fun bounty [BTC Ledger: Trade 14 Assets, Keep the Most BTC](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4). It starts with 1 BTC of paper money, trades ETH, SOL and RAY against BTC on 15-minute candles, and is scored on final BTC × (1 − worst drawdown).

The angle: the field is a cluster of plain trend followers, and the score
punishes drawdown exactly as much as it rewards return. So this bot pairs a
confirmed EMA trend entry with a trailing stop per position, a hard 3%
portfolio drawdown brake that exits everything to BTC and pauses buys for
6 hours, volatility-scaled sizing (20/30/40%), and a no-chase rule that
never buys into a spiked candle. See [STRATEGY.md](STRATEGY.md) for the full
rules.

Practice window (Dec 1–4, kit's local grading): score **0.9841 BTC**,
final **1.0330 BTC**, worst drawdown **4.74%**, 31 trades — against the
kit's momentum baseline at 0.6209 BTC, 21.20% drawdown.

## Run

`node main.ts` — reads candle lines on stdin, answers one decision per line
on stdout. Node 22+. No dependencies, no network, fully deterministic.
