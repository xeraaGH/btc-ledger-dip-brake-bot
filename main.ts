// Dip-Brake Ledger Bot — a multi-asset trend bot with a hard drawdown brake.
//
// Angle: the field is a cluster of plain SMA/EMA trend followers, and the
// score multiplies final BTC by (1 - worst drawdown), so drawdown control is
// worth as much as return. This bot therefore pairs a trend entry with three
// things the cluster lacks:
//   1. A per-position trailing stop (3.5% below the peak since entry).
//   2. A portfolio-level drawdown brake: if total holdings fall 3% below
//      their peak, every position is exited to BTC and new buys pause 6h.
//   3. Volatility-scaled sizing (20/30/40% of holdings) plus a no-chase
//      rule: never buy into a candle that already spiked >2% or a price
//      stretched >3% above its slow EMA.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON line in per 15-minute candle
// (ETH, SOL, RAY, quoted in pBTC per whole unit), one JSON decision out:
// {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N},
// N a whole number 20-100. Orders fill at the next candle's open with a
// 0.3% fee. All math is BigInt integer math; no randomness, no clock, no
// network, so two runs give identical decisions.

const STEP_MS = 15 * 60_000;
const SCALE = 1_000_000n; // fixed-point scale for EMAs
const FAST_LEN = 8; // 2 hours
const SLOW_LEN = 32; // 8 hours
const VOL_WINDOW = 24; // 6 hours of closes for the range check
const TRAIL_BPS = 350; // trailing stop: 3.5% below the peak since entry
const BRAKE_BPS = 300; // portfolio brake: 3% drawdown from equity peak
const PAUSE_STEPS = 24; // 6 hours of no new buys after the brake trips
const SPIKE_BPS = 200; // no-chase: skip a buy after a >2% up candle
const STRETCH_BPS = 300; // no-chase: skip a buy >3% above the slow EMA
const HOLD = { action: 'hold' } as const;

interface AssetState {
  closes: bigint[]; // last SLOW_LEN closes, oldest first
  emaFast: bigint | null; // scaled by SCALE
  emaSlow: bigint | null; // scaled by SCALE
  lastClose: bigint;
  qty: bigint; // held quantity, 10^-12 units
  entryPeak: bigint | null; // highest close since entry, pBTC
  pending: {
    side: 'buy' | 'sell';
    t: number;
    spend: bigint; // buy: pBTC spent at fill; sell: unused
    qty: bigint; // sell: quantity to sell at fill; buy: unused
  } | null;
}

const assets = new Map<string, AssetState>();
for (const a of ['ETH', 'SOL', 'RAY']) {
  assets.set(a, {
    closes: [],
    emaFast: null,
    emaSlow: null,
    lastClose: 0n,
    qty: 0n,
    entryPeak: null,
    pending: null,
  });
}

let btc = 1_000_000_000_000n; // pBTC balance
let equityPeak = 1_000_000_000_000n; // highest total holdings seen
let brakeUntil = 0; // ms timestamp: no buys before this
let brakeArmed = true; // the brake may trip again once re-armed

/** Total holdings E: BTC balance plus every position at its latest close. */
function equity(): bigint {
  let e = btc;
  for (const s of assets.values()) {
    if (s.qty > 0n && s.lastClose > 0n) e += (s.qty * s.lastClose) / 1_000_000_000_000n;
  }
  return e;
}

/** BTC still free to spend: balance less the spend of buys waiting to fill. */
function freeBtc(): bigint {
  let free = btc;
  for (const s of assets.values()) {
    if (s.pending !== null && s.pending.side === 'buy') free -= s.pending.spend;
  }
  return free < 0n ? 0n : free;
}

function emaUpdate(prev: bigint | null, price: bigint, len: number): bigint {
  const scaled = price * SCALE;
  if (prev === null) return scaled;
  // ema += (price - ema) * 2 / (len + 1), all in scaled integers.
  return prev + ((scaled - prev) * 2n) / BigInt(len + 1);
}

/** Range of the last VOL_WINDOW closes, in basis points of the last close. */
function volBps(s: AssetState): number {
  const w = s.closes.slice(-VOL_WINDOW);
  if (w.length < 2) return 0;
  let lo = w[0];
  let hi = w[0];
  for (const c of w) {
    if (c < lo) lo = c;
    if (c > hi) hi = c;
  }
  const last = s.lastClose;
  if (last === 0n) return 0;
  return Number(((hi - lo) * 10_000n) / last);
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !assets.has(asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = assets.get(asset)!;
  const now = t as number;
  const o = BigInt(open);
  const k = BigInt(close);

  // Resolve the order decided on this asset's previous line: it filled at
  // this candle's open only when this is the very next step; a later line
  // means it was rejected (no next candle) and nothing changed.
  if (a.pending !== null) {
    const p = a.pending;
    a.pending = null;
    if (now === p.t + STEP_MS) {
      if (p.side === 'buy') {
        const net = (p.spend * 9970n) / 10_000n;
        const q = (net * 1_000_000_000_000n) / o;
        btc -= p.spend;
        if (q > 0n) {
          a.qty += q;
          a.entryPeak = o;
        }
      } else {
        const q = p.qty > a.qty ? a.qty : p.qty;
        if (q > 0n) {
          const proceeds = (((q * o) / 1_000_000_000_000n) * 9970n) / 10_000n;
          btc += proceeds;
          a.qty -= q;
          if (a.qty === 0n) a.entryPeak = null;
        }
      }
    }
  }

  // Track the candle, EMAs and the trailing peak.
  a.lastClose = k;
  a.closes.push(k);
  if (a.closes.length > SLOW_LEN) a.closes.shift();
  a.emaFast = emaUpdate(a.emaFast, k, FAST_LEN);
  a.emaSlow = emaUpdate(a.emaSlow, k, SLOW_LEN);
  if (a.qty > 0n && (a.entryPeak === null || k > a.entryPeak)) a.entryPeak = k;

  const e = equity();
  if (e > equityPeak) {
    equityPeak = e;
    brakeArmed = true;
  }

  // Portfolio brake: 3% drawdown from the equity peak. Exit everything to
  // BTC (this line's asset now, the others on their lines this step) and
  // pause new buys for 6 hours.
  const braked = brakeArmed && e < (equityPeak * BigInt(10_000 - BRAKE_BPS)) / 10_000n;
  if (braked) {
    brakeArmed = false;
    brakeUntil = now + PAUSE_STEPS * STEP_MS;
    equityPeak = e; // re-arm from the post-brake level
    if (a.qty > 0n) {
      a.pending = { side: 'sell', t: now, spend: 0n, qty: a.qty };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }
  if (now < brakeUntil) {
    // Cooling off after the brake: still exit a held position on its
    // trailing stop, but take no new buys.
    if (a.qty > 0n && a.entryPeak !== null && k < (a.entryPeak * BigInt(10_000 - TRAIL_BPS)) / 10_000n) {
      a.pending = { side: 'sell', t: now, spend: 0n, qty: a.qty };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  const ready = a.closes.length >= SLOW_LEN && a.emaFast !== null && a.emaSlow !== null;
  if (!ready) return HOLD;

  const fast = a.emaFast!;
  const slow = a.emaSlow!;

  if (a.qty > 0n) {
    // Trailing stop: 3.5% below the peak since entry.
    if (a.entryPeak !== null && k < (a.entryPeak * BigInt(10_000 - TRAIL_BPS)) / 10_000n) {
      a.pending = { side: 'sell', t: now, spend: 0n, qty: a.qty };
      return { action: 'sell', pct: 100 };
    }
    // Trend exit: fast EMA crossed back below the slow EMA.
    if (fast < slow) {
      a.pending = { side: 'sell', t: now, spend: 0n, qty: a.qty };
      return { action: 'sell', pct: 100 };
    }
    return HOLD;
  }

  // Flat: buy only on a confirmed uptrend, never chasing a spike.
  if (fast <= slow) return HOLD;
  if (k * SCALE <= slow) return HOLD; // price must sit above the slow EMA
  if (k > (o * BigInt(10_000 + SPIKE_BPS)) / 10_000n) return HOLD; // spiked candle
  if (k * SCALE > (slow * BigInt(10_000 + STRETCH_BPS)) / 10_000n) return HOLD; // stretched

  // Volatility-scaled size: wide recent range means a smaller bite.
  const v = volBps(a);
  let pct = v > 300 ? 20 : v > 150 ? 30 : 40;
  const maxPct = Number((freeBtc() * 100n) / e);
  if (maxPct < pct) pct = maxPct;
  if (pct < 20) return HOLD;
  const spend = (e * BigInt(pct)) / 100n;
  a.pending = { side: 'buy', t: now, spend, qty: 0n };
  return { action: 'buy', pct };
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
