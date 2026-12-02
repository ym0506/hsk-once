import { encodeFunctionData } from 'viem';
import { DEX, ORDER } from './config.js';
import { routerAbi, quoterAbi, poolAbi } from './abi.js';

export const SIDES = {
  buy: { tokenIn: DEX.tUSDT, tokenOut: DEX.tWHSK },   // spend tUSDT, get tWHSK
  sell: { tokenIn: DEX.tWHSK, tokenOut: DEX.tUSDT },  // spend tWHSK, get tUSDT
};

// Quote on the 0.3% pool through QuoterV2 (eth_call, no gas).
export async function quote(pc, side, amountIn) {
  const { tokenIn, tokenOut } = SIDES[side];
  const { result } = await pc.simulateContract({
    address: DEX.quoterV2,
    abi: quoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [{ tokenIn: tokenIn.address, tokenOut: tokenOut.address, amountIn, fee: DEX.fee, sqrtPriceLimitX96: 0n }],
  });
  return result[0];
}
export const quoteBuy = (pc, amountIn) => quote(pc, 'buy', amountIn);

// Calldata for SwapRouter02.multicall(deadline, [exactInputSingle(...)]).
// The deadline lives in multicall because this router's exactInputSingle
// struct has no deadline field.
export function buildSwapCall({ side = 'buy', recipient, amountIn, amountOutMinimum, deadline }) {
  const { tokenIn, tokenOut } = SIDES[side];
  const inner = encodeFunctionData({
    abi: routerAbi,
    functionName: 'exactInputSingle',
    args: [{
      tokenIn: tokenIn.address,
      tokenOut: tokenOut.address,
      fee: DEX.fee,
      recipient,
      amountIn,
      amountOutMinimum,
      sqrtPriceLimitX96: 0n,
    }],
  });
  return encodeFunctionData({ abi: routerAbi, functionName: 'multicall', args: [deadline, [inner]] });
}
export const buildBuyCall = (o) => buildSwapCall({ ...o, side: 'buy' });

export function minOut(quote) {
  return (quote * (10_000n - ORDER.slippageBps)) / 10_000n;
}

// Price of 1 tWHSK in tUSDT from slot0 (float, display only).
export async function spotPrice(pc) {
  const [sqrtPriceX96] = await pc.readContract({ address: DEX.pool, abi: poolAbi, functionName: 'slot0' });
  const token0 = await pc.readContract({ address: DEX.pool, abi: poolAbi, functionName: 'token0' });
  const p = Number(sqrtPriceX96) / 2 ** 96;
  const raw = p * p; // token1 per token0, raw units
  const whskIs0 = token0.toLowerCase() === DEX.tWHSK.address.toLowerCase();
  const scale = 10 ** (DEX.tWHSK.decimals - DEX.tUSDT.decimals);
  return whskIs0 ? raw * scale : 1 / (raw / scale);
}
