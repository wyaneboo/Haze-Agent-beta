// Standalone sandbox processes only. The normal backend owns dispatch, the
// Manager decision schema, evidence checks, billing limits and receipts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { OPENAI_API_BASE_URL } from '../dist/adapters/agent-model.js';
import { ModelRouteRegistry } from '../dist/adapters/model-routes.js';

const model = 'gpt-6-luna';
const endpoint = 'https://api.openai.com/v1/chat/completions';
function settings() {
  let key = process.env.OPENAI_API_KEY;
  if (key === undefined) {
    try {
      key = parseEnv(
        readFileSync(new URL('../.env', import.meta.url), 'utf8'),
      ).OPENAI_API_KEY;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (!key?.trim())
    throw new Error(
      'Set OPENAI_API_KEY for OpenAI research. No fallback provider will be used.',
    );
  return {
    OPENAI_API_KEY: key.trim(),
    HAZE_PROVIDER: 'offline',
    HAZE_OVERLOAD_RETRIES: '0',
    HAZE_RESEARCH_CLOUD_PROFILE: 'luna',
    HAZE_MODEL_ROUTES_JSON: JSON.stringify({
      version: 1,
      profiles: {
        luna: {
          provider: 'openai-compatible',
          model,
          base_url: OPENAI_API_BASE_URL,
          credential_env: 'OPENAI_API_KEY',
        },
      },
    }),
  };
}

export function installResearchCheck({ openai }) {
  const env = openai ? settings() : {};
  const registry = openai ? new ModelRouteRegistry(env) : undefined;
  const route = registry?.scheduledResearchSnapshot()?.routes.Manager;
  if (openai) {
    assert.equal(route?.base_url, 'https://api.openai.com/v1');
    assert.equal(route?.requested_model, model);
    assert.equal(
      registry.interactiveResearchSnapshot()?.routes.Manager.route_id,
      route.route_id,
    );
  }
  const original = globalThis.fetch;
  let externalAttempts = 0;
  let apiCalls = 0;
  let structuredCalls = 0;
  function blocked() {
    externalAttempts++;
    throw new Error('Sandbox blocked an unapproved request.');
  }
  const guarded = async (input, init) => {
    if (!openai) return blocked();
    const request = new Request(input, init);
    if (
      request.url !== endpoint ||
      request.method !== 'POST' ||
      request.redirect !== 'error' ||
      request.headers.has('cookie') ||
      request.headers.get('authorization') !== 'Bearer ' + env.OPENAI_API_KEY ||
      request.headers.get('content-type') !== 'application/json'
    )
      return blocked();
    const body = await request.json();
    if (
      body.model !== model ||
      body.stream !== false ||
      !Array.isArray(body.messages) ||
      body.tools ||
      body.functions ||
      body.store === true
    )
      return blocked();
    apiCalls++;
    if (
      body.response_format?.type === 'json_schema' &&
      body.response_format.json_schema?.strict === true
    )
      structuredCalls++;
    return original(
      new Request(request.url, {
        method: 'POST',
        signal: request.signal,
        redirect: 'error',
        credentials: 'omit',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + env.OPENAI_API_KEY,
        },
        body: JSON.stringify({ ...body, store: false }),
      }),
    );
  };
  globalThis.fetch = guarded;
  const seen = new Set();
  return {
    env,
    model: openai ? model : 'scripted',
    get externalAttempts() {
      return externalAttempts;
    },
    get apiCalls() {
      return apiCalls;
    },
    get structuredCalls() {
      return structuredCalls;
    },
    restore() {
      if (globalThis.fetch === guarded) globalThis.fetch = original;
    },
    verifyManager(db, item) {
      assert.ok(openai && route);
      const rows = (sql) =>
        db
          .prepare(sql)
          .all(item.task_id)
          .map(({ body }) => JSON.parse(body));
      const calls = rows(
        'SELECT body FROM attempts WHERE task_id=? ORDER BY rowid',
      ).filter((r) => r.kind === 'model');
      assert.ok(calls.length && calls.length === item.charged.model_calls);
      const tokens = calls.map((call) => {
        const receipt = call.receipt;
        assert.equal(call.status, 'completed');
        assert.equal(call.details.requested_route?.route_id, route.route_id);
        assert.ok(!receipt.synthetic && !receipt.cache);
        assert.equal(receipt.http_status, 200);
        assert.equal(receipt.response_status, 'stop');
        assert.ok(
          receipt.response_model === model ||
            /^gpt-6-luna-\d{4}-\d{2}-\d{2}$/.test(receipt.response_model),
        );
        assert.ok(receipt.response_id && !seen.has(receipt.response_id));
        seen.add(receipt.response_id);
        assert.ok(
          Number.isSafeInteger(receipt.input_tokens) &&
            receipt.input_tokens > 0 &&
            Number.isSafeInteger(receipt.output_tokens) &&
            receipt.output_tokens > 0,
        );
        return {
          model: receipt.response_model,
          responseId: receipt.response_id,
          input: receipt.input_tokens,
          output: receipt.output_tokens,
        };
      });
      const decisions = rows(
        'SELECT body FROM manager_decisions WHERE task_id=? ORDER BY rowid',
      ).map((d) => d.action.type);
      assert.ok(
        decisions.includes('apply_plan') && decisions.at(-1) === 'finalize',
      );
      const runs = rows('SELECT body FROM runs WHERE task_id=?');
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, 'completed');
      const answers = rows('SELECT body FROM task_run_results WHERE task_id=?');
      assert.equal(answers.length, 1);
      return {
        routeId: route.route_id,
        decisions,
        tokens,
        publishedAnswer: answers[0].answer,
      };
    },
  };
}
