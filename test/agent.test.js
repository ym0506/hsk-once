// The agents against a fake node: every send times out, no receipt ever shows up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Agent } from '../src/agent.js';

function fakeNode() {
  const node = { sends: 0 };
  node.pc = {
    request: async ({ method }) => { if (method === 'eth_sendRawTransaction') { node.sends += 1; throw new Error('timeout'); } },
    getTransactionReceipt: async () => null,
    getBlockNumber: async () => 100n,
    getTransactionCount: async () => 0,
  };
  return node;
}

function makeAgent(variant, node) {
  const dir = mkdtempSync(join(tmpdir(), 'once-agent-'));
  const a = new Agent({ variant, account: { address: '0x0000000000000000000000000000000000000001' }, runDir: dir, pc: node.pc });
  let n = 0;
  a.signSwap = async () => { n += 1; return { raw: `0x${n}`, hash: `0xh${n}`, nonce: n, sentAtBlock: '100', maxFeePerGas: '1', maxPriorityFeePerGas: '1' }; };
  a.cfg = { ...a.cfg, giveUpMs: a.cfg.giveUpMs === Infinity ? Infinity : 50 };
  a.signed = () => n;
  return a;
}

test('Once places no second order while the first one is unknown', { timeout: 60_000 }, async () => {
  const node = fakeNode();
  const a = makeAgent('guarded', node);
  a.tasks.add({ taskId: 't1', trialId: 'x', kind: 'buy', amountIn: '1' });
  const r1 = await a.cycle({ trialId: 'x' });
  assert.equal(r1.state, 'UNKNOWN');
  a.tasks.add({ taskId: 't2', trialId: 'x', kind: 'buy', amountIn: '1' });
  const r2 = await a.cycle({ trialId: 'x' });
  assert.equal(r2.action, 'hold');
  assert.equal(a.signed(), 1, 'only one transaction was ever signed');
});

test('naive retry signs a new transaction after a timeout', { timeout: 30_000 }, async () => {
  const node = fakeNode();
  const a = makeAgent('naive', node);
  a.tasks.add({ taskId: 't1', trialId: 'x', kind: 'buy', amountIn: '1' });
  await a.cycle({ trialId: 'x' });
  assert.equal(a.signed(), 3, 'three different transactions for one task');
});
