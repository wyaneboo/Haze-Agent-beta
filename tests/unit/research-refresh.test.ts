import { expect, it } from 'vitest';
import type { DamageEvidenceMaintenance } from '../../app/capabilities/damage-evidence-maintenance/index.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DATA_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { setup } from './helpers/research-reuse.js';

const question = 'Research workdays lost to haze in Klang, Selangor in 2021.';
async function populationResearch() {
  const context = await setup('live', 0, true);
  const { registry, runtime, service } = context;
  const maintenance = runtime.extension('damage-evidence-maintenance')!
    .service as DamageEvidenceMaintenance;
  service.attach(maintenance);
  let thousands = 20;
  const fetch = () =>
    Promise.resolve(
      new Response(
        'state,district,date,sex,age,ethnicity,population\nSelangor,Klang,2021-01-01,both,overall,overall,' +
          thousands +
          '\n',
      ),
    );
  const tool = createDamageEvidenceTools({
    archiveRoot: maintenance.archive.root,
    mode: 'live',
    fetch,
    onCapture: (result, request, context) => {
      maintenance.track(result.capture, request, context);
      return Promise.resolve();
    },
  }).find((t) => t.id === DAMAGE_DATA_ACQUIRE_TOOL)!;
  registry.tools.set(tool.id, tool);
  return {
    ...context,
    maintenance,
    fetch,
    changePopulation: () => thousands++,
  };
}

it('stops active and scheduled numerical refreshes when an autonomous category is disabled or given no weight', async () => {
  const { runtime, service, repo, maintenance, fetch } =
    await populationResearch();
  const objective = objectiveFor(
    question,
    'productivity',
    Date.now(),
    'autonomous',
  );
  const { settings } = repo.state();
  const configure = (enabled: boolean, weight: number) =>
    runtime.store.transaction(() =>
      service.configure(repo, repo.state().revision, {
        ...settings,
        categories: settings.categories.map((c) =>
          c.id === 'productivity'
            ? { ...c, enabled, weight }
            : { ...c, enabled: c.id === 'mortality' && weight === 0 },
        ),
        concurrency: 1,
        daily: { model_calls: 150, tool_calls: 150, searches: 150 },
      }),
    );
  configure(true, 1);
  runtime.store.transaction(() => {
    repo.saveObjective(objective);
    service.control(repo, repo.state().revision, 'start');
  });
  await expect
    .poll(
      () => {
        service.tick(identity);
        return repo.currentForObjective(objective.id).length;
      },
      { timeout: 20000 },
    )
    .toBe(1);
  const [subscription] = maintenance.view(identity).subscriptions;
  expect(subscription?.request.source_id).toBe('dosm-district-population');
  const refresh = (transport: typeof globalThis.fetch) =>
    maintenance.refresh(
      subscription!.request,
      identity,
      new AbortController().signal,
      {
        fetch: transport,
        sleep: async () => {},
      },
    );
  await expect(
    refresh(() => {
      configure(false, 1);
      return fetch();
    }),
  ).rejects.toThrow(/subscribing tasks/);
  expect((await refresh(fetch)).coverage.covered).toBe(0);
  configure(true, 0);
  expect((await refresh(fetch)).coverage.covered).toBe(0);
  configure(true, 1);
  expect((await refresh(fetch)).coverage.covered).toBe(1);
  expect(repo.currentForObjective(objective.id)).toHaveLength(1);
  expect(maintenance.view(identity).revision_jobs).toHaveLength(0);
}, 35000);

it('reassesses a live acquisition after a numerical revision, preserving both versions and ignoring identical bytes', async () => {
  const { runtime, service, repo, run, maintenance, fetch, changePopulation } =
    await populationResearch();
  const { item } = await run(question);
  const id = item.objective_id;
  const [subscription] = maintenance.view(identity).subscriptions;
  expect(subscription?.request.source_id).toBe('dosm-district-population');
  const revise = () =>
    maintenance.refresh(
      subscription!.request,
      identity,
      new AbortController().signal,
      { fetch, sleep: async () => {} },
    );
  const { settings } = repo.state();
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((c) => ({ ...c, enabled: false })),
      concurrency: 1,
      daily: { model_calls: 150, tool_calls: 150, searches: 150 },
    });
    service.promote(repo, id, repo.objective(id).revision);
    service.control(repo, 2, 'start');
  });
  async function waitCurrent() {
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.currentForObjective(id).length;
        },
        { timeout: 40000, interval: 250 },
      )
      .toBe(1)
      .catch((err) => {
        const o = repo.objective(id);
        const t = runtime.store.read(o.task_id!, identity);
        throw new Error(
          JSON.stringify({
            reason: o.reason,
            revision: o.revision,
            task: t.status,
            error: t.error,
            assignments: t.assignments.map((a) => [
              a.definition_id,
              a.status,
              a.error,
            ]),
            state: service.status(repo).reason,
            active: repo.open().map((i) => [i.objective_id, i.status]),
          }),
          { cause: err },
        );
      });
    return repo.currentForObjective(id)[0]!;
  }
  const prior = await waitCurrent();
  expect(prior.id).not.toBe(item.id);
  const before = repo.objective(id).revision;
  changePopulation();
  const outcome = await revise();
  const { revision_jobs } = maintenance.view(identity);
  expect(
    revision_jobs.some((j) => j.state === 'completed'),
    JSON.stringify({ outcome, errors: revision_jobs.map((j) => j.error) }),
  ).toBe(true);
  expect(repo.objective(id).revision).toBe(before + 1);
  expect(repo.attempt(prior.id).current).toBe(false);
  expect(service.library.isCurrent(repo.scope, prior.id)).toBe(false);
  const next = await waitCurrent();
  expect(next.id).not.toBe(prior.id);
  const [updated] = repo.objective(id).inputs;
  expect(next.sources).toContainEqual(expect.objectContaining(updated!));
  await revise();
  expect(repo.objective(id).revision).toBe(before + 1);
  expect(repo.attempt(next.id).current).toBe(true);
  for (const [review, value] of [
    [prior, 20000],
    [next, 21000],
  ] as const)
    expect(review.assessment?.coverage).toMatchObject({
      observations: [
        { input: 'population', value, geography: { name: 'Klang' } },
      ],
    });
  expect(runtime.store.read(prior.task_id, identity).corrections).toHaveLength(
    0,
  );
}, 100000);
