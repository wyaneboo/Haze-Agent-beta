// Run after a backend build with all three local publication folders set.
// No operator state, external search or simulated time. Pass --ollama
// to use the installed model and verify every persisted model receipt.
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';
import { fixtureDecision } from '../dist/agents/manager/fixture.js';
import { DatabaseSync } from 'node:sqlite';
import {
  installLocalCheck,
  model,
  verifyManager,
} from './research-ollama-check.mjs';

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
const native = process.argv[2] === '--ollama';
assert.equal(
  process.argv.length,
  native ? 3 : 2,
  'Use --ollama for live local inference or no flags for scripted decisions.',
);
const check = installLocalCheck({ inference: native });
let externalAttempts = 0;
const scopedFetch = globalThis.fetch;
globalThis.fetch = (request, init) => {
  const url = new URL(request instanceof Request ? request.url : request);
  if (url.origin !== 'http://127.0.0.1:11434' || !native) externalAttempts++;
  return scopedFetch(request, init);
};
const folder = await mkdtemp(
  resolve(import.meta.dirname, '../.state/local-sources-'),
);
console.log(folder);
const handler = createTaskHandler({
  stateDirectory: join(folder, 'tasks'),
  mode: 'live',
  env: { ...env, ...check.env },
  ...(native
    ? {}
    : {
        model: {
          selection: { provider: 'scripted', model: 'local-publications' },
          complete: async ({ context }) =>
            JSON.stringify(fixtureDecision(context)),
        },
      }),
});
const runtime = handler.runtime;
const proofDb = new DatabaseSync(join(folder, 'tasks', 'tasks.sqlite'), {
  readOnly: true,
});
const service = runtime.extension('research').service;
const repo = service.repository(localTaskIdentity);
const control = (action) =>
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, action),
  );
const started = Date.now();
const simulations = (id) =>
  service.library.search(repo.scope, id, {
    kind: 'simulation',
    geography: 'Malaysia',
  }).items;
try {
  const before = service.status(repo);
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
    assert.equal(externalAttempts, 0);
    assert.ok(
      Date.now() - started < (native ? 780000 : 240000),
      'Timed out waiting for local sources. Check configured folders.',
    );
    for (const o of repo.ongoing()) {
      if (completed.has(o.id) || !o.investigation_id) continue;
      const item = repo.attempt(o.investigation_id);
      if (!item.finished_at) {
        if (native && o.task_id)
          assert.ok(
            !['waiting', 'paused'].includes(
              runtime.store.read(o.task_id, localTaskIdentity).status,
            ),
            'The local Manager stopped making progress.',
          );
        continue;
      }
      const a = item.assessment;
      console.log(o.question, item.status, item.charged);
      assert.ok(
        a?.ambient || a?.peatland,
        'No comparison for ' + o.question + ' ' + JSON.stringify(item.gaps),
      );
      assert.ok(item.owned && item.current && !a.synthetic);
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
      const proof = native ? verifyManager(proofDb, item) : undefined;
      const answer =
        proof?.publishedAnswer ??
        JSON.parse(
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
  assert.equal(externalAttempts, 0);
  control('stop');
  assert.equal(service.status(repo).state, 'stopped');
  const results = before.local_cases.map(({ question }) => {
    const r = [...completed.values()].find((row) => row.question === question);
    assert.ok(r);
    return r;
  });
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
        scope: native
          ? 'Local Ollama Manager with the installed originals and external network blocked. Each study has its own population and comparator. No scientific qualification or operational authority.'
          : 'Isolated live backend with real publication files, a scripted Manager and blocked network. Each study has its own population and comparator. No qualified plan or operational authorization.',
        started: new Date(started).toISOString(),
        finished: new Date().toISOString(),
        externalAttempts,
        modelProvider: native ? model : 'scripted',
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
} finally {
  if (repo.state().state === 'running') control('stop');
  proofDb.close();
  await handler.close();
  globalThis.fetch = scopedFetch;
  check.restore();
}
