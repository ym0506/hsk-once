import { defineChain } from 'viem';

// Upstream JSON-RPC. Agents never talk to this directly in trials; they go
// through the local fault proxy (src/proxy.js) so faults can be injected.
export const UPSTREAM_RPC = process.env.HSK_RPC ?? 'https://testnet.hsk.xyz';
export const EXPLORER = 'https://testnet-explorer.hskchain.net';

export const hskTestnet = defineChain({
  id: 133,
  name: 'HashKey Chain Testnet',
  nativeCurrency: { name: 'HSK', symbol: 'HSK', decimals: 18 },
  rpcUrls: { default: { http: [UPSTREAM_RPC] } },
  blockExplorers: { default: { name: 'HSK testnet explorer', url: EXPLORER } },
});

// HSKSwap (Uniswap v3 fork) on HSK testnet. Each address was checked on-chain
// on 2026-12-02: code present, pool.factory() == factory, token symbols match.
export const DEX = {
  factory: '0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0',
  swapRouter02: '0xa6914E66690c6794244B5f66a09eAEbf66254237',
  quoterV2: '0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC',
  pool: '0x840fa6e439F52cEa60dABec8BBB820DE80dDb542', // tWHSK/tUSDT, fee 0.3%
  fee: 3000,
  tWHSK: { address: '0x198c3EC5530463290e2F16988Bf6B8006F4C6995', decimals: 18, symbol: 'tWHSK' },
  tUSDT: { address: '0xD57a8171b83E154145f47DcE512786173a9A36ca', decimals: 6, symbol: 'tUSDT' },
};

export const ORDER = {
  slippageBps: 100n,        // amountOutMinimum = quote * (1 - 1%)
  deadlineSec: 60n,         // multicall(deadline, ...) on SwapRouter02
  sendTimeoutMs: 3000,      // how long an agent waits for eth_sendRawTransaction
  priorityFeeWei: 1_000_000_000n,
};
