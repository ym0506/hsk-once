// Order journal. Every state change is one JSON line. The disk journal
// fsyncs each line before returning, so a crash right after a send cannot
// lose the signed transaction or its hash.
import { openSync, writeSync, fsyncSync, closeSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const FINAL = new Set(['CONFIRMED', 'REVERTED', 'CANCELLED', 'GAVE_UP']);

function reduce(events) {
  const orders = new Map();
  for (const e of events) {
    const o = orders.get(e.orderId) ?? { orderId: e.orderId, history: [] };
    o.history.push({ ts: e.ts, type: e.type });
    Object.assign(o, e.data ?? {});
    o.state = e.type;
    orders.set(e.orderId, o);
  }
  return orders;
}

class BaseJournal {
  constructor() { this.events = []; }
  append(orderId, type, data = {}) {
    const e = { ts: new Date().toISOString(), orderId, type, data };
    this.events.push(e);
    this.persist(e);
    return e;
  }
  persist() {}
  orders() { return [...reduce(this.events).values()]; }
  order(orderId) { return reduce(this.events).get(orderId); }
  open(filter = () => true) {
    return this.orders().filter((o) => !FINAL.has(o.state) && o.state !== 'INTENT' && filter(o));
  }
}

export class MemoryJournal extends BaseJournal {}

export class DiskJournal extends BaseJournal {
  constructor(file) {
    super();
    this.file = file;
    mkdirSync(dirname(file), { recursive: true });
    if (existsSync(file)) {
      this.events = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    }
  }
  persist(e) {
    const fd = openSync(this.file, 'a');
    try {
      writeSync(fd, JSON.stringify(e) + '\n');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }
}

export { FINAL };
