// Read-only setup check: RPC, USDG contract, balances, Stoa reachability. Sends nothing.
import { formatUnits, formatEther } from 'viem';
import { settings, USDG, explorerAddr } from '../src/config.js';
import { makeClients, USDG_ABI } from '../src/pay.js';
import { listServices } from '../src/stoa.js';

const cfg = settings();
const ok = (b) => (b ? 'OK ' : 'XX ');
let bad = 0;
const line = (good, text) => { if (!good) bad++; console.log(`${ok(good)} ${text}`); };

try {
  const c = makeClients(cfg);
  const chainId = await c.publicClient.getChainId();
  line(chainId === 4663, `RPC ${cfg.rpcUrl} -> chain ${chainId}`);

  const [name, decimals] = await Promise.all([
    c.publicClient.readContract({ address: USDG.address, abi: USDG_ABI, functionName: 'name' }),
    c.publicClient.readContract({ address: USDG.address, abi: USDG_ABI, functionName: 'decimals' }),
  ]);
  line(name === USDG.domainName && Number(decimals) === 6, `USDG ${USDG.address}: name "${name}", decimals ${decimals}`);

  if (c.agent) {
    const [u, e] = await Promise.all([
      c.publicClient.readContract({ address: USDG.address, abi: USDG_ABI, functionName: 'balanceOf', args: [c.agent.address] }),
      c.publicClient.getBalance({ address: c.agent.address }),
    ]);
    line(u > 0n, `AGENT   ${c.agent.address}: ${formatUnits(u, 6)} USDG, ${formatEther(e)} ETH (ETH can be 0)  ${explorerAddr(c.agent.address)}`);
  } else line(false, 'AGENT_PRIVATE_KEY missing');

  if (c.relayer) {
    const e = await c.publicClient.getBalance({ address: c.relayer.address });
    line(e > 0n, `RELAYER ${c.relayer.address}: ${formatEther(e)} ETH  ${explorerAddr(c.relayer.address)}`);
  } else line(false, 'RELAYER_PRIVATE_KEY missing');

  const gp = await c.publicClient.getGasPrice();
  console.log(`    gas price now: ${formatUnits(gp, 9)} gwei (~80k gas per payment ≈ ${formatEther(gp * 80000n)} ETH)`);
} catch (e) { line(false, `chain check failed: ${e.shortMessage || e.message}`); }

try {
  const s = await listServices();
  line(s.length > 0, `Stoa lists ${s.length} service(s): ${s.map((x) => `${x.id} "${x.name}" ${x.price} USDG`).join('; ')}`);
} catch (e) { line(false, `Stoa unreachable: ${e.message}`); }

line(!!(cfg.groqKey || cfg.geminiKey), `LLM key (${cfg.llmProvider}) ${cfg.groqKey || cfg.geminiKey ? 'set' : 'missing: agent will run without LLM'}`);
console.log(`\nMode: ${cfg.send ? 'LIVE (SEND=1)' : 'dry run'}; cap ${cfg.maxPriceText} USDG per call.`);
process.exit(bad ? 1 : 0);
