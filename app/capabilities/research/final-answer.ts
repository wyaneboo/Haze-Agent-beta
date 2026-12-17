import { z } from 'zod';
import { artifactRefSchema, type Artifact } from '../../contracts/artifacts.js';
import { finalAnswerFormat as format } from '../../orchestration/final-answer.js';
import type {
  CapabilityDefinition,
  FinalRenderer,
} from '../../orchestration/ports.js';
import { verifyResearch, type ResearchAssessment } from './assessment.js';

const scopeSchema = z.object({
  capability: z.literal('damage-evidence-research'),
  research: z.object({ question: z.string(), evidenceFingerprint: z.string() }),
});
const reviewSchema = z.object({
  reviewer: z.object({ assignment_id: z.uuid(), revision: z.int().positive() }),
  calculation: artifactRefSchema,
  proposals: artifactRefSchema,
  verified: z.boolean(),
  assessment: z.object({
    scientificallyQualified: z.literal(false),
    operationalAuthority: z.literal(false),
    synthetic: z.boolean(),
    baseline: z.string().nullable(),
    input: z.object({ mode: z.string() }),
  }),
});
const limit =
  'The review checks the calculation or records a gap. It grants no human qualification or operational authority.';

function normalized(artifact: Artifact) {
  if (artifact.kind !== 'research.assessment') return;
  const result = reviewSchema.safeParse(artifact.content);
  if (!result.success) return;
  const { reviewer, calculation, proposals, assessment, verified } =
    result.data;
  if (
    artifact.producer.kind !== 'assignment' ||
    artifact.assignment_id !== reviewer.assignment_id ||
    artifact.assignment_revision !== reviewer.revision ||
    calculation.id === proposals.id ||
    verified !== (assessment.baseline !== null) ||
    assessment.synthetic !== (assessment.input.mode === 'fixture') ||
    (verified && !assessment.synthetic)
  )
    return;
  const artifacts = [calculation, proposals];
  if (
    !artifacts.every((ref) =>
      artifact.dependencies.some(
        (d) =>
          d.id === ref.id &&
          d.sha256 === ref.sha256 &&
          d.version === ref.version,
      ),
    )
  )
    return;
  return {
    artifacts,
    verdict: verified ? ('supported' as const) : ('needs_review' as const),
    limitations: [limit],
  };
}

export function researchReviews(legacy: CapabilityDefinition) {
  return {
    review_requirements: [
      ...(legacy.review_requirements ?? []),
      {
        artifact_kind: 'research.calculation',
        producer_definition_ids: ['research.account'],
        review_definition_id: 'research.review',
      },
      {
        artifact_kind: 'research.proposals',
        producer_definition_ids: ['research.propose'],
        review_definition_id: 'research.review',
      },
    ],
    normalizeReview: (artifact: Artifact) =>
      normalized(artifact) ?? legacy.normalizeReview?.(artifact),
  };
}

function gap(reason: string) {
  return {
    sections: [{ heading: 'Historical evidence gap', lines: [reason] }],
    gaps: [reason],
    limitations: [limit],
  };
}

export const researchFinalRenderer: FinalRenderer = {
  matches(task) {
    const scope = task.original_request.scope;
    return (
      !!scope &&
      typeof scope === 'object' &&
      !Array.isArray(scope) &&
      scope.capability === 'damage-evidence-research' &&
      'research' in scope
    );
  },
  artifact_kinds: ['research.proposals', 'research.calculation'],
  render({ task, artifacts, reviews, services }) {
    const missing = gap(
      'A current calculation and an exact independent review of the proposals are required.',
    );
    const scope = scopeSchema.safeParse(task.original_request.scope);
    if (!scope.success) return missing;
    if (services.mode !== 'fixture')
      return gap(
        'A matched original publication, compatible exposure and population data, validated methods and a human expert review are still required. No numerical recommendation is available.',
      );
    const product =
      artifacts.find((a) => a.kind === 'research.proposals') ?? artifacts[0];
    if (!product) return missing;
    const check = format.review(reviews, product);
    if (check?.verdict !== 'supported' || !check.review_artifact)
      return missing;
    const review = services.read(check.review_artifact);
    const verdict = normalized(review);
    if (
      !verdict ||
      review.task_id !== task.id ||
      review.run_id !== task.current_run_id ||
      review.objective_revision !== task.objective_revision ||
      !verdict.artifacts.every((ref) => {
        const sibling = format.review(reviews, ref);
        return (
          sibling?.verdict === 'supported' &&
          sibling.review_artifact?.id === review.id &&
          sibling.review_artifact.sha256 === review.sha256 &&
          sibling.review_artifact.version === review.version
        );
      })
    )
      return missing;
    // Only the registered EvidenceCritic assignment supplies a normalized review.
    const { assessment: value } = review.content as unknown as {
      assessment: ResearchAssessment;
    };
    const request = scope.data.research;
    if (
      value.input.mode !== services.mode ||
      value.input.question !== request.question ||
      value.input.evidenceFingerprint !== request.evidenceFingerprint
    )
      return missing;
    if (!value.baseline)
      return gap(
        'Synthetic exercise. ' +
          (value.gaps[0] ?? 'The requested scope lacks a supported baseline.'),
      );
    if (!verifyResearch(value, request.evidenceFingerprint)) return missing;
    const lines = [
      'Klang, September 2019. Working adults under ordinary management.',
      'Estimated baseline of ' +
        value.baseline +
        ' ' +
        value.unit +
        '. Target reduction of at least ' +
        value.targetPercent +
        '%.',
    ];
    for (const item of value.candidates) {
      if (
        !item.independentlyChecked ||
        item.unresolved ||
        item.centralPercent === null ||
        value.objections.some(
          (o) => o.candidate === item.id && o.state !== 'resolved',
        )
      )
        continue;
      const labels = [
        ...(value.highestPotential.includes(item.id)
          ? ['highest potential']
          : []),
        ...(value.mostRobust.includes(item.id) ? ['most robust'] : []),
      ];
      lines.push(
        item.name +
          ' — ' +
          item.centralPercent +
          '% central reduction, ' +
          item.passes +
          '/' +
          value.caseCount +
          ' cases met the target' +
          (labels.length ? ' (' + labels.join(', ') + ')' : '') +
          '.',
      );
    }
    lines.push('Reviewed comparison ' + format.ref(review) + '.');
    return {
      sections: [
        { heading: 'Synthetic historical exercise · ' + value.status, lines },
      ],
      gaps: value.gaps,
      limitations: [
        limit,
        'Scenario counts do not establish probabilities or measured effects.',
      ],
    };
  },
};
