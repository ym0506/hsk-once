// Turns runs/<run>/results.json into the Markdown table used in the README,
// with one example run per fault linked to the explorer.
// Usage: node scripts/table.js [runDir]
import { readFileSync } from 'node:fs';
import { EXPLORER } from '../src/config.js';

const RUN = process.argv[2] ?? 'runs/main';
const rows = JSON.parse(readFileSync(`${RUN}/results.json`, 'utf8'));
const list = Array.isArray(rows) ? rows : Object.values(rows);
const CONDS = ['none', 'lost-response', 'crash-restart', 'lagging-rpc'];
const VARS = [['naive', 'Naive retry'], ['rebroadcast', 'Rebroadcast only'], ['guarded', 'Once']];

const cell = (rs) => {
  const dup = rs.filter((r) => r.fills > 1).length;
  const landed = rs.reduce((a, r) => a + r.fills, 0);
  const believed = rs.reduce((a, r) => a + (r.believed ?? 0), 0);
  return { dup, n: rs.length, landed, believed };
};

const out = [];
out.push('Runs with a duplicate buy (buys on-chain / buys the agent believes it made):', '');
out.push(`| Fault | ${VARS.map((v) => v[1]).join(' | ')} |`, `|---|${VARS.map(() => '---').join('|')}|`);
for (const c of CONDS) {
  const cells = VARS.map(([v]) => {
    const rs = list.filter((r) => r.cond === c && r.variant === v);
    if (!rs.length) return 'n/a';
    const x = cell(rs);
    return `${x.dup} of ${x.n} (${x.landed} / ${x.believed})`;
  });
  out.push(`| ${c} | ${cells.join(' | ')} |`);
}

const link = (h) => `[${h.slice(0, 10)}…](${EXPLORER}/tx/${h})`;
out.push('', 'One example per fault, trial 1:', '');
for (const c of CONDS.slice(1)) {
  const parts = VARS.map(([v, label]) => {
    const r = list.find((x) => x.cond === c && x.variant === v && x.trial === 1);
    return r ? `${label} ${r.txs.map((t) => link(t.tx)).join(' ')}` : `${label} n/a`;
  });
  out.push(`- ${c}: ${parts.join('; ')}`);
}
console.log(out.join('\n'));
