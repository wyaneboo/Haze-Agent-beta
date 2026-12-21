// The test only restricts network destinations. The actual registry,
// Manager contract, model transport, budgets and receipts belong to the backend.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseEnv } from 'node:util';
import {
  researchOllamaRoute,
  RESEARCH_OLLAMA_MAX_OUTPUT,
} from '../dist/adapters/research-ollama.js';
const address = 'http://127.0.0.1:11434';
export const model =
  process.env.HAZE_RESEARCH_OLLAMA_MODEL?.trim() ||
  'haze-sample-qwen2.5-7b-16k-v1:latest';
export const interactiveModel =
  process.env.HAZE_RESEARCH_TASK_OLLAMA_MODEL?.trim() || 'qwen2.5:1.5b';
const nativeFetch = globalThis.fetch;
const cpuSetting = process.env.HAZE_RESEARCH_OLLAMA_CPU_ONLY?.trim();

// These legacy checks construct their own task environment. A bare node
// invocation must still respect the research profile in the project .env.
function researchCloudConfigured() {
  if (process.env.HAZE_RESEARCH_CLOUD_PROFILE?.trim()) return true;
  try {
    const file = fs.readFileSync(new URL('../.env', import.meta.url), 'utf8');
    return !!parseEnv(file).HAZE_RESEARCH_CLOUD_PROFILE?.trim();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export function installLocalCheck({
  publicLiterature = false,
  inference = true,
  observeManager,
} = {}) {
  if (inference && researchCloudConfigured())
    throw new Error(
      'HAZE_RESEARCH_CLOUD_PROFILE is configured. Local research inference is disabled.',
    );
  const route = async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (
      publicLiterature &&
      ((url.origin === 'https://www.ebi.ac.uk' &&
        /^\/europepmc\/webservices\/rest\/(?:search|PMC\d+\/fullTextXML)$/.test(
          url.pathname,
        )) ||
        (url.origin === 'https://pmc-oa-opendata.s3.amazonaws.com' &&
          // The public archive lists the available editions before a read.
          ((url.pathname === '/' &&
            /^\?list-type=2&prefix=PMC\d+\.&delimiter=%2F&max-keys=2$/.test(
              url.search,
            )) ||
            (!url.search &&
              /^\/(PMC\d+\.\d+)\/\1\.(?:xml|json)$/.test(url.pathname)))))
    ) {
      const read = new Request(request, init);
      assert.equal(read.method, 'GET');
      assert.ok(
        !read.headers.has('authorization') && !read.headers.has('cookie'),
      );
      return nativeFetch(read, { redirect: 'error' });
    }

    assert.ok(inference, 'Unexpected inference request');
    const local = new Request(request, init);
    assert.ok(
      !local.headers.has('authorization') && !local.headers.has('cookie'),
    );
    assert.equal(local.redirect, 'error');
    assert.ok(
      (url.href === address + '/api/tags' && local.method === 'GET') ||
        (url.href === address + '/api/chat' && local.method === 'POST'),
      'Unexpected network request in the local proof.',
    );
    if (local.method === 'POST' && cpuSetting === 'true') {
      const body = await local.clone().json();
      assert.equal(body.options.num_gpu, 0, 'Expected CPU-only inference');
    }
    if (local.method === 'POST' && observeManager) {
      const body = await local.clone().json();
      observeManager(JSON.parse(body.messages[1].content));
    }
    if (local.method === 'POST' && process.env.HAZE_CHECK_SCHEMAS === 'true') {
      const body = await local.clone().json();
      const ctx = JSON.parse(body.messages[1].content);
      const props = body.format.properties;
      const actions = props.action.anyOf;
      const final = actions.find((a) => a.properties.type.const === 'finalize');
      console.log(
        'Native contract',
        JSON.stringify({
          feedback: ctx.decision_feedback?.code,
          actions: actions.map((a) => a.properties.type.const),
          explanation: props.explanation,
          held: ctx.reference_catalog?.filter((r) => r.review_hold).length,
          source: final?.properties.sources,
          deliverables: final?.properties.work_products,
        }),
      );
    }
    if (local.method === 'POST')
      console.log('Local Manager request', new Date().toISOString());
    return nativeFetch(local);
  };
  globalThis.fetch = route;
  return {
    env: inference
      ? {
          HAZE_RESEARCH_OLLAMA_MODEL: model,
          HAZE_RESEARCH_OLLAMA_CPU_ONLY: cpuSetting,
        }
      : {},
    restore: () => {
      if (globalThis.fetch === route) globalThis.fetch = nativeFetch;
    },
  };
}
// Check persisted receipts for this task, independently of the live transport.
// Do not assume that a successful task used the installed model.
export function verifyManager(
  db,
  item,
  { allowLegacy = false, interactive = false } = {},
) {
  const expectedModel = interactive ? interactiveModel : model;
  const read = (sql) =>
    db
      .prepare(sql)
      .all(item.task_id)
      .map(({ body }) => JSON.parse(body));
  const calls = read(
    'SELECT body FROM attempts WHERE task_id=? ORDER BY rowid',
  ).filter((a) => a.kind === 'model');
  assert.ok(calls.length && calls.length === item.charged.model_calls);
  assert.ok(
    calls.every(
      (a) =>
        a.task_id === item.task_id &&
        a.status === 'completed' &&
        a.receipt.response_model === expectedModel &&
        a.details.max_output_tokens === RESEARCH_OLLAMA_MAX_OUTPUT,
    ),
  );
  const route = researchOllamaRoute(
    expectedModel,
    interactive ? 'interactive' : 'scheduled',
    cpuSetting === 'true',
  );
  const legacy =
    allowLegacy &&
    !interactive &&
    calls.every(
      (a) =>
        a.details.requested_route?.capability_contract?.id ===
        'openai-compatible-chat-v1',
    );
  assert.ok(
    calls.every(
      (a) =>
        (legacy || a.details.requested_route?.route_id === route.route_id) &&
        !a.receipt.synthetic &&
        !a.receipt.cache,
    ),
    'Expected fresh backend receipts for the pinned route.',
  );
  const decisions = read(
    'SELECT body FROM manager_decisions WHERE task_id=? ORDER BY rowid',
  ).map((d) => d.action.type);
  assert.ok(
    decisions.includes('apply_plan') && decisions.at(-1) === 'finalize',
  );
  const runs = read('SELECT body FROM runs WHERE task_id=?');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'completed');
  const answers = read('SELECT body FROM task_run_results WHERE task_id=?');
  assert.equal(answers.length, 1);
  return {
    ...(legacy ? {} : { routeId: route.route_id }),
    decisions,
    tokens: calls.map((a) => ({
      input: a.receipt.input_tokens,
      output: a.receipt.output_tokens,
    })),
    publishedAnswer: answers[0].answer,
  };
}
