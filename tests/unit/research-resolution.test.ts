import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createExecutionRegistry } from '../../app/composition.js';
import { assessResearch } from '../../app/capabilities/research/assessment.js';
import {
  advanceResolution,
  preservesDissent,
} from '../../app/capabilities/research/resolution.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/index.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import {
  defaults,
  settingsSchema,
} from '../../app/capabilities/research/policy.js';
import {
  recordObjection,
  resolveRound,
} from '../../app/capabilities/research/assessment/review.js';

const objection = {
  candidate: 'baseline',
  version: 1,
  claim: 'Malaysia, 2019',
  reviewer: 'Epidemiologist',
  reason: 'The published baseline covers a different population.',
};
const initial = { deadline: null, rounds: 0, objections: [] };

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'research-objections-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const now = Date.now();
  vi.useFakeTimers({ toFake: ['Date'], now });
  cleanup.push(() => {
    vi.useRealTimers();
    return Promise.resolve();
  });
  const objective = objectiveFor(
    'How could Malaysia have reduced deaths attributable to haze in 2019?',
    'mortality',
    now,
    'autonomous',
  );
  const deadline = now + 60000;
  const dispute = recordObjection(initial, now, objection, 1);
  function open() {
    const registry = createExecutionRegistry({ mode: 'fixture', env: {} });
    const runtime = new TaskRuntime({
      mode: 'fixture',
      stateDirectory: directory,
      dispatchTask() {},
      registry,
    });
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      await runtime.close();
    };
    cleanup.push(close);
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    const repo = service.repository(localTaskIdentity);
    const control = (action: 'start' | 'stop' | 'pause' | 'resume') =>
      runtime.store.transaction(() =>
        service.control(repo, repo.state().revision, action),
      );
    return { runtime, service, repo, control, close };
  }
  const session = open();
  const { runtime, service, repo } = session;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...defaults,
      concurrency: 1,
      objectionMinutes: 1,
      objectionRounds: 3,
    });
    objective.trigger_code = 'resolution';
    objective.resolution = {
      investigation_id: 'initial-review',
      activity: 'literature',
      status: 'pending',
      dispute: { ...dispute, rounds: 1 },
      objectionMinutes: 1,
      objectionRounds: 3,
      iterationsUsed: 2,
      maxIterations: 10,
    };
    objective.reason = 'Check district matching';
    repo.saveObjective(objective);
  });
  return {
    ...session,
    open,
    objective,
    deadline,
    advance: (ms: number) => {
      vi.setSystemTime(Date.now() + ms);
    },
  };
}

it('binds the original shared objection limits to a new task across Stop and start', async () => {
  const { runtime, repo, control, advance, deadline, objective } =
    await setup();
  control('start');
  const first = repo.open()[0]!;
  expect(first.objective_id).toBe(objective.id);
  control('stop');
  advance(5000);
  control('start');
  const retry = repo.open()[0]!;
  expect(retry.predecessor).toBe(first.id);
  const request = runtime.store.read(
    retry.task_id,
    localTaskIdentity,
  ).original_request;
  expect(request.scope).toMatchObject({
    research: {
      objectionMinutes: 1,
      objectionRounds: 3,
      deadline,
      dispute: {
        rounds: 1,
        deadline,
        objections: [{ ...objection, state: 'open' }],
      },
      iterationsUsed: 2,
    },
  });
  expect(retry.resolution?.investigation_id).toBe('initial-review');
});

it('closes expired pending work on restart without admitting a replacement dispute', async () => {
  const { control, repo, advance, objective } = await setup();
  control('start');
  const first = repo.open()[0]!;
  control('stop');
  advance(60001);
  control('start');
  expect(repo.open()[0]?.objective_id).not.toBe(objective.id);
  expect(repo.attempt(first.id).resolution?.status).toBe('expired');
  expect(repo.objective(objective.id).resolution).toBeUndefined();
});

it('opens only actionable objections, stops on no progress and enforces cumulative limits', () => {
  const input = {
    question: 'How could Malaysia have reduced haze deaths in 2019?',
    category: 'mortality',
    mode: 'live',
    now: 1000,
    deadline: 301000,
    targetPercent: 10,
    tolerancePercent: 10,
    caseCount: 100,
    maxIterations: 4,
    objectionMinutes: 1,
    objectionRounds: 2,
    settingsRevision: 1,
    evidenceFingerprint: 'coverage',
  };
  const review = {
    ...assessResearch(input),
    ...recordObjection(initial, 1000, objection, 1),
    status: 'held' as const,
  };
  const actionable = { ...review, followUp: 'literature' as const };
  const pending = advanceResolution('first', actionable, undefined, 2000)!;
  expect(pending).toMatchObject({
    investigation_id: 'first',
    status: 'pending',
    activity: 'literature',
    dispute: { deadline: 61000, rounds: 0 },
    iterationsUsed: 1,
  });
  expect(advanceResolution('first', review, undefined, 2000)?.status).toBe(
    'no_progress',
  );
  expect(advanceResolution('second', actionable, pending, 4000)?.status).toBe(
    'no_progress',
  );
  expect(advanceResolution('second', actionable, pending, 61000)?.status).toBe(
    'expired',
  );
  expect(
    advanceResolution('second', { ...actionable, rounds: 2 }, pending, 5000)
      ?.status,
  ).toBe('exhausted');
  expect(
    advanceResolution(
      'second',
      { ...actionable, rounds: 1 },
      { ...pending, iterationsUsed: 3 },
      5000,
    )?.status,
  ).toBe('exhausted');
});

it('rejects a dropped objection, reset deadline or replacement reviewer between tasks', () => {
  const original = recordObjection(initial, 1000, objection, 1);
  const attempt = {
    candidate: 'baseline',
    version: 2,
    claim: 'revised',
    response: 'Corrected coverage',
    reviews: ['Epidemiologist', 'EvidenceCritic'].map((reviewer) => ({
      reviewer,
      claim: 'revised',
      verdict: 'pass' as const,
    })),
  };
  const valid = resolveRound(original, 2000, attempt);
  expect(preservesDissent(original, valid, 3000)).toBe(true);
  expect(preservesDissent(original, { ...valid, objections: [] }, 3000)).toBe(
    false,
  );
  expect(
    preservesDissent(original, { ...valid, deadline: 7200000 }, 3000),
  ).toBe(false);
  valid.objections[0]!.attempts[0]!.reviews[0]!.reviewer = 'Economist';
  expect(preservesDissent(original, valid, 3000)).toBe(false);
});

it.each(['restart', 'resume'] as const)(
  'expires unresolved work on %s and lends the slot to another objective',
  async (action) => {
    const session = await setup();
    session.control('start');
    const held = session.repo.open()[0]!;
    if (action === 'restart') await session.close();
    else session.control('pause');
    session.advance(60000);
    const { runtime, service, repo, control } =
      action === 'restart' ? session.open() : session;
    if (action === 'resume') control('resume');
    else service.recover(localTaskIdentity);
    service.tick(localTaskIdentity);
    expect(runtime.store.read(held.task_id, localTaskIdentity).status).toBe(
      'cancelled',
    );
    expect(repo.attempt(held.id).resolution).toMatchObject({
      status: 'expired',
      dispute: {
        rounds: 1,
        deadline: session.deadline,
        objections: [{ state: 'expired' }],
      },
    });
    expect(repo.open()).toHaveLength(1);
    expect(repo.open()[0]?.objective_id).not.toBe(held.objective_id);
  },
);

it('applies compatible defaults to saved settings and rejects unsafe extensions', () => {
  const legacy = Object.fromEntries(
    Object.entries(defaults).filter(
      ([key]) =>
        !['objectionMinutes', 'objectionRounds', 'idleMinutes'].includes(key),
    ),
  );
  expect(settingsSchema.parse(legacy)).toMatchObject({
    objectionMinutes: 120,
    objectionRounds: 5,
    idleMinutes: 30,
  });
  for (const patch of [
    { objectionMinutes: 121 },
    { objectionRounds: 6 },
    { idleMinutes: 0 },
  ])
    expect(settingsSchema.safeParse({ ...legacy, ...patch }).success).toBe(
      false,
    );
});

it('shares tighter objection limits between reviewers without resetting the clock', () => {
  const first = recordObjection(initial, 1000, objection, 1);
  const second = recordObjection(first, 5000, {
    ...objection,
    reviewer: 'Economist',
  });
  expect(second.deadline).toBe(61000);
  const retry = {
    candidate: objection.candidate,
    version: 2,
    claim: 'Revised baseline',
    response: 'Check district matching',
    reviews: [],
  };
  const attempted = resolveRound(second, 10000, retry, 1);
  expect(attempted.rounds).toBe(1);
  expect(resolveRound(attempted, 20000, retry, 1)).toEqual(attempted);
  expect(
    resolveRound(attempted, 61000, retry, 1).objections.map((o) => o.state),
  ).toEqual(['expired', 'expired']);
});
