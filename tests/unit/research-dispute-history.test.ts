import { expect, it } from 'vitest';
import {
  assembleManagerContext,
  managerAgent,
} from '../../app/agents/manager/index.js';
import { ExecutionRegistry } from '../../app/orchestration/ports.js';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import {
  disputeForTask,
  disputesSchema,
} from '../../app/capabilities/research/assessment/review.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { panelSetup, setup } from './helpers/research-reuse.js';

it('references only exact Europe PMC inputs when a linked plan otherwise exceeds the Manager budget', async () => {
  const { runtime } = await setup();
  const question = 'Research Malaysian haze in 2015';
  const settings = {
    question,
    dispute: {
      deadline: Date.now() + 60000,
      rounds: 1,
      groups: [
        {
          candidate: 'transport',
          version: 1,
          claim: 'pending',
          state: 'open',
          findings: ['behaviour', 'red-team', 'EvidenceCritic'].map((r) => [
            r,
            'Missing local evidence. '.repeat(36).trim(),
          ]),
          attempts: [],
        },
      ],
    },
  };
  const search = {
    catalog: 'europepmc',
    query: 'Malaysia haze participation surveys',
  };
  const scope = {
    capability: 'damage-evidence-research',
    unattendedResearch: true,
    catalog: 'europepmc',
    search,
    research: { ...settings, leads: ['Follow up on local adoption.'] },
  };
  const { task } = runtime.store.admit(
    taskRequestSchema.parse({
      schema_version: 'haze.task.request.v3',
      objective: question,
      scope,
    }),
    localTaskIdentity,
    'linked-literature',
    { mode: 'live' },
  );
  const state = runtime.store.managerState(task.id, localTaskIdentity)!;
  function view(query: string, account = settings, maxBytes = 5500) {
    const registry = new ExecutionRegistry()
      .registerAgent(managerAgent)
      .registerCapability({
        card: {
          id: scope.capability,
          version: '1',
          purpose: 'Test evidence lookup.',
          work_products: ['research.calculation'],
          required_tools: [],
          roles: ['HazeOps'],
          readiness: 'implemented',
          limitations: [],
        },
        matches: () => true,
        assignments: () => [
          {
            key: 'scope',
            definition_id: 'research.literature',
            brief: 'Search Europe PMC.',
            depends_on: [],
            input: { ...search, query },
          },
          {
            key: 'account',
            definition_id: 'research.account',
            brief: 'Check evidence.',
            depends_on: ['scope'],
            input: account,
          },
        ],
      });
    return assembleManagerContext(task, registry, state, {
      events: [],
      artifacts: [],
      maxBytes,
    });
  }
  expect(view(search.query, settings, 20000).request.scope).toEqual(scope);
  const compact = view(search.query);
  expect(compact.request.scope).toMatchObject({
    research: {
      same_as: 'capabilities[0].templates[1].input',
      leads: scope.research.leads,
    },
    search: { same_as: 'capabilities[0].templates[0].input' },
  });
  expect(compact.capabilities[0]?.templates?.map((t) => t.input)).toEqual([
    search,
    settings,
  ]);
  expect(view('a different search').request.scope).toMatchObject({ search });
  expect(() =>
    view(search.query, { ...settings, question: 'A different objective' }),
  ).toThrow(/Manager input limit/);
  expect(task.original_request.scope).toEqual(scope);
});

it('keeps a revised intervention’s full review while pursuing a different missing uptake estimate', async () => {
  const {
    save,
    decision,
    applicability,
    study,
    run,
    service,
    repo,
    runtime,
    searches,
  } = await panelSetup();
  const first = study(2015, 'route-a', null);
  const revised = first.at(-2)!;
  const survey = save('Test follow-up survey of participants');
  const estimate = save({
    schema_version: 'haze.research.local-uptake.v1',
    method: 'local-uptake.v1',
    study: revised,
    applicability,
    uptake: '0.5',
    source_refs: [survey],
    source_locator: 'Supplement 1',
  });
  const pins = [
    ...first,
    survey,
    estimate,
    decision(estimate, 'local-uptake.v1', [revised, survey]),
    ...study(2015, 'route-b', null).slice(-2),
  ];
  const { item } = await run(pins);
  const id = item.objective_id;
  const { settings, revision } = repo.state();
  runtime.store.transaction(() => {
    service.configure(repo, revision, {
      ...settings,
      iterations: 10,
      categories: settings.categories.map((c) => ({ ...c, enabled: false })),
      daily: { model_calls: 250, tool_calls: 250, searches: 3 },
    });
    service.promote(repo, id, item.objective_revision);
    service.control(repo, repo.state().revision, 'start');
  });
  const finish = async (taskId: string) => {
    await expect
      .poll(
        () => {
          service.tick(localTaskIdentity);
          return repo.byTask(taskId)?.finished_at;
        },
        { timeout: 90000, interval: 200 },
      )
      .toBeTruthy();
    const result = repo.byTask(taskId)!;
    const task = runtime.store.read(taskId, localTaskIdentity);
    expect(
      result.current,
      JSON.stringify({
        gaps: result.gaps,
        assignments: task.assignments.map((a) => [a.definition_id, a.status]),
        scopeBytes: Buffer.byteLength(
          JSON.stringify(task.original_request.scope),
        ),
      }),
    ).toBe(true);
    return result;
  };
  service.tick(localTaskIdentity);
  const promoted = await finish(repo.objective(id).task_id!);
  const prior = promoted.resolution!;
  const closed = prior.dispute.objections.filter(
    (o) => o.candidate === 'route-a',
  );
  expect(closed.map((o) => o.reviewer).sort()).toEqual([
    'EvidenceCritic',
    'behaviour',
    'red-team',
  ]);
  expect(
    closed.every(
      (o) => o.state === 'resolved' && o.attempts[0]?.reviews.length === 8,
    ),
  ).toBe(true);
  expect(
    prior.dispute.objections.some(
      (o) => o.candidate === 'route-b' && o.state === 'open',
    ),
  ).toBe(true);
  expect(Buffer.byteLength(JSON.stringify(prior.dispute))).toBeGreaterThan(
    4096,
  );
  expect(prior.status).toBe('pending');
  const next = repo.objective(id).task_id!;
  expect(next).not.toBe(promoted.task_id);
  const request = runtime.store.read(next, localTaskIdentity).original_request;
  expect(request.context_refs).toEqual(pins);
  const { research } = request.scope as { research: { dispute: unknown } };
  expect(
    Buffer.byteLength(JSON.stringify(research.dispute)),
  ).toBeLessThanOrEqual(4096);
  expect(disputesSchema.parse(research.dispute)).toEqual(prior.dispute);
  expect(disputesSchema.parse(prior.dispute)).toEqual(prior.dispute);
  const mismatched = structuredClone(prior.dispute);
  mismatched.objections.find(
    (o) => o.state === 'resolved',
  )!.attempts[0]!.reviews[0]!.claim = 'a different claim';
  expect(disputeForTask(mismatched)).toBeUndefined();
  const child = await finish(next);
  expect(
    searches.filter((q) => q.includes('participation surveys')),
  ).toHaveLength(1);
  expect(child.predecessor).toBe(promoted.id);
  expect(child.assessment?.input.dispute).toEqual(prior.dispute);
  expect(child.assessment?.objections).toEqual(prior.dispute.objections);
  expect(child.assessment?.highestPotential).toEqual(['route-a']);
  expect(child.resolution).toMatchObject({
    status: 'no_progress',
    dispute: prior.dispute,
  });
  expect(repo.byTask(promoted.task_id)?.assessment?.objections).toEqual(
    prior.dispute.objections,
  );
}, 240000);
