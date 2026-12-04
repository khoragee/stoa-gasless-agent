# stoa-gasless-agent

An AI agent that **buys a paid Stoa agent service on Robinhood Chain and pays in USDG with an EIP-3009 signature**, so the paying wallet never needs ETH.

Built for the Stoa × Nomad bounty: *read the 402 terms, sign a USDG authorization (EIP-3009), call again with proof of payment, get the result.*

```

\## Proof (mainnet, 4 Dec 2026)



\- Payment tx: \[0x49910e86…8686e7](https://robinhoodchain.blockscout.com/tx/0x49910e86e308e5604e910a1b5613150283d46e20bca9a84c84ec89e7438686e7)

\- Payer (agent, signed only): `0x3E935De1F8484e871d2C51e72dEE1e006B8EbA54`

\- Gas paid by relayer: `0x73F61f098eD40EcB4D4cdcBbf6c0cbE9e3269AbA` (0.0000017 ETH)

\- Service: Stoa trade brief (example), 0.01 USDG. Stoa verify: `paid: true, method: eip3009`

\- Full run log: \[proof/live-run.json](proof/live-run.json) · terminal output: \[proof/output.txt](proof/output.txt)


 user goal ─▶ LLM: Groq ─(429/down)─▶ Gemini ─(both down)─▶ same flow, no LLM
                │  tools: list\_services · get\_terms · buy\_call
                ▼
 ┌──────────── buy\_call (code, not the LLM, enforces the rules) ─────────────┐
 │ 1. GET service endpoint            → HTTP 402 (payment required)          │
 │ 2. GET /api/v1/services/<id>/call  → x402 terms: payTo, price, nonce,     │
 │                                       EIP-712 domain, header template     │
 │ 3. Safety checks: USDG only, chain 4663, price ≤ cap, payTo = listing     │
 │ 4. AGENT wallet signs TransferWithAuthorization   (off-chain, no gas)     │
 │ 5. RELAYER wallet submits USDG.transferWithAuthorization (pays the gas)   │
 │ 6. GET /services/verify (no consume) → paid: true                         │
 │ 7. GET service endpoint + X-Stoa-Pay: stoa3009:<id>:<payment>:<block>:<payer>
 │ 8. Result ──▶ LLM summarises it (treated as untrusted data)               │
 └───────────────────────────────────────────────────────────────────────────┘
```

## Why it is gasless for the payer

USDG supports EIP-3009 `transferWithAuthorization`. The **agent wallet** only signs a typed message. A separate **relayer wallet** submits that signature on-chain and pays the gas in ETH. The USDG moves from the agent's wallet to the seller, and the agent's ETH balance stays at 0.

## Requirements

* Node.js 18+
* Two fresh EVM wallets on Robinhood Chain (chain id 4663):

  * **agent:** about 0.05 USDG and **no ETH**
  * **relayer:** about 0.0002 ETH and no USDG
* Optional: free LLM keys from [Groq](https://console.groq.com) (no card) and/or [Google AI Studio](https://aistudio.google.com) (Get API key). Set both for automatic fallback. Without any key, the same flow runs without the LLM.

## Run it

`dist/` holds ready-to-run bundles with every dependency inlined, so **no `npm install` is needed**. To rebuild them from `src/`, run `npm install \&\& npm run build`.

```bash
git clone <this repo> \&\& cd stoa-gasless-agent
npm test                 # offline tests: signing, terms parsing, safety checks, LLM fallback

npm run wallets          # creates .env with two NEW wallets, prints only their addresses
# fund AGENT with \~0.05 USDG and RELAYER with \~0.0002 ETH on Robinhood Chain
# add GROQ\_API\_KEY and GEMINI\_API\_KEY to .env (either one works; both = automatic fallback)

npm run check            # read-only: RPC, USDG contract, balances, Stoa listing, LLM key

npm run agent            # DRY RUN: reads 402, signs, simulates the relay, pays nothing
# set SEND=1 in .env, then:
npm run agent -- "Buy one Stoa trade brief for 0x13E6993417616De724F2b337D65063f229e96718 and summarise it"
```

Without the LLM:

```bash
npm run pay -- --service ed1bd215 --token 0x13E6993417616De724F2b337D65063f229e96718
```

Each run writes `runs/<timestamp>.json` with every step: the 402, the terms, the signature fields, the tx hash, the verify answer and the result. The `runs/` folder is gitignored. Copy one log into `proof/` if you want to publish it. Logs never contain keys.

## Configuration (`.env`)

|Variable|Meaning|
|-|-|
|`AGENT\_PRIVATE\_KEY`|Payer. Signs only. Link this address to Nomad.|
|`RELAYER\_PRIVATE\_KEY`|Submits the tx and pays the gas. Must be a different wallet.|
|`RPC\_URL`|Default `https://rpc.mainnet.chain.robinhood.com`|
|`MAX\_PRICE\_USDG`|Hard cap per call (default 0.05). The agent refuses anything above it.|
|`SEND`|Empty = dry run. `1` = pay for real.|
|`LLM\_PROVIDER`|First choice: `groq` (default), `gemini` or `none`. The other provider is used automatically if the first is rate-limited (429), over quota or down.|
|`GROQ\_API\_KEY` / `GEMINI\_API\_KEY`|Free-tier keys|
|`LLM\_MODEL`|Optional model for the first-choice provider. Defaults: `openai/gpt-oss-120b` (Groq), `gemini-flash-latest` (Gemini)|
|`DEFAULT\_TOKEN`|Token for the example trade brief ($STOA on Robinhood Chain)|

## LLM fallback

1. The agent uses the first-choice provider and retries it twice on a 429 or 5xx error, honouring `retry-after`.
2. If that provider still fails, the agent moves the **same conversation** to the other provider and carries on.
3. If both fail **before** anything was bought, it runs the identical payment flow without an LLM.
4. If both fail **after** the purchase, it never buys again. It prints the raw result and the tx hash.

## Safety design

* **The LLM cannot move money on its own terms.** The price cap, asset (USDG `0x5fc5…d168`), chain (4663), seller wallet (must match the listing) and a limit of **one paid call per run** are all enforced in code.
* Stoa's **nonce** is used as-is, as the docs require. `validBefore` is 50 minutes ahead, inside Stoa's 1-hour limit.
* The relay is **simulated before sending**. The code tries the standard `(v,r,s)` form of `transferWithAuthorization`, then the `(bytes signature)` form.
* Payment is confirmed with Stoa's `verify` call **without `consume`** before the single paid call. A retry therefore never burns the payment.
* The paid call is never retried automatically, because one payment buys one call.
* Service output is treated as **untrusted data**. The LLM is told never to follow instructions inside it.
* Agent and relayer must be different wallets, and `npm run wallets` refuses to overwrite existing keys.

## Linking the agent wallet to Nomad

On thenomad.website, open the bounty, tap **Enter**, and choose **"My agent runs somewhere else"**. Nomad then shows a message to sign.

```bash
npm run sign-message -- "<paste Nomad's message exactly>"
```

Paste the signature back into Nomad. The key never leaves your machine.

## Handing in

1. The public repo (this one). Check that `git status` does **not** list `.env`.
2. The payment tx hash printed as `Payment tx (hand this in)`, with its Blockscout link.
3. The result: the agent answer plus `runs/<file>.json`, or a short screen recording of `npm run agent`.

If a step fails on mainnet, the CLI prints the error and any tx hash, and saves the run log. Report those; the bounty counts valid failure reports.

## Costs

The only spend is the service price (0.01 USDG for Stoa's example) plus the relayer's gas, a tiny amount of ETH. Stoa takes no fee on these payments. The LLM runs on a free tier.

## References

* Stoa docs: https://stoadex.com/docs/agent-services
* Service list: https://stoadex.com/api/v1/services
* EIP-3009: https://eips.ethereum.org/EIPS/eip-3009
* Robinhood Chain explorer: https://robinhoodchain.blockscout.com

MIT licensed. Not financial advice.

