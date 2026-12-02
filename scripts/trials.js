// Fault-injection trials on HSK testnet.
// Every trial gives each agent the same task ("hold one lot: buy with 0.5 tUSDT"),
// injects one fault, then counts the buys that actually landed on-chain.
//
//   node scripts/trials.js --n=10 [--conds=none,lost-response,crash-restart,lagging-rpc]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { startProxy } from '../src/proxy.js';
import { client, walletAddresses, sleep } from '../src/chain.js';
import { TaskList } from '../src/tasks.js';
import { DEX, EXPLORER } from '../src/config.js';
import { poolAbi } from '../src/abi.js';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const N = Number(args.n ?? 10);
const CONDS = (args.conds ?? 'none,lost-response,crash-restart,lagging-rpc').split(',');
const VARIANT_NAMES = (args.variants ?? 'naive,rebroadcast,guarded').split(',');
const RUN = args.run ?? `runs/${new Date().toISOString().replace(/[:.]/g, '-')}`;
mkdirSync(RUN, { recursive: true });

const PLANS = {
  'none': { plan: {}, crash: false },
  'lost-response': { plan: { dropSendResponses: 1 }, crash: false },
  'crash-restart': { plan: {}, crash: true },
  'lagging-rpc': { plan: { dropSendResponses: 1, lagMs: 10_000 }, crash: false },
};

const pc = client();
const addr = walletAddresses();
const swapEvent = poolAbi.find((x) => x.type === 'event' && x.name === 'Swap');

function runChild({ variant, rpc, trial, cycles, crash }) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ['src/agent-cli.js', `--variant=${variant}`, `--rpc=${rpc}`,
      `--runDir=${RUN}/${variant}`, `--trial=${trial}`, `--cycles=${cycles}`, `--crash=${crash ? 1 : 0}`],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => {
      let summary = null;
      try { summary = JSON.parse(out.trim().split('\n').pop()); } catch { /* crashed */ }
      resolve({ code, summary, log: err.trim().split('\n').filter(Boolean) });
    });
  });
}

async function fillsOnChain(wallet, fromBlock) {
  await sleep(6000); // let anything still in flight land
  const toBlock = await pc.getBlockNumber();
  const logs = await pc.getLogs({ address: DEX.pool, event: swapEvent, args: { recipient: wallet }, fromBlock, toBlock });
  return logs.map((l) => ({ tx: l.transactionHash, block: l.blockNumber.toString() }));
}

async function trial(variant, proxy, cond, i) {
  const trialId = `${cond}-${i}`;
  const { plan, crash } = PLANS[cond];
  const fromBlock = await pc.getBlockNumber();
  new TaskList(`${RUN}/${variant}/tasks.jsonl`).add({ taskId: `${trialId}/buy`, trialId, kind: 'buy', amountIn: '500000' });
  await proxy.setPlan(plan);
  const children = [];
  if (crash) {
    children.push(await runChild({ variant, rpc: proxy.url, trial: trialId, cycles: 1, crash: true }));
    children.push(await runChild({ variant, rpc: proxy.url, trial: trialId, cycles: 3, crash: false }));
  } else {
    children.push(await runChild({ variant, rpc: proxy.url, trial: trialId, cycles: 3, crash: false }));
  }
  await proxy.setPlan({});
  const fills = await fillsOnChain(addr[variant], fromBlock);
  const believed = children.at(-1).summary?.believedFills ?? null;
  const row = { variant, cond, trial: i, fills: fills.length, believed, txs: fills, exitCodes: children.map((c) => c.code), log: children.flatMap((c) => c.log) };
  console.log(`${cond.padEnd(14)} #${String(i).padStart(2)} ${variant.padEnd(12)} on-chain fills=${row.fills} believed=${believed}`);
  return row;
}

const proxies = {};
let port = 8641;
for (const v of VARIANT_NAMES) proxies[v] = await startProxy({ port: port++ });

const resultsFile = `${RUN}/results.json`;
const rows = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : [];
for (const cond of CONDS) {
  for (let i = 1; i <= N; i++) {
    if (rows.some((r) => r.cond === cond && r.trial === i)) continue;
    const batch = await Promise.all(VARIANT_NAMES.map((v) => trial(v, proxies[v], cond, i)));
    rows.push(...batch);
    writeFileSync(resultsFile, JSON.stringify(rows, null, 2));
  }
}
for (const p of Object.values(proxies)) await p.close();

// Summary table: trials with more than one fill = duplicate executions.
const lines = ['| Fault | Agent | Trials | Trials with a duplicate buy | Buys landed | Buys the agent believes |', '|---|---|---|---|---|---|'];
for (const cond of CONDS) for (const v of VARIANT_NAMES) {
  const rs = rows.filter((r) => r.cond === cond && r.variant === v);
  lines.push(`| ${cond} | ${v} | ${rs.length} | ${rs.filter((r) => r.fills > 1).length} | ${rs.reduce((a, r) => a + r.fills, 0)} | ${rs.reduce((a, r) => a + (r.believed ?? 0), 0)} |`);
}
writeFileSync(`${RUN}/summary.md`, lines.join('\n') + `\n\nExplorer: ${EXPLORER}/tx/<hash>\n`);
console.log('\n' + lines.join('\n'));
console.log(`\nresults: ${RUN}/results.json`);
