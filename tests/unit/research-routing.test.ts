import { expect, it } from 'vitest';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import { setup } from './helpers/research-reuse.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { researchLibrarySchema } from '../../app/contracts/research-preview.js';

const question =
  'Research how to reduce lost workdays due to haze in Klang during 15 September 2019 by at least 10%.';

it('filters library records by kind and exposes the held result and evidence needs through the dashboard contract', async () => {
  const { runtime, service, repo } = await setup();
  const row = {
    objectiveId: 'obj',
    investigationId: 'i',
    status: 'gap',
    synthetic: false,
    verification: ['conditional'],
    projectedResult: '24.6% conditional',
    nextEvidence: ['Independent review'],
    createdAt: new Date().toISOString(),
    summary: 'Malaysia peatland restoration',
  };
  service.library.finalise(repo.scope, row);
  service.library.finalise(repo.scope, {
    ...row,
    kind: 'simulation',
    id: 's1',
    staleReason: 'Superseded',
  });
  service.library.finalise(repo.scope, {
    ...row,
    kind: 'simulation',
    id: 's2',
  });
  const query = (params: string) => {
    const response = runtime.extension('research')!.handleHttp!({
      method: 'GET',
      pathname: '/api/research/library',
      identity: localTaskIdentity,
      query: new URLSearchParams(params),
      body: undefined,
    });
    expect(response.status).toBe(200);
    return researchLibrarySchema.parse(response.body);
  };
  const result = query('q=Malaysia&kind=simulation');
  expect(result.items).toHaveLength(2);
  expect(result.items.find((hit) => hit.id === 's1')).toMatchObject({
    investigation_id: 'i',
    kind: 'simulation',
    staleReason: 'Superseded',
    status: 'gap',
    verification: row.verification,
    projectedResult: row.projectedResult,
    nextEvidence: row.nextEvidence,
  });
  expect(query('kind=plan').items).toEqual([]);
  expect(query('kind=investigation').items.map((hit) => hit.id)).toEqual(['i']);
  expect(query('').items).toHaveLength(1);
  expect(() => query('kind=all')).toThrow(/invalid research request/i);
  expect(() => query('kind=simulation&kind=action')).toThrow(/only once/);
});

it('keeps a day-specific research task on its admitted plan and reviews the unsupported period as a gap', async () => {
  const { run } = await setup();
  const { item, task } = await run(question);
  expect(task.assignments.map((a) => a.definition_id)).toContain(
    'research.review',
  );
  expect(
    task.assignments.some((a) => a.capability === 'smokeledger-episode'),
  ).toBe(false);
  expect(item.assessment).toMatchObject({
    input: { question, category: 'productivity' },
    status: 'gap',
    baseline: null,
    candidates: [],
    highestPotential: [],
  });
  expect(item.assessment?.gaps.join(' ')).toMatch(
    /\b(?:period|day|date|daily)\b/i,
  );
}, 30000);

it('gives only a dedicated research plan precedence over the town-and-day match', async () => {
  const { registry } = await setup();
  const smoke = registry.capabilities.get('smokeledger-episode')!;
  const request = taskRequestSchema.parse({
    schema_version: 'haze.task.request.v3',
    objective: question,
  });
  expect(smoke.matches(request)).toBe(true);
  const research = { question, category: 'productivity' };
  expect(smoke.matches({ ...request, scope: { research } })).toBe(true);
  const capability = 'damage-evidence-research';
  expect(smoke.matches({ ...request, scope: { capability } })).toBe(true);
  expect(
    smoke.matches({ ...request, scope: { capability, research: {} } }),
  ).toBe(true);
  expect(smoke.matches({ ...request, scope: { capability, research } })).toBe(
    false,
  );
  const appraisal = registry.capabilities.get('damage-appraisal')!;
  expect(
    appraisal.matches({
      ...request,
      objective: 'Estimate economic loss from haze in Klang.',
    }),
  ).toBe(true);
});
