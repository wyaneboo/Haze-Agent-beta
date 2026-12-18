import { expect, it, vi } from 'vitest';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';
import {
  ordered,
  researchEnabled,
  scheduleNext,
} from '../../app/capabilities/research/scheduler.js';
import {
  ambientEndpoint,
  phaseoutQuestion,
} from '../../app/capabilities/research/assessment/ambient-report.js';

const local = {
  HAZE_CREA_2019_DIRECTORY: 'configured-crea',
  HAZE_BMJ_2019_DIRECTORY: 'configured-bmj',
};
const endpoint = (o: { question: string; category: string }) =>
  phaseoutQuestion(o.question, o.category)
    ? 'phaseout'
    : ambientEndpoint(o.question, o.category);

it('suspends local-only jobs after a configuration change without suspending open discovery or user questions', async () => {
  const { runtime, service, repo } = await setup('live', 0, false, [], local);
  runtime.store.transaction(() => service.control(repo, 1, 'start'));
  const { settings } = repo.state();
  const registered = ordered(repo, settings, local).find((o) => endpoint(o))!;
  expect(researchEnabled(registered, settings, {})).toBe(false);
  expect(researchEnabled({ ...registered, origin: 'user' }, settings, {})).toBe(
    true,
  );
  expect(ordered(repo, settings, {})).toHaveLength(5);
  expect(ordered(repo, settings, local)).toHaveLength(11);
});

it('starts all six distinct local 2019 comparisons once, retaining each open research topic', async () => {
  const { runtime, service, repo } = await setup('live', 0, false, [], local);
  const settings = repo.state().settings;
  const preview = service.status(repo);
  expect(preview.state).toBe('stopped');
  expect(preview.budget.minimum.max_searches).toBe(0);
  expect(preview.local_cases).toHaveLength(6);
  expect(preview.local_cases?.[0]?.category).toBe('mortality');
  expect(JSON.stringify(preview)).not.toContain('configured-crea');
  expect(repo.ongoing()).toHaveLength(0);
  runtime.store.transaction(() => {
    service.control(repo, 1, 'start');
    service.control(repo, 2, 'stop');
    service.control(repo, 3, 'start');
  });
  const due = ordered(repo, settings);
  expect(
    due.filter((o) => o.question.includes('historical haze episodes')),
  ).toHaveLength(5);
  const inputs = due.filter((o) => o.question.includes('2019'));
  expect(preview.local_cases?.map((c) => c.question).sort()).toEqual(
    inputs.map((o) => o.question).sort(),
  );
  expect(inputs.map(endpoint).sort()).toEqual([
    'asthma_adults',
    'asthma_children',
    'disability',
    'mortality',
    'phaseout',
    'sick_leave',
  ]);
  expect(due[0]?.category).toBe('mortality');
  expect(endpoint(due[0]!)).toBeTruthy();
  for (const item of inputs) {
    scheduleNext(item, settings, Date.now(), false);
    expect(item.trigger_code).toBe('reassessment');
    expect(Object.keys(item.schedule)).toEqual(['reassessment']);
  }
});

it.each([
  ['fixture', local, true, 0],
  ['live', { HAZE_BMJ_2019_DIRECTORY: 'local' }, false, 0],
  ['live', { HAZE_BMJ_2019_DIRECTORY: 'local' }, true, 1],
  ['live', { HAZE_CREA_2019_DIRECTORY: '  ' }, true, 0],
  ['live', { HAZE_CREA_2019_DIRECTORY: 'local' }, false, 4],
] as const)(
  'respects mode %s, directories %j and mortality setting %s',
  async (mode, env, enabled, count) => {
    const { runtime, service, repo } = await setup(mode, 0, false, [], env);
    const settings = repo.state().settings;
    runtime.store.transaction(() => {
      service.configure(repo, 1, {
        ...settings,
        categories: settings.categories.map((c) =>
          c.id === 'mortality' ? { ...c, enabled } : c,
        ),
      });
      service.control(repo, 2, 'start');
    });
    expect(
      repo.ongoing().filter((o) => o.question.includes('2019')),
    ).toHaveLength(count);
  },
);

it('still budgets a search when the first enabled topic has no local paper', async () => {
  const { runtime, service, repo } = await setup('live', 0, false, [], {
    HAZE_MY_2015_DIRECTORY: 'configured',
  });
  const before = service.status(repo);
  expect(before.local_cases?.map((c) => c.category)).toEqual(['public_health']);
  expect(before.budget.minimum.max_searches).toBe(1);
  runtime.store.transaction(() =>
    service.configure(repo, 1, {
      ...before.settings,
      daily: { ...before.settings.daily, searches: 0 },
    }),
  );
  expect(service.status(repo).budget.minimum.max_searches).toBe(0);
  expect(repo.ongoing()).toHaveLength(0);
});

const directories = {
  HAZE_CREA_2019_DIRECTORY: process.env.HAZE_CREA_2019_DIRECTORY,
  HAZE_BMJ_2019_DIRECTORY: process.env.HAZE_BMJ_2019_DIRECTORY,
};
it.skipIf(
  !directories.HAZE_CREA_2019_DIRECTORY || !directories.HAZE_BMJ_2019_DIRECTORY,
)(
  'runs the local studies with no searches and no proposals supplied, keeping the two mortality baselines distinct',
  async () => {
    const { runtime, repo, service, searches, documents } = await setup(
      'live',
      0,
      false,
      [],
      directories,
    );
    const network = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('No network in this test'));
    try {
      runtime.store.transaction(() => {
        service.configure(repo, 1, {
          ...repo.state().settings,
          concurrency: 2,
          daily: { model_calls: 350, tool_calls: 350, searches: 0 },
        });
        service.control(repo, 2, 'start');
      });
      const cases = repo.ongoing().filter((o) => o.question.includes('2019'));
      expect(cases.length).toBe(6);
      const done = () => cases.flatMap((o) => repo.currentForObjective(o.id));
      await expect
        .poll(
          () => {
            service.tick(identity);
            return done().length;
          },
          { timeout: 100000, interval: 350 },
        )
        .toBe(6);
      const results = done().map((r) => {
        expect(r.charged.searches).toBe(0);
        expect(r.assessment).toMatchObject({
          status: 'gap',
          scientificallyQualified: false,
          highestPotential: [],
          mostRobust: [],
        });
        return r.assessment!.ambient!.row;
      });
      expect(
        results
          .filter((r) => r.endpoint === 'mortality')
          .map((r) => r.baseline.value)
          .sort((a, b) => a - b),
      ).toEqual([20804.3, 28707]);
      expect(results.reduce((total, r) => total + r.scenarios.length, 0)).toBe(
        11,
      );
      expect(searches).toEqual([]);
      expect(documents).toEqual([]);
      expect(network).not.toHaveBeenCalled();
      expect(service.status(repo).backlog).toBe(5);
      runtime.store.transaction(() => service.control(repo, 3, 'stop'));
    } finally {
      network.mockRestore();
    }
  },
  115000,
);
