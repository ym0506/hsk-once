// A deliberately simple strategy. The point of this project is the execution
// layer, so the strategy is small enough to read in one minute.
export const PRESETS = {
  low: { sizeUsdt: 0.25, maxPositionUsdt: 1, stopLossPct: 2, takeProfitPct: 2, signalPct: 1.0 },
  medium: { sizeUsdt: 0.5, maxPositionUsdt: 2, stopLossPct: 4, takeProfitPct: 3, signalPct: 0.6 },
  high: { sizeUsdt: 1, maxPositionUsdt: 5, stopLossPct: 8, takeProfitPct: 5, signalPct: 0.3 },
};

export class Strategy {
  constructor() {
    this.settings = { risk: 'medium', ...PRESETS.medium, autoTrade: false, intervalSec: 5 };
    this.ema = null;
    this.samples = 0;
  }
  setRisk(level) { Object.assign(this.settings, PRESETS[level], { risk: level }); }

  observe(price) {
    const alpha = 2 / (20 + 1);
    this.ema = this.ema === null ? price : this.ema + alpha * (price - this.ema);
    this.samples += 1;
  }

  // position: { qtyWhsk, costUsdt } built from this session's confirmed fills
  decide(price, position) {
    const s = this.settings;
    if (this.samples < 5) return { action: 'wait', why: `warming up (${this.samples}/5 price samples)` };
    const avgEntry = position.qtyWhsk > 0 ? position.costUsdt / position.qtyWhsk : null;
    if (avgEntry && price <= avgEntry * (1 - s.stopLossPct / 100)) {
      return { action: 'sell', why: `stop-loss: price ${price.toFixed(5)} is ${s.stopLossPct}% under entry ${avgEntry.toFixed(5)}` };
    }
    if (avgEntry && price >= avgEntry * (1 + s.takeProfitPct / 100)) {
      return { action: 'sell', why: `take-profit: price is ${s.takeProfitPct}% over entry ${avgEntry.toFixed(5)}` };
    }
    const dip = (1 - price / this.ema) * 100;
    if (dip >= s.signalPct && position.costUsdt + s.sizeUsdt <= s.maxPositionUsdt) {
      return { action: 'buy', why: `price ${dip.toFixed(2)}% under its 20-sample EMA` };
    }
    return { action: 'wait', why: `no signal (price vs EMA ${(-dip).toFixed(2)}%)` };
  }
}
