// Offline tests: no network, no real keys, no money.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recoverTypedDataAddress, encodeFunctionData, parseSignature } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { parseTerms, assertSafeTerms, buildPayHeader, withQuery } from '../src/stoa.js';
import { makeClients, signAuthorization, usdgDomain, TRANSFER_WITH_AUTHORIZATION_TYPES, USDG_ABI } from '../src/pay.js';

// Shaped like Stoa's live /services/ed1bd215/call answer (values read on 2026-12-03).
const fixture = {
  service: { id: 'ed1bd215', name: 'Stoa trade brief (example)', price: 0.01 },
  pay: 'https://stoadex.com/pay/example',
  x402: {
    x402Version: 1,
    scheme: 'exact',
    network: 'eip155:4663',
    asset: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168',
    payTo: '0x198c5C93259BEacd55862B8bEA0474a78441f995',
    maxAmountRequired: '10000',
    maxTimeoutSeconds: 3600,
    nonce: '0x5bdbf86dadd165d19e9acd05cc26075ef6c3fe9ffbfcba3a4de2db796a73a0c0',
    header: 'stoa3009:ed1bd215:bd3f2184da27f0c6:129187850:<payer address>',
    sign: {
      domain: { name: 'Global Dollar', version: '1', chainId: 4663, verifyingContract: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' },
      primaryType: 'TransferWithAuthorization',
      message: { to: '0x198c5C93259BEacd55862B8bEA0474a78441f995', value: '10000', validAfter: 0 },
    },
  },
};

test('parses Stoa x402 terms', () => {
  const t = parseTerms(fixture, 'ed1bd215');
  assert.equal(t.amount, 10000n); // 0.01 USDG, 6 decimals
  assert.equal(t.network, 'eip155:4663');
  assert.equal(t.payTo, '0x198c5C93259BEacd55862B8bEA0474a78441f995');
  assert.ok(t.headerTemplate.startsWith('stoa3009:'));
  assert.ok(assertSafeTerms(t, { maxPrice: 50000n }));
});

test('refuses unsafe terms', () => {
  const t = parseTerms(fixture, 'ed1bd215');
  assert.throws(() => assertSafeTerms({ ...t, amount: 10_000_000n }, { maxPrice: 50000n }), /above MAX_PRICE/);
  assert.throws(() => assertSafeTerms({ ...t, asset: '0x0000000000000000000000000000000000000001' }), /not USDG/);
  assert.throws(() => assertSafeTerms({ ...t, network: 'eip155:1' }), /network/);
  assert.throws(() => assertSafeTerms({ ...t, domain: { ...t.domain, name: 'USD Coin' } }), /domain name/);
  assert.throws(() => assertSafeTerms(t, { expectedPayTo: '0x0000000000000000000000000000000000000002' }), /differs/);
  assert.throws(() => assertSafeTerms({ ...t, nonce: '0x1234' }), /bytes32/);
});

test('agent signature recovers to the agent and uses Stoa nonce', async () => {
  const c = makeClients({ rpcUrl: 'http://127.0.0.1:1', agentKey: generatePrivateKey(), relayerKey: generatePrivateKey() });
  const t = parseTerms(fixture, 'ed1bd215');
  const now = 1_800_000_000;
  const { message, signature } = await signAuthorization(c, t, now);
  assert.equal(message.nonce, t.nonce);
  assert.equal(message.value, 10000n);
  assert.equal(message.validAfter, 0n);
  assert.ok(message.validBefore - BigInt(now) <= 3600n, 'validBefore within 1 hour');
  const who = await recoverTypedDataAddress({ domain: usdgDomain(), types: TRANSFER_WITH_AUTHORIZATION_TYPES, primaryType: 'TransferWithAuthorization', message, signature });
  assert.equal(who, c.agent.address);

  // Both calldata forms encode (v,r,s and bytes)
  const { v, r, s } = parseSignature(signature);
  const base = [message.from, message.to, message.value, message.validAfter, message.validBefore, message.nonce];
  assert.match(encodeFunctionData({ abi: USDG_ABI, functionName: 'transferWithAuthorization', args: [...base, Number(v), r, s] }), /^0xe3ee160e/);
  assert.match(encodeFunctionData({ abi: USDG_ABI, functionName: 'transferWithAuthorization', args: [...base, signature] }), /^0xcf092995/);
});

test('agent and relayer must differ', () => {
  const k = generatePrivateKey();
  assert.throws(() => makeClients({ rpcUrl: 'http://127.0.0.1:1', agentKey: k, relayerKey: k }), /different wallets/);
});

test('builds the X-Stoa-Pay header', () => {
  const payer = '0x198c5c93259beacd55862b8bea0474a78441f995';
  assert.equal(buildPayHeader(fixture.x402.header, payer), 'stoa3009:ed1bd215:bd3f2184da27f0c6:129187850:0x198c5C93259BEacd55862B8bEA0474a78441f995');
  assert.equal(buildPayHeader(fixture.x402.header, payer, 129187999n).split(':')[3], '129187999');
  assert.throws(() => buildPayHeader('stoa3009:a:b:<block>:<payer>', payer), /not a number/);
});

test('refuses non-https endpoints', () => {
  assert.throws(() => withQuery('http://example.com'), /non-https/);
  assert.equal(withQuery('https://stoadex.com/x', { token: '0xab' }), 'https://stoadex.com/x?token=0xab');
});
