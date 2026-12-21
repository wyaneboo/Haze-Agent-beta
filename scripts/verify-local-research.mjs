// Run after a backend build with all three local publication folders set.
// Pass --openai to run all seven scheduled questions through the OpenAI API.
// Omit the flag for a deterministic integration test with scripted decisions.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';
import { fixtureDecision } from '../dist/agents/manager/fixture.js';
import { DatabaseSync } from 'node:sqlite';
import { installResearchCheck } from './research-openai-check.mjs';

const openai = process.argv[2] === '--openai';
assert.equal(
  process.argv.length,
  openai ? 3 : 2,
  'Use --openai for OpenAI API inference or no flags for a deterministic scripted test.',
);
const env = {
  HAZEOPS_SCHEDULER: 'off',
  HAZE_TRACE_FILES: 'off',
  HAZE_TRACE_STDOUT: 'off',
  HAZE_RESEARCH_LITERATURE: 'europepmc',
};
for (const key of [
  'HAZE_MY_2015_DIRECTORY',
  'HAZE_CREA_2019_DIRECTORY',
  'HAZE_BMJ_2019_DIRECTORY',
]) {
  assert.ok(process.env[key]?.trim(), 'Set ' + key);
  env[key] = process.env[key];
}
const root = resolve(import.meta.dirname, '../.state');
await mkdir(root, { recursive: true });
const folder = await mkdtemp(join(root, 'local-sources-'));
const check = await installResearchCheck({ openai });
let handler;
let proofDb;
try {
  console.log(folder);
  console.log(openai ? 'OpenAI API' : 'Deterministic scripted test');
  handler = createTaskHandler({
    stateDirectory: join(folder, 'tasks'),
    mode: 'live',
    env: { ...env, ...check.env },
    ...(openai
      ? {}
      : {
          model: {
            selection: { provider: 'scripted', model: 'local-publications' },
            complete: async ({ context }) =>
              JSON.stringify(fixtureDecision(context)),
          },
        }),
  });
  proofDb = new DatabaseSync(join(folder, 'tasks', 'tasks.sqlite'), {
    readOnly: true,
  });
  const { runtime } = handler;
  const service = runtime.extension('research').service;
  const repo = service.repository(localTaskIdentity);
  const control = (action) =>
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, action),
    );
  try {
    await verifyScheduledQuestions({ runtime, service, repo, control });
  } finally {
    if (repo.state().state === 'running') control('stop');
  }
} finally {
  try {
    proofDb?.close();
    await handler?.close();
  } finally {
    check.restore();
  }
}

async function verifyScheduledQuestions({ runtime, service, repo, control }) {
  const started = Date.now();
  const simulations = (id) =>
    service.library.search(repo.scope, id, {
      kind: 'simulation',
      geography: 'Malaysia',
    }).items;
  const before = service.status(repo);
  if (openai)
    assert.deepEqual(before.manager_models?.scheduled, {
      provider: 'openai',
      model: check.model,
      connection: 'network',
    });
  assert.equal(before.state, 'stopped');
  assert.equal(before.budget.minimum.max_searches, 0);
  assert.equal(before.local_cases.length, 7);
  assert.equal(before.local_cases[0].category, 'mortality');
  assert.equal(repo.ongoing().length, 0);
  runtime.store.transaction(() =>
    service.configure(repo, before.revision, {
      ...before.settings,
      daily: { ...before.settings.daily, searches: 0 },
    }),
  );
  control('start');
  // Observe the scheduler without calling tick, fast-forwarding or issuing tasks.
  const completed = new Map();
  while (completed.size < before.local_cases.length) {
    assert.equal(check.externalAttempts, 0);
    assert.ok(
      Date.now() - started < (openai ? 780000 : 240000),
      'Timed out waiting for local sources. Check configured folders.',
    );
    for (const o of repo.ongoing()) {
      if (completed.has(o.id) || !o.investigation_id) continue;
      const item = repo.attempt(o.investigation_id);
      if (!item.finished_at) {
        if (openai && o.task_id)
          assert.ok(
            !['waiting', 'paused'].includes(
              runtime.store.read(o.task_id, localTaskIdentity).status,
            ),
            'The OpenAI Manager stopped making progress.',
          );
        continue;
      }
      const a = item.assessment;
      console.log(o.question, item.status, item.charged);
      assert.ok(
        a?.ambient || a?.peatland,
        'No comparison for ' + o.question + ' ' + JSON.stringify(item.gaps),
      );
      assert.ok(
        item.owned && item.current && !item.remote_pending && !a.synthetic,
      );
      assert.equal(a.status, 'gap');
      assert.equal(a.scientificallyQualified, false);
      const checks = a.history.filter((h) =>
        h.action.startsWith('Screen evidence'),
      );
      assert.equal(checks.length, a.peatland ? 4 : 3);
      assert.equal(a.screening?.votes.length, checks.length);
      assert.ok(
        checks.every(
          (h, index) =>
            h.sources[0] === a.screening.votes[index].id &&
            h.sources.length > 1 &&
            h.sources
              .slice(1)
              .every((id) => a.sources.some((s) => s.id === id)),
        ),
      );
      assert.deepEqual([...a.highestPotential, ...a.mostRobust], []);
      assert.equal(item.charged.searches, 0);
      const summaries = simulations(item.id);
      const rows = a.ambient?.row.scenarios.length ?? 1;
      assert.equal(summaries.length, rows);
      assert.equal(
        service.library.search(repo.scope, item.id, { kind: 'plan' }).items
          .length,
        0,
      );
      assert.ok(summaries.every((s) => s.verification.includes('conditional')));
      const proof = openai ? check.verifyManager(proofDb, item) : undefined;
      const answer = openai
        ? proof.publishedAnswer
        : JSON.parse(
            proofDb
              .prepare('SELECT body FROM task_run_results WHERE task_id=?')
              .get(item.task_id).body,
          ).answer;
      assert.match(
        answer,
        a.peatland
          ? /modeled health losses in 2015 USD/u
          : /Published conditional exposure scenarios/u,
      );
      if (a.peatland) {
        assert.match(answer, /USD 320 million avoided/u);
        assert.match(answer, /24\.6% reduction/u);
      }
      if (a.ambient)
        for (const s of a.ambient.row.scenarios)
          assert.ok(answer.includes(s.reductionPercent.toFixed(2) + '%'));
      completed.set(o.id, {
        ...(proof
          ? {
              manager: proof,
              charged: item.charged,
              task: item.task_id,
            }
          : { publishedAnswer: answer }),
        category: o.category,
        question: o.question,
        started: item.started_at,
        finished: item.finished_at,
        investigation: item.id,
        review: a.status,
        qualified: a.scientificallyQualified,
        targetPercent: a.targetPercent,
        automatedChecks: checks,
        conditionalSimulations: summaries.map((s) => ({
          name: s.mechanism,
          result: s.projectedResult,
        })),
        comparison: a.ambient ?? a.peatland,
        sources: a.sources.map(({ id, rawHash, locator }) => ({
          id,
          rawHash,
          locator,
        })),
        gaps: a.gaps,
      });
    }
    if (completed.size < before.local_cases.length) await wait(500);
  }
  const state = service.status(repo);
  assert.equal(state.backlog, 5);
  assert.equal(
    state.budget.searches.charged + state.budget.searches.reserved,
    0,
  );
  assert.equal(check.externalAttempts, 0);
  control('stop');
  assert.equal(service.status(repo).state, 'stopped');
  const results = before.local_cases.map(({ question }) => {
    const r = [...completed.values()].find((row) => row.question === question);
    assert.ok(r);
    return r;
  });
  const receiptCount = openai
    ? results.reduce((n, r) => n + r.manager.tokens.length, 0)
    : 0;
  if (openai) assert.ok(receiptCount >= results.length);
  assert.equal(
    check.apiCalls,
    receiptCount,
    'API calls must match saved OpenAI receipts.',
  );
  const simulationCount = results.reduce(
    (n, r) => n + r.conditionalSimulations.length,
    0,
  );
  assert.equal(simulationCount, 12);
  const checkCount = results.reduce((n, r) => n + r.automatedChecks.length, 0);
  assert.equal(checkCount, 22);
  const file = join(folder, 'results.json');
  await writeFile(
    file,
    JSON.stringify(
      {
        scope:
          (openai
            ? 'OpenAI API Manager with outbound requests restricted to the OpenAI API.'
            : 'Deterministic integration test with a scripted Manager, blocked network and no model inference.') +
          ' All seven questions used local publication files with no external literature searches. Each study has its own population and comparator. Results are conditional, with no scientific qualification or operational authority.',
        started: new Date(started).toISOString(),
        finished: new Date().toISOString(),
        externalAttempts: check.externalAttempts,
        apiCalls: check.apiCalls,
        structuredCalls: check.structuredCalls,
        receiptCount,
        modelProvider: openai ? 'openai' : 'scripted',
        ...(openai ? { model: check.model } : {}),
        state: 'stopped',
        discoveryBacklog: state.backlog,
        priority: state.categories,
        simulationCount,
        checkCount,
        results,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx' },
  );
  console.log(file);
}
