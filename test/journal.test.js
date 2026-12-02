import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskJournal, MemoryJournal } from '../src/journal.js';

test('disk journal survives a restart; memory journal does not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'once-'));
  const a = new DiskJournal(join(dir, 'j.jsonl'));
  a.append('t1#1', 'INTENT', { taskId: 't1' });
  a.append('t1#1', 'SIGNED', { hash: '0xabc', nonce: 7 });
  const b = new DiskJournal(join(dir, 'j.jsonl')); // "restarted process"
  assert.equal(b.order('t1#1').hash, '0xabc');
  assert.equal(b.open().length, 1);
  const m = new MemoryJournal();
  assert.equal(m.open().length, 0);
});

test('an order stays open until a final state', () => {
  const j = new MemoryJournal();
  j.append('o', 'INTENT', {});
  assert.equal(j.open().length, 0); // intent only: nothing was signed
  j.append('o', 'SIGNED', { hash: '0x1' });
  j.append('o', 'SEND_ERROR', {});
  j.append('o', 'UNKNOWN');
  assert.equal(j.open().length, 1);
  j.append('o', 'CONFIRMED', { filled: true });
  assert.equal(j.open().length, 0);
});
