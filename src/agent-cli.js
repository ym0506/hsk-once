// Runs one agent process: N decision cycles, then prints a JSON summary.
// Used by scripts/trials.js so that a crash really kills the process.
import { Agent } from './agent.js';
import { loadAccount, sleep } from './chain.js';

const args = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const variant = args.variant;
const agent = new Agent({
  variant,
  account: loadAccount(variant),
  rpcUrl: args.rpc,
  runDir: args.runDir,
  log: (m) => console.error(`[${variant}] ${m}`),
});
const cycles = Number(args.cycles ?? 3);
const results = [];
for (let i = 0; i < cycles; i++) {
  results.push(await agent.cycle({ trialId: args.trial, crashAfterSend: args.crash === '1' && i === 0 }));
  if (i < cycles - 1) await sleep(2000);
}
const believed = agent.journal.orders().filter((o) => o.trialId === args.trial && o.state === 'CONFIRMED' && o.filled).length;
console.log(JSON.stringify({ variant, trial: args.trial, believedFills: believed, results }));
