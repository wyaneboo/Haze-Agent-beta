import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createExecutionRegistry } from '../../app/composition.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';
import { validateArtifactClosure } from '../../app/orchestration/runtime.js';
import { quantitativeCapabilities } from '../../app/orchestration/final-answer.js';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import { expect, it } from 'vitest';
import {
  artifactSchema,
  type Artifact,
} from '../../app/contracts/artifacts.js';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import { contractHash } from '../../app/contracts/json.js';
import type {
  AssignmentServices,
  ExecutionMode,
} from '../../app/orchestration/ports.js';
import {
  createResearchAssignments,
  matchesResearchInput,
  researchTemplates,
} from '../../app/capabilities/research/specialists.js';
import { assessResearch } from '../../app/capabilities/research/assessment.js';
import { createDamageEvidenceTools } from '../../app/capabilities/damage-evidence/tools.js';

const asOf = Date.parse('2026-12-17T05:00:00Z');
const params = {
  question:
    'How could Klang have reduced workdays lost to haze in September 2019 by at least 10%?',
  category: 'productivity',
  settingsRevision: 1,
  caseCount: 100,
  targetPercent: 10,
  tolerancePercent: 10,
  maxIterations: 10,
  evidenceFingerprint: 'original',
  now: asOf,
  deadline: asOf + 300000,
  mode: 'fixture',
};
const research = { ...params, leads: ['prior plan'] };
const request = taskRequestSchema.parse({
  schema_version: 'haze.task.request.v3',
  objective: research.question,
  scope: {
    capability: 'damage-evidence-research',
    research,
    search: { query: 'Klang haze September 2019' },
  },
});

it('binds a reviewed calculation to the admitted mode, settings, question and evidence fingerprint', () => {
  const task = {
    id: randomUUID(),
    mode: 'fixture' as const,
    original_request: request,
    artifacts: [],
    objective_revision: 1,
  };
  const result = assessResearch(params);
  expect(matchesResearchInput(task, result)).toBe(true);
  expect(matchesResearchInput({ ...task, mode: 'live' }, result)).toBe(false);
  for (const change of [
    { question: 'A different question' },
    { category: 'mortality' },
    { caseCount: 99 },
    { settingsRevision: 2 },
    { targetPercent: 20 },
    { tolerancePercent: 5 },
    { evidenceFingerprint: 'new' },
    { maxIterations: 2 },
    { deadline: asOf + 299999 },
    { now: asOf + 1 },
    { budgetMYR: 1 },
  ]) {
    const other = {
      ...task,
      original_request: {
        ...request,
        scope: {
          capability: 'damage-evidence-research',
          research: { ...research, ...change },
        },
      },
    };
    expect(matchesResearchInput(other, result), JSON.stringify(change)).toBe(
      false,
    );
  }
  const question =
    'Estimate haze workdays in Klang September 2019 for a 20% target under MYR 4000';
  const capped = {
    ...task,
    original_request: {
      ...request,
      objective: question,
      scope: {
        capability: 'damage-evidence-research',
        research: { ...research, question },
      },
    },
  };
  const calculated = assessResearch({ ...params, question });
  expect(calculated.input).toMatchObject({
    targetPercent: 20,
    budgetMYR: 3999.99,
  });
  expect(matchesResearchInput(capped, calculated)).toBe(true);
  expect(
    matchesResearchInput(capped, {
      ...calculated,
      input: { ...calculated.input, budgetMYR: 4000 },
    }),
  ).toBe(false);
});

it('requires all live references to remain exact and current for this objective revision', () => {
  const ref = { id: randomUUID(), version: 1, sha256: 'a'.repeat(64) };
  const entry = {
    artifact: ref,
    task_id: randomUUID(),
    objective_revision: 1,
    current: true,
    checked_by: 'test',
    reason: 'original',
    checked_at: '2026-12-17T04:59:00Z',
  };
  const task = {
    id: entry.task_id,
    mode: 'live' as const,
    original_request: request,
    artifacts: [entry],
    objective_revision: 1,
  };
  const result = assessResearch({ ...params, mode: 'live', evidence: [ref] });
  expect(matchesResearchInput(task, result)).toBe(true);
  expect(matchesResearchInput({ ...task, id: randomUUID() }, result)).toBe(
    false,
  );
  expect(matchesResearchInput({ ...task, objective_revision: 2 }, result)).toBe(
    false,
  );
  expect(
    matchesResearchInput(
      { ...task, artifacts: [{ ...entry, current: false }] },
      result,
    ),
  ).toBe(false);
  expect(
    matchesResearchInput(
      { ...task, artifacts: [{ ...entry, artifact: { ...ref, version: 2 } }] },
      result,
    ),
  ).toBe(false);
});

it('completes the registered fixture plan under runtime assignment fences with no external providers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'research-specialist-'));
  const registry = createExecutionRegistry({ mode: 'fixture', env: {} });
  const runtime = new TaskRuntime({
    stateDirectory: directory,
    env: {},
    mode: 'fixture',
    registry,
  });
  try {
    const { task_id } = runtime.admit(request, 'research-specialists');
    const deadline = Date.now() + 20000;
    let task = runtime.store.read(task_id, localTaskIdentity);
    while (
      ['queued', 'running'].includes(task.status) &&
      Date.now() < deadline
    ) {
      await delay(20);
      task = runtime.store.read(task_id, localTaskIdentity);
    }
    expect(
      task.status,
      JSON.stringify(
        task.error ?? task.assignments.map((a) => [a.status, a.error]),
      ),
    ).toBe('completed');
    expect(task.usage).toMatchObject({ model_calls: 0, tool_calls: 0 });
    expect(
      task.assignments
        .filter(
          (a) =>
            a.definition_id?.startsWith('research.') &&
            a.status === 'completed',
        )
        .map((a) => a.role)
        .sort(),
    ).toEqual([
      'DamageAccountant',
      'EvidenceCritic',
      'HazeOps',
      'WorkerShield',
    ]);
    const critic = task.assignments.find((a) => a.role === 'EvidenceCritic')!;
    const artifacts = task.artifacts.map(({ artifact: r }) =>
      runtime.store.artifact(r.id, localTaskIdentity, r),
    );
    const reviewed = artifacts.filter((a) => a.kind === 'research.assessment');
    expect(reviewed).toHaveLength(1);
    const assessment = reviewed[0];
    expect(assessment?.assignment_id).toBe(critic.id);
    expect(assessment?.content).toMatchObject({
      verified: true,
      assessment: { synthetic: true, baseline: '1000' },
    });
    const noReview = artifacts.filter((a) => a.kind !== 'research.assessment');
    for (const product of ['research.calculation', 'research.proposals']) {
      const item = artifacts.find((a) => a.kind === product)!;
      expect(() =>
        validateArtifactClosure(task, registry, noReview, [item], (r) =>
          runtime.store.artifact(r.id, localTaskIdentity, r),
        ),
      ).toThrow(/review/i);
      expect(
        task.result?.review.checks?.find(
          (check) => check.artifact.id === item.id,
        ),
      ).toMatchObject({
        verdict: 'supported',
        review_artifact: { id: assessment!.id, sha256: assessment!.sha256 },
      });
    }
    expect(task.result?.answer).toContain('Synthetic');
    expect(task.result?.answer).toContain('72/100');
    expect(task.result?.answer).toContain('94/100');
    const incomplete = {
      ...task,
      assignments: [],
      original_request: {
        ...request,
        scope: {
          capability: 'damage-evidence-research',
          research: { question: research.question },
        },
      },
    };
    expect(quantitativeCapabilities(incomplete, registry)).toContain(
      'damage-evidence-research',
    );
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  [
    'Ipoh workdays lost to haze in September 2019',
    /reference coverage requires Klang/i,
  ],
  [
    params.question.replace('10%?', '10% within RM 1?'),
    /exceeds the MYR budget/i,
  ],
] as const)(
  'renders scoped limitations and never endorses held proposals for %s',
  async (question, reason) => {
    const directory = await mkdtemp(join(tmpdir(), 'research-limits-'));
    const runtime = new TaskRuntime({
      stateDirectory: directory,
      mode: 'fixture',
      env: {},
      registry: createExecutionRegistry({ mode: 'fixture', env: {} }),
    });
    try {
      const { task_id } = runtime.admit(
        {
          ...request,
          objective: question,
          scope: {
            capability: 'damage-evidence-research',
            research: { ...research, question },
          },
        },
        'research-limits',
      );
      let task = runtime.store.read(task_id, localTaskIdentity);
      for (
        let i = 0;
        i < 200 && ['queued', 'running'].includes(task.status);
        i++
      ) {
        await delay(25);
        task = runtime.store.read(task_id, localTaskIdentity);
      }
      expect(task.status).toBe('completed');
      expect(task.result?.answer).toMatch(reason);
      expect(task.result?.answer).not.toMatch(/highest potential|most robust/i);
      expect(
        task.result?.review.checks?.map((check) => check.verdict),
      ).toContain('needs_review');
    } finally {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it.each([
  [
    'public_health',
    'How could Malaysia have reduced health losses from haze in 2015?',
  ],
  [
    'mortality',
    'How could Malaysia have reduced deaths from ambient PM2.5 in 2019?',
  ],
])(
  'keeps the original study review when the operator supplies a %s record',
  (category, question) => {
    const supplied = taskRequestSchema.parse({
      ...request,
      objective: question,
      context_refs: [{ id: randomUUID(), version: 1, sha256: 'a'.repeat(64) }],
      scope: {
        capability: 'damage-evidence-research',
        research: { ...research, category, question },
      },
    });
    const ids = researchTemplates(supplied, 'live').map((p) => p.definition_id);
    expect(ids).toContain('research.domain.statistics');
    expect(ids).not.toContain('research.peatland');
    expect(ids).not.toContain('research.ambient');
  },
);

it.each([
  { catalog: 'europepmc', search: { query: 'Malaysia 2015' } },
  { episode: true, search: { query: 'Malaysia 2015' } },
  {
    episode: true,
    reuse: { kind: 'discovery', investigationId: randomUUID() },
  },
])(
  'keeps the dated evidence team independent of cached paper availability',
  (extra) => {
    const question =
      'How could Malaysia have reduced deaths from haze in 2015?';
    const direct = taskRequestSchema.parse({
      ...request,
      objective: question,
      context_refs: [],
      scope: {
        capability: 'damage-evidence-research',
        ...extra,
        research: { ...research, category: 'mortality', question },
      },
    });
    expect(
      researchTemplates(direct, 'live')
        .filter((p) => p.definition_id.startsWith('research.domain.'))
        .map((p) => p.definition_id),
    ).toEqual([
      'research.domain.epidemiology',
      'research.domain.statistics',
      'research.domain.red-team',
    ]);
  },
);

it('gives unverified leads to live discovery only and passes the bounded numerical policy downstream', () => {
  const [discovery, ...later] = researchTemplates(request, 'live');
  expect(discovery?.input).toMatchObject({
    research: { leads: ['prior plan'] },
  });
  for (const stage of later) {
    expect(stage.input).not.toHaveProperty('leads');
    expect(stage.input).toMatchObject({
      evidenceFingerprint: 'original',
      targetPercent: 10,
    });
  }
});

it.each(['research', 'no plan', 'legacy'])(
  'renders a live gap without relying on Manager figures for %s',
  async (variant) => {
    const directory = await mkdtemp(join(tmpdir(), 'research-answer-'));
    const registry = createExecutionRegistry({ mode: 'live', env: {} });
    const discovery = registry.definitions.get(
      'damage-evidence-research.discover',
    )!;
    registry.definitions.set(discovery.id, {
      ...discovery,
      execute(services) {
        const gap = services.save('evidence.gap', {
          missing: 'Original source unavailable.',
        });
        return {
          status: 'completed',
          summary: 'Missing original.',
          uncertainty: ['Missing original.'],
          support: 'partial',
          outputs: [{ id: gap.id, version: gap.version, sha256: gap.sha256 }],
        };
      },
    });
    const prose =
      variant === 'legacy'
        ? 'No matching publication.'
        : 'Klang saved 987654 workdays.';
    const runtime = new TaskRuntime({
      stateDirectory: directory,
      mode: 'live',
      env: {},
      registry,
      model: {
        selection: { provider: 'scripted', model: 'test-manager' },
        complete(input) {
          const decision = fixtureDecision(input.context as ManagerContext);
          if (variant === 'no plan')
            decision.action = {
              type: 'finalize',
              answer: prose,
              work_products: [],
              sources: [],
              unfinished: [],
              uncertainty: [],
            };
          else if (decision.action.type === 'finalize')
            decision.action.answer = prose;
          return Promise.resolve(JSON.stringify(decision));
        },
      },
    });
    try {
      const taskRequest = {
        ...request,
        scope: {
          capability: 'damage-evidence-research',
          research: {
            ...research,
            leads: Array<string>(3).fill('a'.repeat(450)),
          },
          search: { query: 'Klang haze September 2019' },
        },
      };
      const { task_id } = runtime.admit(
        variant === 'legacy'
          ? { ...request, scope: { capability: 'damage-evidence-research' } }
          : taskRequest,
        'live-renderer',
      );
      const deadline = Date.now() + 20000;
      let task = runtime.store.read(task_id, localTaskIdentity);
      while (
        ['queued', 'running'].includes(task.status) &&
        Date.now() < deadline
      ) {
        await delay(20);
        task = runtime.store.read(task_id, localTaskIdentity);
      }
      expect(
        task.status,
        JSON.stringify({
          error: task.error,
          assignments: task.assignments.map((a) => [
            a.definition_id,
            a.status,
            a.error,
          ]),
          calls: task.usage.model_calls,
        }),
      ).toBe('completed');
      if (variant === 'legacy') expect(task.result?.answer).toBe(prose);
      else {
        expect(task.result?.answer).not.toContain('987654');
        expect(task.result?.answer).toMatch(/gap/i);
        if (variant === 'research')
          expect(task.result?.answer).toMatch(/original publication/i);
      }
    } finally {
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

async function execute(
  mode: ExecutionMode,
  alter?: (artifact: Artifact) => void,
  task = request,
  evidenceTools?: ReturnType<typeof createDamageEvidenceTools>,
) {
  const definitions = createResearchAssignments(mode);
  const taskId = randomUUID(),
    runId = randomUUID();
  const outputs = new Map<string, Artifact[]>();
  for (const plan of researchTemplates(task, mode)) {
    const assignmentId = randomUUID();
    const inputs = plan.depends_on.flatMap((key) => outputs.get(key)!);
    const unexpected = (): never => {
      throw new Error('Unexpected external service');
    };
    const services: AssignmentServices & { toolCards: { id: string }[] } = {
      toolCards: evidenceTools?.map(({ id }) => ({ id })) ?? [],
      context: {
        assignmentId,
        taskId,
        runId,
        assignmentRevision: 1,
        objectiveRevision: 1,
        generation: 1,
        identity: { principal: 'test', workspace: 'local' },
        deadline: new Date(Date.now() + 300000).toISOString(),
        signal: AbortSignal.timeout(10000),
        peers: [],
        outputs: [],
        inputs,
      },
      input: plan.input,
      save(kind, content, metadata) {
        const artifact = artifactSchema.parse({
          schema_version: 'haze.artifact.v3',
          id: randomUUID(),
          version: 1,
          sha256: contractHash(content),
          task_id: taskId,
          run_id: runId,
          assignment_id: assignmentId,
          assignment_revision: 1,
          objective_revision: 1,
          generation: 1,
          identity: this.context.identity,
          kind,
          producer: { kind: 'assignment', id: assignmentId },
          created_at: '2026-12-17T04:59:00Z',
          dependencies: inputs.map(({ id, version, sha256 }) => ({
            id,
            version,
            sha256,
          })),
          content,
          ...metadata,
        });
        alter?.(artifact);
        outputs.set(plan.key, [...(outputs.get(plan.key) ?? []), artifact]);
        return artifact;
      },
      read: unexpected,
      inbox: unexpected,
      message: unexpected,
      question: unexpected,
      async tool(id, input) {
        const tool = evidenceTools?.find((t) => t.id === id);
        if (!tool) return unexpected();
        return tool.execute(tool.inputSchema.parse(input), this.context);
      },
    };
    if (plan.definition_id === 'damage-evidence-research.discover')
      services.save(
        'websearch.capture',
        evidenceTools
          ? {
              schema_version: 'haze.websearch.capture.v1',
              mode: 'live',
              provider: 'tavily',
              evidence_origin: 'external_source',
              query: 'Klang haze 2019',
              retrieved_at: '2026-12-17T00:00:00Z',
              response_sha256: 'a'.repeat(64),
              result_count: 2,
              results: [
                {
                  title: 'Unsupported',
                  url: 'https://example.com/a',
                  snippet: 'Not a source.',
                },
                {
                  title: 'Study',
                  url: 'https://www.nature.com/articles/check',
                  snippet: 'Unverified 99999 workdays saved.',
                },
              ],
            }
          : { results: [{ title: 'A lead' }] },
        { evidence_origin: 'external_source' },
      );
    else {
      const definition = definitions.find((d) => d.id === plan.definition_id);
      if (!definition?.execute)
        throw new Error('Missing implementation ' + plan.definition_id);
      await definition.execute(services);
    }
  }
  return [...outputs.values()].flat();
}

it('retrieves a pinned original from a permitted search lead and reports the missing matched effect', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'research-evidence-'));
  const requested: string[] = [];
  const tools = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory,
    fetch: (url) => {
      requested.push(url instanceof Request ? url.url : String(url));
      return Promise.resolve(
        new Response(
          '<html><body><p>In Klang, workers used additional paid breaks to reduce exposure to haze in September 2019. No local impact evaluation was available.</p></body></html>',
          { headers: { 'content-type': 'text/html' } },
        ),
      );
    },
  });
  try {
    const now = Date.now();
    const live = taskRequestSchema.parse({
      ...request,
      scope: {
        capability: 'damage-evidence-research',
        research: { ...research, mode: 'live', now, deadline: now + 300000 },
        search: { query: 'Klang haze September 2019' },
      },
    });
    const records = await execute('live', undefined, live, tools);
    expect(requested).toEqual(['https://www.nature.com/articles/check']);
    const original = records.find((a) => a.kind === 'damage.evidence.capture');
    expect(original?.content).toMatchObject({
      capture: { source_url: requested[0] },
    });
    const reviewed = records.at(-1)?.content;
    expect(reviewed).toMatchObject({
      verified: false,
      assessment: {
        baseline: null,
        highestPotential: [],
        coverage: { discovered: 2, documents: 1 },
        sources: expect.arrayContaining([
          expect.objectContaining({
            id: original?.id,
            locator: requested[0],
            validated: false,
          }),
        ]) as unknown,
      },
    });
    expect(JSON.stringify(reviewed)).toMatch(/published.*lost workdays/i);
    expect(reviewed).toMatchObject({
      assessment: {
        leads: [
          {
            sourceId: original?.id,
            stage: 'exploratory',
            mechanism: 'additional paid breaks',
            question:
              'Would additional paid breaks reduce lost workdays compared with usual management?',
            needed: expect.arrayContaining([
              'Local reach, participation and adverse effects.',
            ]) as unknown,
          },
        ],
      },
    });
    expect(
      records.find((a) => a.kind === 'research.proposals')?.content,
    ).toMatchObject({
      exploratory: [
        expect.objectContaining({
          sourceId: original?.id,
          stage: 'exploratory',
        }),
      ],
      proposals: [],
    });
    expect(JSON.stringify(reviewed)).not.toContain('99999');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('runs fixture specialists using pinned role outputs without any model or tool calls', async () => {
  const records = await execute('fixture');
  expect(records.map((a) => a.kind)).toEqual([
    'research.scope',
    'research.calculation',
    'research.proposals',
    'research.assessment',
  ]);
  expect(records.every((a) => a.evidence_origin === 'synthetic_fixture')).toBe(
    true,
  );
  expect(records[1]?.content).toMatchObject({
    baseline: '1000',
    status: 'unreviewed',
  });
  expect(JSON.stringify(records[1]?.content)).not.toMatch(
    /highestPotential|mostRobust|independentlyChecked/,
  );
  expect(records[2]?.content).toMatchObject({
    proposals: expect.arrayContaining([
      expect.objectContaining({ id: 'A', version: 2 }),
    ]) as unknown,
  });
  expect(records[3]?.content).toMatchObject({
    verified: true,
    assessment: {
      baseline: '1000',
      highestPotential: ['A'],
      mostRobust: ['B'],
      scientificallyQualified: false,
      operationalAuthority: false,
    },
  });
  expect(records[3]?.dependencies.map((d) => d.id)).toEqual(
    expect.arrayContaining([records[1]!.id, records[2]!.id]),
  );
});

it('refuses changed proposals before a reviewer can publish the candidate', async () => {
  await expect(
    execute('fixture', (artifact) => {
      if (artifact.kind === 'research.proposals')
        artifact.content = { proposals: [] };
    }),
  ).rejects.toThrow(/proposal/i);
});
it('keeps a strict cost ceiling when assessing proposed actions', async () => {
  const records = await execute('fixture', undefined, {
    ...request,
    scope: {
      capability: 'damage-evidence-research',
      research: { ...research, budgetMYR: 1 },
    },
  });
  expect(records.at(-1)?.content).toMatchObject({
    assessment: { highestPotential: [], mostRobust: [] },
  });
});
it('ignores a fixture mode supplied by a live request, preserving an unvalidated search reference and evidence gaps', async () => {
  const plan = researchTemplates(request, 'live');
  expect(plan[0]).toMatchObject({
    definition_id: 'damage-evidence-research.discover',
    input: { search: { query: 'Klang haze September 2019' } },
  });
  const records = await execute('live');
  expect(records.at(-1)?.content).toMatchObject({
    verified: false,
    assessment: {
      synthetic: false,
      baseline: null,
      status: 'gap',
      candidates: [],
      sources: [{ id: records[0]!.id, validated: false }],
    },
  });
});
