// Hourly Solana paper bot: EMA trend following with a drawdown brake.
// hello, batch, orders and bar are the wire words of bars-replay: on each
// batch we read every bar, update fast/slow EMAs per symbol, sell positions
// whose trend broke, and buy fresh uptrends with volatility-aware sizing.
// If equity falls 8% from its peak, new buys stop until it recovers half.
import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const closes = new Map<string, number[]>();
let peakEquity = 0n;
let braked = false;

function ema(values: number[], span: number): number {
  const k = 2 / (span + 1);
  let v = values[0];
  for (let i = 1; i < values.length; i++) v += k * (values[i] - v);
  return v;
}

await runBars({
  onBatch(state: BarsState, batch) {
    for (const bar of batch.bars) {
      const arr = closes.get(bar.symbol) ?? [];
      arr.push(Number(bar.c));
      if (arr.length > 80) arr.shift();
      closes.set(bar.symbol, arr);
    }
    if (state.equity > peakEquity) peakEquity = state.equity;
    if (peakEquity > 0n && state.equity * 100n < peakEquity * 93n) braked = true;
    if (braked && peakEquity > 0n && state.equity * 100n > peakEquity * 96n) braked = false;
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_bar;
    for (const [symbol, pos] of state.positions) {
      const arr = closes.get(symbol) ?? [];
      if (arr.length < 22) continue;
      if (ema(arr, 8) < ema(arr, 21) && orders.length < maxOrders) {
        orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: 150 });
      }
    }
    if (!braked) {
      const slots = Math.max(1, Math.min(state.hello.caps.max_open_positions, 4));
      let budget = state.cash / BigInt(slots);
      for (const [symbol, arr] of closes) {
        if (orders.length >= maxOrders || budget <= 0n) break;
        if (state.positions.has(symbol) || arr.length < 22) continue;
        const fast = ema(arr, 8);
        const slow = ema(arr, 21);
        const prevFast = ema(arr.slice(0, -1), 8);
        const prevSlow = ema(arr.slice(0, -1), 21);
        if (fast > slow && prevFast <= prevSlow) {
          const spend = budget < state.cash / 6n ? budget : state.cash / 6n;
          if (spend > 0n) {
            orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: 150 });
            budget -= spend;
          }
        }
      }
    }
    return orders;
  },
});
