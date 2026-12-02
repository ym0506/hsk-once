// Conversational control. Every message becomes either a read-only answer or
// one action object; the server executes actions through the same agent, so a
// chat command cannot bypass the "no new order while an outcome is unknown" rule.
const num = (s) => Number(String(s).replace('%', ''));

export function parse(text) {
  const t = text.trim().toLowerCase();
  let m;
  if (/^(help|\?)$/.test(t)) return { action: 'help' };
  if (/(status|position|pnl|p&l|how are we|balance)/.test(t)) return { action: 'status' };
  if (/(orders|journal|history)/.test(t)) return { action: 'orders' };
  if ((m = t.match(/(why|explain)\s*(order)?\s*(\S+)?/))) return { action: 'explain', orderId: m[3] };
  if ((m = t.match(/^buy\s+([\d.]+)/))) return { action: 'buy', sizeUsdt: num(m[1]) };
  if (/^buy$/.test(t)) return { action: 'buy' };
  if (/^sell( all)?$/.test(t)) return { action: 'sell' };
  if ((m = t.match(/(size|amount)\s*(to|=)?\s*([\d.]+)/))) return { action: 'set', key: 'sizeUsdt', value: num(m[3]) };
  if ((m = t.match(/stop[- ]?loss\s*(to|=)?\s*([\d.]+)%?/))) return { action: 'set', key: 'stopLossPct', value: num(m[2]) };
  if ((m = t.match(/(take[- ]?profit|tp)\s*(to|=)?\s*([\d.]+)%?/))) return { action: 'set', key: 'takeProfitPct', value: num(m[3]) };
  if ((m = t.match(/(max|limit)\s*(position)?\s*(to|=)?\s*([\d.]+)/))) return { action: 'set', key: 'maxPositionUsdt', value: num(m[4]) };
  if ((m = t.match(/(every|interval|frequency)\s*(to|=)?\s*([\d.]+)\s*s?/))) return { action: 'set', key: 'intervalSec', value: Math.max(2, num(m[3])) };
  if ((m = t.match(/risk\s*(to|=)?\s*(low|medium|high)/))) return { action: 'risk', level: m[2] };
  if (/(auto|autotrade|auto-trade)\s*(on|start)/.test(t) || /^start$/.test(t)) return { action: 'set', key: 'autoTrade', value: true };
  if (/(auto|autotrade|auto-trade)\s*(off|stop)/.test(t) || /^(stop|pause)$/.test(t)) return { action: 'set', key: 'autoTrade', value: false };
  return { action: 'unknown' };
}

export const HELP = [
  'status: position, value and P&L',
  'orders: the order journal with each state',
  'why <orderId>: how an order moved from signed to final',
  'buy [tUSDT] / sell: one order through the guarded executor',
  'size 0.5 · stop-loss 4% · take-profit 3% · max 2 · every 10s',
  'risk low|medium|high · auto on / auto off',
].join('\n');
