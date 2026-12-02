# Once

An AI trading agent on HSKSwap that waits instead of buying again when it can't tell whether its last order went through.

HSK Chain Horizon Hackathon (Seoul), Track 1: AI Agent Trading. Runs on HSK Chain testnet (chain 133).

## The problem

A trading agent sends a swap and the RPC call times out. Was the swap broadcast? Mined? Lost? The agent can't tell.

The naive agent in this repo does what a lot of retry code does: it takes the error to mean "not sent" and tries again. The retry is a new transaction with the next nonce. If the first one had gone out, both execute. The agent's own records say one buy, the pool shows two, and from then on its stop-loss and position limit work from the wrong number. A vault that caps the size of each position won't flag it either, as long as each buy is under the cap.

Two other ways to hit the same bug: the process crashes right after sending and restarts with "buy" still on its task list, or the agent checks its position on a node that is a few blocks behind and buys again.

## What Once does

The strategy is a plain EMA dip-buyer. Most of the code is about sending orders.

1. Before a transaction leaves the process, its signed bytes, hash and nonce go into a journal on disk (fsync).
2. If the send call fails, Once sends the same signed bytes again. Only one transaction per nonce can be mined, so the repeat can't become a second buy.
3. An order with no receipt is UNKNOWN. While any order is UNKNOWN, Once places no new order, whether the strategy or the chat asks for one. Only a receipt closes an order.
4. A lagging node can report an old nonce after a restart. Signing with it would make a second, different transaction for a nonce that's already taken. So Once never signs below (highest nonce in its journal) + 1. I added this after the lagging-node test showed the problem. The public testnet RPC also did it once after a crash restart.

Swaps go through `SwapRouter02.multicall(deadline, [exactInputSingle(...)])` with `amountOutMinimum` set 1% under a QuoterV2 quote.

There is also a cancel path. If an order is still pending after 20 blocks and its nonce is free, Once sends a 0-value transfer to itself with the same nonce and higher fees. Once either the original or the cancel is mined, the order's outcome is known. It's built but not in the measured table below (see Limits).

Relayers and brokers already work this way. Brokers put a client order id on every order; on an EVM chain the account nonce can do that job. I put it in a trading agent and counted duplicates with and without it.

## Measured on HSK testnet

`scripts/trials.js` gives three agents the same task (buy one lot with 0.5 tUSDT) and injects one fault through a local RPC proxy. Then it counts each wallet's buys from the pool's `Swap` events, from the block where the run started until 6 s after the agent process exits. The agents share the task list, the swap code and the signing code. They differ in how they send orders and what they do without a receipt:

| Agent | On a send error | No receipt yet | Order records | New orders while an outcome is unknown |
|---|---|---|---|---|
| Naive retry | signs a new transaction (new nonce), up to 3 tries | gives up after 6 s, counts it as not filled | memory | allowed |
| Rebroadcast only | sends the same signed bytes once more | gives up after 6 s, counts it as not filled | memory | allowed |
| Once | sends the same signed bytes, then again every 4 s | keeps waiting (UNKNOWN) | disk, fsynced before send | blocked |

Naive retry stands for retry code that treats an error as "not sent". It is the weakest of the three on purpose. None of the three re-checks its token balance before acting on a task. An agent that did would avoid some of these duplicates; I didn't measure one.

Faults:

- **lost-response**: the proxy forwards `eth_sendRawTransaction` to the node, so the transaction is broadcast, but drops the answer.
- **crash-restart**: the agent process exits right after sending. A new process starts with the same task list. The two agents that keep orders in memory forget the order they sent.
- **lagging-rpc**: the answer is dropped, and for 10 seconds the proxy answers like a node a few blocks behind (no receipt, old nonce). 10 s is longer than the 6 s the first two agents wait, so they give up before the node catches up.

10 runs per cell, December 2, 2026. Each cell: runs with a duplicate buy (buys on-chain / buys the agent believes it made).

| Fault | Naive retry | Rebroadcast only | Once |
|---|---|---|---|
| none | 0 of 10 (10 / 10) | 0 of 10 (10 / 10) | 0 of 10 (10 / 10) |
| lost-response | 10 of 10 (20 / 10) | 0 of 10 (10 / 10) | 0 of 10 (10 / 10) |
| crash-restart | 10 of 10 (20 / 10) | 10 of 10 (20 / 10) | 0 of 10 (10 / 10) |
| lagging-rpc | 10 of 10 (20 / 10) | 10 of 10 (20 / 10) | 0 of 10 (10 / 10) |

One example per fault, trial 1:

- lost-response: Naive retry [0x8be3079d…](https://testnet-explorer.hskchain.net/tx/0x8be3079de92519c2c82e42f0ca75ff44cde97d238a78cbb2cda2f618085de9b0) [0xcfed7bc3…](https://testnet-explorer.hskchain.net/tx/0xcfed7bc3d238be443d7d64c0521f406f67cbd4c70179888e3ff1fd036f543c5a); Rebroadcast only [0x481027dc…](https://testnet-explorer.hskchain.net/tx/0x481027dc8f5f931ddea3a5545cc9baf86e594462708514485868eb9325754add); Once [0x2e41e0dd…](https://testnet-explorer.hskchain.net/tx/0x2e41e0dd7d9de0291f52e5bbc588e1885c3176ea20a0a0db27bed2fedbd107a5)
- crash-restart: Naive retry [0xd57a36e1…](https://testnet-explorer.hskchain.net/tx/0xd57a36e1b3b84071ba657729d3ec6cbd9f70abd076c3c9ca5a6218dc0a67b746) [0x3766e16f…](https://testnet-explorer.hskchain.net/tx/0x3766e16f6da32a13cfaeecba5dd6ef282aa3e61bd9498179cfcdce2914ed2d4a); Rebroadcast only [0x742c887a…](https://testnet-explorer.hskchain.net/tx/0x742c887a81191a61767a97a979fa8855028eb755284f5a01960d11c6d7514de6) [0x475f9485…](https://testnet-explorer.hskchain.net/tx/0x475f9485c2c188d972fc460fabad625936d2b3f757f081b17b22bc8a1ab1e4ad); Once [0xeba657bc…](https://testnet-explorer.hskchain.net/tx/0xeba657bc52c992bb71f54c51120399a98f7a0a540ec4560447eacc980f9639fe)
- lagging-rpc: Naive retry [0x32c8c005…](https://testnet-explorer.hskchain.net/tx/0x32c8c00520098e36e6cdd3f5ee13ae731bde0d755523acc4c27fe75169539c72) [0x0cc6d91c…](https://testnet-explorer.hskchain.net/tx/0x0cc6d91c6f3d23d6070c9e88bd68ce585b5f3cc1d0479b4a31778b45c7527da5); Rebroadcast only [0xb5c6c158…](https://testnet-explorer.hskchain.net/tx/0xb5c6c1585d8440045381655aacf1f8a4de50faa6f7d70754c830edc66ac53ada) [0xdff11f95…](https://testnet-explorer.hskchain.net/tx/0xdff11f95085bc39d335db7bfc0c76c27580c98636eb14be7272e2977d7555815); Once [0xb5cd9e76…](https://testnet-explorer.hskchain.net/tx/0xb5cd9e76bf8220d714ffcd1ce1773f591a617d4df6629f95d2509f458c6e849c)

As a cross-check I re-read every `Swap` event for the three wallets over the whole run (blocks 36507052 to 36507531): 70, 60 and 40 buys, the same transactions as in `results.json`, none missed and none extra.

The fault is injected every run, so these counts say what happens after a fault, not how often one happens.

`runs/main/results.json` has the transaction hashes for every run. Look any of them up on the [testnet explorer](https://testnet-explorer.hskchain.net).

## Dashboard

`npm run dashboard` opens a local page with the naive agent and Once side by side. "Send" gives both the same buy under the fault you pick, then shows how many buys landed for each, with explorer links.

The chat on the right controls Once: `status`, `orders`, `why <orderId>`, `buy 0.5`, `sell`, `size 0.5`, `stop-loss 4%`, `take-profit 3%`, `max 2`, `every 10s`, `risk low|medium|high`, `auto on|off`. Chat commands go through the same executor as the strategy. A buy is refused while an order is UNKNOWN or another order is still in progress, and when it would pass the max position.

With `ANTHROPIC_API_KEY` set (shell or `.env`), Claude reads each chat message and picks one action from that list, plus a short reply. The server runs the action and prints the executor's result under the reply. Claude gets the message, a status summary and the last 8 orders (state and short hash), nothing else. Its pick goes through the same checks as a typed command. Without a key the chat takes fixed commands only. `ONCE_MODEL` changes the model.

The strategy: a 20-sample EMA of the pool price, buy when the price drops a set percentage under it, stop-loss and take-profit against the session's average entry.

## Run it

Node 22.

```bash
npm install
node scripts/create-wallets.js   # throwaway testnet wallets, prints addresses only
# fund the "funder" address from the HSK testnet faucet, then:
node scripts/setup.js            # moves gas to the agent wallets, claims tUSDT, approves the router
npm test
node scripts/trials.js --n=10    # fault-injection trials
npm run dashboard                # http://localhost:8700
```

## Contracts used (HSK testnet)

| | Address |
|---|---|
| HSKSwap factory | `0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0` |
| SwapRouter02 | `0xa6914E66690c6794244B5f66a09eAEbf66254237` |
| QuoterV2 | `0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC` |
| tWHSK/tUSDT pool (0.3%) | `0x840fa6e439F52cEa60dABec8BBB820DE80dDb542` |

I found these addresses in other teams' public READMEs, then checked them on-chain: each has code, the pool's `factory()` returns the factory above, and the token symbols match.

## Limits

- Testnet only. Liquidity providers set testnet prices, so P&L numbers here mean nothing.
- The faults come from a proxy. The transactions and the counts are real.
- The cancel path isn't measured. With 2-second blocks and little traffic I couldn't get a swap to stay pending for 20 blocks.
- One wallet, one executor. Several processes sharing one wallet would need more than this, for example an order id stored in a contract.
- No contract of its own yet, so nothing is deployed to mainnet.
