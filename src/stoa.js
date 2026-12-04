// Minimal client for Stoa agent services (https://stoadex.com/docs/agent-services).
// Every response from Stoa or a seller is treated as untrusted data.
import { getAddress, isAddress, isHex } from 'viem';
import { STOA_API, NETWORK, USDG } from './config.js';

const UA = 'stoa-gasless-agent/1.0';

async function getJson(url, init = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { ...init, headers: { 'user-agent': UA, accept: 'application/json', ...(init.headers || {}) } });
      const text = await res.text();
      let body;
      try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 4000) }; }
      // 402 is NOT an error here: it carries the payment terms.
      return { status: res.status, body };
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 800 * (i + 1)));
    }
  }
  throw new Error(`network error calling ${url}: ${lastErr?.message}`);
}

/** Step 1: find services. */
export async function listServices() {
  const { status, body } = await getJson(`${STOA_API}/services`);
  if (status !== 200) throw new Error(`GET /services answered ${status}: ${JSON.stringify(body).slice(0, 300)}`);
  const arr = Array.isArray(body) ? body : body.services || body.data || [];
  return arr.map((s) => ({
    id: String(s.id),
    name: s.name,
    summary: s.summary,
    category: s.category,
    endpoint: s.endpoint,
    docs: s.docs,
    price: s.price ?? s.priceUsdg ?? s.price_usdg,
    wallet: s.wallet,
    calls: s.calls ?? s.paidCalls,
  }));
}

/** Step 2a: call the service unpaid and read its HTTP 402. */
export async function probeService(endpoint, query = {}) {
  const url = withQuery(endpoint, query);
  const { status, body } = await getJson(url);
  return { url, status, body };
}

/** Step 2b: get fresh x402 terms (a new nonce + payment id each time). */
export async function getPaymentTerms(serviceId) {
  const { status, body } = await getJson(`${STOA_API}/services/${encodeURIComponent(serviceId)}/call`);
  if (status !== 200) throw new Error(`GET /services/${serviceId}/call answered ${status}: ${JSON.stringify(body).slice(0, 300)}`);
  return { raw: body, terms: parseTerms(body, serviceId) };
}

/** Seller-side check. We call it WITHOUT consume, so it never uses up the payment. */
export async function verifyPayment(serviceId, pay) {
  const u = new URL(`${STOA_API}/services/verify`);
  u.search = new URLSearchParams({ service: serviceId, pay }).toString();
  const { body } = await getJson(u.toString());
  return body;
}

/** Final step: call the service again with proof of payment. */
export async function callPaid(endpoint, query, payHeader) {
  const url = withQuery(endpoint, query);
  const { status, body } = await getJson(url, { headers: { 'X-Stoa-Pay': payHeader } }, 1); // never auto-retry a paid call
  return { url, status, body };
}

export function withQuery(endpoint, query = {}) {
  const u = new URL(endpoint);
  if (u.protocol !== 'https:') throw new Error(`refusing non-https endpoint ${endpoint}`);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  return u.toString();
}

/**
 * Normalise Stoa's /call answer into one shape. Tolerant of field placement
 * (x402 block, x402.accepts[0], top level) because the doc only names the fields.
 */
export function parseTerms(body, serviceId) {
  const x = body?.x402 || body?.payment?.x402 || body;
  const acc = Array.isArray(x?.accepts) ? x.accepts[0] : {};
  const pick = (...keys) => {
    for (const src of [x, acc, body]) for (const k of keys) if (src && src[k] !== undefined && src[k] !== null) return src[k];
    return undefined;
  };

  const sign = pick('sign') || {};
  const domain = sign.domain || {};
  const message = sign.message || {};

  const payTo = pick('payTo', 'pay_to') || message.to;
  const amount = pick('maxAmountRequired', 'amount', 'value') ?? message.value;
  const asset = pick('asset') || domain.verifyingContract;
  const network = pick('network') || (domain.chainId ? `eip155:${domain.chainId}` : undefined);
  const nonce = pick('nonce') || message.nonce;
  const timeout = Number(pick('maxTimeoutSeconds', 'timeout') || 3600);
  let header = pick('header', 'headerTemplate');
  if (header && typeof header === 'object') header = header.value || header.template || header['X-Stoa-Pay'];

  const t = {
    serviceId: String(serviceId),
    payTo: payTo && isAddress(payTo) ? getAddress(payTo) : payTo,
    amount: amount !== undefined ? BigInt(amount) : undefined,
    asset: asset && isAddress(asset) ? getAddress(asset) : asset,
    network,
    nonce,
    timeout,
    headerTemplate: typeof header === 'string' ? header : undefined,
    domain,
    payLink: body?.pay || body?.payLink || body?.link,
  };
  return t;
}

/**
 * Check every field before signing. Throws with a clear reason.
 * This is the agent's guardrail: the LLM cannot raise the price or change the recipient.
 */
export function assertSafeTerms(t, { maxPrice, expectedPayTo } = {}) {
  const errs = [];
  if (t.network !== NETWORK) errs.push(`network is ${t.network}, expected ${NETWORK}`);
  if (!t.asset || t.asset.toLowerCase() !== USDG.address.toLowerCase()) errs.push(`asset ${t.asset} is not USDG ${USDG.address}`);
  if (!t.payTo || !isAddress(t.payTo)) errs.push(`payTo ${t.payTo} is not an address`);
  if (expectedPayTo && t.payTo && t.payTo.toLowerCase() !== expectedPayTo.toLowerCase()) errs.push(`payTo ${t.payTo} differs from the listed seller wallet ${expectedPayTo}`);
  if (typeof t.amount !== 'bigint' || t.amount <= 0n) errs.push(`bad amount ${t.amount}`);
  if (maxPrice !== undefined && t.amount > maxPrice) errs.push(`price ${t.amount} (base units) is above MAX_PRICE_USDG cap ${maxPrice}`);
  if (!t.nonce || !isHex(t.nonce) || t.nonce.length !== 66) errs.push(`nonce ${t.nonce} is not bytes32`);
  if (!t.headerTemplate || !t.headerTemplate.startsWith('stoa3009:')) errs.push(`missing stoa3009 header template (got ${t.headerTemplate})`);
  const d = t.domain || {};
  if (d.name && d.name !== USDG.domainName) errs.push(`EIP-712 domain name "${d.name}" != "${USDG.domainName}"`);
  if (d.version && String(d.version) !== USDG.domainVersion) errs.push(`EIP-712 domain version ${d.version} != ${USDG.domainVersion}`);
  if (d.chainId && Number(d.chainId) !== 4663) errs.push(`EIP-712 chainId ${d.chainId} != 4663`);
  if (d.verifyingContract && d.verifyingContract.toLowerCase() !== USDG.address.toLowerCase()) errs.push(`EIP-712 verifyingContract ${d.verifyingContract} != USDG`);
  if (errs.length) throw new Error(`unsafe or unreadable payment terms:\n - ${errs.join('\n - ')}`);
  return true;
}

/**
 * Build X-Stoa-Pay: stoa3009:<service id>:<payment id>:<block>:<payer address>
 * Uses Stoa's own template; fills the payer, and optionally overrides the block.
 */
export function buildPayHeader(template, payer, blockOverride) {
  const parts = template.split(':');
  if (parts.length !== 5 || parts[0] !== 'stoa3009') throw new Error(`unexpected header template ${template}`);
  parts[4] = getAddress(payer);
  if (blockOverride !== undefined) parts[3] = String(blockOverride);
  if (!/^\d+$/.test(parts[3])) throw new Error(`header block "${parts[3]}" is not a number; pass the tx block`);
  return parts.join(':');
}
