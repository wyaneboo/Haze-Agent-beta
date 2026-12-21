import assert from 'node:assert/strict';
import test from 'node:test';
import { installResearchCheck } from './research-openai-check.mjs';

const url = 'https://api.openai.com/v1/chat/completions';
test('isolates model requests from search, local inference, redirects and unrelated credentials', async (t) => {
  const previous = globalThis.fetch;
  const oldKey = process.env.OPENAI_API_KEY;
  const sent = [];
  process.env.OPENAI_API_KEY = 'unit-test-key';
  globalThis.fetch = async (request) => {
    sent.push(request);
    return Response.json({});
  };
  t.after(() => {
    globalThis.fetch = previous;
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
  });
  const check = installResearchCheck({ openai: true });
  const request = {
    method: 'POST',
    redirect: 'error',
    headers: {
      Authorization: 'Bearer unit-test-key',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: check.model, messages: [], stream: false }),
  };
  for (const [endpoint, init] of [
    ['http://127.0.0.1:11434/api/chat', request],
    ['https://api.openai.com.example.invalid/v1/chat/completions', request],
    ['https://api.openai.com/v1/files', request],
    [url, { ...request, redirect: 'follow' }],
    [url, { ...request, headers: { Authorization: 'Bearer unrelated' } }],
    [url, { ...request, body: '{"model":"unexpected"}' }],
  ])
    await assert.rejects(fetch(endpoint, init), /blocked/i);
  assert.equal(check.externalAttempts, 6);
  assert.equal(sent.length, 0);
  await fetch(url, request);
  assert.equal(sent.length, 1);
  assert.equal(check.apiCalls, 1);
  assert.equal(check.structuredCalls, 0);
  assert.equal(sent[0].url, url);
  assert.equal(sent[0].redirect, 'error');
  assert.equal((await sent[0].json()).store, false);
  await fetch(url, {
    ...request,
    body: JSON.stringify({
      ...JSON.parse(request.body),
      response_format: { type: 'json_schema', json_schema: { strict: true } },
    }),
  });
  assert.equal(check.structuredCalls, 1);
  check.restore();
  const offline = installResearchCheck({ openai: false });
  await assert.rejects(fetch(url, request), /blocked/i);
  assert.equal(offline.apiCalls, 0);
  assert.equal(sent.length, 2);
  offline.restore();
});
