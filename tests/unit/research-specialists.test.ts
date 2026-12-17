import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createExecutionRegistry } from '../../app/composition.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';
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
  researchTemplates,
} from '../../app/capabilities/research/specialists.js';

const research = {
  question:
    'How could Klang have reduced workdays lost to haze in September 2019 by at least 10%?',
  category: 'productivity',
  settingsRevision: 1,
  caseCount: 100,
  targetPercent: 10,
  tolerancePercent: 10,
  maxIterations: 10,
  evidenceFingerprint: 'original',
  now: 5000,
  deadline: 305000,
  leads: ['prior plan'],
  mode: 'fixture',
};
const request = taskRequestSchema.parse({
  schema_version: 'haze.task.request.v3',
  objective: research.question,
  scope: {
    capability: 'damage-evidence-research',
    research,
    search: { query: 'Klang haze September 2019' },
  },
});
it('completes the registered fixture plan under runtime assignment fences with no external providers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'research-specialist-'));
  const runtime = new TaskRuntime({
    stateDirectory: directory,
    env: {},
    mode: 'fixture',
    registry: createExecutionRegistry({ mode: 'fixture', env: {} }),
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
    const reviewed = task.artifacts
      .map(({ artifact: r }) =>
        runtime.store.artifact(r.id, localTaskIdentity, r),
      )
      .filter((a) => a.kind === 'research.assessment');
    expect(reviewed).toHaveLength(1);
    const assessment = reviewed[0];
    expect(assessment?.assignment_id).toBe(critic.id);
    expect(assessment?.content).toMatchObject({
      verified: true,
      assessment: { synthetic: true, baseline: '1000' },
    });
  } finally {
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function execute(
  mode: ExecutionMode,
  alter?: (artifact: Artifact) => void,
  task = request,
) {
  const definitions = createResearchAssignments(mode);
  const taskId = randomUUID(),
    runId = randomUUID();
  const outputs = new Map<string, Artifact>();
  for (const plan of researchTemplates(task, mode)) {
    const assignmentId = randomUUID();
    const inputs = plan.depends_on.map((key) => outputs.get(key)!);
    const unexpected = (): never => {
      throw new Error('Unexpected external service');
    };
    const services: AssignmentServices = {
      context: {
        assignmentId,
        taskId,
        runId,
        assignmentRevision: 1,
        objectiveRevision: 1,
        generation: 1,
        identity: { principal: 'test', workspace: 'local' },
        deadline: '2026-12-17T05:00:00Z',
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
        outputs.set(plan.key, artifact);
        return artifact;
      },
      read: unexpected,
      inbox: unexpected,
      message: unexpected,
      question: unexpected,
      tool: unexpected,
    };
    if (plan.definition_id === 'damage-evidence-research.discover')
      services.save(
        'websearch.capture',
        { results: [{ title: 'A lead' }] },
        { evidence_origin: 'external_source' },
      );
    else {
      const definition = definitions.find((d) => d.id === plan.definition_id);
      if (!definition?.execute)
        throw new Error('Missing implementation ' + plan.definition_id);
      await definition.execute(services);
    }
  }
  return [...outputs.values()];
}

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
