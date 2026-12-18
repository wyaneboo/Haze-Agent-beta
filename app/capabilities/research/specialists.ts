import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { TaskRecord, TaskRequest } from '../../contracts/tasks.js';
import type { Artifact } from '../../contracts/artifacts.js';
import { contractHash } from '../../contracts/json.js';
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
import { historicalPeriod } from './assessment/materials.js';
import { draft, proposalDraft } from './assessment/draft.js';
import {
  acquireOriginals,
  acquisitionInput,
  literatureSearch,
} from './assessment/originals.js';
import { ambientAssignment } from './assessment/ambient.js';
import { peatlandAssignment, peatlandQuestion } from './assessment/peatland.js';
import { ambientEndpoint } from './assessment/ambient-report.js';
import { phaseoutQuestion } from './assessment/phaseout.js';
import { phaseoutSources } from './assessment/phaseout-report.js';
import { disputesSchema } from './assessment/review.js';
import {
  screeningDecision,
  screeningResult,
  screeningRoles,
} from './assessment/screening.js';
import {
  type Discipline,
  disciplines,
  panelDecision,
  panelResult,
  requiredPanel,
} from './assessment/panel.js';

const parameters = z.object({
  category: z.string().min(1),
  question: z.string().min(1).max(16000),
  settingsRevision: z.int().positive(),
  caseCount: z.int().min(1).max(100),
  targetPercent: z.number().min(10).max(100),
  tolerancePercent: z.number().min(0).max(10),
  maxIterations: z.int().min(1).max(10),
  objectionMinutes: z.int().min(1).max(120).optional(),
  objectionRounds: z.int().min(1).max(5).optional(),
  dispute: disputesSchema.optional(),
  iterationsUsed: z.int().min(0).max(10).optional(),
  evidenceFingerprint: z.string().min(1),
  chartMethod: z.literal('chart-resolution.v1').optional(),
  fieldReview: z.literal('peatland-implementation.v1').optional(),
  articleReviewHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  budgetMYR: z.number().nonnegative().optional(),
  now: z.number(),
  deadline: z.number(),
  leads: z.array(z.string().max(450)).max(3).default([]),
});

const admittedScope = z.object({
  capability: z.literal('damage-evidence-research'),
  research: parameters.omit({ leads: true }),
});

// Each specialist reopens the pinned calculation. Repeating a whole dispute
// transcript for every reviewer can displace the original evidence in Manager.
const pinnedSettings = z.strictObject({
  settingsHash: z.string().length(64),
  screening: z.literal(true).optional(),
});
// Derive the review route from the original request on dispatch and replay.
// A supplied study still takes precedence over a matching registered question.
function liveRoute(request: TaskRequest, category: string) {
  const scope = request.scope;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope))
    return { screening: false, supplied: false, registered: undefined };
  const question = request.objective;
  const discoveryReuse = z
    .object({ kind: z.literal('discovery') })
    .safeParse(scope.reuse).success;
  const peatland = peatlandQuestion(question, category);
  const supplied =
    request.context_refs.length > 0 &&
    !discoveryReuse &&
    !(scope.peatlandInputs === true && peatland) &&
    scope.watcherInputs !== true;
  const registered = supplied
    ? undefined
    : phaseoutQuestion(question, category) ||
        ambientEndpoint(question, category)
      ? ambientAssignment
      : peatland
        ? peatlandAssignment
        : undefined;
  const episode = admittedScope.safeParse(scope).data?.research
    .articleReviewHash
    ? request.context_refs.length >= 2
    : (scope.episode === true || scope.catalog === 'europepmc') &&
      (!request.context_refs.length || discoveryReuse);
  return {
    supplied,
    registered,
    screening: !!registered || (episode && !!historicalPeriod(question)),
  };
}
function settingsHash(input: z.infer<typeof parameters>) {
  const { targetPercent, budgetMYR } = researchConstraints(
    input.question,
    input.targetPercent,
  );
  return contractHash({
    ...input,
    targetPercent,
    ...(budgetMYR !== undefined
      ? {
          budgetMYR: Math.min(input.budgetMYR ?? Infinity, budgetMYR),
        }
      : {}),
  });
}

function assignmentParameters(services: AssignmentServices) {
  const pointer = pinnedSettings.safeParse(services.input);
  if (!pointer.success) return parameters.parse(services.input);
  const calculation = dependency(services, 'research.calculation');
  const { input } = z.object({ input: parameters }).parse(calculation.content);
  if (settingsHash(input) !== pointer.data.settingsHash)
    throw new Error(
      'The calculation settings changed before independent review.',
    );
  return input;
}

/** Compare to the server's admitted request, independently of the Manager's assignment inputs. */
export function matchesResearchInput(
  task: Pick<
    TaskRecord,
    'id' | 'mode' | 'original_request' | 'artifacts' | 'objective_revision'
  > &
    Partial<Pick<TaskRecord, 'assignments' | 'current_run_id'>>,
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
  if (settings.articleReviewHash) {
    const reviewed = result.coverage?.articleComparison;
    const ids = task.original_request.context_refs.map((r) => r.id);
    if (
      !reviewed ||
      !result.screening ||
      result.candidates.length ||
      result.baseline !== null ||
      ids.length < 2 ||
      !ids.includes(reviewed.reviewId) ||
      !ids.includes(reviewed.sourceId) ||
      evidence?.length !== ids.length ||
      !task.original_request.context_refs.every((r) =>
        evidence.some((e) => isDeepStrictEqual(r, e)),
      )
    )
      return false;
  } else if (result.coverage?.articleComparison) return false;
  if (result.peatland) {
    const ids = Object.values(result.peatland.sourceIds);
    const reviews = result.peatland.review?.sourceIds ?? [];
    if (
      !peatlandQuestion(settings.question, settings.category) ||
      new Set(ids).size !== 5 ||
      reviews.some(
        (id) =>
          !task.original_request.context_refs.some(
            (r) =>
              r.id === id && evidence?.some((ref) => isDeepStrictEqual(ref, r)),
          ),
      ) ||
      !task.assignments?.some(
        (a) =>
          a.definition_id === peatlandAssignment.id &&
          a.run_id === task.current_run_id &&
          a.objective_revision === task.objective_revision &&
          a.status === 'completed' &&
          [...ids, ...reviews].every((id) =>
            [...a.outputs, ...a.inputs].some(
              (r) =>
                r.id === id &&
                evidence?.some((ref) => isDeepStrictEqual(ref, r)),
            ),
          ),
      )
    )
      return false;
  }
  if (result.ambient) {
    const ids = [
      result.ambient.sourceId,
      ...result.ambient.row.scenarios.flatMap((s) =>
        'sourceId' in s ? [s.sourceId] : [],
      ),
    ];
    const expected = phaseoutQuestion(settings.question, settings.category)
      ? phaseoutSources.length
      : 1;
    if (
      ids.length !== expected ||
      new Set(ids).size !== expected ||
      !task.assignments?.some(
        (a) =>
          a.definition_id === ambientAssignment.id &&
          a.run_id === task.current_run_id &&
          a.objective_revision === task.objective_revision &&
          a.status === 'completed' &&
          ids.every((id) =>
            a.outputs.some(
              (r) =>
                r.id === id &&
                evidence?.some((ref) => isDeepStrictEqual(ref, r)),
            ),
          ),
      )
    )
      return false;
  }
  const screening =
    task.mode === 'live' &&
    liveRoute(task.original_request, settings.category).screening;
  if (screening !== !!result.screening || (result.screening && result.panel))
    return false;
  const panel = result.screening ?? result.panel;
  if (panel) {
    const roles = screening
      ? screeningRoles(settings)
      : requiredPanel(settings.category);
    if (
      roles.length !== panel.votes.length ||
      !panel.votes.every((vote, i) =>
        task.assignments?.some(
          (a) =>
            a.run_id === task.current_run_id &&
            a.role === 'EvidenceCritic' &&
            a.definition_id === 'research.domain.' + roles[i] &&
            a.status === 'completed' &&
            a.objective_revision === task.objective_revision &&
            a.outputs.some((r) => isDeepStrictEqual(r, vote)) &&
            a.inputs.some((r) => isDeepStrictEqual(r, panel.proposal)) &&
            task.artifacts.some(
              (entry) =>
                entry.current &&
                entry.objective_revision === a.objective_revision &&
                isDeepStrictEqual(entry.artifact, vote),
            ),
        ),
      )
    )
      return false;
  }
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
  const discovery =
    mode === 'live' && (!!scope.search || !request.context_refs.length);
  const input = { ...scope.research };
  // Discovery retains the objective's existing leads, while links to
  // other investigations are visible only to the Manager.
  const discoveryScope = { ...scope };
  delete discoveryScope.relatedStudies;
  if (typeof input.category !== 'string') return [];
  if (mode === 'live') delete input.leads;
  // Only the account and reviewers need the full dispute. A linked lookup
  // receives the authorised public search and the shared acquisition limits.
  const linked = mode === 'live' && !!input.dispute;
  const { registered, supplied, screening } =
    mode === 'live'
      ? liveRoute(request, input.category)
      : { registered: undefined, supplied: false, screening: false };
  const retrieve = mode === 'live' && !registered && !input.articleReviewHash;
  const catalog = retrieve && scope.catalog === 'europepmc';
  const discover = catalog && discovery ? literatureSearch : undefined;
  const evidenceKeys = retrieve ? ['scope', 'originals'] : ['scope'];
  const reviewStudies = supplied || screening;
  const reviewSettings = reviewStudies ? parameters.parse(input) : undefined;
  const reviewInput = reviewSettings
    ? {
        settingsHash: settingsHash(reviewSettings),
        ...(screening ? { screening: true } : {}),
      }
    : input;
  const panel = reviewSettings
    ? (screening
        ? screeningRoles({ ...reviewSettings, question: request.objective })
        : requiredPanel(input.category)
      ).map((area) => ({
        key: 'check-' + area,
        definition_id: 'research.domain.' + area,
        brief: disciplines[area],
        depends_on: [...evidenceKeys, 'account', 'propose'],
        input: reviewInput,
      }))
    : [];
  return [
    {
      key: 'scope',
      definition_id: registered
        ? registered.id
        : discovery
          ? (discover?.id ?? 'damage-evidence-research.discover')
          : 'research.scope',
      brief: registered
        ? registered.instructions
        : discovery
          ? (discover?.instructions ?? request.objective)
          : briefs.scope,
      depends_on: [],
      input: discover
        ? (scope.search ?? null)
        : discovery && !registered
          ? linked && scope.search
            ? { search: scope.search }
            : discoveryScope
          : input,
    },
    ...(retrieve
      ? [
          {
            key: 'originals',
            definition_id: acquireOriginals.id,
            brief: acquireOriginals.instructions,
            depends_on: ['scope'],
            input: {
              ...(linked ? acquisitionInput.parse(input) : input),
              ...(catalog ? { catalog: 'europepmc' } : {}),
              ...(scope.deferInterventionSearch === true
                ? { deferInterventionSearch: true }
                : {}),
              ...(scope.recentTopics
                ? { recentTopics: scope.recentTopics }
                : {}),
            },
          },
        ]
      : []),
    {
      key: 'account',
      definition_id: 'research.account',
      brief: briefs.account,
      depends_on: evidenceKeys,
      input,
    },
    {
      key: 'propose',
      definition_id: 'research.propose',
      brief: briefs.propose,
      depends_on: [...evidenceKeys, 'account'],
      input: reviewInput,
    },
    ...panel,
    {
      key: 'review',
      definition_id: 'research.review',
      brief: briefs.review,
      depends_on: [
        ...evidenceKeys,
        'account',
        'propose',
        ...panel.map((a) => a.key),
      ],
      input: reviewInput,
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

/** Mode is fixed by composition. No task or Manager-supplied field can enable a fixture. */
export function createResearchAssignments(
  mode: ExecutionMode,
): AssignmentDefinition[] {
  const definition = (
    stage: keyof typeof briefs,
    agent: AssignmentDefinition['agent'],
    domain?: Discipline,
  ): AssignmentDefinition => ({
    id: domain ? 'research.domain.' + domain : 'research.' + stage,
    version: 'research.v1',
    capability: 'damage-evidence-research',
    agent,
    tools: [],
    instructions: domain ? disciplines[domain] : briefs[stage],
    execute(services) {
      const { leads, budgetMYR, ...settings } = assignmentParameters(services);
      const fixture = mode === 'fixture';
      const evidence = services.context.inputs
        .filter(
          (a) =>
            [
              'websearch.capture',
              'damage.evidence.capture',
              'research.acquisition',
              'damage.method-output',
              'damage.inputs',
              'damage.scientific-review',
              'damage.published-effect',
              'damage.original-evidence',
              'source.import',
            ].includes(a.kind) && a.evidence_origin !== 'synthetic_fixture',
        )
        .map(ref);
      const input = {
        ...settings,
        mode,
        ...(budgetMYR === undefined ? {} : { budgetMYR }),
        ...(!fixture ? { evidence } : {}),
      } as Parameters<typeof assessResearch>[0];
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
      const criticReviewedAt =
        mode === 'live' && stage === 'review' && !domain
          ? Date.now()
          : undefined;
      let value = assessResearch(
        input,
        undefined,
        services.context.inputs,
        criticReviewedAt,
      );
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
      const plan = proposalDraft(value, calculation);
      if (stage === 'propose') {
        return save(
          'research.proposals',
          plan,
          plan.proposals.length
            ? 'Conditional proposals: ' +
                plan.proposals.map((p) => p.name).join(', ') +
                '.'
            : value.leads?.length
              ? value.leads.length +
                ' exploratory intervention questions. Local validation is required.'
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
      if (pinnedSettings.safeParse(services.input).data?.screening) {
        if (domain) {
          const decision = screeningDecision(
            domain,
            value,
            proposed,
            services.context.inputs,
          );
          return save(
            'research.domain-review',
            decision,
            domain + ' screened the reported evidence.',
            [decision.reason],
          );
        }
        value = screeningResult(value, services.context.inputs, proposed);
      } else if (domain) {
        const decision = panelDecision(
          domain,
          value,
          services.context.inputs,
          proposed,
        );
        return save(
          'research.domain-review',
          decision,
          domain +
            ' reviewed ' +
            decision.findings.length +
            ' candidate versions.',
          decision.findings
            .filter((d) => d.verdict === 'hold')
            .map((d) => d.reason),
        );
      }
      if (mode === 'live' && value.candidates.length) {
        value = panelResult(
          value,
          services.context.inputs,
          proposed,
          criticReviewedAt,
        );
      }
      const verified =
        !!(value.baseline || value.ambient || value.peatland) &&
        verifyResearch(
          value,
          input.evidenceFingerprint,
          services.context.inputs,
        );
      if ((value.baseline || value.ambient || value.peatland) && !verified)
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
        value.peatland
          ? 'Checked the national valuation and resident denominator. Scientific review remains open.'
          : value.ambient
            ? 'Checked published exposure scenarios against the retained table. Operational effects remain unresolved.'
            : verified && !value.manifest
              ? 'Reconstructed the historical baseline. No matched intervention was available for comparison.'
              : verified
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
    ...(mode === 'live'
      ? [
          literatureSearch,
          acquireOriginals,
          ambientAssignment,
          peatlandAssignment,
        ]
      : []),
    ...(mode === 'live'
      ? (Object.keys(disciplines) as Discipline[]).map((area) =>
          definition('review', 'EvidenceCritic', area),
        )
      : []),
    definition('scope', 'HazeOps'),
    definition('account', 'DamageAccountant'),
    definition('propose', 'WorkerShield'),
    definition('review', 'EvidenceCritic'),
  ];
}
