import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createExecutionRegistry } from '../../app/composition.js';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import type { TaskRuntimeExtensionHost } from '../../app/orchestration/ports.js';
import {
  TaskRuntime,
  localTaskIdentity as identity,
} from '../../app/tasks/runtime.js';
import { TaskStore } from '../../app/tasks/store.js';

const search = 'haze-web-search';
const read = 'haze-captured-excerpt';
const request = taskRequestSchema.parse({
  schema_version: 'haze.task.request.v3',
  objective: 'Review the published original.',
  evidence_tools: [search, read],
});
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose();
});
async function directory() {
  const root = await mkdtemp(join(tmpdir(), 'task-tool-limits-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  return root;
}

function ledger(root: string) {
  const store = new TaskStore(root);
  cleanup.push(() => {
    if (store.db.isOpen) store.close();
  });
  return store;
}
function admit(store: TaskStore, cap?: number) {
  return store.admit(request, identity, randomUUID(), {
    mode: 'fixture',
    tools: [search, read],
    limits: {
      max_tool_calls: 3,
      ...(cap === undefined ? {} : { per_tool: { [search]: cap } }),
    },
  }).task.id;
}
function workers(store: TaskStore, id: string) {
  const task = store.read(id, identity);
  const jobs = store.createAssignments(
    id,
    task.current_run_id,
    task.objective_revision,
    ['first', 'second'].map((name) => ({
      role: 'HazeOps',
      capability: 'test',
      definition_id: 'test.' + name,
      definition_version: '1',
      brief: 'Review evidence.',
      tools: [search, read],
    })),
  );
  for (const job of jobs)
    expect(store.acquireAssignment(id, job.id)).not.toBeNull();
  return jobs;
}
function control(store: TaskStore, id: string, action: 'resume' | 'continue') {
  const task = store.read(id, identity);
  store.control(id, identity, randomUUID(), {
    schema_version: 'haze.task.control.v3',
    action,
    expected_run_id: task.current_run_id,
    expected_generation: task.generation,
    expected_objective_revision: task.objective_revision,
    expected_state_revision: task.state_revision,
  });
}

it('charges failed and interrupted searches across workers and restart, preserving a new run’s allowance', async () => {
  const root = await directory();
  const store = ledger(root);
  const id = admit(store, 2);
  const workersBefore = workers(store, id);
  const failed = store.chargeAttempt(id, workersBefore[0]!.id, 'tool', {
    tool: search,
  });
  store.completeAttempt(id, failed.id, { error: 'Transient failure.' });
  store.chargeAttempt(id, workersBefore[1]!.id, 'tool', { tool: search });
  store.close();
  const recovered = ledger(root);
  expect(recovered.attempts(id, identity).map((a) => a.status)).toEqual([
    'failed',
    'unknown',
  ]);
  control(recovered, id, 'resume');
  const worker = workersBefore[0]!.id;
  recovered.acquireAssignment(id, worker);
  const before = recovered.read(id, identity);
  expect(() =>
    recovered.chargeAttempt(id, worker, 'tool', { tool: search }),
  ).toThrow(/haze-web-search/);
  expect(recovered.read(id, identity)).toEqual(before);
  expect(recovered.attempts(id, identity)).toHaveLength(2);
  recovered.chargeAttempt(id, worker, 'tool', { tool: read });
  expect(recovered.read(id, identity).usage.tool_calls).toBe(3);
  recovered.stop(id, 'failed', 'test', 'End this run.');
  control(recovered, id, 'continue');
  const next = workers(recovered, id)[0]!;
  expect(recovered.read(id, identity).limits.per_tool).toEqual({ [search]: 2 });
  recovered.chargeAttempt(id, next.id, 'tool', { tool: search });
  expect(recovered.read(id, identity).usage.tool_calls).toBe(1);
});

it('enforces zero before the first charge and leaves other tools available', async () => {
  const store = ledger(await directory());
  const id = admit(store, 0);
  const job = workers(store, id)[0]!;
  expect(() =>
    store.chargeAttempt(id, job.id, 'tool', { tool: search }),
  ).toThrow(/haze-web-search/);
  expect(store.attempts(id, identity)).toEqual([]);
  expect(store.read(id, identity).usage.tool_calls).toBe(0);
  store.chargeAttempt(id, job.id, 'tool', { tool: read });
  expect(store.read(id, identity).usage.tool_calls).toBe(1);
});

it('shares the remaining allowance across assignments before either receives a result', async () => {
  const store = ledger(await directory());
  const id = admit(store, 1);
  const jobs = workers(store, id);
  store.chargeAttempt(id, jobs[0]!.id, 'tool', { tool: search });
  expect(() =>
    store.chargeAttempt(id, jobs[1]!.id, 'tool', { tool: search }),
  ).toThrow(/haze-web-search/);
  expect(store.attempts(id, identity)).toHaveLength(1);
});

it('preserves the aggregate ceiling without per-tool caps', async () => {
  const store = ledger(await directory());
  const id = admit(store);
  const job = workers(store, id)[0]!;
  for (let i = 0; i < 3; i++)
    store.chargeAttempt(id, job.id, 'tool', { tool: search });
  expect(() => store.chargeAttempt(id, job.id, 'tool', { tool: read })).toThrow(
    /Tool attempts exhausted/,
  );
  expect(store.attempts(id, identity)).toHaveLength(3);
});

it('persists stricter extension and server caps, preserves other limits and keeps caps outside task requests', async () => {
  const registry = createExecutionRegistry({ mode: 'fixture', env: {} });
  let host!: TaskRuntimeExtensionHost;
  registry.registerExtension((value) => {
    host = value;
    return { id: 'test-limits' };
  });
  const server = { [search]: 1, [read]: 4, 'example.unrelated': 5 };
  const runtime = new TaskRuntime({
    stateDirectory: await directory(),
    mode: 'fixture',
    env: {},
    registry,
    limits: { per_tool: server },
    dispatchTask: () => undefined,
  });
  cleanup.push(() => runtime.close());
  expect(host.investigationLimits?.per_tool).toEqual(server);
  const cap = { [search]: 2, [read]: 0, 'example.local': 1 };
  const { task_id } = host.admitTask(request, randomUUID(), identity, cap);
  const task = host.readTask(task_id, identity);
  expect(task.limits.per_tool).toEqual({
    ...server,
    [read]: 0,
    'example.local': 1,
  });
  expect(task.runs[0]?.limits.per_tool).toEqual(task.limits.per_tool);
  expect(task.permissions.tools).not.toContain('example.local');
  expect(
    taskRequestSchema.safeParse({ ...request, per_tool: cap }).success,
  ).toBe(false);
  const direct = runtime.admit(request, randomUUID());
  expect(host.readTask(direct.task_id, identity).limits.per_tool).toEqual(
    server,
  );
});
