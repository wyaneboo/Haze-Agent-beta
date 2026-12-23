import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, afterEach, vi } from 'vitest';
import { createExecutionRegistry } from '../../app/composition.js';
import { createTaskHandler } from '../../app/tasks/http.js';
import type { TaskRecord } from '../../app/contracts/tasks.js';
import type { AttemptRecord } from '../../app/tasks/store.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import type {
  Objective,
  Investigation,
} from '../../app/capabilities/research/repository.js';
import {
  accountingDay,
  defaults,
  interval,
} from '../../app/capabilities/research/policy.js';
type Status = ReturnType<ResearchCoordinator['status']>;
type Admitted = { kind: string; task: { task_id: string } };

const question =
  'How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});
async function setup(
  options: {
    run?: boolean;
    env?: NodeJS.ProcessEnv;
    directory?: string;
    registry?: ReturnType<typeof createExecutionRegistry>;
  } = {},
) {
  const directory =
    options.directory ?? (await mkdtemp(join(tmpdir(), 'haze-research-')));
  if (!options.directory)
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const pending: string[] = [];
  const handler = createTaskHandler({
    stateDirectory: directory,
    mode: 'fixture',
    env: options.env ?? {},
    ...(options.registry ? { registry: options.registry } : {}),
    ...(!options.run
      ? {
          dispatchTask: (id: string) => {
            pending.push(id);
          },
        }
      : {}),
  });
  // Synchronous fixture work can outlast Node's idle socket timeout under
  // load. Let teardown close the local connections between test cases.
  const server = createServer({ keepAliveTimeout: 0 }, handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string')
    throw Error('expected local port');
  const origin = 'http://127.0.0.1:' + address.port;
  const close = async () => {
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    await handler.close();
  };
  cleanup.push(close);
  const get = async <T = Status>(path = 'status') => {
    const reply = await fetch(origin + '/api/research/' + path);
    expect(reply.status).toBe(200);
    return reply.json() as Promise<T>;
  };
  const post = (
    path: string,
    body: unknown,
    key: string = randomUUID(),
    from = origin,
  ) =>
    fetch(origin + (path.startsWith('/') ? path : '/api/research/' + path), {
      method: 'POST',
      headers: {
        origin: from,
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify(body),
    });
  const control = (action: string, expected_revision: number, key?: string) =>
    post(
      'control',
      { schema_version: 'haze.research.control.v1', action, expected_revision },
      key,
    );
  const chat = (message: string) => ({
    schema_version: 'haze.manager.chat.request.v1',
    turn_id: randomUUID(),
    conversation_id: randomUUID(),
    message,
  });
  return { handler, close, directory, get, post, control, chat, pending };
}

it('persists stop and validated settings, rejects cross-origin requests, stale controls and conflicting retries', async () => {
  const api = await setup();
  const initial = await api.get();
  expect(initial).toMatchObject({
    state: 'stopped',
    active: 0,
    categories: { mortality: 35, productivity: 8 },
    budget: { model_calls: { limit: 200, charged: 0 } },
  });
  const body = {
    schema_version: 'haze.research.settings.v1',
    expected_revision: initial.revision,
    settings: {
      ...initial.settings,
      categories: initial.settings.categories.map((c: object) => ({
        ...c,
        enabled: false,
      })),
    },
  };
  expect(
    (await api.post('settings', body, 'foreign', 'https://foreign.example'))
      .status,
  ).toBe(403);
  expect(
    (
      await api.post('settings', {
        ...body,
        settings: { ...body.settings, target: 9 },
      })
    ).status,
  ).toBe(400);
  expect((await api.post('settings', body, 'policy')).status).toBe(200);
  const saved = await api.get();
  expect(saved.state).toBe('stopped');
  expect((await api.control('start', initial.revision)).status).toBe(409);
  const start = await api.control('start', saved.revision, 'start');
  expect(start.status).toBe(200);
  expect(
    await (await api.control('start', saved.revision, 'start')).json(),
  ).toEqual(await start.json());
  expect((await api.control('pause', saved.revision, 'start')).status).toBe(
    409,
  );
  const running = await api.get();
  expect(running.active).toBe(0);
  expect(api.pending).toHaveLength(0);
  expect((await api.control('stop', running.revision)).status).toBe(200);
  await api.close();
  const restarted = await setup({ directory: api.directory });
  expect(await restarted.get()).toMatchObject({
    state: 'stopped',
    settings: body.settings,
    active: 0,
  });
});

it('binds only tracked historical damage questions, keeps a one-off independent of Stop, and reuses its exact chat receipt', async () => {
  const api = await setup();
  const turn = api.chat('@task ' + question);
  const first = (await (
    await api.post('/api/manager/chat', turn, 'chat')
  ).json()) as Admitted;
  expect(first.kind).toBe('task_admitted');
  expect(
    await (await api.post('/api/manager/chat', turn, 'chat')).json(),
  ).toEqual(first);
  expect(api.pending).toEqual([first.task.task_id]);
  const objectives = await api.get<{ items: Objective[] }>(
    'objectives?task_id=' + first.task.task_id,
  );
  expect(objectives.items).toMatchObject([
    {
      category: 'productivity',
      question,
      origin: 'user',
      ongoing: false,
      task_id: first.task.task_id,
    },
  ]);
  const task = api.handler.runtime.store.read(
    first.task.task_id,
    localTaskIdentity,
  );
  expect(task.original_request.scope).toMatchObject({
    capability: 'damage-evidence-research',
  });
  expect(task.original_request.nightshift_tools).toBeUndefined();
  await api.post(
    '/api/manager/chat',
    api.chat('@task Summarise the stored events'),
  );
  expect((await api.get<{ total: number }>('objectives')).total).toBe(1);
  expect((await api.get()).state).toBe('stopped');
});

it('reserves actual capacity once, fences direct continuation and cancels only owned work', async () => {
  const api = await setup();
  const runtime = api.handler.runtime;
  const act = (action: string, expected_revision: number) =>
    runtime.handleExtensionHttp({
      identity: localTaskIdentity,
      pathname: '/api/research/control',
      method: 'POST',
      query: new URLSearchParams(),
      body: {
        schema_version: 'haze.research.control.v1',
        action,
        expected_revision,
      },
      key: randomUUID(),
    });
  const status = () =>
    runtime.handleExtensionHttp({
      identity: localTaskIdentity,
      pathname: '/api/research/status',
      method: 'GET',
      query: new URLSearchParams(),
      body: undefined,
    }).body as unknown as Status;
  const ordinary = (await runtime.managerChat(
    api.chat('@task ' + question),
    'independent',
  )) as Admitted;
  expect(act('start', status().revision).status).toBe(200);
  const current = status();
  expect(current.active).toBe(1);
  expect(current.budget.model_calls.reserved).toBe(40);
  const id = api.pending[1]!;
  expect(act('pause', current.revision).status).toBe(200);
  const task = api.handler.runtime.store.read(id, localTaskIdentity);
  expect(task.status).toBe('paused');
  expect(() =>
    api.handler.runtime.control(
      id,
      {
        schema_version: 'haze.task.control.v3',
        action: 'resume',
        expected_objective_revision: task.objective_revision,
        expected_generation: task.generation,
        expected_state_revision: task.state_revision,
        expected_run_id: task.current_run_id,
      },
      'bypass',
    ),
  ).toThrow();
  expect(act('resume', status().revision).status).toBe(200);
  expect(act('stop', status().revision).status).toBe(200);
  expect(api.handler.runtime.store.read(id, localTaskIdentity).status).toBe(
    'cancelled',
  );
  expect(
    api.handler.runtime.store.read(ordinary.task.task_id, localTaskIdentity)
      .status,
  ).toBe('queued');
  expect(status()).toMatchObject({
    state: 'stopped',
    active: 0,
    budget: { model_calls: { reserved: 0 } },
  });
});

it('opens a reviewed 100-case historical exercise from chat with the original task and library references', async () => {
  const api = await setup({ run: true });
  const answer = (await (
    await api.post('/api/manager/chat', api.chat('@task ' + question))
  ).json()) as Admitted;
  const { items } = await api.get<{ items: Objective[] }>(
    'objectives?task_id=' + answer.task.task_id,
  );
  const path = 'investigations/' + items[0]!.investigation_id;
  await expect
    .poll(async () => (await api.get<Investigation>(path)).finished_at, {
      timeout: 30000,
      interval: 300,
    })
    .not.toBeNull();
  const detail = await api.get<Investigation>(path);
  expect(detail).toMatchObject({
    current: true,
    task_id: answer.task.task_id,
    assessment: {
      synthetic: true,
      caseCount: 100,
      scientificallyQualified: false,
    },
  });
  expect(detail.assessment!.highestPotential.length).toBeGreaterThan(0);
  expect(detail.assessment!.mostRobust.length).toBeGreaterThan(0);
  expect(detail.sources).toHaveLength(4);
  const service = api.handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const scope = service.repository(localTaskIdentity).scope;
  const held = service.library.detail(scope, detail.id + '/AB', 1);
  expect(held).toMatchObject({ status: 'held', verification: ['held'] });
  expect(held?.nextEvidence?.join(' ')).toMatch(/joint/i);
  expect(service.library.detail(scope, detail.id + '/A', 1)?.status).toBe(
    'held',
  );
  expect(service.library.detail(scope, detail.id + '/A')?.status).toBe(
    'provisional',
  );
  const page = await api.get<{ items: { investigation_id: string }[] }>(
    'library?q=Klang',
  );
  expect(page.items.map((i) => i.investigation_id)).toEqual([detail.id]);
  expect((await api.get()).state).toBe('stopped');
  await api.close();
  const restarted = await setup({ directory: api.directory });
  expect(await restarted.get(path)).toEqual(detail);
}, 60000);

it('keeps tasks with explicit local source restrictions outside online discovery', async () => {
  const { handler, chat } = await setup();
  const reply = (await handler.runtime.managerChat(
    chat('@task Summarize my existing haze income loss report, no web search'),
    'local-only',
  )) as Admitted;
  const task = handler.runtime.store.read(
    reply.task.task_id,
    localTaskIdentity,
  );
  expect(task.permissions.tools).not.toContain('haze-web-search');
  expect(task.original_request.scope).toBeUndefined();
});

it('retrieves a paraphrase before admitting a tracked task without copying a previous decision', async () => {
  const { handler, chat } = await setup();
  const service = handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const scope = service.repository(localTaskIdentity).scope;
  service.library.finalise(scope, {
    objectiveId: randomUUID(),
    investigationId: randomUUID(),
    status: 'gap',
    summary: 'Telecommuting',
    synthetic: true,
    createdAt: new Date().toISOString(),
  });
  await service.library.rebuild(scope);
  const answer = (await handler.runtime.managerChat(
    chat(
      '@task Could working from home reduce workdays lost to haze in Klang in 2019?',
    ),
    'leads',
  )) as Admitted;
  const task = handler.runtime.store.read(
    answer.task.task_id,
    localTaskIdentity,
  );
  expect(task.original_request.scope).toMatchObject({
    research: { leads: ['Telecommuting'] },
  });
});

it('yields a background permit to explicit work without duplicating either task or its budget', async () => {
  const { handler, pending } = await setup();
  const service = handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const store = handler.runtime.store;
  store.transaction(() => service.control(repo, 1, 'start'));
  expect(service.status(repo).active).toBe(2);
  const request = {
    schema_version: 'haze.task.request.v3',
    objective: 'Summarise existing evidence.',
  };
  const admitted = handler.runtime.admit(request, 'priority');
  expect(handler.runtime.admit(request, 'priority').task_id).toBe(
    admitted.task_id,
  );
  expect(service.status(repo)).toMatchObject({
    active: 1,
    budget: { model_calls: { reserved: 80 } },
  });
  expect(pending).toHaveLength(3);
  expect(repo.open().filter((i) => i.parked)).toHaveLength(1);
  store.transaction(() => service.control(repo, 2, 'stop'));
  expect(store.read(admitted.task_id, localTaskIdentity).status).toBe('queued');
});

it('does not admit unaffordable work or enable discovery through a settings edit', async () => {
  const { handler, pending } = await setup();
  const service = handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const store = handler.runtime.store;
  store.transaction(() =>
    service.configure(repo, 1, {
      ...defaults,
      daily: { model_calls: 39, tool_calls: 100, searches: 40 },
    }),
  );
  expect(repo.state().state).toBe('stopped');
  store.transaction(() => service.control(repo, 2, 'start'));
  service.tick(localTaskIdentity);
  service.tick(localTaskIdentity);
  expect(service.status(repo)).toMatchObject({
    backlog: 5,
    active: 0,
    budget: { model_calls: { reserved: 0, available: 39 } },
  });
  expect(pending).toHaveLength(0);
  expect(service.status(repo).reason).toContain('40');
  expect(service.status(repo).reason).toMatch(/increase|raise|too small/i);
  expect(service.status(repo).next_due).toBeNull();
});

it('restores one budgeted binding after a shutdown and keeps operator pause separate', async () => {
  const first = await setup();
  const service = first.handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  first.handler.runtime.store.transaction(() =>
    service.configure(repo, 1, { ...defaults, concurrency: 1 }),
  );
  first.handler.runtime.store.transaction(() =>
    service.control(repo, 2, 'start'),
  );
  const bound = repo.open()[0]!;
  await first.close();
  const second = await setup({ directory: first.directory });
  const coordinator = second.handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const restored = coordinator.repository(localTaskIdentity);
  expect(restored.open()).toMatchObject([
    { task_id: bound.task_id, run_id: bound.run_id, parked: false },
  ]);
  expect(coordinator.status(restored).budget.model_calls.reserved).toBe(40);
  second.handler.runtime.store.transaction(() =>
    coordinator.control(restored, 3, 'pause'),
  );
  await second.close();
  const third = await setup({ directory: first.directory });
  expect((await third.get()).state).toBe('paused');
  expect(
    third.handler.runtime.store.read(bound.task_id, localTaskIdentity).status,
  ).toBe('paused');
});

it('honours the server switch and sample isolation on direct starts and manual ticks', async () => {
  for (const env of [
    { SAMPLE_MODE: 'true' },
    { HAZE_AUTONOMOUS_RESEARCH: 'false' },
  ]) {
    const api = await setup({ env });
    expect((await api.control('start', 1)).status).toBe(409);
    const service = api.handler.runtime.extension('research')!
      .service as ResearchCoordinator;
    service.tick(localTaskIdentity);
    expect(api.pending).toHaveLength(0);
  }
});

it('resets at Kuala Lumpur midnight and clamps repeated unchanged results and promising leads', () => {
  const now = Date.parse('2026-12-17T15:59:59.999Z');
  expect(accountingDay(now).reset_at).toBe('2026-12-17T16:00:00.000Z');
  expect(accountingDay(now + 1).reset_at).toBe('2026-12-18T16:00:00.000Z');
  expect(interval(defaults, 'news', 10, false)).toBe(3600000);
  expect(interval(defaults, 'literature', 0, true)).toBe(10800000);
});

it('preserves coincident work through settings changes and restarts a stopped news check by code', async () => {
  const { handler } = await setup();
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const now = Date.now();
  const due = new Date(now - 1000).toISOString();
  const objective = objectiveFor(question, 'productivity', now, 'autonomous');
  objective.schedule = { news: due, literature: due };
  objective.next_due = due;
  objective.trigger_code = 'news';
  objective.reason = 'Recent developments';
  const settings = {
    ...defaults,
    categories: defaults.categories.map((c) => ({
      ...c,
      enabled: c.id === 'productivity',
    })),
  };
  runtime.store.transaction(() => {
    repo.saveObjective(objective);
    service.configure(repo, 1, settings);
  });
  expect(repo.objective(objective.id).next_due).toBe(due);
  runtime.store.transaction(() => service.control(repo, 2, 'start'));
  runtime.store.transaction(() => service.control(repo, 3, 'stop'));
  const stopped = repo.objective(objective.id);
  stopped.reason = 'Interrupted';
  repo.saveObjective(stopped);
  runtime.store.transaction(() => service.control(repo, 4, 'start'));
  const job = repo.open()[0]!;
  expect(job).toMatchObject({ trigger_code: 'news' });
  expect(
    runtime.store.read(job.task_id, localTaskIdentity).original_request.scope,
  ).toMatchObject({ search: { topic: 'news', recency_days: 7 } });
  expect(repo.objective(objective.id).schedule.literature).toBe(due);
});

it('retains a reviewed leader during refresh and after Stop until a checked replacement commits', async () => {
  const first = await setup({ run: true });
  const service = first.handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const objective = objectiveFor(
    question,
    'productivity',
    Date.now(),
    'autonomous',
  );
  const store = first.handler.runtime.store;
  store.transaction(() => {
    repo.saveObjective(objective);
    service.configure(repo, 1, {
      ...defaults,
      daily: { model_calls: 200, tool_calls: 200, searches: 200 },
      categories: defaults.categories.map((c) => ({
        ...c,
        enabled: c.id === 'productivity',
      })),
    });
  });
  store.transaction(() => service.control(repo, 2, 'start'));
  const wait = { timeout: 30000, interval: 200 };
  await expect
    .poll(() => repo.currentForObjective(objective.id)[0]?.status, wait)
    .toBeDefined();
  const leader = repo.currentForObjective(objective.id)[0]!;
  expect(leader.status, leader.gaps.join(' ')).toBe('provisional');
  const due = repo.objective(objective.id);
  due.next_due = new Date(0).toISOString();
  due.schedule.news = due.next_due;
  repo.saveObjective(due);
  await first.close();

  const second = await setup({ directory: first.directory });
  const runtime = second.handler.runtime;
  const refreshing = runtime.extension('research')!
    .service as ResearchCoordinator;
  const restored = refreshing.repository(localTaskIdentity);
  refreshing.tick(localTaskIdentity);
  const current = () => refreshing.detail(restored, leader.id).current;
  expect(restored.open()[0]?.predecessor).toBe(leader.id);
  expect(current()).toBe(true);
  expect(refreshing.library.isCurrent(restored.scope, leader.id)).toBe(true);
  runtime.store.transaction(() => refreshing.control(restored, 3, 'stop'));
  expect(current()).toBe(true);
  expect(restored.objective(objective.id).fingerprint).toBe(due.fingerprint);
  runtime.store.transaction(() => refreshing.control(restored, 4, 'start'));
  const retry = restored.open()[0]!;
  const task = runtime.store.read(retry.task_id, localTaskIdentity);
  expect(task.original_request.scope).toMatchObject({
    research: {
      leads: expect.arrayContaining([
        expect.stringContaining('highest potential'),
      ]) as unknown,
    },
  });
  runtime.store.stop(task.id, 'failed', 'provider_error', 'Temporary failure');
  refreshing.tick(localTaskIdentity);
  expect(current()).toBe(true);
  const failed = restored.objective(objective.id);
  expect(failed.status).toBe('failed');
  expect(failed.fingerprint).toBe(due.fingerprint);
  failed.next_due = new Date(0).toISOString();
  restored.saveObjective(failed);
  refreshing.tick(localTaskIdentity);
  const retried = restored.open()[0]!;
  expect(retried.predecessor).toBe(retry.id);
  expect(
    runtime.store.read(retried.task_id, localTaskIdentity).original_request
      .scope,
  ).toMatchObject({
    research: {
      leads: expect.arrayContaining([
        expect.stringContaining('most robust'),
      ]) as unknown,
    },
  });
  runtime.store.transaction(() => refreshing.control(restored, 5, 'stop'));
  await second.close();

  const third = await setup({ run: true, directory: first.directory });
  const completing = third.handler.runtime.extension('research')!
    .service as ResearchCoordinator;
  const reopened = completing.repository(localTaskIdentity);
  third.handler.runtime.store.transaction(() =>
    completing.control(reopened, 6, 'start'),
  );
  const replacement = reopened.objective(objective.id).investigation_id!;
  await expect
    .poll(() => reopened.attempt(replacement).current, wait)
    .toBe(true);
  expect(
    reopened.currentForObjective(objective.id).map((item) => item.id),
  ).toEqual([replacement]);
  expect(completing.library.isCurrent(reopened.scope, leader.id)).toBe(false);

  // A revoke on the still-current review must reach the objective even when
  // the latest job is already checking for changes.
  const currentObjective = reopened.objective(objective.id);
  currentObjective.next_due = new Date(0).toISOString();
  reopened.saveObjective(currentObjective);
  completing.tick(localTaskIdentity);
  const checking = reopened.open()[0]!;
  expect(checking.predecessor).toBe(replacement);
  const active = third.handler.runtime;
  const prior = active.store.read(
    reopened.attempt(replacement).task_id,
    localTaskIdentity,
  );
  active.control(
    prior.id,
    {
      schema_version: 'haze.task.control.v3',
      action: 'revoke',
      revoked_tools: ['haze-web-search'],
      ...expectation(prior),
    },
    'revoke-prior',
  );
  completing.tick(localTaskIdentity);
  expect(reopened.objective(objective.id).grants).toEqual([]);
  expect(completing.library.isCurrent(reopened.scope, replacement)).toBe(false);
  expect(reopened.currentForObjective(objective.id)).toHaveLength(0);
  expect(active.store.read(checking.task_id, localTaskIdentity).status).toBe(
    'cancelled',
  );
}, 75000);

const expectation = (task: TaskRecord) => ({
  expected_generation: task.generation,
  expected_objective_revision: task.objective_revision,
  expected_run_id: task.current_run_id,
  expected_state_revision: task.state_revision,
});
it('keeps a manually paused investigation visible when no other work is due', async () => {
  const { handler, get } = await setup();
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...defaults,
      categories: defaults.categories.map((c) => ({
        ...c,
        enabled: c.id === 'mortality',
      })),
    });
    service.control(repo, 2, 'start');
  });
  const task = runtime.store.read(repo.open()[0]!.task_id, localTaskIdentity);
  runtime.control(
    task.id,
    {
      schema_version: 'haze.task.control.v3',
      action: 'pause',
      ...expectation(task),
    },
    randomUUID(),
  );
  service.tick(localTaskIdentity);
  const status = await get();
  expect(status.reason).toMatch(/paused.*task|task.*paused/i);
  expect(status).toMatchObject({
    state: 'running',
    active: 0,
    backlog: 0,
    owned_work: [
      {
        task_id: task.id,
        category: 'mortality',
        status: 'paused',
        parked: false,
      },
    ],
  });
  expect(runtime.store.read(task.id, localTaskIdentity).status).toBe('paused');
});
it('enforces the latest budget and slot limit on automatic and individual resume', async () => {
  const { handler } = await setup();
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const apply = (act: () => unknown) => runtime.store.transaction(act);
  apply(() => service.control(repo, 1, 'start'));
  apply(() => service.control(repo, 2, 'pause'));
  expect(repo.open()).toHaveLength(2);
  apply(() =>
    service.configure(repo, 3, {
      ...defaults,
      concurrency: 1,
      daily: { model_calls: 0, tool_calls: 0, searches: 0 },
    }),
  );
  apply(() => service.control(repo, 4, 'resume'));
  expect(service.status(repo).active).toBe(0);
  const job = runtime.store.read(repo.open()[0]!.task_id, localTaskIdentity);
  expect(() =>
    runtime.control(
      job.id,
      {
        schema_version: 'haze.task.control.v3',
        action: 'resume',
        ...expectation(job),
      },
      'blocked-by-quota',
    ),
  ).toThrow();
  apply(() => service.configure(repo, 5, { ...defaults, concurrency: 1 }));
  expect(service.status(repo).active).toBe(1);
  apply(() =>
    service.configure(repo, 6, {
      ...defaults,
      categories: defaults.categories.map((c) => ({ ...c, enabled: false })),
    }),
  );
  expect(service.status(repo).active).toBe(0);
});

async function scheduledResearch() {
  const api = await setup();
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...defaults,
      categories: defaults.categories.map((c) => ({
        ...c,
        enabled: ['mortality', 'productivity'].includes(c.id),
      })),
    });
    service.control(repo, 2, 'start');
  });
  for (const item of repo.open())
    runtime.store.stop(item.task_id, 'failed', 'execution_failed', 'Fixture');
  service.tick(localTaskIdentity);
  // Mortality has higher scheduling priority, but productivity is due first.
  const next = repo.ongoing().find((o) => o.category === 'productivity')!;
  const later = repo.ongoing().find((o) => o.category === 'mortality')!;
  next.next_due = next.schedule.news = new Date(
    Date.now() + 300000,
  ).toISOString();
  repo.saveObjective(next);
  const request = {
    schema_version: 'haze.research.run-next.v1',
    expected_revision: repo.state().revision,
    objective_id: next.id,
    objective_revision: next.revision,
    next_due: next.next_due,
  };
  return { api, service, repo, next, later, request };
}

it('runs only the earliest future investigation once, retaining its history and other schedules', async () => {
  const { api, repo, next, later, request } = await scheduledResearch();
  expect(await api.get()).toMatchObject({
    active: 0,
    backlog: 0,
    next_due: next.next_due,
    run_next: {
      category: 'productivity',
      objective_id: next.id,
      objective_revision: next.revision,
      next_due: next.next_due,
    },
  });
  expect(repo.open()).toHaveLength(0);
  const [receipt, retry] = await Promise.all([
    api.post('run-next', request, 'early'),
    api.post('run-next', request, 'early'),
  ]);
  expect(receipt.status).toBe(200);
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual(await receipt.json());
  expect((await api.post('run-next', request)).status).toBe(409);
  // A fast fixture may finish before the HTTP response is read.
  expect(repo.history(next.id, { limit: 5, offset: 0 }).items).toMatchObject([
    {
      owned: true,
      objective_id: next.id,
      trigger_code: 'news',
      predecessor: next.investigation_id,
    },
    { id: next.investigation_id },
  ]);
  expect(api.pending).toHaveLength(3);
  expect(repo.objective(later.id)).toEqual(later);
  expect(repo.objective(next.id).schedule.discovery).toBe(
    next.schedule.discovery,
  );
});

it('rejects stale run-next requests even when the scheduler revision has not changed', async () => {
  const { api, repo, next, later, request } = await scheduledResearch();
  for (const change of [
    { objective_id: later.id },
    { objective_revision: next.revision + 1 },
    { next_due: later.next_due },
    { expected_revision: request.expected_revision - 1 },
  ])
    expect((await api.post('run-next', { ...request, ...change })).status).toBe(
      409,
    );
  next.grants = [];
  repo.saveObjective(next);
  expect((await api.post('run-next', request)).status).toBe(409);
  expect(repo.open()).toHaveLength(0);
  expect(repo.objective(later.id)).toEqual(later);
});

it('withholds run-next during a pause, budget hold, source retry or due backlog', async () => {
  const { api, repo, service, next, request } = await scheduledResearch();
  const original = repo.state();
  for (const change of [
    { state: 'paused' as const },
    { state: 'stopped' as const },
    {
      settings: {
        ...original.settings,
        daily: { ...original.settings.daily, model_calls: 39 },
      },
    },
  ]) {
    repo.saveState({ ...original, ...change });
    expect(service.status(repo)).not.toHaveProperty('run_next');
    expect((await api.post('run-next', request)).status).toBe(409);
  }
  repo.saveState(original);
  repo.saveObjective({ ...next, status: 'held', schedule: {} });
  expect(service.status(repo)).not.toHaveProperty('run_next');
  expect((await api.post('run-next', request)).status).toBe(409);
  expect(repo.open()).toHaveLength(0);
  next.next_due = next.schedule.news = new Date(0).toISOString();
  repo.saveObjective(next);
  const due = service.status(repo);
  expect(due.backlog).toBe(1);
  expect(due).not.toHaveProperty('run_next');
});

async function idleResearch() {
  const registry = createExecutionRegistry({ mode: 'fixture', env: {} });
  const manager = registry.agents.get('Manager')!;
  const reason = 'Wait for additional evidence after review.';
  registry.agents.set('Manager', {
    ...manager,
    fixtureDecision(context) {
      const decision = manager.fixtureDecision!(context);
      if (decision.action.type === 'finalize')
        decision.action = { type: 'wait', reason };
      return decision;
    },
  });
  const api = await setup({ run: true, registry });
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  // Reserve the whole pool for the first attempt until the operator skips it.
  runtime.store.transaction(() =>
    service.configure(repo, 1, {
      ...defaults,
      concurrency: 1,
      daily: { model_calls: 40, tool_calls: 40, searches: 40 },
    }),
  );
  expect((await api.control('start', 2)).status).toBe(200);
  const first = repo.open()[0]!;
  const read = () => runtime.store.read(first.task_id, localTaskIdentity);
  await expect
    .poll(
      () => {
        const active = runtime.store.graph
          .pending()
          .some((j) => j.run_id === first.run_id);
        return !active && read().status === 'waiting';
      },
      { timeout: 15000 },
    )
    .toBe(true);
  service.tick(localTaskIdentity);
  const task = read();
  expect(task.manager?.decisions.at(-1)?.decision.action).toEqual({
    type: 'wait',
    reason,
  });
  const status = await api.get();
  expect(repo.open().map((i) => i.id)).toEqual([first.id]);
  expect(status.backlog).toBeGreaterThan(0);
  const work = status.owned_work.find((w) => w.task_id === first.task_id)!;
  expect(work.advance).toEqual({
    reason,
    investigation_id: first.id,
    run_id: first.run_id,
    expected_state_revision: task.state_revision,
    decision_id: task.manager!.decisions.at(-1)!.decision.id,
  });
  const request = {
    schema_version: 'haze.research.advance.v1' as const,
    expected_revision: status.revision,
    task_id: first.task_id,
    investigation_id: first.id,
    run_id: first.run_id,
    expected_state_revision: task.state_revision,
    decision_id: work.advance!.decision_id,
  };
  return { api, runtime, service, repo, first, read, task, request };
}

it('checks for pending work again before acting on an idle Manager wait', async () => {
  const { api, runtime, service, repo, task, request } = await idleResearch();
  const { store } = runtime;
  const pending = structuredClone(task);
  const specialist = pending.assignments.find((a) => a.role !== 'Manager')!;
  for (const status of ['queued', 'running', 'waiting', 'paused'] as const) {
    specialist.status = status;
    expect(store.idleManagerWait(pending)).toBeUndefined();
  }
  specialist.status = 'completed';
  pending.questions.push({
    id: randomUUID(),
    run_id: task.current_run_id,
    task_id: task.id,
    objective_revision: task.objective_revision,
    question: 'Which period?',
    kind: 'human',
    status: 'open',
    created_at: task.created_at,
  });
  expect(store.idleManagerWait(pending)).toBeUndefined();

  // A late event can queue a wakeup while the task still says waiting.
  store.appendEvent(
    task.id,
    'artifact_saved',
    'Runtime',
    'New evidence arrived.',
  );
  expect(service.status(repo).owned_work[0]?.advance).toBeUndefined();
  expect((await api.post('advance', request)).status).toBe(409);
  expect(repo.byTask(task.id)?.skipped_by_operator).toBeUndefined();
});

it('allows an operator to skip only the exact idle Manager wait and check the next scheduled task once', async () => {
  const { api, repo, first, read, task, request } = await idleResearch();
  for (const change of [
    { decision_id: randomUUID() },
    { run_id: randomUUID() },
    { investigation_id: randomUUID() },
    { expected_state_revision: task.state_revision + 1 },
    { expected_revision: request.expected_revision - 1 },
  ])
    expect((await api.post('advance', { ...request, ...change })).status).toBe(
      409,
    );
  expect(read().status).toBe('waiting');
  const receipt = await api.post('advance', request, 'advance-idle');
  expect(receipt.status).toBe(200);
  expect(
    await (await api.post('advance', request, 'advance-idle')).json(),
  ).toEqual(await receipt.json());
  expect((await api.post('advance', request)).status).toBe(409);
  expect(read().status).toBe('cancelled');
  const ended = repo.byTask(first.task_id)!;
  expect(ended.finished_at).toBeTruthy();
  expect(ended.current).toBe(false);
  expect(ended.summary).toMatch(/skipped by (the )?operator/i);
  expect(ended.sources.length).toBeGreaterThan(0);
  expect(repo.state().state).toBe('running');
  expect(repo.objective(first.objective_id).ongoing).toBe(true);
  expect(repo.objective(first.objective_id).next_due).toBeTruthy();
  expect(repo.open()).toHaveLength(1);
  expect(repo.open()[0]!.objective_id).not.toBe(first.objective_id);
});

it('settles a temporary reservation and keeps a cancelled investigation closed', async () => {
  const { handler } = await setup();
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  runtime.store.transaction(() =>
    service.configure(repo, 1, {
      ...defaults,
      daily: { model_calls: 40, tool_calls: 40, searches: 40 },
    }),
  );
  runtime.store.transaction(() => service.control(repo, 2, 'start'));
  expect(service.status(repo).active).toBe(1);
  const job = runtime.store.read(repo.open()[0]!.task_id, localTaskIdentity);
  runtime.control(
    job.id,
    {
      schema_version: 'haze.task.control.v3',
      action: 'cancel',
      ...expectation(job),
    },
    'cancel',
  );
  service.tick(localTaskIdentity);
  const ended = runtime.store.read(job.id, localTaskIdentity);
  expect(repo.byTask(job.id)?.finished_at).toBeTruthy();
  expect(() =>
    runtime.update(
      job.id,
      {
        schema_version: 'haze.task.update.v3',
        kind: 'clarification',
        ...expectation(ended),
        passage: 'Please start again',
      },
      'reopen',
    ),
  ).toThrow(/research/i);
  expect(service.status(repo).active).toBe(1);
  expect(repo.open()[0]?.task_id).not.toBe(job.id);
});
it('refuses a files-only question submitted directly to online research', async () => {
  const api = await setup();
  const reply = await api.post('objectives', {
    schema_version: 'haze.research.objective.v1',
    question: 'Estimate haze mortality from the attached file only',
  });
  expect(reply.status).toBe(400);
  expect(api.pending).toHaveLength(0);
});
it('withdraws superseded reviews on promotion and never treats a replayed revoke as a new revision', async () => {
  const api = await setup({ run: true });
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const answer = (await runtime.managerChat(
    api.chat('@task ' + question),
    'promotion',
  )) as Admitted;
  const id = answer.task.task_id;
  await expect
    .poll(() => repo.byTask(id)?.current, { timeout: 30000, interval: 250 })
    .toBe(true);
  const item = repo.byTask(id)!;
  const objective = repo.objective(item.objective_id);
  const path = 'objectives/' + objective.id;
  const response = await api.post(path + '/promote', {
    schema_version: 'haze.research.promote.v1',
    expected_revision: objective.revision,
  });
  expect(response.status).toBe(200);
  expect(await api.get('investigations/' + item.id)).toMatchObject({
    current: false,
    assessment: { caseCount: 100 },
  });
  expect(await api.get(path + '/history')).toMatchObject({
    items: [{ current: false }],
  });
  expect(service.library.isCurrent(repo.scope, item.id)).toBe(false);
  expect(repo.objective(objective.id).status).not.toBe('provisional');
  const task = runtime.store.read(id, localTaskIdentity);
  const request = {
    schema_version: 'haze.task.control.v3',
    action: 'revoke',
    revoked_tools: ['haze-web-search'],
    ...expectation(task),
  };
  const receipt = runtime.control(id, request, 'same-revoke');
  const after = repo.objective(item.objective_id);
  expect(runtime.control(id, request, 'same-revoke')).toEqual(receipt);
  expect(repo.objective(item.objective_id)).toEqual(after);
}, 60000);

async function chargedInvestigation() {
  const api = await setup();
  const { handler } = api;
  const { runtime } = handler;
  const { store } = runtime;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const control = (action: 'start' | 'stop' | 'pause' | 'resume') =>
    store.transaction(() =>
      service.control(repo, repo.state().revision, action),
    );
  store.transaction(() =>
    service.configure(repo, 1, {
      ...defaults,
      categories: defaults.categories.map((c) => ({
        ...c,
        enabled: ['mortality', 'productivity'].includes(c.id),
      })),
      daily: { model_calls: 120, tool_calls: 120, searches: 120 },
    }),
  );
  control('start');
  const [first, other] = repo.open();
  const taskId = first!.task_id;
  const manager = store.ensureManager(taskId, first!.run_id, {
    definition_id: 'core.manager.coordinator',
    definition_version: '4',
    capability: 'core.manager',
    role: 'Manager',
    brief: 'Select a registered research plan.',
    max_model_calls: 2,
  });
  store.acquireAssignment(taskId, manager.id);
  const charge = () => store.chargeAttempt(taskId, manager.id, 'model');
  const a = charge();
  return {
    api,
    runtime,
    service,
    repo,
    store,
    control,
    taskId,
    manager,
    charge,
    a,
    first: first!,
    other: other!,
  };
}

it('requires one explicit replacement for a closed unknown model call, retaining charges, warning and Stop across restart', async () => {
  const { api, store, first, taskId, control, a, repo } =
    await chargedInvestigation();
  store.interruptUnknown(taskId, a.id, 'Model timed out');
  control('stop');
  const initial = await api.get();
  const objective = repo.objective(first.objective_id);
  const scope = {
    investigation_id: first.id,
    run_id: first.run_id,
    objective_id: objective.id,
    objective_revision: objective.revision,
    attempt_ids: [a.id],
  };
  expect(initial.remote_attempts).toContainEqual({
    task_id: taskId,
    state: 'unknown',
    paused: false,
    replacement: { ...scope, question: objective.question },
  });
  const input = {
    schema_version: 'haze.research.replace.v1',
    expected_revision: initial.revision,
    task_id: taskId,
    ...scope,
    confirm: true,
  };
  for (const change of [
    { run_id: randomUUID() },
    { attempt_ids: [randomUUID()] },
    { objective_revision: 2 },
    { expected_revision: initial.revision - 1 },
    { investigation_id: randomUUID() },
    { objective_id: randomUUID() },
  ])
    expect((await api.post('replace', { ...input, ...change })).status).toBe(
      409,
    );
  expect((await api.post('replace', { ...input, confirm: false })).ok).toBe(
    false,
  );
  const key = randomUUID();
  const response = await api.post('replace', input, key);
  expect(response.status).toBe(200);
  const receipt: unknown = await response.json();
  expect(await (await api.post('replace', input, key)).json()).toEqual(receipt);
  expect((await api.post('replace', input)).status).toBe(409);
  expect(await api.get()).toMatchObject({
    state: 'stopped',
    active: 0,
    budget: { model_calls: { charged: 1, reserved: 0 } },
    remote_attempts: [
      {
        task_id: taskId,
        state: 'unknown',
        paused: false,
        replacement_authorised: true,
      },
    ],
  });
  expect(store.read(taskId, localTaskIdentity).status).toBe('cancelled');
  await api.close();
  const reopened = await setup({ directory: api.directory });
  const after = await reopened.get();
  expect(after).toMatchObject({
    state: 'stopped',
    active: 0,
    remote_pending: [taskId],
  });
  expect((await reopened.control('start', after.revision)).status).toBe(200);
  const chain = await reopened.get<{ items: Investigation[] }>(
    'objectives/' + objective.id + '/history',
  );
  expect(chain.items).toHaveLength(2);
  expect(chain.items.find((i) => i.id !== first.id)).toMatchObject({
    predecessor: first.id,
    owned: true,
  });
  expect(await (await reopened.post('replace', input, key)).json()).toEqual(
    receipt,
  );
  const current = await reopened.get();
  expect(current.remote_pending).toContain(taskId);
  expect(current.budget.model_calls.charged).toBe(1);
  expect(
    (
      await reopened.get<{ items: Investigation[] }>(
        'objectives/' + objective.id + '/history',
      )
    ).items,
  ).toHaveLength(2);
});

it.each(['running', 'paused then rescheduled', 'new assessment settings'])(
  'replaces the failed lookup under current rules when %s',
  async (mode) => {
    const { api, service, repo, store, first, taskId, control, a } =
      await chargedInvestigation();
    expect(first.trigger_code).toBe('discovery');
    store.stop(taskId, 'timed_out', 'deadline', 'Task deadline elapsed.');
    service.tick(localTaskIdentity);
    expect(repo.objective(first.objective_id).trigger_code).toBe('news');
    if (mode === 'paused then rescheduled') control('pause');
    const configure = (change: { adaptive?: boolean; target?: number }) => {
      const { revision, settings } = repo.state();
      store.transaction(() =>
        service.configure(repo, revision, { ...settings, ...change }),
      );
    };
    if (mode === 'new assessment settings') configure({ target: 20 });
    const objective = repo.objective(first.objective_id);
    const result = await api.post('replace', {
      schema_version: 'haze.research.replace.v1',
      expected_revision: repo.state().revision,
      task_id: taskId,
      investigation_id: first.id,
      run_id: first.run_id,
      objective_id: first.objective_id,
      objective_revision: objective.revision,
      attempt_ids: [a.id],
      confirm: true,
    });
    expect(result.status).toBe(200);
    if (mode === 'paused then rescheduled') {
      configure({ adaptive: false });
      expect(repo.open().some((i) => i.predecessor === first.id)).toBe(false);
      control('resume');
    }
    service.tick(localTaskIdentity);
    const successors = repo.open().filter((i) => i.predecessor === first.id);
    expect(successors).toHaveLength(1);
    expect(successors[0]).toMatchObject({
      trigger_code:
        mode === 'new assessment settings' ? 'settings' : 'discovery',
      objective_revision: objective.revision,
      objective_id: objective.id,
    });
    expect(
      store.read(successors[0]!.task_id, localTaskIdentity).original_request
        .scope,
    ).toMatchObject({ search: { topic: 'general' } });
    if (mode === 'running') {
      for (const item of repo.open())
        store.stop(item.task_id, 'failed', 'execution_failed', 'Fixture');
      service.tick(localTaskIdentity);
      const idle = service.status(repo);
      expect(idle.remote_pending).toContain(taskId);
      expect(idle.run_next?.next_due).toBe(idle.next_due);
    }
  },
);

it('refuses a replacement if a late model receipt arrived between display and confirmation', async () => {
  const { api, store, control, taskId, a, first, repo } =
    await chargedInvestigation();
  store.interruptUnknown(taskId, a.id, 'Unconfirmed');
  control('stop');
  const initial = await api.get();
  store.completeAttempt(taskId, a.id, { error: 'Late confirmation.' });
  expect(
    (
      await api.post('replace', {
        schema_version: 'haze.research.replace.v1',
        expected_revision: initial.revision,
        task_id: taskId,
        investigation_id: first.id,
        run_id: first.run_id,
        objective_id: first.objective_id,
        objective_revision: repo.objective(first.objective_id).revision,
        attempt_ids: [a.id],
        confirm: true,
      })
    ).status,
  ).toBe(409);
  expect((await api.get()).state).toBe('stopped');
});

it('keeps a stopped objective on hold across Start until its last remote receipt arrives, without holding unrelated work', async () => {
  const { service, repo, store, control, taskId, a, charge, first, other } =
    await chargedInvestigation();
  const b = charge();
  control('stop');
  expect(
    store.attempts(taskId, localTaskIdentity).map((t) => t.status),
  ).toEqual(['unknown', 'unknown']);
  control('start');
  const active = () => repo.open().map((i) => i.objective_id);
  expect(active()).toEqual([other.objective_id]);
  expect(service.status(repo)).toMatchObject({
    remote_pending: [taskId],
    backlog: 0,
    next_due: null,
  });
  expect(
    store.completeAttempt(taskId, a.id, { output: 'Discarded after Stop.' })
      .accepted,
  ).toBe(false);
  service.tick(localTaskIdentity);
  expect(active()).toEqual([other.objective_id]);
  expect(
    store.completeAttempt(taskId, b.id, { error: 'Cancelled.' }).accepted,
  ).toBe(false);
  service.tick(localTaskIdentity);
  expect(active()).toContain(first.objective_id);
  expect(service.status(repo)).toMatchObject({
    active: 2,
    remote_pending: [],
    budget: { model_calls: { charged: 2 } },
  });
  expect(repo.byTask(taskId)).toMatchObject({
    current: false,
    remote_pending: false,
  });
});

it('keeps a timed-out investigation off scheduled lookups and source refreshes until its remote outcome is known', async () => {
  const { service, repo, store, taskId, a, first } =
    await chargedInvestigation();
  store.stop(taskId, 'timed_out', 'deadline', 'Task deadline elapsed.');
  service.tick(localTaskIdentity);
  const objective = repo.objective(first.objective_id);
  objective.next_due = new Date(Date.now() - 1).toISOString();
  repo.saveObjective(objective);
  service.tick(localTaskIdentity);
  expect(service.status(repo)).toMatchObject({
    active: 1,
    backlog: 0,
    next_due: null,
    remote_pending: [taskId],
  });
  expect(service.allowRefresh(localTaskIdentity, taskId)).toBe(false);
  store.completeAttempt(taskId, a.id, { error: 'Remote timeout confirmed.' });
  service.tick(localTaskIdentity);
  expect(service.status(repo)).toMatchObject({ active: 2, remote_pending: [] });
  expect(service.allowRefresh(localTaskIdentity, taskId)).toBe(true);
});

it('withholds run-next until a blocking remote attempt settles', async () => {
  const { service, repo, store, taskId, a, other } =
    await chargedInvestigation();
  store.stop(taskId, 'timed_out', 'deadline', 'Task deadline elapsed.');
  store.stop(other.task_id, 'failed', 'execution_failed', 'Fixture');
  service.tick(localTaskIdentity);
  const blocked = service.status(repo);
  expect(blocked).toMatchObject({
    active: 0,
    backlog: 0,
    remote_pending: [taskId],
  });
  expect(blocked.next_due).toBeTruthy();
  expect(blocked).not.toHaveProperty('run_next');
  store.completeAttempt(taskId, a.id, { error: 'Remote timeout confirmed.' });
  service.tick(localTaskIdentity);
  expect(service.status(repo)).toHaveProperty('run_next');
});

it('explains a remote hold when only that objective is enabled, even after a settings change', async () => {
  const { service, repo, store, taskId, a, control, first } =
    await chargedInvestigation();
  control('stop');
  const state = repo.state();
  store.transaction(() =>
    service.configure(repo, state.revision, {
      ...state.settings,
      target: 15,
      categories: state.settings.categories.map((c) => ({
        ...c,
        enabled: c.id === first.category,
      })),
    }),
  );
  control('start');
  expect(service.status(repo)).toMatchObject({
    active: 0,
    backlog: 0,
    next_due: null,
    remote_pending: [taskId],
  });
  expect(service.status(repo).reason).toMatch(/remote/i);
  store.completeAttempt(taskId, a.id, {
    error: 'Remote cancellation acknowledged.',
  });
  service.tick(localTaskIdentity);
  expect(service.status(repo)).toMatchObject({ active: 1, remote_pending: [] });
});

it('honours an explicit task Resume for earlier unknown calls only, preserving charges and the remote warning', async () => {
  const { runtime, service, repo, store, control, taskId, manager, a, charge } =
    await chargedInvestigation();
  store.interruptUnknown(taskId, a.id, 'Connection lost');
  const read = () => store.read(taskId, localTaskIdentity);
  runtime.control(
    taskId,
    {
      schema_version: 'haze.task.control.v3',
      action: 'resume',
      ...expectation(read()),
    },
    'authorise-replacement',
  );
  control('pause');
  control('resume');
  expect(read().status).toBe('queued');
  expect(service.status(repo).remote_pending).toEqual([taskId]);
  store.acquireAssignment(taskId, manager.id);
  const b = charge();
  control('pause');
  control('resume');
  expect(read().status).toBe('paused');
  store.completeAttempt(taskId, b.id, { error: 'Cancelled' });
  service.tick(localTaskIdentity);
  expect(read().status).toBe('queued');
  expect(service.status(repo).remote_pending).toEqual([taskId]);
  control('stop');
  control('start');
  expect(service.status(repo)).toMatchObject({
    active: 2,
    remote_pending: [taskId],
    budget: { model_calls: { charged: 2 } },
  });
});

it('requires explicit recovery of an unknown call and reflects a late cancellation receipt', async () => {
  const api = await setup();
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  runtime.store.transaction(() => service.control(repo, 1, 'start'));
  const first = repo.open()[0]!;
  const task = runtime.store.read(first.task_id, localTaskIdentity);
  runtime.control(
    task.id,
    {
      schema_version: 'haze.task.control.v3',
      action: 'pause',
      ...expectation(task),
    },
    'individual-pause',
  );
  const attempt: AttemptRecord = {
    id: randomUUID(),
    run_id: first.run_id,
    task_id: task.id,
    objective_revision: task.objective_revision,
    assignment_id: randomUUID(),
    assignment_revision: 1,
    generation: task.generation,
    lease_token: randomUUID(),
    kind: 'model',
    status: 'unknown',
    accepted: false,
    details: {},
    charged_at: new Date().toISOString(),
  };
  const spy = vi
    .spyOn(runtime.store, 'attempts')
    .mockImplementation((id) => (id === task.id ? [attempt] : []));
  try {
    service.tick(localTaskIdentity);
    expect(service.status(repo).remote_pending).toEqual([task.id]);
    expect(service.status(repo).remote_attempts).toEqual([
      { task_id: task.id, state: 'unknown', paused: true },
    ]);
    const paused = runtime.store.read(task.id, localTaskIdentity);
    expect(paused.status).toBe('paused');
    // The scheduler lends this permit to another category until manual recovery.
    expect(service.status(repo).active).toBe(2);
    const borrowed = repo
      .open()
      .find((i) => i.task_id !== task.id && i.status === 'queued')!;
    const borrower = runtime.store.read(borrowed.task_id, localTaskIdentity);
    runtime.control(
      borrower.id,
      {
        schema_version: 'haze.task.control.v3',
        action: 'pause',
        ...expectation(borrower),
      },
      'free-slot',
    );
    runtime.control(
      task.id,
      {
        schema_version: 'haze.task.control.v3',
        action: 'resume',
        ...expectation(paused),
      },
      'explicit',
    );
    runtime.store.transaction(() => service.control(repo, 2, 'stop'));
    expect(service.status(repo).remote_pending).toEqual([task.id]);
    expect(service.status(repo).remote_attempts).toEqual([
      { task_id: task.id, state: 'unknown', paused: false },
    ]);
    attempt.status = 'completed';
    service.tick(localTaskIdentity);
    expect(service.status(repo).remote_pending).toEqual([]);
    expect(service.status(repo).remote_attempts).toEqual([]);
    expect(repo.byTask(task.id)).toMatchObject({
      current: false,
      remote_pending: false,
    });
  } finally {
    spy.mockRestore();
  }
});

it('reports an unacknowledged call as pending until its outcome becomes unknown', async () => {
  const { handler } = await setup();
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  runtime.store.transaction(() => service.control(repo, 1, 'start'));
  const item = repo.open()[0]!;
  const attempt: AttemptRecord = {
    id: randomUUID(),
    run_id: item.run_id,
    task_id: item.task_id,
    objective_revision: item.task_revision,
    assignment_id: randomUUID(),
    assignment_revision: 1,
    generation: item.generation,
    lease_token: randomUUID(),
    kind: 'model',
    status: 'started',
    accepted: false,
    details: {},
    charged_at: new Date().toISOString(),
  };
  const spy = vi
    .spyOn(runtime.store, 'attempts')
    .mockImplementation((id) => (id === item.task_id ? [attempt] : []));
  try {
    runtime.store.transaction(() => service.control(repo, 2, 'stop'));
    expect(service.status(repo).remote_attempts).toEqual([
      { task_id: item.task_id, state: 'pending', paused: false },
    ]);
    attempt.status = 'unknown';
    service.tick(localTaskIdentity);
    expect(service.status(repo).remote_attempts).toMatchObject([
      {
        task_id: item.task_id,
        state: 'unknown',
        paused: false,
        replacement: {
          investigation_id: item.id,
          run_id: item.run_id,
          attempt_ids: [attempt.id],
        },
      },
    ]);
    attempt.kind = 'tool';
    expect(service.status(repo).remote_attempts).toEqual([
      { task_id: item.task_id, state: 'unknown', paused: false },
    ]);
    attempt.kind = 'model';
    spy.mockImplementation((id) =>
      id === item.task_id
        ? [attempt, { ...attempt, id: randomUUID(), status: 'started' }]
        : [],
    );
    expect(service.status(repo).remote_attempts[0]).not.toHaveProperty(
      'replacement',
    );
  } finally {
    spy.mockRestore();
  }
});

it('does not lose a due category if Stop arrives before a terminal task is reconciled', async () => {
  const api = await setup();
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const act = (n: number, action: 'start' | 'stop') =>
    runtime.store.transaction(() => service.control(repo, n, action));
  act(1, 'start');
  const first = repo.open()[0]!;
  const task = runtime.store.read(first.task_id, localTaskIdentity);
  runtime.control(
    task.id,
    {
      schema_version: 'haze.task.control.v3',
      action: 'cancel',
      ...expectation(task),
    },
    'ending',
  );
  act(2, 'stop');
  expect(repo.objective(first.objective_id).reason).toBe(
    'Stopped by operator.',
  );
  act(3, 'start');
  const rearmed = repo.objective(first.objective_id);
  expect(rearmed.task_id !== task.id || !!rearmed.next_due).toBe(true);
});

it('allows for calls already consumed by parked tasks after a daily limit is reduced', async () => {
  const api = await setup();
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const apply = (act: () => unknown) => runtime.store.transaction(act);
  apply(() => service.control(repo, 1, 'start'));
  apply(() => service.control(repo, 2, 'pause'));
  const read = runtime.store.read.bind(runtime.store);
  const stub = vi.spyOn(runtime.store, 'read').mockImplementation((...args) => {
    const task = read(...args);
    for (const run of task.runs) run.usage.model_calls = 1;
    return task;
  });
  try {
    apply(() =>
      service.configure(repo, 3, {
        ...defaults,
        daily: { model_calls: 40, tool_calls: 80, searches: 80 },
      }),
    );
    apply(() => service.control(repo, 4, 'resume'));
    expect(service.status(repo).active).toBe(0);
    apply(() =>
      service.configure(repo, 5, {
        ...defaults,
        daily: { model_calls: 41, tool_calls: 80, searches: 80 },
      }),
    );
    expect(service.status(repo).active).toBe(1);
  } finally {
    stub.mockRestore();
  }
});

it.each(['flat', 'wrapped'])(
  'schedules one reassessment per exact %s support link without matching a capture ID prefix',
  async (shape) => {
    const api = await setup();
    const { runtime } = api.handler;
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    const repo = service.repository(localTaskIdentity);
    runtime.store.transaction(() => service.control(repo, 1, 'start'));
    const [first, other] = repo.open();
    const save = (capture_id: string) => {
      const { id, version, sha256 } = runtime.store.saveArtifact(
        first!.task_id,
        localTaskIdentity,
        {
          kind: 'damage.evidence.capture',
          producer: { kind: 'service', id: 'damage-evidence-maintenance' },
          content:
            shape === 'wrapped' && capture_id !== 'capture-2'
              ? { capture: { capture_id }, unchanged: false }
              : { capture_id },
        },
      );
      return { id, version, sha256 };
    };
    runtime.store.transaction(() => {
      const old = save('capture-1');
      const unrelated = save('capture-10');
      const replacement = save('capture-2');
      const attached =
        shape === 'wrapped'
          ? Array.from({ length: 32 }, (_, i) => save('other-' + i))
          : [];
      const secondary = repo.objective(other!.objective_id);
      secondary.inputs = attached;
      repo.saveObjective(secondary);
      first!.sources = [old, unrelated];
      repo.saveAttempt(first!);
      service.sourceChange(localTaskIdentity, first!.task_id, 'capture-1', old);
      expect(repo.objective(first!.objective_id).revision).toBe(1);
      const decoy = randomUUID();
      const prior = {
        ...other!,
        id: randomUUID(),
        task_id: randomUUID(),
        current: true,
        sources: [old],
        finished_at: new Date().toISOString(),
      };
      repo.bind(prior, randomUUID());
      for (const [id, ref] of [
        [prior.id, old],
        [decoy, unrelated],
      ] as const) {
        service.library.finalise(
          repo.scope,
          {
            investigationId: id,
            objectiveId: other!.objective_id,
            status: 'gap',
            synthetic: true,
            summary: 'Local example',
            sources: [ref],
            createdAt: new Date().toISOString(),
          },
          [ref],
        );
      }
      for (let i = 0; i < 2; i++)
        expect(
          service.sourceChange(
            localTaskIdentity,
            first!.task_id,
            'capture-1',
            replacement,
          ),
        ).toBe(true);
      expect(service.library.isCurrent(repo.scope, decoy)).toBe(true);
      expect(service.library.isCurrent(repo.scope, prior.id)).toBe(false);
      expect(repo.attempt(prior.id).current).toBe(false);
      for (const item of [first!, other!]) {
        expect(repo.objective(item.objective_id)).toMatchObject({
          revision: 2,
          trigger_code: 'evidence',
          reason: 'Evidence changed',
          inputs: item === other ? [...attached, replacement] : [replacement],
        });
      }
    });
  },
);
