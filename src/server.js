// Local dashboard: two agents side by side, a price/strategy loop for "Once",
// and a chat box. http://localhost:8700
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { formatUnits } from 'viem';
import { Agent, VARIANTS } from './agent.js';
import { startProxy } from './proxy.js';
import { client, loadAccount, sleep } from './chain.js';
import { spotPrice } from './swap.js';
import { Strategy } from './strategy.js';
import { parse, HELP } from './chat.js';
import { llmEnabled, interpret, toCommand, describeError } from './llm.js';
import { DEX, EXPLORER } from './config.js';
import { erc20Abi, poolAbi } from './abi.js';

const PORT = Number(process.env.PORT ?? 8700);
const pc = client();
const swapEvent = poolAbi.find((x) => x.type === 'event' && x.name === 'Swap');
const logs = [];
const say = (who, text) => { logs.push({ ts: new Date().toISOString(), who, text }); if (logs.length > 200) logs.shift(); };

const proxies = { naive: await startProxy({ port: 8651 }), guarded: await startProxy({ port: 8653 }) };
const agents = {};
for (const v of ['naive', 'guarded']) {
  agents[v] = new Agent({ variant: v, account: loadAccount(v), rpcUrl: proxies[v].url, runDir: new URL('../runs/live/' + v, import.meta.url).pathname,
    log: (m) => say(VARIANTS[v].label, m) });
  agents[v].busy = false;
}
const strategy = new Strategy();
const session = { startedAt: new Date().toISOString(), price: null, lastDecision: null, compares: [], startValue: null };

async function balances(address) {
  const [whsk, usdt, hsk] = await Promise.all([
    pc.readContract({ address: DEX.tWHSK.address, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    pc.readContract({ address: DEX.tUSDT.address, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
    pc.getBalance({ address }),
  ]);
  return { tWHSK: Number(formatUnits(whsk, 18)), tUSDT: Number(formatUnits(usdt, 6)), HSK: Number(formatUnits(hsk, 18)) };
}

// Session position of the guarded agent, from its own confirmed fills only.
function position(agent) {
  let qtyWhsk = 0, costUsdt = 0;
  for (const o of agent.journal.orders()) {
    if (o.state !== 'CONFIRMED' || !o.filled || !o.taskId?.startsWith('live')) continue;
    if (o.kind === 'sell') {
      const sold = Number(o.amountIn) / 1e18;
      if (qtyWhsk > 0) { costUsdt *= Math.max(0, 1 - sold / qtyWhsk); }
      qtyWhsk = Math.max(0, qtyWhsk - sold);
    } else {
      qtyWhsk += Number(o.amountOut ?? 0) / 1e18;
      costUsdt += Number(o.amountIn) / 1e6;
    }
  }
  return { qtyWhsk, costUsdt };
}

async function runCycles(v, n = 3) {
  const a = agents[v];
  if (a.busy) return { action: 'busy' };
  a.busy = true;
  try {
    let last;
    for (let i = 0; i < n; i++) { last = await a.cycle(); if (i < n - 1) await sleep(2000); }
    return last;
  } finally { a.busy = false; }
}

async function order(kind, sizeUsdt) {
  const a = agents.guarded;
  if (a.journal.open().length) return `Refused: ${a.journal.open().map((o) => o.orderId).join(', ')} has no answer from the chain yet. No new order until it does.`;
  if (a.busy || a.tasks.pending().length) return 'Refused: Once is still working on another order. Try again when it has a result.';
  let amountIn;
  if (kind === 'buy') {
    const size = sizeUsdt ?? strategy.settings.sizeUsdt;
    if (!(size > 0)) return 'Refused: the size must be a positive tUSDT amount.';
    const cost = position(a).costUsdt;
    if (cost + size > strategy.settings.maxPositionUsdt) return `Refused: ${size} tUSDT on top of ${cost.toFixed(2)} would pass the max position of ${strategy.settings.maxPositionUsdt} tUSDT.`;
    amountIn = BigInt(Math.round(size * 1e6));
  }
  else {
    const qty = position(a).qtyWhsk;
    if (qty <= 0) return 'Nothing bought in this session to sell.';
    amountIn = BigInt(Math.floor(qty * 1e18 * 0.999));
  }
  const taskId = `live-${Date.now()}/${kind}`;
  a.tasks.add({ taskId, trialId: 'live', kind, amountIn: amountIn.toString(), note: 'chat' });
  runCycles('guarded', 3).catch((e) => say('Once', `error: ${e.message}`));
  return `Queued ${kind} (${kind === 'buy' ? `${Number(amountIn) / 1e6} tUSDT` : `${(Number(amountIn) / 1e18).toFixed(4)} tWHSK`}) as ${taskId}. Watch its states in the journal.`;
}

function explain(orderId) {
  const os = agents.guarded.journal.orders();
  const o = orderId ? os.find((x) => x.orderId === orderId || x.orderId.startsWith(orderId)) : os.at(-1);
  if (!o) return 'No such order.';
  const steps = o.history.map((h) => `${h.ts.slice(11, 19)} ${h.type}`).join(' → ');
  const link = o.minedHash ? `\nmined: ${EXPLORER}/tx/${o.minedHash}` : '';
  return `${o.orderId} (${o.kind}, nonce ${o.nonce}): ${steps}${link}`;
}

// Chat: Claude picks the action when a key is configured, otherwise the rule
// parser does. Either way the action runs through execute() below.
async function chat(text) {
  if (!llmEnabled) return execute(parse(text));
  let pick;
  try { pick = await interpret(text, await execute({ action: 'status' }) + '\nRecent orders:\n' + await execute({ action: 'orders' })); }
  catch (e) { return `(Claude unavailable: ${describeError(e)}; using the rule parser)\n` + await execute(parse(text)); }
  const cmd = toCommand(pick);
  if (cmd.action === 'none') return pick.reply;
  return `${pick.reply}\n[executor] ${await execute(cmd)}`;
}

async function execute(cmd) {
  const s = strategy.settings;
  switch (cmd.action) {
    case 'help': return HELP;
    case 'status': {
      const p = position(agents.guarded);
      const price = session.price;
      const value = p.qtyWhsk * price;
      const pnl = value - p.costUsdt;
      const open = agents.guarded.journal.open();
      return `Price ${price?.toFixed(5)} tUSDT/tWHSK. Session position ${p.qtyWhsk.toFixed(4)} tWHSK, cost ${p.costUsdt.toFixed(4)} tUSDT, value ${value.toFixed(4)}, P&L ${pnl >= 0 ? '+' : ''}${pnl.toFixed(4)} tUSDT.`
        + ` Risk ${s.risk}, size ${s.sizeUsdt}, max ${s.maxPositionUsdt}, stop-loss ${s.stopLossPct}%, take-profit ${s.takeProfitPct}%, auto ${s.autoTrade ? 'on' : 'off'}.`
        + (open.length ? ` ${open.length} order(s) waiting for the chain: new orders are blocked.` : '');
    }
    case 'orders': return agents.guarded.journal.orders().slice(-8).map((o) => `${o.orderId} ${o.kind} ${o.state}${o.minedHash ? ' ' + o.minedHash.slice(0, 10) : ''}`).join('\n') || 'No orders yet.';
    case 'explain': return explain(cmd.orderId);
    case 'buy': return order('buy', cmd.sizeUsdt);
    case 'sell': return order('sell');
    case 'set': s[cmd.key] = cmd.value; return `${cmd.key} = ${cmd.value}`;
    case 'risk': strategy.setRisk(cmd.level); return `Risk ${cmd.level}: size ${s.sizeUsdt}, max ${s.maxPositionUsdt}, stop-loss ${s.stopLossPct}%, take-profit ${s.takeProfitPct}%, signal ${s.signalPct}% under EMA.`;
    default: return `I did not understand that. Try:\n${HELP}`;
  }
}

// Side by side: the same buy to both agents, with the same fault.
async function compare({ sizeUsdt = 0.5, fault = 'lost-response' }) {
  if (agents.naive.busy || agents.guarded.busy) return { error: 'busy' };
  const plan = { 'none': {}, 'lost-response': { dropSendResponses: 1 }, 'lagging-rpc': { dropSendResponses: 1, lagMs: 10_000 } }[fault] ?? {};
  const id = `cmp-${Date.now()}`;
  const fromBlock = await pc.getBlockNumber();
  const rec = { id, fault, sizeUsdt, fromBlock: fromBlock.toString(), state: 'running', fills: {} };
  session.compares.push(rec);
  for (const v of ['naive', 'guarded']) {
    agents[v].tasks.add({ taskId: `${id}/buy`, trialId: id, kind: 'buy', amountIn: String(Math.round(sizeUsdt * 1e6)) });
    await proxies[v].setPlan(plan);
  }
  say('demo', `Same buy (${sizeUsdt} tUSDT) sent to both agents. Fault: ${fault}.`);
  await Promise.all(['naive', 'guarded'].map((v) => runCycles(v, 3)));
  for (const v of ['naive', 'guarded']) await proxies[v].setPlan({});
  await sleep(5000);
  const toBlock = await pc.getBlockNumber();
  for (const v of ['naive', 'guarded']) {
    const l = await pc.getLogs({ address: DEX.pool, event: swapEvent, args: { recipient: agents[v].account.address }, fromBlock, toBlock });
    rec.fills[v] = l.map((x) => x.transactionHash);
  }
  rec.state = 'done';
  say('demo', `On-chain buys: Naive retry ${rec.fills.naive.length}, Once ${rec.fills.guarded.length}.`);
  return rec;
}

async function tick() {
  try {
    session.price = await spotPrice(pc);
    strategy.observe(session.price);
    const d = strategy.decide(session.price, position(agents.guarded));
    session.lastDecision = { ...d, ts: new Date().toISOString() };
    if (strategy.settings.autoTrade && d.action !== 'wait' && !agents.guarded.busy) {
      say('strategy', `${d.action}: ${d.why}`);
      say('Once', await order(d.action));
    }
  } catch (e) { say('strategy', `tick error: ${e.shortMessage ?? e.message}`); }
  setTimeout(tick, strategy.settings.intervalSec * 1000);
}
tick();

let balCache = { at: 0, data: null };
async function state() {
  if (Date.now() - balCache.at > 4000) {
    balCache = { at: Date.now(), data: { naive: await balances(agents.naive.account.address), guarded: await balances(agents.guarded.account.address) } };
  }
  const view = (v) => ({
    label: VARIANTS[v].label, address: agents[v].account.address, busy: agents[v].busy, balances: balCache.data[v],
    orders: agents[v].journal.orders().slice(-12).map((o) => ({ orderId: o.orderId, kind: o.kind, nonce: o.nonce, state: o.state,
      history: o.history.map((h) => h.type), hash: o.hash, minedHash: o.minedHash })),
  });
  const p = position(agents.guarded);
  return { explorer: EXPLORER, price: session.price, ema: strategy.ema, settings: strategy.settings, decision: session.lastDecision,
    position: { ...p, value: p.qtyWhsk * (session.price ?? 0) }, agents: { naive: view('naive'), guarded: view('guarded') },
    compares: session.compares.slice(-5), log: logs.slice(-40), chatMode: llmEnabled ? 'claude' : 'rules' };
}

const html = () => readFileSync(new URL('../public/index.html', import.meta.url));
http.createServer(async (req, res) => {
  const json = (o, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? v.toString() : v))); };
  try {
    if (req.method === 'GET' && req.url === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html()); }
    if (req.url === '/api/state') return json(await state());
    // POSTs must be JSON. A plain cross-site form cannot send this content
    // type without a CORS preflight, which this server never answers.
    if (req.method !== 'POST' || !(req.headers['content-type'] ?? '').startsWith('application/json')) return json({ error: 'POST application/json only' }, 415);
    let body = '';
    for await (const c of req) body += c;
    const b = body ? JSON.parse(body) : {};
    if (req.url === '/api/chat') { say('you', b.text); const reply = await chat(b.text ?? ''); say('Once', reply); return json({ reply }); }
    if (req.url === '/api/compare') { compare(b).catch((e) => say('demo', `error: ${e.message}`)); return json({ ok: true }); }
    json({ error: 'not found' }, 404);
  } catch (e) { json({ error: e.message }, 500); }
}).listen(PORT, '127.0.0.1', () => console.log(`dashboard http://localhost:${PORT}`));
