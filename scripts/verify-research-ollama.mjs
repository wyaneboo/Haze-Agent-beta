// After npm run build, run with --run and HAZE_MY_2015_DIRECTORY.
// Uses the backend's opt-in native route for scheduled research.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity } from '../dist/tasks/runtime.js';

import {
  installLocalCheck,
  model,
  verifyManager,
} from './research-ollama-check.mjs';

const root = resolve(import.meta.dirname, '../.state');
async function run() {
  const originals = process.env.HAZE_MY_2015_DIRECTORY;
  assert.ok(originals?.trim(), 'Set the 2015 archive directory.');
  await mkdir(root, { recursive: true });
  const state = await mkdtemp(join(root, 'model-proof-'));
  console.log(state);
  const check = await installLocalCheck();
  const env = {
    HAZE_MY_2015_DIRECTORY: originals,
    ...check.env,
    HAZEOPS_SCHEDULER: 'off',
    HAZE_TRACE_FILES: 'off',
    HAZE_TRACE_STDOUT: 'off',
    HAZE_RESEARCH_LITERATURE: 'europepmc',
  };
  const handler = createTaskHandler({
    mode: 'live',
    stateDirectory: state,
    env,
  });
  const runtime = handler.runtime;
  const service = runtime.extension('research').service;
  const repo = service.repository(localTaskIdentity);
  const control = (action) =>
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, action),
    );
  try {
    const before = service.status(repo);
    assert.equal(before.state, 'stopped');
    assert.equal(before.local_cases.length, 1);
    runtime.store.transaction(() =>
      service.configure(repo, before.revision, {
        ...before.settings,
        categories: before.settings.categories.map((c) => ({
          ...c,
          enabled: c.id === 'public_health',
        })),
        concurrency: 1,
        daily: { searches: 0, model_calls: 40, tool_calls: 40 },
      }),
    );
    const started = Date.now();
    control('start');
    while (true) {
      assert.ok(
        Date.now() - started < 320000,
        'Local Manager exceeded the exercise deadline.',
      );
      const o = repo
        .ongoing()
        .find((o) => o.question === before.local_cases[0].question);
      if (o?.task_id) {
        const task = runtime.store.read(o.task_id, localTaskIdentity);
        const item = repo.byTask(o.task_id);
        assert.ok(
          !['waiting', 'paused', 'needs_input', 'waiting_for_input'].includes(
            task.status,
          ),
          'Manager paused before completion. Check the retained task.',
        );
        if (item.finished_at) {
          assert.ok(
            item.current && item.assessment?.peatland,
            'No verified preview. Check the retained task.',
          );
          break;
        }
      }
      await sleep(750);
    }
  } finally {
    if (repo.state().state !== 'stopped') control('stop');
    await handler.close();
    check.restore();
  }
  return state;
}

function summary(folder) {
  const db = new DatabaseSync(join(folder, 'tasks.sqlite'), { readOnly: true });
  try {
    const read = (sql) =>
      db
        .prepare(sql)
        .all()
        .map(({ body }) => JSON.parse(body));
    const [state] = read('SELECT body FROM research_state');
    assert.equal(state.state, 'stopped');
    const items = read('SELECT body FROM research_investigations');
    assert.equal(items.length, 1);
    const [item] = items;
    const assessment = item.assessment;
    assert.ok(
      item.current &&
        item.owned &&
        !item.remote_pending &&
        !assessment.synthetic,
    );
    assert.equal(item.status, 'gap');
    assert.equal(assessment.input.mode, 'live');
    assert.equal(assessment.peatland?.avoidedUSD, 320000000);
    assert.equal(assessment.screening?.votes.length, 4);
    assert.equal(assessment.scientificallyQualified, false);
    assert.equal(item.charged.searches, 0);
    assert.deepEqual(
      [...assessment.highestPotential, ...assessment.mostRobust],
      [],
    );
    const { decisions, tokens, publishedAnswer, routeId } = verifyManager(
      db,
      item,
      { allowLegacy: mode === '--report' },
    );
    assert.ok(publishedAnswer.includes(assessment.gaps[0]));
    assert.match(
      publishedAnswer,
      /no (?:human qualification|operational recommendation)/i,
    );
    return {
      scope:
        'Isolated local Manager exercise with a constrained response grammar, one registered comparison and zero web searches. This test confers no human approval or operational authority.',
      model,
      ...(routeId ? { routeId } : {}),
      decisions,
      state: state.state,
      investigation: item.id,
      task: item.task_id,
      started: item.started_at,
      finished: item.finished_at,
      charged: item.charged,
      tokens,
      assignments: item.activities.map(({ role, status }) => ({
        role,
        status,
      })),
      qualified: assessment.scientificallyQualified,
      publishedAnswer,
      comparison: assessment.peatland,
      automatedChecks: assessment.history.filter((h) =>
        h.action.startsWith('Screen evidence'),
      ),
      sources: assessment.sources.map(({ id, rawHash, locator }) => ({
        id,
        rawHash,
        locator,
      })),
      gaps: assessment.gaps,
    };
  } finally {
    db.close();
  }
}

const [, , mode, name] = process.argv;
assert.ok(
  (mode === '--run' && !name) ||
    (mode === '--report' && /^model-proof-[a-zA-Z0-9]{6}$/.test(name ?? '')),
  'Use --run or --report model-proof-XXXXXX',
);
const folder = mode === '--run' ? await run() : join(root, name);
const report = summary(folder);
const output = join(folder, 'manager-report.json');
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
console.log(output);
