import { createPublicClient, http, keccak256 } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { readFileSync } from 'node:fs';
import { hskTestnet, UPSTREAM_RPC } from './config.js';

export function client(rpcUrl = UPSTREAM_RPC, timeout = 10_000) {
  return createPublicClient({
    chain: hskTestnet,
    transport: http(rpcUrl, { timeout, retryCount: 0 }),
  });
}

export function loadAccount(name) {
  const wallets = JSON.parse(readFileSync(new URL('../.wallets.json', import.meta.url), 'utf8'));
  if (!wallets[name]) throw new Error(`no wallet named ${name}`);
  return privateKeyToAccount(wallets[name].privateKey);
}

export function walletAddresses() {
  const wallets = JSON.parse(readFileSync(new URL('../.wallets.json', import.meta.url), 'utf8'));
  return Object.fromEntries(Object.entries(wallets).map(([k, v]) => [k, v.address]));
}

export const txHash = (raw) => keccak256(raw);

// Sends a signed transaction. Returns the hash or throws. A thrown error does
// NOT mean the transaction was not broadcast: that is the whole point.
export async function sendRaw(pc, raw) {
  return pc.request({ method: 'eth_sendRawTransaction', params: [raw] });
}

// Errors a node returns when it already has (or already mined) this nonce.
export function isKnownNonceError(err) {
  const m = String(err?.details ?? err?.shortMessage ?? err?.message ?? err).toLowerCase();
  return m.includes('already known') || m.includes('nonce too low') || m.includes('known transaction')
    || m.includes('replacement transaction underpriced');
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
