// Funds the three agent wallets from the funder (testnet HSK), claims test
// tUSDT from the token's faucet(), and approves SwapRouter02. Testnet only.
import { encodeFunctionData, formatEther, formatUnits, parseEther, maxUint256 } from 'viem';
import { client, loadAccount, sendRaw, sleep } from '../src/chain.js';
import { DEX } from '../src/config.js';
import { erc20Abi } from '../src/abi.js';

const pc = client();
const PER_WALLET = parseEther(process.env.PER_WALLET ?? '0.02');

async function send(account, { to, data = '0x', value = 0n }) {
  const nonce = await pc.getTransactionCount({ address: account.address, blockTag: 'pending' });
  const block = await pc.getBlock();
  const gas = (await pc.estimateGas({ account: account.address, to, data, value })) * 13n / 10n;
  const prio = 1_000_000_000n;
  const raw = await account.signTransaction({ chainId: 133, type: 'eip1559', to, data, value, nonce, gas,
    maxPriorityFeePerGas: prio, maxFeePerGas: (block.baseFeePerGas ?? 0n) * 2n + prio });
  const hash = await sendRaw(pc, raw);
  const r = await pc.waitForTransactionReceipt({ hash, timeout: 60_000 });
  if (r.status !== 'success') throw new Error(`tx reverted ${hash}`);
  return hash;
}

const funder = loadAccount('funder');
const fb = await pc.getBalance({ address: funder.address });
console.log('funder', funder.address, formatEther(fb), 'HSK');
for (const name of ['naive', 'rebroadcast', 'guarded']) {
  const acct = loadAccount(name);
  let bal = await pc.getBalance({ address: acct.address });
  if (bal < PER_WALLET / 2n) {
    const h = await send(funder, { to: acct.address, value: PER_WALLET });
    console.log(name, 'funded', formatEther(PER_WALLET), 'HSK', h);
    bal = await pc.getBalance({ address: acct.address });
  }
  let usdt = await pc.readContract({ address: DEX.tUSDT.address, abi: erc20Abi, functionName: 'balanceOf', args: [acct.address] });
  if (usdt < 100_000_000n) {
    const h = await send(acct, { to: DEX.tUSDT.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'faucet' }) });
    usdt = await pc.readContract({ address: DEX.tUSDT.address, abi: erc20Abi, functionName: 'balanceOf', args: [acct.address] });
    console.log(name, 'tUSDT faucet', h);
  }
  const allowance = await pc.readContract({ address: DEX.tUSDT.address, abi: erc20Abi, functionName: 'allowance', args: [acct.address, DEX.swapRouter02] });
  if (allowance < 10n ** 30n) {
    const h = await send(acct, { to: DEX.tUSDT.address, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [DEX.swapRouter02, maxUint256] }) });
    console.log(name, 'approved router', h);
  }
  console.log(name.padEnd(12), acct.address, formatEther(await pc.getBalance({ address: acct.address })), 'HSK', formatUnits(usdt, 6), 'tUSDT');
  await sleep(500);
}
