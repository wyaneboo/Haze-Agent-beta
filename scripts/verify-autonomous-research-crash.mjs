// Run after npm run build. The worker exits from the runtime's after-commit
// dispatch hook, without calling the supplied scheduler or closing SQLite.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createTaskHandler } from '../dist/tasks/http.js';
import { localTaskIdentity as identity } from '../dist/tasks/runtime.js';

const crashCode = 91;
const resources = ['model_calls', 'tool_calls', 'searches'];
const marker = 'before-dispatch.json';

function open(root, dispatchTask) {
  const handler = createTaskHandler({
    mode: 'fixture',
    stateDirectory: join(root, 'state'),
    env: { HAZE_TRACE_FILES: 'off', HAZE_TRACE_STDOUT: 'off' },
    trace: { directory: join(root, 'logs') },
    dispatchTask,
  });
  const { runtime } = handler;
  const service = runtime.extension('research').service;
  const repo = service.repository(identity);
  const post = (route, key, fields) => {
    const reply = runtime.handleExtensionHttp({
      method: 'POST',
      pathname: '/api/research/' + route,
      identity,
      key,
      query: new URLSearchParams(),
      body: { schema_version: 'haze.research.' + route + '.v1', ...fields },
    });
    assert.equal(reply.status, 200);
    return reply.body;
  };
  return {
    close: handler.close,
    store: runtime.store,
    repo,
    status: () => service.status(repo),
    tick: () => service.tick(identity),
    settings: (settings) =>
      post('settings', 'policy-' + repo.state().revision, {
        expected_revision: repo.state().revision,
        settings,
      }),
    control: (action, revision) =>
      post('control', action, {
        action,
        expected_revision: revision,
      }),
  };
}

function checkBudget(app, reserved) {
  const { budget } = app.status();
  // The scripted fixture cannot search. Its model and tool reservations
  // each fill one category's allowance, while all searches stay available.
  assert.equal(budget.minimum.max_searches, 0);
  for (const key of resources) {
    const pool = budget[key];
    const expected = reserved && key !== 'searches' ? pool.limit : 0;
    assert.ok(pool.limit > 0);
    assert.equal(pool.charged, 0, 'fixture should make no provider calls');
    assert.equal(pool.reserved, expected, key);
    assert.equal(pool.available, pool.limit - expected, key);
  }
}

async function crash(root) {
  let dispatchError;
  const app = open(root, (taskId) => {
    try {
      assert.equal(app.store.db.isTransaction, false);
      const [item] = app.repo.open();
      assert.equal(item.task_id, taskId);
      assert.equal(item.owned, true);
      assert.equal(item.reserved.searches, 0);
      assert.equal(app.store.read(taskId, identity).status, 'queued');
      assert.equal(app.store.attempts(taskId, identity).length, 0);
      checkBudget(app, true);
      writeFileSync(join(root, marker), JSON.stringify(item), { flag: 'wx' });
      process.exit(crashCode);
    } catch (error) {
      // After-commit delivery captures callback failures for recovery.
      // Preserve the actual failed assertion for the parent test.
      dispatchError = error;
      throw error;
    }
  });
  try {
    // A single category gives exactly one full reservation per day.
    const settings = app.status().settings;
    app.settings({
      ...settings,
      concurrency: 1,
      categories: settings.categories.map((c) => ({
        ...c,
        enabled: c.id === 'mortality',
      })),
    });
    app.control('start', 2);
    if (dispatchError) throw dispatchError;
    assert.fail('Expected the dispatch fault to terminate this process');
  } finally {
    await app.close();
  }
}

function checkBinding(app, saved) {
  const { items, total } = app.repo.history(saved.objective_id, {
    limit: 2,
    offset: 0,
  });
  assert.equal(total, 1);
  assert.equal(items[0].id, saved.id);
  assert.equal(items[0].run_id, saved.run_id);
  assert.equal(items[0].task_id, saved.task_id);
  const task = app.store.read(saved.task_id, identity);
  assert.equal(task.runs.length, 1);
  assert.equal(task.current_run_id, saved.run_id);
  assert.equal(
    app.store.db.prepare('SELECT count(*) AS n FROM tasks').get().n,
    1,
  );
  return task;
}

async function verify(root) {
  const child = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), '--crash', root],
    {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 25000,
      killSignal: 'SIGKILL',
    },
  );
  if (child.error) throw child.error;
  assert.equal(child.status, crashCode, child.stderr);
  const saved = JSON.parse(await readFile(join(root, marker), 'utf8'));
  const app = open(root);
  let generation;
  try {
    // Inspect the recovered reservation before the queued runtime microtask runs.
    assert.deepEqual(app.repo.open(), [saved]);
    assert.equal(checkBinding(app, saved).status, 'queued');
    checkBudget(app, true);
    assert.equal(app.control('start', 2).revision, 3);
    app.tick();
    app.tick();
    checkBudget(app, true);
    const deadline = Date.now() + 30000;
    while (app.repo.open().length && Date.now() < deadline) {
      await delay(100);
      app.tick();
    }
    assert.equal(checkBinding(app, saved).status, 'completed');
    assert.equal(app.repo.open().length, 0);
    assert.ok(app.repo.attempt(saved.id).finished_at);
    checkBudget(app, false);
    app.control('stop', app.status().revision);
    generation = app.status().generation;
    assert.equal(generation, saved.generation + 1);
    // Force work due so a broken Stop fence cannot pass just by being idle.
    app.settings({ ...app.status().settings, target: 11 });
    assert.equal(app.status().backlog, 1);
  } finally {
    await app.close();
  }
  const restarted = open(root);
  try {
    restarted.tick();
    await delay(150);
    restarted.tick();
    assert.equal(restarted.status().state, 'stopped');
    assert.equal(restarted.status().generation, generation);
    assert.equal(restarted.status().active, 0);
    assert.equal(restarted.status().backlog, 1);
    assert.equal(checkBinding(restarted, saved).status, 'completed');
    checkBudget(restarted, false);
  } finally {
    await restarted.close();
  }
}

if (process.argv[2] === '--crash') {
  await crash(process.argv[3]);
} else {
  const root = await mkdtemp(join(tmpdir(), 'haze-research-crash-'));
  try {
    await verify(root);
  } finally {
    assert.equal(dirname(resolve(root)), resolve(tmpdir()));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
  console.log(
    'Fixture crash recovery passed. One task and run, reservation released, Stop persisted with work due.',
  );
}
