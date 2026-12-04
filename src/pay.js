// EIP-3009 gasless payment: the AGENT signs, the RELAYER submits and pays gas.
import {
  createPublicClient, createWalletClient, http, parseAbi, parseSignature,
  getAddress, formatUnits, formatEther, parseEventLogs,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { robinhood, USDG, VALID_FOR_SECONDS } from './config.js';

export const USDG_ABI = parseAbi([
  'function name() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
  'function authorizationState(address authorizer, bytes32 nonce) view returns (bool)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, uint8 v, bytes32 r, bytes32 s)',
  'function transferWithAuthorization(address from, address to, uint256 value, uint256 validAfter, uint256 validBefore, bytes32 nonce, bytes signature)',
  'event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
]);

export const TRANSFER_WITH_AUTHORIZATION_TYPES = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' },
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' },
    { name: 'nonce', type: 'bytes32' },
  ],
};

export const usdgDomain = () => ({
  name: USDG.domainName,
  version: USDG.domainVersion,
  chainId: robinhood.id,
  verifyingContract: getAddress(USDG.address),
});

const normKey = (k) => (k.startsWith('0x') ? k : `0x${k}`);

export function makeClients({ rpcUrl, agentKey, relayerKey }) {
  const transport = http(rpcUrl, { retryCount: 3, retryDelay: 600 });
  const publicClient = createPublicClient({ chain: robinhood, transport });
  const agent = agentKey ? privateKeyToAccount(normKey(agentKey)) : undefined;
  const relayer = relayerKey ? privateKeyToAccount(normKey(relayerKey)) : undefined;
  const agentWallet = agent && createWalletClient({ account: agent, chain: robinhood, transport });
  const relayerWallet = relayer && createWalletClient({ account: relayer, chain: robinhood, transport });
  if (agent && relayer && agent.address === relayer.address) {
    throw new Error('AGENT and RELAYER must be two different wallets (otherwise it is not gasless for the payer).');
  }
  return { publicClient, agent, relayer, agentWallet, relayerWallet };
}

/** Agent signs TransferWithAuthorization. Off-chain, free, no gas. */
export async function signAuthorization({ agentWallet, agent }, terms, now = Math.floor(Date.now() / 1000)) {
  const validBefore = BigInt(now + Math.min(VALID_FOR_SECONDS, Math.max(60, terms.timeout - 120)));
  const message = {
    from: agent.address,
    to: getAddress(terms.payTo),
    value: terms.amount, // exactly the price (6 decimals)
    validAfter: 0n,
    validBefore,
    nonce: terms.nonce, // MUST be Stoa's nonce, not a random one
  };
  const signature = await agentWallet.signTypedData({
    account: agent,
    domain: usdgDomain(),
    types: TRANSFER_WITH_AUTHORIZATION_TYPES,
    primaryType: 'TransferWithAuthorization',
    message,
  });
  return { message, signature };
}

/** Read-only checks before anything is sent. */
export async function preflight({ publicClient, agent, relayer }, terms) {
  const [chainId, bal, used, relayerEth, agentEth] = await Promise.all([
    publicClient.getChainId(),
    publicClient.readContract({ address: USDG.address, abi: USDG_ABI, functionName: 'balanceOf', args: [agent.address] }),
    publicClient.readContract({ address: USDG.address, abi: USDG_ABI, functionName: 'authorizationState', args: [agent.address, terms.nonce] }).catch(() => false),
    relayer ? publicClient.getBalance({ address: relayer.address }) : 0n,
    publicClient.getBalance({ address: agent.address }),
  ]);
  if (chainId !== robinhood.id) throw new Error(`RPC is on chain ${chainId}, expected ${robinhood.id}`);
  if (bal < terms.amount) throw new Error(`agent ${agent.address} has ${formatUnits(bal, 6)} USDG, needs ${formatUnits(terms.amount, 6)}`);
  if (used) throw new Error(`nonce ${terms.nonce} is already used for this payer; fetch fresh terms`);
  if (relayer && relayerEth === 0n) throw new Error(`relayer ${relayer.address} has 0 ETH; fund it with ~0.0002 ETH on Robinhood Chain`);
  return {
    agentUsdg: formatUnits(bal, 6),
    agentEth: formatEther(agentEth),
    relayerEth: formatEther(relayerEth),
  };
}

/**
 * Relayer submits USDG.transferWithAuthorization. Simulates first; tries the
 * standard (v,r,s) form, then the (bytes signature) form if the token only has that.
 * With send=false it stops after the simulation (dry run).
 */
export async function relayAuthorization({ publicClient, relayerWallet, relayer }, auth, { send }) {
  const { message: m, signature } = auth;
  const { v, r, s, yParity } = parseSignature(signature);
  const vv = v !== undefined ? Number(v) : 27 + Number(yParity);
  const base = [m.from, m.to, m.value, m.validAfter, m.validBefore, m.nonce];
  const variants = [
    { label: 'v,r,s', args: [...base, vv, r, s] },
    { label: 'bytes', args: [...base, signature] },
  ];

  let sim, chosen, simErrors = [];
  for (const variant of variants) {
    try {
      sim = await publicClient.simulateContract({
        account: relayer, address: USDG.address, abi: USDG_ABI,
        functionName: 'transferWithAuthorization', args: variant.args,
      });
      chosen = variant;
      break;
    } catch (e) {
      simErrors.push(`${variant.label}: ${e.shortMessage || e.message}`);
    }
  }
  if (!sim) throw new Error(`simulation failed for both forms:\n - ${simErrors.join('\n - ')}`);

  const gas = await publicClient.estimateContractGas({
    account: relayer, address: USDG.address, abi: USDG_ABI,
    functionName: 'transferWithAuthorization', args: chosen.args,
  });
  const gasPrice = await publicClient.getGasPrice();
  const estFee = formatEther(gas * gasPrice);

  if (!send) return { dryRun: true, form: chosen.label, gas: gas.toString(), estFeeEth: estFee };

  const hash = await relayerWallet.writeContract({ ...sim.request, gas: (gas * 12n) / 10n });
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') {
    const e = new Error(`transferWithAuthorization reverted in tx ${hash}`);
    e.txHash = hash;
    throw e;
  }
  const logs = parseEventLogs({ abi: USDG_ABI, logs: receipt.logs });
  const used = logs.find((l) => l.eventName === 'AuthorizationUsed' && l.args.nonce.toLowerCase() === m.nonce.toLowerCase());
  const xfer = logs.find((l) => l.eventName === 'Transfer' && l.args.to.toLowerCase() === m.to.toLowerCase());
  return {
    dryRun: false,
    form: chosen.label,
    txHash: hash,
    blockNumber: receipt.blockNumber,
    gasUsed: receipt.gasUsed.toString(),
    feeEth: formatEther(receipt.gasUsed * (receipt.effectiveGasPrice || gasPrice)),
    authorizationUsedEvent: !!used,
    transferEvent: xfer ? { from: xfer.args.from, to: xfer.args.to, value: formatUnits(xfer.args.value, 6) } : null,
    txFrom: receipt.from,
  };
}
