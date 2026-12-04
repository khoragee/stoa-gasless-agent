// Creates two fresh EVM wallets and writes them to .env (gitignored).
// Run this on YOUR machine. Keys are never printed, only addresses.
import fs from 'node:fs';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

if (fs.existsSync('.env') && /^(AGENT|RELAYER)_PRIVATE_KEY=0x[0-9a-fA-F]{64}/m.test(fs.readFileSync('.env', 'utf8'))) {
  console.error('.env already has keys. Refusing to overwrite them. Delete or rename .env first if you really want new wallets.');
  process.exit(1);
}

const agentKey = generatePrivateKey();
const relayerKey = generatePrivateKey();
const agent = privateKeyToAccount(agentKey).address;
const relayer = privateKeyToAccount(relayerKey).address;

let env = fs.readFileSync('.env.example', 'utf8');
env = env.replace(/^AGENT_PRIVATE_KEY=.*$/m, `AGENT_PRIVATE_KEY=${agentKey}`)
         .replace(/^RELAYER_PRIVATE_KEY=.*$/m, `RELAYER_PRIVATE_KEY=${relayerKey}`);
fs.writeFileSync('.env', env, { mode: 0o600 });

console.log(`Created .env with two new wallets (keys stay in .env, which git ignores).

  AGENT   (fund with ~0.05 USDG, NO ETH, link to Nomad): ${agent}
  RELAYER (fund with ~0.0002 ETH, no USDG):              ${relayer}

Both on Robinhood Chain (chain id 4663). Back up .env somewhere safe and offline.`);
