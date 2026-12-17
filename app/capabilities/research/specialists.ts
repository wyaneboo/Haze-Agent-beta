import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { TaskRecord, TaskRequest } from '../../contracts/tasks.js';
import type { Artifact } from '../../contracts/artifacts.js';
import type {
  AssignmentDefinition,
  AssignmentPlan,
  AssignmentServices,
  ExecutionMode,
} from '../../orchestration/ports.js';
import {
  assessResearch,
  researchConstraints,
  verifyResearch,
  type ResearchAssessment,
} from './assessment.js';
import { scopeGaps } from './assessment/evidence.js';

const parameters = z.object({
  category: z.string().min(1),
  question: z.string().min(1).max(16000),
  settingsRevision: z.int().positive(),
  caseCount: z.int().min(1).max(100),
  targetPercent: z.number().min(10).max(100),
  tolerancePercent: z.number().min(0).max(10),
  maxIterations: z.int().min(1).max(10),
  evidenceFingerprint: z.string().min(1),
  budgetMYR: z.number().nonnegative().optional(),
  now: z.number(),
  deadline: z.number(),
  leads: z.array(z.string().max(450)).max(3).default([]),
});

const admittedScope = z.object({
  capability: z.literal('damage-evidence-research'),
  research: parameters.omit({ leads: true }),
});

/** Compare to the server's admitted request, independently of the Manager's assignment inputs. */
export function matchesResearchInput(
  task: Pick<
    TaskRecord,
    'id' | 'mode' | 'original_request' | 'artifacts' | 'objective_revision'
  >,
  result: ResearchAssessment,
): boolean {
  const scope = admittedScope.safeParse(task.original_request.scope);
  if (!scope.success || !result?.input) return false;
  const settings = scope.data.research;
  if (settings.question.trim() !== task.original_request.objective.trim())
    return false;
  const effective = researchConstraints(
    settings.question,
    settings.targetPercent,
  );
  settings.targetPercent = effective.targetPercent;
  if (effective.budgetMYR !== undefined)
    settings.budgetMYR = Math.min(
      settings.budgetMYR ?? Infinity,
      effective.budgetMYR,
    );
  const { evidence, ...input } = result.input;
  if (
    !isDeepStrictEqual(input, { ...settings, mode: task.mode }) ||
    result.synthetic !== (task.mode === 'fixture') ||
    result.settingsRevision !== settings.settingsRevision ||
    result.caseCount !== settings.caseCount ||
    result.targetPercent !== settings.targetPercent ||
    result.tolerancePercent !== settings.tolerancePercent
  )
    return false;
  if (task.mode === 'fixture') return evidence === undefined;
  return (
    Array.isArray(evidence) &&
    evidence.every((ref) =>
      task.artifacts.some(
        (entry) =>
          entry.current &&
          entry.task_id === task.id &&
          entry.objective_revision === task.objective_revision &&
          isDeepStrictEqual(entry.artifact, ref),
      ),
    )
  );
}

const briefs = {
  scope:
    'Check the historical scope and retain matching reference evidence or explicit gaps.',
  account:
    'Check exposure, population and the original estimate. Reconcile the baseline before testing actions.',
  propose:
    'Identify responsible parties, prerequisites, costs and adverse effects for each intervention.',
  review:
    'Independently reconstruct the baseline and comparison. Retain unresolved objections and scientific limits.',
};

export function researchTemplates(
  request: TaskRequest,
  mode: ExecutionMode,
): AssignmentPlan[] {
  const scope = request.scope;
  if (
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope) ||
    scope.capability !== 'damage-evidence-research' ||
    !scope.research ||
    typeof scope.research !== 'object' ||
    Array.isArray(scope.research)
  )
    return [];
  const discovery = mode === 'live';
  const input = { ...scope.research };
  if (discovery) delete input.leads;
  return [
    {
      key: 'scope',
      definition_id: discovery
        ? 'damage-evidence-research.discover'
        : 'research.scope',
      brief: discovery ? request.objective : briefs.scope,
      depends_on: [],
      input: discovery ? scope : input,
    },
    {
      key: 'account',
      definition_id: 'research.account',
      brief: briefs.account,
      depends_on: ['scope'],
      input,
    },
    {
      key: 'propose',
      definition_id: 'research.propose',
      brief: briefs.propose,
      depends_on: ['scope', 'account'],
      input,
    },
    {
      key: 'review',
      definition_id: 'research.review',
      brief: briefs.review,
      depends_on: ['scope', 'account', 'propose'],
      input,
    },
  ];
}

const ref = ({ id, version, sha256 }: Artifact) => ({ id, version, sha256 });
function dependency({ context }: AssignmentServices, kind: string) {
  const matches = context.inputs.filter((a) => a.kind === kind);
  const item = matches[0];
  if (
    matches.length !== 1 ||
    !item ||
    item.task_id !== context.taskId ||
    item.objective_revision !== context.objectiveRevision ||
    item.producer.kind !== 'assignment' ||
    !item.assignment_id ||
    item.assignment_id === context.assignmentId
  )
    throw new Error('Missing or conflicting independent ' + kind + ' input.');
  return item;
}

function proposals(value: ResearchAssessment) {
  return value.candidates.map(
    ({
      id,
      version,
      name,
      action,
      claim,
      owner,
      trigger,
      costMYR,
      dependencies,
      approvals,
      constraints,
      adverseEffects,
      uptake,
      gaps,
    }) => ({
      id,
      version,
      name,
      action,
      claim,
      owner,
      trigger,
      costMYR,
      dependencies,
      approvals,
      constraints,
      adverseEffects,
      uptake,
      gaps,
    }),
  );
}

// The producer can supply a reproducible calculation, not a verdict on its own work.
function draft(value: ResearchAssessment) {
  const { input, synthetic, baseline, unit, account, sources, manifest } =
    value;
  return {
    status: 'unreviewed',
    input,
    synthetic,
    baseline,
    unit,
    account,
    sources,
    manifest,
  };
}

/** Mode is fixed by composition. No task or Manager-supplied field can enable a fixture. */
export function createResearchAssignments(
  mode: ExecutionMode,
): AssignmentDefinition[] {
  const definition = (
    stage: keyof typeof briefs,
    agent: AssignmentDefinition['agent'],
  ): AssignmentDefinition => ({
    id: 'research.' + stage,
    version: 'research.v1',
    capability: 'damage-evidence-research',
    agent,
    tools: [],
    instructions: briefs[stage],
    execute(services) {
      const { leads, budgetMYR, ...settings } = parameters.parse(
        services.input,
      );
      const fixture = mode === 'fixture';
      const evidence = services.context.inputs
        .filter(
          (a) =>
            [
              'websearch.capture',
              'damage.evidence.capture',
              'source.import',
            ].includes(a.kind) && a.evidence_origin !== 'synthetic_fixture',
        )
        .map(ref);
      const input = {
        ...settings,
        mode,
        ...(budgetMYR === undefined ? {} : { budgetMYR }),
        ...(!fixture ? { evidence } : {}),
      };
      const save = (
        kind: string,
        content: unknown,
        summary: string,
        gaps: string[],
        verified = false,
      ) => {
        const artifact = services.save(kind, content, {
          evidence_origin: fixture ? 'synthetic_fixture' : 'derived',
        });
        return {
          status: 'completed' as const,
          summary: (fixture ? 'Synthetic exercise. ' : '') + summary,
          support: verified ? ('supported' as const) : ('partial' as const),
          uncertainty: [
            ...gaps.slice(0, 15),
            'No scientific qualification or field authorisation.',
          ],
          outputs: [ref(artifact)],
        };
      };
      if (stage === 'scope') {
        const gaps = fixture
          ? scopeGaps(input)
          : ['No original source has been validated for this request.'];
        return save(
          'research.scope',
          { input, leads, gaps, synthetic: fixture },
          gaps.length
            ? 'Historical coverage gaps remain.'
            : 'Scope matches the historical reference exercise.',
          gaps,
        );
      }
      if (fixture) {
        const scope = dependency(services, 'research.scope');
        if (
          scope.evidence_origin !== 'synthetic_fixture' ||
          !isDeepStrictEqual(scope.content, {
            input,
            leads,
            gaps: scopeGaps(input),
            synthetic: true,
          })
        )
          throw new Error('Research scope changed.');
      }
      const value = assessResearch(input);
      if (stage === 'account') {
        return save(
          'research.calculation',
          draft(value),
          value.baseline
            ? 'Baseline of ' +
                value.baseline +
                ' ' +
                value.unit +
                ' under ordinary management.'
            : 'No supported baseline. ' +
                evidence.length +
                ' unvalidated external references.',
          value.gaps,
        );
      }
      const calculation = dependency(services, 'research.calculation');
      if (!isDeepStrictEqual(calculation.content, draft(value)))
        throw new Error(
          'Calculation does not match the admitted evidence and settings.',
        );
      const plan = {
        calculation: ref(calculation),
        proposals: proposals(value),
        gaps: value.gaps,
      };
      if (stage === 'propose') {
        return save(
          'research.proposals',
          plan,
          plan.proposals.length
            ? 'Conditional proposals: ' +
                plan.proposals.map((p) => p.name).join(', ') +
                '.'
            : 'No matched intervention evidence is available.',
          value.gaps,
        );
      }
      const proposed = dependency(services, 'research.proposals');
      if (
        proposed.assignment_id === calculation.assignment_id ||
        !isDeepStrictEqual(proposed.content, plan)
      )
        throw new Error('Proposals do not match the independent calculation.');
      const verified =
        !!value.baseline && verifyResearch(value, input.evidenceFingerprint);
      if (value.baseline && !verified)
        throw new Error('Independent reconstruction failed.');
      return save(
        'research.assessment',
        {
          calculation: ref(calculation),
          proposals: ref(proposed),
          verified,
          assessment: value,
          reviewer: {
            assignment_id: services.context.assignmentId,
            revision: services.context.assignmentRevision,
          },
        },
        verified
          ? 'Reconstructed the comparison across ' +
              value.caseCount +
              ' cases. ' +
              value.status +
              ' findings only.'
          : 'Evidence gaps prevent a numerical recommendation.',
        value.gaps,
        verified,
      );
    },
  });
  return [
    definition('scope', 'HazeOps'),
    definition('account', 'DamageAccountant'),
    definition('propose', 'WorkerShield'),
    definition('review', 'EvidenceCritic'),
  ];
}
