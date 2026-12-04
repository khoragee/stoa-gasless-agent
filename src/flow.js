// The full bounty flow, as one function the agent (or the CLI) calls:
// call -> read 402 -> get x402 terms -> sign EIP-3009 -> relay -> verify -> call with X-Stoa-Pay -> result
import fs from 'node:fs';
import path from 'node:path';
import { formatUnits } from 'viem';
import { listServices, probeService, getPaymentTerms, assertSafeTerms, buildPayHeader, verifyPayment, callPaid } from './stoa.js';
import { makeClients, signAuthorization, preflight, relayAuthorization } from './pay.js';
import { settings, explorerTx } from './config.js';

export class RunLog {
  constructor(goal) {
    this.data = { startedAt: new Date().toISOString(), goal, steps: [] };
    this.file = path.join('runs', `${this.data.startedAt.replace(/[:.]/g, '-')}.json`);
  }
  step(name, detail) {
    const entry = { t: new Date().toISOString(), step: name, ...detail };
    this.data.steps.push(entry);
    const short = JSON.stringify(detail, (_, v) => (typeof v === 'bigint' ? v.toString() : v));
    console.log(`\n[${name}] ${short.length > 600 ? short.slice(0, 600) + '…' : short}`);
  }
  save(extra = {}) {
    Object.assign(this.data, extra, { endedAt: new Date().toISOString() });
    fs.mkdirSync('runs', { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
    return this.file;
  }
}

export async function buyServiceCall({ serviceId, query = {} }, log) {
  const cfg = settings();
  if (!cfg.agentKey) throw new Error('AGENT_PRIVATE_KEY missing in .env (run `npm run wallets`)');
  if (cfg.send && !cfg.relayerKey) throw new Error('RELAYER_PRIVATE_KEY missing in .env');
  const clients = makeClients(cfg);

  // 1. Find the service
  const services = await listServices();
  const svc = services.find((s) => s.id === serviceId);
  if (!svc) throw new Error(`service ${serviceId} not found. Available: ${services.map((s) => s.id).join(', ')}`);
  log.step('service', { id: svc.id, name: svc.name, price: svc.price, endpoint: svc.endpoint });

  // 2. Call it unpaid and read the HTTP 402
  const probe = await probeService(svc.endpoint, query);
  log.step('probe-402', { status: probe.status, body: probe.body });
  if (probe.status !== 402) log.step('note', { msg: `expected HTTP 402, got ${probe.status}; continuing with /call terms` });

  // 3. Fresh x402 terms (new nonce + payment id)
  const { raw, terms } = await getPaymentTerms(svc.id);
  log.step('x402-terms', { payTo: terms.payTo, amount: terms.amount, asset: terms.asset, network: terms.network, nonce: terms.nonce, headerTemplate: terms.headerTemplate });
  assertSafeTerms(terms, { maxPrice: cfg.maxPrice, expectedPayTo: svc.wallet });
  log.step('terms-ok', { priceUsdg: formatUnits(terms.amount, 6), cap: cfg.maxPriceText });

  // 4. Read-only checks
  const pre = await preflight(clients, terms);
  log.step('preflight', { agent: clients.agent.address, relayer: clients.relayer?.address, ...pre });

  // 5. Agent signs (no gas)
  const auth = await signAuthorization(clients, terms);
  log.step('signed', { from: auth.message.from, to: auth.message.to, value: auth.message.value, validBefore: auth.message.validBefore, nonce: auth.message.nonce });

  // 6. Relayer submits (pays gas) — or dry run
  if (!clients.relayer) {
    log.step('dry-run', { msg: 'no RELAYER_PRIVATE_KEY: signed only. Set it (and SEND=1) to pay.' });
    return { dryRun: true, svc, terms, raw };
  }
  const relay = await relayAuthorization(clients, auth, { send: cfg.send });
  if (relay.dryRun) {
    log.step('dry-run', { ...relay, msg: 'Simulation passed. Set SEND=1 in .env to pay for real.' });
    return { dryRun: true, svc, terms, relay };
  }
  log.step('paid', { ...relay, explorer: explorerTx(relay.txHash) });

  // 7. Build X-Stoa-Pay and check it with Stoa (no consume) before spending the one call
  const candidates = [];
  const tplBlock = terms.headerTemplate.split(':')[3];
  if (/^\d+$/.test(tplBlock)) candidates.push(buildPayHeader(terms.headerTemplate, clients.agent.address));
  candidates.push(buildPayHeader(terms.headerTemplate, clients.agent.address, relay.blockNumber));

  let payHeader, v;
  for (let attempt = 0; attempt < 6 && !payHeader; attempt++) {
    for (const h of candidates) {
      v = await verifyPayment(svc.id, h);
      log.step('verify', { header: h, answer: v });
      if (v?.paid) { payHeader = h; break; }
    }
    if (!payHeader) await new Promise((r) => setTimeout(r, 3000)); // indexer lag
  }
  if (!payHeader) {
    const e = new Error(`Stoa verify did not see the payment: ${JSON.stringify(v)}`);
    e.txHash = relay.txHash;
    throw e;
  }

  // 8. Call again with proof of payment
  const res = await callPaid(svc.endpoint, query, payHeader);
  log.step('result', { status: res.status, url: res.url });
  if (res.status !== 200) {
    const e = new Error(`service answered ${res.status} after payment: ${JSON.stringify(res.body).slice(0, 400)}`);
    e.txHash = relay.txHash;
    throw e;
  }
  return { dryRun: false, svc, terms, relay, payHeader, result: res.body, explorer: explorerTx(relay.txHash) };
}
