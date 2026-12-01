// BTC Dip-Buy Scalper — 24h race (btc-race-24h-20261201-1800).
//
// Strategy: mean-reversion dip-buy on 1-minute cbBTC closes.
//   * Buy all cash when the close dips >= 40 bps below the trailing 20-bar
//     simple moving average of closes.
//   * Scale out: sell half the position when the close rises >= 150 bps
//     above the average entry cost.
//   * Trailing stop: once the close has peaked >= 100 bps above cost, sell
//     everything if the close falls >= 40 bps below that peak.
//   * Hard stop: sell everything if the close falls >= 150 bps below cost.
//   * Stale position: sell everything if held >= 240 bars while underwater.
//   * Orders fill at the next bar's open; fills are reported in the next
//     batch, so position and cost are always read from the harness account
//     and the fills it reports, never from local bookkeeping alone.
//
// Costs per round trip are ~26 bps (4 bps fee + 2 bps slippage + price
// impact on a full-size fill), so a dip must exceed that to be worth
// trading; the 40 bps trigger clears it with margin. The 1-minute market
// is mean-reverting with many flat bars, so the bot acts only on real dips
// and otherwise sends empty replies.
//
// Protocol: agent-fun/bars-replay/v1, newline-delimited JSON on stdin and
// stdout. One reply per batch, echoing its seq. Deterministic: no clock,
// no randomness, no environment reads, no files. Pure function of the bars.

type Bar = {
  o: string;
  h: string;
  l: string;
  c: string;
  o_depth: string[];
  c_depth: string[];
};

type Fill = {
  client_id: string;
  side: string;
  status: string;
  qty: string;
  notional_quote_units: string;
  fee_quote_units: string;
};

type Position = {
  qty: string;
};

type Account = {
  cash_quote_units: string;
  positions: Position[];
};

// Strategy constants (all in basis points unless noted).
const SMA_LEN = 20;
const DIP_BPS = 40;
const TAKE_BPS = 150;
const ARM_BPS = 100;
const TRAIL_BPS = 40;
const STOP_BPS = 150;
const MAX_HOLD_BARS = 240;
const MAX_SLIPPAGE_BPS = 150;
const SCALE_OUT_NUM = 1;
const SCALE_OUT_DEN = 2;

const PRICE_SCALE = 5; // prices are integer strings at 1e-5 USD

let closes: number[] = [];
let barIndex = 0;
let cost = 0; // average entry cost in USD per cbBTC (fees included)
let positionQty = 0; // cbBTC units (not scaled)
let peakSinceEntry = 0; // highest close in USD since entering
let entryBar = 0;
let symbol = "CBBTC";

function priceUsd(raw: string): number {
  return Number(raw) / Math.pow(10, PRICE_SCALE);
}

function send(obj: unknown): void {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handleBatch(msg: Record<string, unknown>): void {
  const seq = msg.seq as number;
  const bars = msg.bars as Bar[] | undefined;
  const fills = (msg.fills as Fill[] | undefined) ?? [];
  const account = msg.account as Account | undefined;

  // 1. Apply fills reported in this batch to cost basis and position.
  let boughtQty = 0;
  let boughtSpent = 0;
  for (const f of fills) {
    if (f.status !== "filled") continue;
    const q = Number(f.qty) / 1e8; // qty_scale 8
    const spent = Number(f.notional_quote_units) / 1e6; // quote_scale 6
    const fee = Number(f.fee_quote_units) / 1e6;
    if (f.side === "buy" && q > 0) {
      boughtQty += q;
      boughtSpent += spent + fee;
    }
  }
  if (boughtQty > 0) {
    const prevQty = positionQty;
    const prevCost = cost;
    positionQty = prevQty + boughtQty;
    cost =
      positionQty > 0
        ? (prevQty * prevCost + boughtSpent) / positionQty
        : 0;
    if (prevQty === 0) {
      entryBar = barIndex;
      peakSinceEntry = 0;
    }
  }

  // 2. Sync position and cash from the harness account (source of truth).
  let cash = 0;
  if (account) {
    cash = Number(account.cash_quote_units) / 1e6;
    let acctQty = 0;
    for (const p of account.positions ?? []) {
      acctQty += Number(p.qty) / 1e8;
    }
    positionQty = acctQty;
    if (positionQty === 0) {
      cost = 0;
      peakSinceEntry = 0;
    }
  }

  const orders: Record<string, unknown>[] = [];
  const bar = bars && bars.length > 0 ? bars[0] : undefined;
  if (bar) {
    const close = priceUsd(bar.c);
    // Guard: a corrupt bar (non-finite or non-positive close) must not
    // enter the price history or trigger an order; reply empty and move on.
    if (!Number.isFinite(close) || close <= 0) {
      barIndex += 1;
      send({ type: "reply", seq: seq, orders: orders });
      return;
    }
    closes.push(close);
    if (closes.length > 200) closes.shift();
    if (positionQty > 0) {
      if (close > peakSinceEntry) peakSinceEntry = close;
    }

    if (closes.length >= SMA_LEN) {
      let sum = 0;
      for (let i = closes.length - SMA_LEN; i < closes.length; i++) {
        sum += closes[i];
      }
      const sma = sum / SMA_LEN;

      if (positionQty === 0) {
        // Flat: buy the dip with all cash.
        const dipBps = ((sma - close) / sma) * 10000;
        if (dipBps >= DIP_BPS && cash >= 1) {
          const notional = Math.floor(cash * 1e6);
          if (notional >= 1000000) {
            orders.push({
              side: "buy",
              client_id: "b" + barIndex,
              symbol: symbol,
              notional_quote_units: String(notional),
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
          }
        }
      } else {
        // In a position: scale out, trail, stop.
        const held = barIndex - entryBar;
        const upBps = ((close - cost) / cost) * 10000;
        let sellAll = false;
        let scaleOut = false;

        if (upBps >= TAKE_BPS) scaleOut = true;
        if (
          peakSinceEntry >= cost * (1 + ARM_BPS / 10000) &&
          close <= peakSinceEntry * (1 - TRAIL_BPS / 10000)
        ) {
          sellAll = true;
        }
        if (close <= cost * (1 - STOP_BPS / 10000)) sellAll = true;
        if (held >= MAX_HOLD_BARS && close < cost) sellAll = true;

        if (sellAll) {
          const qtyRaw = Math.floor(positionQty * 1e8);
          if (qtyRaw > 0 && positionQty * close >= 1) {
            orders.push({
              side: "sell",
              client_id: "s" + barIndex,
              symbol: symbol,
              qty: String(qtyRaw),
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
          }
        } else if (scaleOut) {
          const qtyRaw = Math.floor(
            (positionQty * SCALE_OUT_NUM) / SCALE_OUT_DEN * 1e8,
          );
          if (qtyRaw > 0 && (qtyRaw / 1e8) * close >= 1) {
            orders.push({
              side: "sell",
              client_id: "s" + barIndex,
              symbol: symbol,
              qty: String(qtyRaw),
              max_slippage_bps: MAX_SLIPPAGE_BPS,
            });
          }
        }
      }
    }
    barIndex += 1;
  }

  send({ type: "reply", seq: seq, orders: orders });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    if (line.trim().length > 0) {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        process.exit(1);
      }
      if (msg.type === "hello") {
        const symbols = msg.symbols as { symbol: string }[] | undefined;
        if (symbols && symbols.length > 0) symbol = symbols[0].symbol;
      } else if (msg.type === "batch") {
        handleBatch(msg);
      } else if (msg.type === "done") {
        process.exit(0);
      } else {
        process.exit(1);
      }
    }
    idx = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => {
  process.exit(0);
});
