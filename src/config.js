import 'dotenv/config';
import { defineChain, parseUnits } from 'viem';

// Robinhood Chain mainnet: Arbitrum Orbit L2, gas paid in ETH.
export const CHAIN_ID = 4663;
export const NETWORK = `eip155:${CHAIN_ID}`;

export const robinhood = defineChain({
  id: CHAIN_ID,
  name: 'Robinhood Chain',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com'] } },
  blockExplorers: { default: { name: 'Blockscout', url: 'https://robinhoodchain.blockscout.com' } },
});

// USDG (Global Dollar) on Robinhood Chain, as returned by Stoa's live x402 terms.
// scripts/check.mjs reads name()/decimals() on-chain to confirm it before you pay.
export const USDG = {
  address: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
  decimals: 6,
  domainName: 'Global Dollar',
  domainVersion: '1',
};

export const STOA_API = 'https://stoadex.com/api/v1';

// validBefore must be at most 1 hour ahead (Stoa docs). We use 50 minutes for margin.
export const VALID_FOR_SECONDS = 50 * 60;

export function settings() {
  const max = process.env.MAX_PRICE_USDG || '0.05';
  return {
    rpcUrl: process.env.RPC_URL || 'https://rpc.mainnet.chain.robinhood.com',
    agentKey: process.env.AGENT_PRIVATE_KEY || '',
    relayerKey: process.env.RELAYER_PRIVATE_KEY || '',
    maxPrice: parseUnits(max, USDG.decimals),
    maxPriceText: max,
    send: process.env.SEND === '1',
    llmProvider: (process.env.LLM_PROVIDER || 'groq').toLowerCase(),
    groqKey: process.env.GROQ_API_KEY || '',
    geminiKey: process.env.GEMINI_API_KEY || '',
    llmModel: process.env.LLM_MODEL || '',
    defaultToken: process.env.DEFAULT_TOKEN || '0x13E6993417616De724F2b337D65063f229e96718',
  };
}

export const explorerTx = (hash) => `${robinhood.blockExplorers.default.url}/tx/${hash}`;
export const explorerAddr = (a) => `${robinhood.blockExplorers.default.url}/address/${a}`;
