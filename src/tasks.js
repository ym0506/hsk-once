// The agent's to-do list ("hold one lot for trial X"). It is persisted for
// every variant: an agent that restarts still knows what it was asked to do.
// What differs between variants is whether the *orders* it sent are persisted.
import { appendFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class TaskList {
  constructor(file) {
    this.file = file;
    mkdirSync(dirname(file), { recursive: true });
  }
  #events() {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  }
  add(task) { appendFileSync(this.file, JSON.stringify({ type: 'ADD', ...task }) + '\n'); }
  ack(taskId) { appendFileSync(this.file, JSON.stringify({ type: 'ACK', taskId }) + '\n'); }
  pending(trialId) {
    const ev = this.#events();
    const acked = new Set(ev.filter((e) => e.type === 'ACK').map((e) => e.taskId));
    return ev.filter((e) => e.type === 'ADD' && !acked.has(e.taskId) && (!trialId || e.trialId === trialId));
  }
}
