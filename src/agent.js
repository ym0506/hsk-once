import { decodeEventLog } from 'viem';
import { client, sendRaw, txHash, isKnownNonceError, sleep } from './chain.js';
import { DiskJournal, MemoryJournal } from './journal.js';
import { TaskList } from './tasks.js';
import { quote, buildSwapCall, minOut } from './swap.js';
import { DEX, ORDER } from './config.js';
import { poolAbi } from './abi.js';

// Three execution layers under the same decision policy.
export const VARIANTS = {
  naive: {
    label: 'Naive retry',
    // On a send error, build a new transaction (fresh nonce from the node) and
    // send it again. Order records live in memory. No gate on new decisions.
    resend: 'resign', journal: 'memory', gate: false, giveUpMs: 6000,
  },
  rebroadcast: {
    label: 'Rebroadcast only',
    // On a send error, send the same signed bytes again (same hash, same
    // nonce). Order records live in memory. No gate on new decisions.
    resend: 'rebroadcast', journal: 'memory', gate: false, giveUpMs: 6000,
  },
  guarded: {
    label: 'Once',
    // Signed bytes and hash are fsynced to disk before sending. An order whose
    // outcome is unknown blocks every new decision until the chain answers.
    resend: 'rebroadcast', journal: 'disk', gate: true, giveUpMs: Infinity,
  },
};

const CANCEL_AFTER_BLOCKS = 20n; // ~40 s on HSK testnet (2 s blocks)

export class Agent {
  constructor({ variant, account, rpcUrl, runDir, log = () => {}, pc = null }) {
    this.name = variant;
    this.cfg = VARIANTS[variant];
    this.account = account;
    this.pc = pc ?? client(rpcUrl, ORDER.sendTimeoutMs);
    this.journal = this.cfg.journal === 'disk' ? new DiskJournal(`${runDir}/journal.jsonl`) : new MemoryJournal();
    this.tasks = new TaskList(`${runDir}/tasks.jsonl`);
    this.log = log;
  }

  filledFor(taskId) {
    return this.journal.orders().filter((o) => o.taskId === taskId && o.state === 'CONFIRMED' && o.filled).length;
  }

  unknownFor(taskId) {
    return this.journal.open((o) => o.taskId === taskId);
  }

  // One decision cycle. Policy: every pending task wants exactly one filled lot.
  async cycle({ trialId, crashAfterSend = false } = {}) {
    if (this.cfg.gate) {
      for (const o of this.journal.open()) await this.resolve(o.orderId, { maxWaitMs: 15_000 });
      const still = this.journal.open();
      if (still.length) {
        this.log(`hold: ${still.length} order(s) with unknown outcome, no new orders`);
        return { action: 'hold', unknown: still.map((o) => o.orderId) };
      }
    }
    for (const task of this.tasks.pending(trialId)) {
      if (this.filledFor(task.taskId) >= 1) {
        this.tasks.ack(task.taskId);
        this.log(`task ${task.taskId}: already filled, ack`);
        continue;
      }
      const r = await this.placeOrder(task, { crashAfterSend });
      if (r.filled) this.tasks.ack(task.taskId);
      return { action: 'order', ...r };
    }
    return { action: 'idle' };
  }

  async signSwap(task) {
    const side = task.kind === 'sell' ? 'sell' : 'buy';
    const amountIn = BigInt(task.amountIn);
    const q = await quote(this.pc, side, amountIn);
    const block = await this.pc.getBlock();
    const deadline = block.timestamp + ORDER.deadlineSec;
    const data = buildSwapCall({ side, recipient: this.account.address, amountIn, amountOutMinimum: minOut(q), deadline });
    let nonce = await this.pc.getTransactionCount({ address: this.account.address, blockTag: 'pending' });
    if (this.cfg.journal === 'disk') {
      // A lagging node can report an old nonce. Every nonce in the disk journal
      // has been (or will be) consumed, so never go below the highest one + 1.
      const used = this.journal.orders().map((o) => o.nonce).filter((n) => n !== undefined).map(Number);
      if (used.length) nonce = Math.max(nonce, Math.max(...used) + 1);
    }
    const gas = (await this.pc.estimateGas({ account: this.account.address, to: DEX.swapRouter02, data })) * 12n / 10n;
    const maxPriorityFeePerGas = ORDER.priorityFeeWei;
    const maxFeePerGas = (block.baseFeePerGas ?? 0n) * 2n + maxPriorityFeePerGas;
    const raw = await this.account.signTransaction({
      chainId: 133, type: 'eip1559', to: DEX.swapRouter02, data, value: 0n,
      nonce, gas, maxFeePerGas, maxPriorityFeePerGas,
    });
    return { raw, hash: txHash(raw), nonce, gas: gas.toString(), maxFeePerGas: maxFeePerGas.toString(),
      maxPriorityFeePerGas: maxPriorityFeePerGas.toString(), sentAtBlock: block.number.toString(),
      side, quote: q.toString(), deadline: deadline.toString() };
  }

  async placeOrder(task, { crashAfterSend = false, attempt = 1 } = {}) {
    // Order ids are unique per journal: <task>#<n>, n counting every order
    // this process (or, for the disk journal, any process) made for the task.
    const n = this.journal.orders().filter((o) => o.taskId === task.taskId).length + 1;
    const orderId = `${task.taskId}#${n}`;
    this.journal.append(orderId, 'INTENT', { taskId: task.taskId, trialId: task.trialId, kind: task.kind ?? 'buy', amountIn: task.amountIn, note: task.note });
    const signed = await this.signSwap(task);
    // Written (and for the disk journal, fsynced) BEFORE the bytes leave.
    this.journal.append(orderId, 'SIGNED', signed);
    let sendError = null;
    try {
      await sendRaw(this.pc, signed.raw);
      this.journal.append(orderId, 'SENT');
    } catch (err) {
      sendError = err;
      this.journal.append(orderId, 'SEND_ERROR', { error: String(err.shortMessage ?? err.message).slice(0, 160) });
    }
    if (crashAfterSend) {
      this.log(`crash injected after send of ${orderId}`);
      process.exit(137);
    }
    if (sendError) {
      this.log(`${orderId}: send error (${sendError.name}: ${String(sendError.details ?? sendError.shortMessage ?? '').slice(0, 60)}), outcome unknown`);
      if (this.cfg.resend === 'resign') {
        // Typical retry wrapper (up to 3 attempts): treat the error as "not
        // sent" and try again with a freshly built transaction.
        this.journal.append(orderId, 'GAVE_UP', { filled: false, reason: 'send error, retrying with a new tx' });
        if (attempt < 3) return this.placeOrder(task, { attempt: attempt + 1 });
        return { orderId, filled: false, state: 'GAVE_UP' };
      }
      try { await sendRaw(this.pc, signed.raw); } catch (e) { if (!isKnownNonceError(e)) this.log(`${orderId}: rebroadcast error ${e.shortMessage ?? e.message}`); }
      this.journal.append(orderId, 'REBROADCAST');
    }
    const waitMs = this.cfg.giveUpMs === Infinity ? 8000 : this.cfg.giveUpMs;
    return this.resolve(orderId, { maxWaitMs: waitMs });
  }

  async receipt(hash) {
    try { return await this.pc.getTransactionReceipt({ hash }); } catch { return null; }
  }

  // Ask the chain what happened. Only a receipt ends an order.
  async resolve(orderId, { maxWaitMs }) {
    const until = Date.now() + maxWaitMs;
    let lastRebroadcast = Date.now();
    while (Date.now() < until) {
      const o = this.journal.order(orderId);
      for (const h of [o.hash, o.cancelHash].filter(Boolean)) {
        const r = await this.receipt(h);
        if (!r) continue;
        if (h === o.cancelHash) {
          this.journal.append(orderId, 'CANCELLED', { filled: false, block: r.blockNumber.toString(), minedHash: h });
          return { orderId, filled: false, state: 'CANCELLED' };
        }
        if (r.status !== 'success') {
          this.journal.append(orderId, 'REVERTED', { filled: false, block: r.blockNumber.toString(), minedHash: h });
          return { orderId, filled: false, state: 'REVERTED' };
        }
        const out = this.amountOut(r);
        this.journal.append(orderId, 'CONFIRMED', { filled: true, block: r.blockNumber.toString(), minedHash: h, amountOut: out });
        this.log(`${orderId}: confirmed in block ${r.blockNumber}`);
        return { orderId, filled: true, state: 'CONFIRMED', hash: h };
      }
      if (this.cfg.gate) {
        if (Date.now() - lastRebroadcast > 4000) {
          lastRebroadcast = Date.now();
          try { await sendRaw(this.pc, o.raw); } catch { /* known nonce / already known */ }
          if (o.cancelRaw) { try { await sendRaw(this.pc, o.cancelRaw); } catch { /* same */ } }
        }
        if (!o.cancelHash) await this.maybeCancel(o);
      }
      await sleep(1000);
    }
    if (this.cfg.giveUpMs !== Infinity) {
      this.journal.append(orderId, 'GAVE_UP', { filled: false, reason: `no receipt after ${maxWaitMs} ms` });
      this.log(`${orderId}: no receipt, treating as not filled`);
      return { orderId, filled: false, state: 'GAVE_UP' };
    }
    if (this.journal.order(orderId).state !== 'UNKNOWN') this.journal.append(orderId, 'UNKNOWN');
    this.log(`${orderId}: still unknown, holding`);
    return { orderId, filled: false, state: 'UNKNOWN' };
  }

  // If the order has been pending for a long time and its nonce is still free,
  // send a 0-value self-transfer with the same nonce and higher fees. At most
  // one of the two can be mined, so the outcome becomes knowable.
  async maybeCancel(o) {
    const head = await this.pc.getBlockNumber().catch(() => null);
    if (head === null || head - BigInt(o.sentAtBlock) < CANCEL_AFTER_BLOCKS) return;
    const mined = await this.pc.getTransactionCount({ address: this.account.address, blockTag: 'latest' }).catch(() => null);
    if (mined === null || mined > o.nonce) return; // nonce already used: wait for the receipt
    const bump = (x) => (BigInt(x) * 13n) / 10n + 1n;
    const raw = await this.account.signTransaction({
      chainId: 133, type: 'eip1559', to: this.account.address, value: 0n, data: '0x', nonce: o.nonce, gas: 21000n,
      maxFeePerGas: bump(o.maxFeePerGas), maxPriorityFeePerGas: bump(o.maxPriorityFeePerGas),
    });
    this.journal.append(o.orderId, 'CANCEL_SIGNED', { cancelHash: txHash(raw), cancelRaw: raw });
    try { await sendRaw(this.pc, raw); } catch (e) { this.log(`${o.orderId}: cancel send error ${e.shortMessage ?? e.message}`); }
    this.log(`${o.orderId}: pending ${head - BigInt(o.sentAtBlock)} blocks, sent same-nonce cancel`);
  }

  amountOut(receipt) {
    for (const lg of receipt.logs) {
      if (lg.address.toLowerCase() !== DEX.pool.toLowerCase()) continue;
      try {
        const ev = decodeEventLog({ abi: poolAbi, data: lg.data, topics: lg.topics });
        if (ev.eventName === 'Swap' && ev.args.recipient.toLowerCase() === this.account.address.toLowerCase()) {
          const a0 = ev.args.amount0, a1 = ev.args.amount1;
          return (a0 < 0n ? -a0 : -a1).toString();
        }
      } catch { /* other event */ }
    }
    return null;
  }
}
