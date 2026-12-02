import test from 'node:test';
import assert from 'node:assert/strict';
import { toCommand } from '../src/llm.js';

test('Claude choices map onto the same commands as the rule parser', () => {
  assert.deepEqual(toCommand({ action: 'buy', arg: '0.5' }), { action: 'buy', sizeUsdt: 0.5 });
  assert.deepEqual(toCommand({ action: 'buy', arg: '' }), { action: 'buy' });
  assert.deepEqual(toCommand({ action: 'set_stop_loss', arg: '3%' }), { action: 'set', key: 'stopLossPct', value: 3 });
  assert.deepEqual(toCommand({ action: 'set_interval', arg: '1' }), { action: 'set', key: 'intervalSec', value: 2 });
  assert.deepEqual(toCommand({ action: 'risk', arg: 'reckless' }), { action: 'unknown' });
  assert.deepEqual(toCommand({ action: 'set_max', arg: 'lots' }), { action: 'unknown' });
  assert.deepEqual(toCommand({ action: 'transfer_all', arg: '0xabc' }), { action: 'none' });
});
