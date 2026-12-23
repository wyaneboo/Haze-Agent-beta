import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createExecutionRegistry } from '../../app/composition.js';
import { ModelRouteRegistry } from '../../app/adapters/model-routes.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import { defaults } from '../../app/capabilities/research/policy.js';
import { literatureSearch } from '../../app/capabilities/research/assessment/originals.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';

let directory: string;
let active: TaskRuntime | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await active?.close();
  active = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function setup() {
  directory = await mkdtemp(join(tmpdir(), 'scheduled-provider-'));
  vi.useFakeTimers({
    now: Date.parse('2026-01-01T15:59:30Z'),
    toFake: ['Date', 'setTimeout', 'clearTimeout'],
  });
  const dispatched: string[] = [];
  async function open(cpuOnly = false) {
    await active?.close();
    const env = {
      HAZE_RESEARCH_OLLAMA_MODEL: 'qwen2.5:1.5b',
      HAZE_RESEARCH_LITERATURE: 'europepmc',
      HAZE_RESEARCH_OLLAMA_CPU_ONLY: String(cpuOnly),
    };
    const runtime = new TaskRuntime({
      mode: 'live',
      stateDirectory: directory,
      env,
      registry: createExecutionRegistry({ mode: 'live', env }),
      dispatchTask(id) {
        dispatched.push(id);
      },
    });
    active = runtime;
    const { store } = runtime;
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    const repo = service.repository(localTaskIdentity);
    service.recover(localTaskIdentity);
    service.start();
    const tick = () => service.tick(localTaskIdentity);
    const status = () => service.status(repo);
    const control = (action: 'start' | 'pause' | 'resume' | 'stop') =>
      store.transaction(() =>
        service.control(repo, repo.state().revision, action),
      );
    const configure = (cadence = defaults.cadence) =>
      store.transaction(() =>
        service.configure(repo, repo.state().revision, {
          ...defaults,
          cadence,
          concurrency: 1,
          idleMinutes: 720,
        }),
      );
    const finish = (
      outcome: number | 'offline' | 'timeout' | 'tool' | 'success',
    ) => {
      const id = dispatched.at(-1)!;
      const item = repo.byTask(id)!;
      if (outcome === 'offline')
        store.stop(
          id,
          'failed',
          'model_route_unavailable',
          'Model metadata unavailable',
        );
      else {
        const manager = store.ensureManager(id, item.run_id, {
          definition_id: 'core.manager.coordinator',
          definition_version: '4',
          capability: 'core.manager',
          role: 'Manager',
          brief: 'Select a registered research plan.',
          max_model_calls: 2,
        });
        const worker =
          outcome === 'tool'
            ? store.createAssignments(id, item.run_id, item.task_revision, [
                {
                  role: 'HazeOps',
                  definition_id: literatureSearch.id,
                  definition_version: literatureSearch.version,
                  capability: literatureSearch.capability,
                  brief: literatureSearch.instructions,
                  tools: [...literatureSearch.tools],
                  max_model_calls: 0,
                },
              ])[0]!
            : manager;
        store.acquireAssignment(id, worker.id);
        const a = store.chargeAttempt(
          id,
          worker.id,
          outcome === 'tool' ? 'tool' : 'model',
          outcome === 'tool' ? { tool: literatureSearch.tools[0]! } : {},
        );
        if (outcome === 'timeout')
          store.interruptUnknown(id, a.id, {
            outcome: 'unknown',
            message: 'Timed out',
          });
        else {
          store.completeAttempt(
            id,
            a.id,
            outcome === 'success'
              ? { receipt: { http_status: 200 }, output: 'done' }
              : {
                  receipt: { http_status: outcome === 'tool' ? 503 : outcome },
                  error: 'Failed request',
                },
          );
          store.stop(id, 'failed', 'execution_failed', 'Could not finish.');
        }
      }
      tick();
    };
    return { status, tick, control, configure, finish, repo, store, service };
  }
  const f = await open();
  f.configure();
  f.control('start');
  expect(dispatched).toHaveLength(1);
  return { ...f, dispatched, open };
}

it.each([
  ['invalid_lookup_input', 'Lookup rejected.', /lookup/i],
  [
    'execution_failed',
    JSON.stringify([
      {
        code: 'unrecognized_keys',
        keys: ['artifacts', 'purpose'],
        path: [],
        message: 'Unrecognized keys',
      },
    ]),
    /validation/i,
  ],
  ['provider_error', 'Private provider diagnostic', /provider/i],
] as const)(
  'keeps %s out of research evidence and library leads',
  async (code, message, expected) => {
    const { dispatched, store, service, repo, tick } = await setup();
    const id = dispatched[0]!;
    store.stop(id, 'failed', code, message);
    tick();
    const item = repo.byTask(id)!;
    expect(item.gaps).toEqual([]);
    expect(item.failure?.code).toBe(code);
    expect(item.summary).toMatch(expected);
    expect(item.summary).not.toContain(message);
    const [hit] = service.library.search(repo.scope, item.id, {
      includeStale: true,
    }).items;
    expect(hit?.nextEvidence).toEqual([]);
    expect(hit?.summary).toMatch(expected);
    expect(store.read(id, localTaskIdentity).error).toEqual({ code, message });
  },
);

it('projects legacy task failures without changing saved diagnostics or scientific gaps', async () => {
  const { dispatched, store, service, repo, tick } = await setup();
  const id = dispatched[0]!;
  const message = 'Private provider diagnostic';
  const gap = 'Missing exposure measurements.';
  store.stop(id, 'failed', 'provider_error', message);
  tick();
  const item = repo.byTask(id)!;
  delete item.failure;
  item.summary = 'Klang — ' + message;
  item.gaps = [
    message,
    'The exact assessment and independent review were not both completed.',
    gap,
  ];
  repo.saveAttempt(item);
  const [history] = service.history(repo, item.objective_id, {
    limit: 5,
    offset: 0,
  }).items;
  for (const row of [history!, service.detail(repo, item.id)]) {
    expect(row.gaps).toEqual([gap]);
    expect(row.summary).not.toContain(message);
    expect(row.failure?.code).toBe('provider_error');
  }
  expect(repo.byTask(id)).toEqual(item);
});

it.each([503, 500, 429, 'offline', 'timeout'] as const)(
  'defers other scheduled work after %s without another charge and wakes at the retry time',
  async (reason) => {
    const { finish, status, dispatched, tick, configure, control } =
      await setup();
    finish(reason);
    expect(dispatched).toHaveLength(1);
    const due = new Date(Date.now() + 60000).toISOString();
    const after = status();
    expect(after.next_due).toBe(due);
    expect(after.reason).toContain('scheduled model');
    expect(after.budget.model_calls.charged).toBe(
      reason === 'offline' || reason === 'timeout' ? 0 : 1,
    );
    expect(after.budget.model_calls.reserved).toBe(
      reason === 'timeout' ? 40 : 0,
    );
    expect(after).not.toHaveProperty('provider_wait');
    if (reason === 'timeout')
      expect(after.remote_pending).toEqual([dispatched[0]]);
    tick();
    configure();
    control('pause');
    expect(status().next_due).toBeNull();
    control('resume');
    await vi.advanceTimersByTimeAsync(59999);
    expect(status().next_due).toBe(due);
    expect(dispatched).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(dispatched).toHaveLength(2);
    expect(dispatched[1]).not.toBe(dispatched[0]);
    expect(status().budget.model_calls.charged).toBe(0);
    if (reason === 'timeout')
      expect(status().remote_pending).toEqual([dispatched[0]]);
  },
);

it('allows early discovery only after the scheduled provider retry time', async () => {
  const { finish, repo, status, dispatched } = await setup();
  for (const objective of repo.ongoing()) {
    if (objective.investigation_id) continue;
    objective.next_due = objective.schedule.discovery = new Date(
      Date.now() + 3600000,
    ).toISOString();
    repo.saveObjective(objective);
  }
  finish(503);
  expect(status()).toMatchObject({ active: 0, backlog: 0 });
  expect(status()).not.toHaveProperty('run_next');
  await vi.advanceTimersByTimeAsync(60000);
  expect(dispatched).toHaveLength(1);
  expect(status()).toHaveProperty('run_next');
});

it('keeps increasing waits across Stop and restart, then resets after an accepted decision', async () => {
  const f = await setup();
  f.finish(503);
  f.control('stop');
  const g = await f.open();
  g.control('start');
  expect(f.dispatched).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60000);
  expect(f.dispatched).toHaveLength(2);
  g.finish(503);
  expect(g.status().next_due).toBe(new Date(Date.now() + 120000).toISOString());
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.dispatched).toHaveLength(3);
  g.finish('success');
  expect(f.dispatched).toHaveLength(4);
  g.finish(500);
  expect(g.status().next_due).toBe(new Date(Date.now() + 60000).toISOString());
  g.control('stop');
  await vi.advanceTimersByTimeAsync(120000);
  expect(f.dispatched).toHaveLength(4);
  expect(g.status().state).toBe('stopped');
});

it('bounds consecutive offline waits at thirty minutes and makes no model charges', async () => {
  const f = await setup();
  // Keep discovery due after each of the five original objectives completes.
  f.configure({
    ...defaults.cadence,
    discovery: { min: 1, normal: 1, max: 1 },
  });
  for (const minutes of [1, 2, 4, 8, 16, 30, 30]) {
    const count = f.dispatched.length;
    f.finish('offline');
    expect(f.status().next_due).toBe(
      new Date(Date.now() + minutes * 60000).toISOString(),
    );
    expect(f.status().budget.model_calls.charged).toBe(0);
    await vi.advanceTimersByTimeAsync(minutes * 60000 - 1);
    expect(f.dispatched).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.dispatched).toHaveLength(count + 1);
  }
});

it('does not carry a wait to a different scheduled route', async () => {
  const f = await setup();
  f.finish(503);
  expect(f.dispatched).toHaveLength(1);
  const g = await f.open(true);
  g.tick();
  expect(f.dispatched).toHaveLength(2);
});

it.each([200, 400, 'tool'] as const)(
  'does not defer unrelated work after %s',
  async (reason) => {
    const f = await setup();
    f.finish(reason);
    expect(f.dispatched).toHaveLength(2);
  },
);

it.each(['unavailable', 'overloaded'] as const)(
  'holds other scheduled objectives after an %s local server response through the real adapter',
  async (failure) => {
    directory = await mkdtemp(join(tmpdir(), 'local-manager-wait-'));
    const name = 'qwen2.5:1.5b';
    const digest =
      '65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b';
    const env = {
      HAZE_RESEARCH_OLLAMA_MODEL: name,
      HAZE_RESEARCH_LITERATURE: 'europepmc',
    };
    const calls: string[] = [];
    const root = 'http://127.0.0.1:11434/api/';
    const routes = new ModelRouteRegistry(env, (url) => {
      const endpoint = url instanceof Request ? url.url : url.toString();
      calls.push(endpoint);
      if (endpoint === root + 'tags' && failure === 'overloaded')
        return Promise.resolve(Response.json({ models: [{ name, digest }] }));
      return Promise.resolve(
        new Response('Unavailable', {
          status: 503,
          headers: { 'Retry-After': '180' },
        }),
      );
    });
    const runtime = new TaskRuntime({
      mode: 'live',
      stateDirectory: directory,
      env,
      modelRoutes: routes,
      registry: createExecutionRegistry({ mode: 'live', env }),
    });
    active = runtime;
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    const repo = service.repository(localTaskIdentity);
    const start = Date.now();
    runtime.store.transaction(() => {
      service.configure(repo, 1, { ...defaults, concurrency: 1 });
      service.control(repo, 2, 'start');
    });
    service.start();
    await vi.waitFor(
      () => {
        expect(service.status(repo).reason).toContain('scheduled model');
      },
      { timeout: 15000, interval: 150 },
    );
    service.tick(localTaskIdentity);
    const status = service.status(repo);
    expect(status.active).toBe(0);
    expect(status.backlog).toBeGreaterThan(0);
    expect(status.budget.model_calls.charged).toBe(
      failure === 'overloaded' ? 1 : 0,
    );
    expect(status.budget.model_calls.reserved).toBe(0);
    expect(calls).toEqual(
      failure === 'overloaded'
        ? [root + 'tags', root + 'chat']
        : [root + 'tags'],
    );
    expect(Date.parse(status.next_due!)).toBeGreaterThanOrEqual(start + 180000);
  },
  25000,
);
