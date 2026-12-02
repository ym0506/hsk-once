// Creates throwaway TESTNET wallets. Prints addresses only, never keys.
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { existsSync, writeFileSync, chmodSync } from 'node:fs';

const FILE = new URL('../.wallets.json', import.meta.url);
if (existsSync(FILE)) {
  console.error('.wallets.json already exists; refusing to overwrite');
  process.exit(1);
}
const names = ['funder', 'naive', 'rebroadcast', 'guarded'];
const out = {};
for (const n of names) {
  const pk = generatePrivateKey();
  out[n] = { address: privateKeyToAccount(pk).address, privateKey: pk };
}
writeFileSync(FILE, JSON.stringify(out, null, 2), { mode: 0o600 });
chmodSync(FILE, 0o600);
for (const n of names) console.log(n.padEnd(12), out[n].address);
