// Local JSON-RPC proxy in front of the real HSK testnet node. It forwards
// everything, and can inject two faults that happen with real RPC providers:
//
//  dropSendResponses: n  The next n eth_sendRawTransaction calls ARE forwarded
//                        to the node (the transaction is broadcast), but the
//                        caller never gets an answer and times out.
//  lagMs: ms             After a dropped send, for ms milliseconds the proxy
//                        behaves like a node that is a few blocks behind:
//                        receipts come back null and the sender's nonce is the
//                        value from before the send.
import http from 'node:http';
import { recoverTransactionAddress } from 'viem';
import { UPSTREAM_RPC } from './config.js';

async function upstream(body) {
  const res = await fetch(UPSTREAM_RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json();
}

export function startProxy({ port }) {
  let plan = { dropSendResponses: 0, lagMs: 0 };
  let lag = null; // { until, sender, staleNonceHex }
  const stats = { forwarded: 0, droppedSends: 0, laggedReads: 0 };

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.url === '/__plan') {
      plan = { dropSendResponses: 0, lagMs: 0, ...JSON.parse(raw || '{}') };
      lag = null;
      res.end(JSON.stringify({ ok: true, plan }));
      return;
    }
    if (req.url === '/__stats') { res.end(JSON.stringify(stats)); return; }
    const msg = JSON.parse(raw);
    const reply = (obj) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
    const lagging = lag && Date.now() < lag.until;

    if (!Array.isArray(msg) && msg.method === 'eth_sendRawTransaction' && plan.dropSendResponses > 0) {
      plan.dropSendResponses -= 1;
      stats.droppedSends += 1;
      if (plan.lagMs > 0) {
        const sender = await recoverTransactionAddress({ serializedTransaction: msg.params[0] });
        const n = await upstream({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionCount', params: [sender, 'latest'] });
        lag = { until: Date.now() + plan.lagMs, sender: sender.toLowerCase(), staleNonceHex: n.result };
      }
      await upstream(msg); // the transaction really goes out
      setTimeout(() => res.destroy(), 3500); // ...but the caller hears nothing
      return;
    }
    if (lagging && !Array.isArray(msg)) {
      if (msg.method === 'eth_getTransactionReceipt') { stats.laggedReads += 1; return reply({ jsonrpc: '2.0', id: msg.id, result: null }); }
      if (msg.method === 'eth_getTransactionCount' && String(msg.params[0]).toLowerCase() === lag.sender) {
        stats.laggedReads += 1;
        return reply({ jsonrpc: '2.0', id: msg.id, result: lag.staleNonceHex });
      }
    }
    stats.forwarded += 1;
    try { reply(await upstream(msg)); } catch (e) { res.statusCode = 502; res.end(String(e)); }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${port}`,
    async setPlan(p) { await fetch(`http://127.0.0.1:${port}/__plan`, { method: 'POST', body: JSON.stringify(p) }); },
    async stats() { return (await fetch(`http://127.0.0.1:${port}/__stats`)).json(); },
    close: () => new Promise((r) => server.close(r)),
  })));
}
