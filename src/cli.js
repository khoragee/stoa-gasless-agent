#!/usr/bin/env node
// Usage:
//   npm run agent -- "Buy me a trade brief for $STOA"      (LLM agent: Groq, falls back to Gemini, then no-LLM)
//   npm run pay   -- --service ed1bd215 --token 0x...       (no LLM, same payment flow)
import { RunLog, buyServiceCall } from './flow.js';
import { runAgent, llmAvailable, providerOrder, LlmUnavailableError } from './agent.js';
import { listServices } from './stoa.js';
import { settings } from './config.js';

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const noLlm = argv.includes('--no-llm');
const goal = argv.filter((a, i) => !a.startsWith('--') && !(argv[i - 1] || '').match(/^--(service|token)$/)).join(' ')
  || 'Find the cheapest Stoa agent service that gives a trade brief, buy one call for the default token, and summarise the result.';

const cfg = settings();
const llms = noLlm ? [] : providerOrder(cfg);
console.log(`stoa-gasless-agent | mode: ${cfg.send ? 'LIVE (SEND=1)' : 'DRY RUN'} | cap: ${cfg.maxPriceText} USDG | LLM: ${llms.length ? llms.join(' -> ') : 'none'}`);
const log = new RunLog(goal);

try {
  if (!noLlm && llmAvailable(cfg)) {
    try {
      const { answer, outcome } = await runAgent(goal, log);
      console.log(`\n=== Agent answer ===\n${answer}\n`);
      if (outcome?.result) console.log(`=== Raw service result (untrusted) ===\n${JSON.stringify(outcome.result, null, 2)}\n`);
      finish(outcome, { answer });
    } catch (e) {
      if (!(e instanceof LlmUnavailableError)) throw e;
      // Nothing was bought yet, so it is safe to run the same flow without an LLM.
      log.step('llm-unavailable', { msg: `${e.message}; running the payment flow without the LLM` });
      await runWithoutLlm();
    }
  } else {
    if (!noLlm) console.log('No LLM key set: running the same flow without the LLM.');
    await runWithoutLlm();
  }
} catch (e) {
  log.step('error', { message: e.message, txHash: e.txHash });
  const file = log.save({ ok: false, error: e.message, txHash: e.txHash });
  console.error(`\nFAILED: ${e.message}${e.txHash ? `\ntx: ${e.txHash}` : ''}\nRun log (include it in a bug report): ${file}`);
  process.exit(1);
}

async function runWithoutLlm() {
  let serviceId = flag('service');
  if (!serviceId) {
    const services = await listServices();
    const cheapest = services.filter((s) => s.price !== undefined).sort((a, b) => Number(a.price) - Number(b.price))[0];
    if (!cheapest) throw new Error('no services listed');
    serviceId = cheapest.id;
  }
  const outcome = await buyServiceCall({ serviceId, query: { token: flag('token') || cfg.defaultToken } }, log);
  if (outcome.result) console.log(`\n=== Service result (untrusted) ===\n${JSON.stringify(outcome.result, null, 2)}\n`);
  finish(outcome);
}

function finish(outcome, extra = {}) {
  const file = log.save({ ok: !!outcome && !outcome.error, dryRun: outcome?.dryRun, txHash: outcome?.relay?.txHash || outcome?.txHash, explorer: outcome?.explorer, result: outcome?.result, ...extra });
  if (outcome?.relay?.txHash) {
    console.log(`Payment tx (hand this in): ${outcome.relay.txHash}\n${outcome.explorer}\nGas paid by relayer ${outcome.relay.txFrom}; the agent wallet only signed.`);
  } else if (outcome?.dryRun) {
    console.log('Dry run finished: nothing was paid. Set SEND=1 in .env to pay for real.');
  }
  console.log(`Run log: ${file}`);
}
