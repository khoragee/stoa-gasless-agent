// Offline test of LLM provider fallback, using two local fake OpenAI-compatible servers.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

function fakeLlm(handler) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => handler(JSON.parse(body || '{}'), res));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}
const answer = (res, content) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'fake', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }] }));
};
const rateLimited = (res) => {
  res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '1' });
  res.end(JSON.stringify({ error: { message: 'Rate limit reached', type: 'rate_limit' } }));
};

let groq, gemini, groqHits = 0, geminiHits = 0;
const log = { steps: [], step(name, d) { this.steps.push({ name, ...d }); } };

before(async () => {
  groq = await fakeLlm((_, res) => { groqHits++; rateLimited(res); });
  gemini = await fakeLlm((body, res) => { geminiHits++; answer(res, `gemini answered (${body.messages.length} msgs)`); });
  process.env.GROQ_BASE_URL = `http://127.0.0.1:${groq.address().port}/v1`;
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${gemini.address().port}/v1`;
  process.env.LLM_PROVIDER = 'groq';
  process.env.GROQ_API_KEY = 'test-groq';
  process.env.GEMINI_API_KEY = 'test-gemini';
  process.env.LLM_MODEL = '';
});
after(() => { groq.close(); gemini.close(); });

test('provider order: chosen first, others with keys after', async () => {
  const { providerOrder } = await import('../src/agent.js');
  assert.deepEqual(providerOrder({ llmProvider: 'groq', groqKey: 'a', geminiKey: 'b' }), ['groq', 'gemini']);
  assert.deepEqual(providerOrder({ llmProvider: 'gemini', groqKey: 'a', geminiKey: 'b' }), ['gemini', 'groq']);
  assert.deepEqual(providerOrder({ llmProvider: 'groq', groqKey: '', geminiKey: 'b' }), ['gemini']);
  assert.deepEqual(providerOrder({ llmProvider: 'none', groqKey: 'a', geminiKey: 'b' }), []);
});

test('Groq 429 -> switches to Gemini and continues', async () => {
  const { runAgent } = await import('../src/agent.js');
  const { answer: a } = await runAgent('test goal', log);
  assert.match(a, /gemini answered/);
  assert.ok(groqHits >= 2, 'groq was retried before switching');
  assert.equal(geminiHits, 1);
  assert.ok(log.steps.some((s) => s.name === 'llm-fallback' && s.from === 'groq' && s.to === 'gemini'));
});

test('all providers rate-limited before buying -> LlmUnavailableError', async () => {
  process.env.GEMINI_BASE_URL = process.env.GROQ_BASE_URL; // gemini now also answers 429
  const { runAgent, LlmUnavailableError } = await import('../src/agent.js');
  await assert.rejects(() => runAgent('test goal', log), (e) => e instanceof LlmUnavailableError);
});
