# STRATEGY.md — Dip-Brake Ledger Bot

## The idea in one line

A multi-asset EMA trend bot whose edge is not the entry — it is refusing to
give back what the trend earned: a trailing stop per position, a hard
portfolio drawdown brake, and volatility-scaled sizing, because the score is
final BTC × (1 − worst drawdown), so a point of drawdown costs exactly as
much as a point of return.

## How it decides

The bot reads one 15-minute candle line at a time (ETH, SOL, RAY, each
quoted in pBTC per whole unit) and answers each line with `hold`, `buy` or
`sell` plus a whole-number percent of total holdings (20–100). It keeps its
own ledger — BTC balance, quantities held, pending orders — and mirrors the
harness exactly: an order decided on a line fills at the next candle's open
with a 0.3% fee, and a line that arrives later than the next step means the
order was rejected. All math is `BigInt` integer math; there is no
randomness, no clock and no network, so two runs decide identically.

### Entry — trend, confirmed, never chased

Per asset it tracks a fast EMA (8 candles, 2 hours) and a slow EMA (32
candles, 8 hours) of the close, plus the last 24 closes. It buys only when
all of these hold:

- the fast EMA is above the slow EMA (uptrend),
- the close sits above the slow EMA (price confirms the trend),
- the candle did not spike: the close is at most 2% above the open,
- the price is not stretched: the close is at most 3% above the slow EMA.

The last two rules are the point: the bot never chases a candle that already
ran, it waits for the trend to prove itself at a sane price. Nothing is
bought before 32 closes have warmed the slow EMA up.

### Sizing — smaller when the range widens

The buy size comes from the asset's recent volatility: the range of the last
24 closes as a share of the last close. Under 1.5% range it buys 40% of
total holdings, 1.5–3% it buys 30%, over 3% it buys 20%. The size is then
capped by the BTC actually free (balance less pending buys), and if the cap
falls under the 20% minimum the bot holds instead of placing a trade the
replay would reject. Only one position per asset at a time — no pyramiding.

### Exits — three ways out, the brake is the boss

1. **Trend exit.** The fast EMA crosses back below the slow EMA: sell 100%.
2. **Trailing stop.** The close falls 3.5% below the highest close since
   entry: sell 100%.
3. **Portfolio brake.** Total holdings (BTC balance plus positions at latest
   close) fall 3% below their peak: sell every position to BTC — the current
   asset on its line, the others on theirs within the same step — and take
   no new buys for the next 6 hours. The peak then re-arms from the
   post-brake level, so the brake can trip again if the slide continues.

### What it never does

It never trades on the last step (an order there cannot fill), never holds
more than three positions, never uses the high/low except as information,
and never lets a rejected order confuse its ledger — a pending order that
does not fill on the very next step is dropped, not assumed.

## Practice result (kit's dev window, Dec 1–4, 288 steps)

| | Score | Final BTC | Worst drawdown | Trades |
|---|---|---|---|---|
| Dip-Brake Ledger Bot | 0.9841 BTC | 1.0330 BTC | 4.74% | 31 |
| Momentum baseline (kit) | 0.6209 BTC | 0.7880 BTC | 21.20% | 440 |

The baseline trades on every candle and gives back a fifth of the account
to drawdown; this bot trades a tenth as often, finishes above its starting
1 BTC, and keeps its worst drawdown under 5%. The final window is different
data, so no practice number is a promise — but the mechanism that produced
it (brake first, trend second) is the same mechanism that protects the
score on any window.
