import { expect, it } from 'vitest';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { researchInvestigationSchema } from '../../app/contracts/research-preview.js';
import {
  ordered,
  objectiveFor,
} from '../../app/capabilities/research/scheduler.js';
import { malaysia2015Question } from '../../app/capabilities/research/assessment/peatland.js';
import { setup, question } from './helpers/research-reuse.js';

async function start(
  directory?: string,
  mode: 'fixture' | 'live' = 'live',
  enabled = true,
  searches = 150,
) {
  const context = await setup(
    mode,
    0,
    false,
    [],
    directory ? { HAZE_MY_2015_DIRECTORY: directory } : {},
  );
  const { runtime, repo, service } = context;
  const settings = repo.state().settings;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      target: 30,
      categories: settings.categories.map((row) => ({
        ...row,
        enabled:
          row.id === 'public_health'
            ? enabled
            : !enabled && row.id === 'mortality',
      })),
      concurrency: 1,
      daily: { model_calls: 150, tool_calls: 150, searches },
    });
    service.control(repo, 2, 'start');
  });
  return context;
}

it('offers the configured evidence alongside open discovery without duplicating it after a restart', async () => {
  const { runtime, repo, service } = await start('configured');
  const questions = () =>
    ordered(repo, repo.state().settings).map((o) => o.question);
  expect(questions()).toEqual([
    malaysia2015Question,
    expect.stringMatching(/historical haze episodes/),
  ]);
  runtime.store.transaction(() => {
    service.control(repo, 3, 'stop');
    service.control(repo, 4, 'start');
  });
  expect(questions()).toEqual([
    malaysia2015Question,
    expect.stringMatching(/historical haze episodes/),
  ]);
});

it.each([
  [undefined, 'live', true],
  ['configured', 'fixture', true],
  ['configured', 'live', false],
] as const)(
  'does not schedule a disabled or unavailable case (%s %s %s)',
  async (dir, mode, enabled) => {
    const { repo } = await start(dir, mode, enabled);
    expect(repo.ongoing().map((o) => o.question)).toEqual([
      expect.stringMatching(/historical haze episodes/),
    ]);
  },
);

const folder = process.env.HAZE_MY_2015_DIRECTORY;
it('admits a single search and charges one actual search across multiple competing objectives', async () => {
  const { repo, service, runtime, searches } = await setup('live');
  const settings = repo.state().settings;
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      concurrency: 2,
      daily: { model_calls: 150, tool_calls: 150, searches: 1 },
    });
    service.control(repo, 2, 'start');
  });
  service.tick(identity);
  expect(repo.open()).toHaveLength(1);
  const item = repo.open()[0]!;
  expect(item.reserved.searches).toBe(1);
  expect(service.status(repo).budget).toMatchObject({
    minimum: { max_searches: 1 },
    searches: { limit: 1, available: 0, reserved: 1 },
  });
  expect(runtime.store.read(item.task_id, identity).limits).toMatchObject({
    max_tool_calls: 40,
    per_tool: { 'haze-web-search': 1 },
  });
  await expect
    .poll(
      () => {
        service.tick(identity);
        return repo.byTask(item.task_id)?.finished_at;
      },
      { timeout: 24000 },
    )
    .toBeTruthy();
  expect(repo.byTask(item.task_id)?.charged.searches).toBe(1);
  expect(searches).toHaveLength(1);
  expect(repo.open()).toHaveLength(0);
  expect(service.status(repo).budget.searches).toMatchObject({
    reserved: 0,
    charged: 1,
    available: 0,
  });
  runtime.store.transaction(() => service.control(repo, 3, 'stop'));
}, 35000);
it.runIf(folder)(
  'runs the 2015 originals under a zero-search ceiling while leaving online discovery pending',
  async () => {
    const { repo, service, runtime, searches } = await setup(
      'live',
      0,
      false,
      [],
      { HAZE_MY_2015_DIRECTORY: folder! },
    );
    const settings = repo.state().settings;
    runtime.store.transaction(() => {
      service.configure(repo, 1, {
        ...settings,
        concurrency: 2,
        daily: { model_calls: 150, tool_calls: 150, searches: 0 },
      });
      service.control(repo, 2, 'start');
    });
    service.tick(identity);
    expect(repo.open()).toHaveLength(1);
    const item = repo.open()[0]!;
    expect(repo.objective(item.objective_id).question).toBe(
      malaysia2015Question,
    );
    expect(item.reserved.searches).toBe(0);
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(item.task_id)?.finished_at;
        },
        { timeout: 26000 },
      )
      .toBeTruthy();
    expect(repo.byTask(item.task_id)?.assessment?.peatland?.edition).toBe(2017);
    expect(searches).toEqual([]);
    expect(service.status(repo).reason).toMatch(/search/i);
    expect(service.status(repo)).toMatchObject({
      backlog: 5,
      next_due: repo.objective(item.objective_id).next_due,
    });
    runtime.store.transaction(() =>
      service.configure(repo, 3, {
        ...repo.state().settings,
        daily: { model_calls: 150, tool_calls: 150, searches: 1 },
      }),
    );
    service.tick(identity);
    expect(repo.open()).toHaveLength(1);
    runtime.store.transaction(() => service.control(repo, 4, 'stop'));
  },
  39000,
);
it('uses the next available search for a deferred independent evaluation before returning to ordinary discovery', async () => {
  const { repo, service, runtime, searches } = await setup(
    'live',
    0,
    'proposal',
  );
  const settings = repo.state().settings;
  const first = objectiveFor(question, 'productivity', Date.now(), 'user');
  first.ongoing = true;
  runtime.store.transaction(() => {
    repo.saveObjective(first);
    service.configure(repo, 1, {
      ...settings,
      concurrency: 1,
      categories: settings.categories.map((c) => ({ ...c, enabled: false })),
      daily: { model_calls: 180, tool_calls: 180, searches: 1 },
    });
    service.control(repo, 2, 'start');
  });
  async function complete() {
    service.tick(identity);
    const task = repo.open()[0]!;
    expect(task.reserved.searches).toBe(1);
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(task.task_id)?.finished_at;
        },
        { timeout: 23000 },
      )
      .toBeTruthy();
    return repo.byTask(task.task_id)!;
  }
  const item = await complete();
  expect(searches).toHaveLength(1);
  expect(
    item.assessment?.history.some((h) => h.result.includes('search allowance')),
  ).toBe(true);
  const advance = (count: number) => {
    const o = repo.objective(first.id);
    o.trigger_code = 'literature';
    o.next_due = new Date(0).toISOString();
    runtime.store.transaction(() => {
      repo.saveObjective(o);
      const state = repo.state();
      service.configure(repo, state.revision, {
        ...state.settings,
        daily: { ...state.settings.daily, searches: count },
      });
    });
  };
  advance(2);
  const second = await complete();
  expect(searches[1]).toMatch(/paid rest breaks.*adverse/i);
  expect(second.assessment?.baseline).toBeNull();
  advance(3);
  await complete();
  expect(searches).toHaveLength(3);
  expect(searches[2]).not.toMatch(/paid rest breaks/);
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
}, 74000);
it('proposes an action from a retained passage and checks for conflicting evidence before saving it to memory', async () => {
  const { run, searches, documents, repo, service } = await setup(
    'live',
    0,
    'proposal',
  );
  const { item, task } = await run();
  expect(task.result?.answer).toMatch(
    /Proposed test.*paid breaks.*shift coverage/i,
  );
  expect(searches).toHaveLength(2);
  expect(searches[1]).toMatch(/paid rest breaks.*adverse/i);
  expect(documents).toEqual([
    'https://www.nature.com/articles/reuse-test',
    'https://www.moh.gov.my/evaluation',
  ]);
  expect(item.assessment).toMatchObject({
    leads: [
      {
        stage: 'exploratory',
        mechanism: 'paid breaks',
        design: { scope: 'Klang' },
      },
    ],
    baseline: null,
    highestPotential: [],
    mostRobust: [],
    scientificallyQualified: false,
  });
  expect(
    service.library.search(repo.scope, 'paid breaks', { limit: 5 }).items,
  ).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'action', status: 'gap', caseCount: 0 }),
    ]),
  );
  const repeated = await run();
  expect(searches).toHaveLength(2);
  expect(documents).toHaveLength(2);
  expect(repeated.item.assessment?.leads).toEqual(item.assessment?.leads);
  expect(repeated.item.assessment?.coverage?.documents).toBe(2);
}, 30000);

if (folder)
  it('keeps the local 2015 comparison as a lead for one independent literature review after a search budget edit', async () => {
    const { runtime, repo, service, searches, managerRequests } = await start(
      folder,
      'live',
      true,
      0,
    );
    const local = repo
      .ongoing()
      .find((o) => o.question === malaysia2015Question)!;
    const reviews = () =>
      repo.ongoing().filter((o) => o.literatureFor === local.id);
    expect(reviews()).toHaveLength(0);
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.currentForObjective(local.id).length;
        },
        { timeout: 35000 },
      )
      .toBe(1);
    expect(searches).toEqual([]);
    expect(reviews()).toHaveLength(0);
    const state = repo.state();
    runtime.store.transaction(() =>
      service.configure(repo, state.revision, {
        ...state.settings,
        daily: { ...state.settings.daily, searches: 150 },
      }),
    );
    service.tick(identity);
    expect(reviews()).toHaveLength(1);
    const review = reviews()[0]!;
    expect(review.question).toMatch(/peatland restoration/i);
    expect(
      ordered(repo, {
        ...repo.state().settings,
        investigate_uncertainty: false,
      }),
    ).not.toContainEqual(review);
    expect(ordered(repo, repo.state().settings, {})).not.toContainEqual(review);
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.currentForObjective(review.id).length;
        },
        { timeout: 42000 },
      )
      .toBe(1);
    const study = repo.currentForObjective(review.id)[0]!;
    expect(study.charged.searches).toBe(1);
    expect(study.assessment?.scientificallyQualified).toBe(false);
    expect(study.assessment?.screening).toBeTruthy();
    expect(
      study.assessment?.history.find((h) => h.action.endsWith('red-team'))
        ?.result,
    ).toContain('peatland restoration');
    const related = (id: string) =>
      researchInvestigationSchema.parse(service.detail(repo, id))
        .related_investigation;
    const primary = repo.currentForObjective(local.id)[0]!;
    expect(study.settings_revision).toBeGreaterThan(primary.settings_revision);
    const followup = managerRequests.find(
      (r) => r.objective === review.question,
    );
    expect(followup?.scope).toHaveProperty(
      'relatedStudies.0.investigationId',
      primary.id,
    );
    expect(followup?.scope).toHaveProperty(
      'relatedStudies.0.subject',
      'peatland restoration',
    );
    expect(followup?.scope).toHaveProperty(
      'relatedStudies.0.nextEvidence',
      expect.stringMatching(
        /FINNpeatSM.*regional.*10\.5285\/fdae44ed-8b22-4935-b889-b4b271138385/i,
      ),
    );
    expect(searches.join(' ')).not.toMatch(/FINNpeatSM|10\.5285/i);
    expect(JSON.stringify(study.assessment)).not.toContain('FINNpeatSM');
    expect(JSON.stringify(followup?.scope)).not.toMatch(
      /320 million|24\.6|980 million|1\.3 billion|320000000|980000000|1300000000|avoidedUSD|remainingUSD|baselineUSD/,
    );
    expect(related(primary.id)).toEqual({
      id: study.id,
      task_id: study.task_id,
      kind: 'literature',
      status: study.status,
      current: true,
    });
    expect(related(study.id)).toEqual({
      id: primary.id,
      task_id: primary.task_id,
      kind: 'comparison',
      status: primary.status,
      current: true,
    });
    expect(repo.attempt(study.id)).not.toHaveProperty('related_investigation');
    expect(searches).toContain(
      'Malaysia 2015 health losses from haze interventions peatland restoration uncertainty sensitivity analysis',
    );
    expect(searches.some((q) => q.includes(folder))).toBe(false);
    expect(
      repo.currentForObjective(local.id)[0]?.assessment?.peatland?.avoidedUSD,
    ).toBe(320000000);
    expect(Object.keys(reviews()[0]!.schedule)).toEqual(['literature']);
    runtime.store.transaction(() => {
      service.control(repo, 4, 'stop');
      service.control(repo, 5, 'start');
    });
    expect(reviews()).toHaveLength(1);
    runtime.store.transaction(() => service.control(repo, 6, 'stop'));
  }, 85000);

if (folder)
  it('Start alone runs the pinned case, respects the chosen target and continues open discovery', async () => {
    const { runtime, repo, service, searches } = await start(folder);
    service.tick(identity);
    const local = repo
      .ongoing()
      .find((o) => o.question === malaysia2015Question);
    expect(local?.task_id).toBeTruthy();
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(local!.task_id!)?.finished_at;
        },
        { timeout: 30000 },
      )
      .toBeTruthy();
    const attempt = repo.byTask(local!.task_id!)!;
    expect(attempt.assessment).toMatchObject({
      targetPercent: 30,
      scientificallyQualified: false,
      highestPotential: [],
      mostRobust: [],
      peatland: {
        edition: 2017,
        avoidedUSD: 320000000,
        perResidentUSD: { avoided: '10.26' },
      },
    });
    expect(service.library.isCurrent(repo.scope, attempt.id)).toBe(true);
    await expect
      .poll(
        () => {
          service.tick(identity);
          return searches.length;
        },
        { timeout: 15000 },
      )
      .toBe(1);
    expect(searches[0]).not.toContain(folder);
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, 'stop'),
    );
    expect(repo.state().state).toBe('stopped');
  }, 50000);
