import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startProxy } from '../src/proxy.js';
import { client } from '../src/chain.js';

test('proxy forwards reads to the testnet node', async () => {
  const p = await startProxy({ port: 8659 });
  try {
    const pc = client(p.url, 5000);
    assert.equal(await pc.getChainId(), 133);
    assert.ok((await pc.getBlockNumber()) > 0n);
  } finally { await p.close(); }
});
