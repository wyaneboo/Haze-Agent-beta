import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { assessResearch } from '../../app/capabilities/research/assessment.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { setup } from './helpers/research-reuse.js';

const now = Date.parse('2026-10-31T15:59:59.999Z');
const ask = (when: string) =>
  'How could Malaysia have reduced deaths attributable to haze in ' +
  when +
  '?';

afterEach(() => {
  vi.useRealTimers();
});

it('clarifies unfinished research periods before chat creates an investigation or a search', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  const { runtime, repo, service, searches } = await setup();
  const answer = await runtime.managerChat(
    {
      schema_version: 'haze.manager.chat.request.v1',
      turn_id: randomUUID(),
      conversation_id: randomUUID(),
      message: '@task ' + ask('2099'),
    },
    randomUUID(),
  );
  expect(answer).toMatchObject({
    kind: 'clarification',
    paragraphs: [expect.stringMatching(/completed.*forecast/i)],
  });
  const prepare = (objective: string) =>
    service.prepareChat(
      taskRequestSchema.parse({
        schema_version: 'haze.task.request.v3',
        objective,
      }),
      localTaskIdentity,
    );
  for (const when of [
    '2026',
    'October 2026',
    '2026-10-31',
    '2026-10-28 to 2026-11-01',
    '2025–2027',
    '2015 and next year',
    '2015 and forecast next season',
  ])
    expect(prepare(ask(when)), when).toHaveProperty('clarification');
  expect(prepare('What is the weather forecast for tomorrow?')).toBeUndefined();
  expect(
    prepare('Forecast haze deaths for Malaysia next year.'),
  ).toHaveProperty('clarification');
  expect(
    prepare('Please predict how many workdays will be lost to haze in 2029.'),
  ).toHaveProperty('clarification');
  expect(
    prepare('How many haze deaths will Malaysia see in 2030?'),
  ).toHaveProperty('clarification');
  expect(
    prepare(
      'How could haze forecasts have reduced deaths in Malaysia in 2015?',
    ),
  ).toBeTypeOf('function');
  expect(searches).toEqual([]);
  expect(repo.open()).toEqual([]);
  for (const when of ['September 2026', '2026-10-30', '2015 under MYR 2099'])
    expect(prepare(ask(when)), when).toBeTypeOf('function');
  vi.setSystemTime(now + 1);
  expect(prepare(ask('October 2026'))).toBeTypeOf('function');
  expect(prepare(ask('2026-10-31'))).toBeTypeOf('function');
  expect(prepare(ask('2026-11-01'))).toHaveProperty('clarification');
  vi.setSystemTime(Date.parse('2026-12-31T16:00:00Z'));
  expect(prepare(ask('2026'))).toBeTypeOf('function');
  expect(prepare(ask('2027'))).toHaveProperty('clarification');
});

it('rejects future direct submissions and promotions and lets other scheduled historical work run', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now });
  const { runtime, service, repo } = await setup('fixture');
  const future = objectiveFor(ask('2099'), 'mortality', now);
  expect(() =>
    runtime.extension('research')!.handleHttp!({
      method: 'POST',
      pathname: '/api/research/objectives',
      key: randomUUID(),
      identity: localTaskIdentity,
      query: new URLSearchParams(),
      body: {
        schema_version: 'haze.research.objective.v1',
        question: future.question,
      },
    }),
  ).toThrow(/completed.*forecast/i);
  repo.saveObjective(future);
  expect(() => service.promote(repo, future.id, future.revision)).toThrow(
    /completed.*forecast/i,
  );
  expect(repo.objective(future.id).ongoing).toBe(false);
  repo.saveObjective({ ...future, ongoing: true });
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'start'),
  );
  const stored = repo.objective(future.id);
  expect(stored).toMatchObject({
    task_id: null,
    status: 'held',
    next_due: null,
  });
  expect(stored.reason).toMatch(/completed.*forecast/i);
  expect(repo.open().length).toBeGreaterThan(0);
  expect(repo.open().every((item) => item.objective_id !== future.id)).toBe(
    true,
  );
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
});

it('holds a future period even for a live assessment recovered with a pinned historical clock', () => {
  const result = assessResearch({
    question: ask('2026-10-31'),
    category: 'mortality',
    mode: 'live',
    now,
    deadline: now + 300000,
    targetPercent: 10,
    tolerancePercent: 10,
    caseCount: 100,
    maxIterations: 10,
    settingsRevision: 1,
    evidenceFingerprint: 'calendar-test',
  });
  expect(result.gaps[0]).toMatch(/completed.*forecast/i);
  expect(result).toMatchObject({
    status: 'gap',
    baseline: null,
    candidates: [],
    highestPotential: [],
    mostRobust: [],
  });
});
