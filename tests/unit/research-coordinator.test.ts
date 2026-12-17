import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, afterEach, vi } from 'vitest';
import { createTaskHandler } from '../../app/tasks/http.js';
import type { TaskRecord } from '../../app/contracts/tasks.js';
import type { AttemptRecord } from '../../app/tasks/store.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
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
  options: { run?: boolean; env?: NodeJS.ProcessEnv; directory?: string } = {},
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
    ...(!options.run
      ? {
          dispatchTask: (id: string) => {
            pending.push(id);
          },
        }
      : {}),
  });
  const server = createServer(handler);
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

const expectation = (task: TaskRecord) => ({
  expected_generation: task.generation,
  expected_objective_revision: task.objective_revision,
  expected_run_id: task.current_run_id,
  expected_state_revision: task.state_revision,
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
    attempt.status = 'completed';
    service.tick(localTaskIdentity);
    expect(service.status(repo).remote_pending).toEqual([]);
    expect(repo.byTask(task.id)).toMatchObject({
      current: false,
      remote_pending: false,
    });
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

it('schedules one reassessment per exact support link without matching a capture ID prefix', async () => {
  const api = await setup();
  const { runtime } = api.handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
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
        content: { capture_id },
      },
    );
    return { id, version, sha256 };
  };
  runtime.store.transaction(() => {
    const old = save('capture-1');
    const unrelated = save('capture-10');
    const replacement = save('capture-2');
    first!.sources = [old, unrelated];
    repo.saveAttempt(first!);
    const decoy = randomUUID();
    for (const [id, ref] of [
      [other!.id, old],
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
    expect(service.library.isCurrent(repo.scope, other!.id)).toBe(false);
    for (const item of [first!, other!]) {
      expect(repo.objective(item.objective_id)).toMatchObject({
        revision: 2,
        reason: 'Evidence changed',
        inputs: [replacement],
      });
    }
  });
});
