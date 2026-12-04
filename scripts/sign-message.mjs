// Signs a plain-text message with the AGENT wallet (EIP-191 personal_sign).
// Use it to link the agent wallet to Nomad: copy Nomad's message exactly.
//   npm run sign-message -- "the exact message from Nomad"
//   or: npm run sign-message   (then paste the message and press Ctrl+D)
import 'dotenv/config';
import { privateKeyToAccount } from 'viem/accounts';

const key = process.env.AGENT_PRIVATE_KEY;
if (!key) { console.error('AGENT_PRIVATE_KEY missing in .env'); process.exit(1); }
const account = privateKeyToAccount(key.startsWith('0x') ? key : `0x${key}`);

let message = process.argv.slice(2).join(' ');
if (!message) {
  console.error('Paste the message from Nomad, then press Ctrl+D (Ctrl+Z then Enter on Windows):');
  message = await new Promise((res) => { let d = ''; process.stdin.on('data', (c) => (d += c)); process.stdin.on('end', () => res(d.replace(/\r?\n$/, ''))); });
}

const signature = await account.signMessage({ message });
console.log(`\naddress:   ${account.address}\nsignature: ${signature}\n\nPaste the signature into Nomad. If Nomad says it does not match, the message text differed (check line breaks).`);
