import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import { inspectCoverage } from './assessment/coverage.js';
import { replayScreening } from './assessment/screening.js';
import {
  artifactRefSchema,
  type Artifact,
  type ArtifactRef,
} from '../../contracts/artifacts.js';
import { finalAnswerFormat as format } from '../../orchestration/final-answer.js';
import type {
  CapabilityDefinition,
  FinalRenderer,
} from '../../orchestration/ports.js';
import { verifyResearch, type ResearchAssessment } from './assessment.js';
import { matchesResearchInput } from './specialists.js';
import { malaysia2015Sources } from '../damage-evidence/malaysia-2015.js';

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
    status: z.enum(['gap', 'held', 'shortfall', 'provisional']),
    baseline: z.string().nullable(),
    ambient: z.object({ sourceId: z.uuid() }).optional(),
    peatland: z
      .object({ scientificallyQualified: z.literal(false) })
      .optional(),
    input: z.object({ mode: z.string() }),
  }),
});
const limit =
  'The review checks the calculation or records a gap. It grants no human qualification or operational authority.';

function normalized(artifact: Artifact, subject?: ArtifactRef) {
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
    verified !==
      (assessment.baseline !== null ||
        !!assessment.ambient ||
        !!assessment.peatland) ||
    assessment.synthetic !== (assessment.input.mode === 'fixture') ||
    (verified && !assessment.synthetic && assessment.input.mode !== 'live')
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
    verdict:
      verified &&
      (subject?.id === calculation.id ||
        assessment.status === 'shortfall' ||
        assessment.status === 'provisional')
        ? ('supported' as const)
        : ('needs_review' as const),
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
    normalizeReview: (artifact: Artifact, subject?: ArtifactRef) =>
      normalized(artifact, subject) ??
      legacy.normalizeReview?.(artifact, subject),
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
    const product =
      artifacts.find((a) => a.kind === 'research.proposals') ?? artifacts[0];
    // The runtime excludes held work from the selected factual closure. Allow
    // its exact independent review to explain missing inputs, never to rank it.
    const check = product
      ? format.review(reviews, product)
      : reviews.find(
          (item) =>
            item.verdict === 'needs_review' &&
            task.assignments.some(
              (assignment) =>
                assignment.id === item.reviewer_assignment_id &&
                assignment.run_id === task.current_run_id &&
                assignment.definition_id === 'research.review' &&
                assignment.status === 'completed' &&
                assignment.revision === item.reviewer_revision,
            ),
        );
    if (!check?.review_artifact) return missing;
    const review = services.read(check.review_artifact);
    const verdict = normalized(review, check.artifact);
    if (
      !verdict ||
      check.verdict !== verdict.verdict ||
      review.task_id !== task.id ||
      review.run_id !== task.current_run_id ||
      review.objective_revision !== task.objective_revision ||
      !verdict.artifacts.every((ref) => {
        const sibling = format.review(reviews, ref);
        return (
          sibling &&
          sibling.verdict === normalized(review, ref)?.verdict &&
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
    if (task.mode !== services.mode || !matchesResearchInput(task, value))
      return missing;
    const inputs = [
      ...(value.input.evidence ?? []),
      ...(value.panel ? [value.panel.proposal, ...value.panel.votes] : []),
      ...(value.screening
        ? [
            value.screening.calculation,
            value.screening.proposal,
            ...value.screening.votes,
          ]
        : []),
    ];
    if (
      value.screening &&
      !replayScreening(
        value,
        inputs.map((ref) => services.read(ref)),
        task,
        review,
      )
    )
      return missing;
    const verified = () =>
      verifyResearch(
        value,
        request.evidenceFingerprint,
        inputs.map((ref) => services.read(ref)),
      );
    if (
      value.peatland &&
      product &&
      verdict.verdict === 'supported' &&
      verified()
    ) {
      const p = value.peatland;
      const rate = p.perResidentUSD;
      const relation =
        value.targetRelation && p.reductionPercent === value.targetPercent
          ? 'does not meet'
          : p.reductionPercent >= value.targetPercent
            ? 'meets'
            : 'falls below';
      return {
        sections: [
          {
            heading:
              'Malaysia · August to October 2015 haze · modeled health losses in 2015 USD',
            lines: [
              'Kiely et al. estimated about USD ' +
                p.baselineUSD / 1e9 +
                ' billion in losses. With 2.49 million hectares already restored in Sumatra and Kalimantan, about USD ' +
                p.remainingUSD / 1e6 +
                ' million would remain.',
              'The Malaysia segment of Figure 5 suggests about USD ' +
                p.avoidedUSD / 1e6 +
                ' million avoided. The approximate ' +
                p.reductionPercent.toFixed(1) +
                '% reduction ' +
                relation +
                ' the ' +
                (value.targetRelation ? '>' : '') +
                value.targetPercent +
                '% numerical target on the central estimate alone.',
              ...(p.precision
                ? [
                    'Varying each measured span by one pixel and the rounded baseline by USD 50 million gives about ' +
                      p.precision.lowerPercent.toFixed(1) +
                      '% to ' +
                      p.precision.upperPercent.toFixed(1) +
                      '%. This checks chart precision only. ' +
                      {
                        above: 'Both ends meet the target.',
                        below: 'Neither end meets the target.',
                        sensitive:
                          'The target decision changes within this range.',
                      }[p.precision.outcome],
                  ]
                : []),
              'Using the ' +
                p.edition +
                ' Health Facts ' +
                (p.edition === 2016 ? 'estimated' : 'final') +
                ' 2015 population, the per-resident figures are USD ' +
                rate.baseline +
                ' before restoration, USD ' +
                rate.remaining +
                ' with restoration and USD ' +
                rate.avoided +
                ' avoided. Each is rounded independently.',
              'The paper values lost healthy life. These amounts do not measure realized savings or deaths.',
              ...value.gaps,
            ],
          },
          {
            // The replay above binds each role to the original PDF bytes.
            // Cite only the release used for this specific denominator.
            heading: 'Originals used for this estimate',
            lines: malaysia2015Sources
              .filter(
                (source) =>
                  Object.keys(p.sourceIds).some(
                    (role) => source.id === 'my-2015-' + role,
                  ) &&
                  (!source.edition || source.edition === p.edition),
              )
              .map((source) =>
                [source.title, source.locator, source.url].join(' · '),
              ),
          },
        ],
        gaps: value.gaps,
        limitations: [...p.limitations, limit],
      };
    }
    if (
      value.ambient &&
      product &&
      verdict.verdict === 'supported' &&
      verified()
    ) {
      const {
        row,
        scope: coverage,
        limitations,
        locator,
        sourceUrl,
      } = value.ambient;
      const interval = (cell: typeof row.baseline) =>
        cell.value + ' (' + cell.lower + '–' + cell.upper + ')';
      return {
        sections: [
          {
            heading: 'Published conditional exposure scenarios',
            lines: [
              coverage + ' · ' + row.population + ' · ' + row.label,
              'Estimated burden at reference exposure — ' +
                interval(row.baseline) +
                ' ' +
                row.unit +
                '.',
              ...row.scenarios.map((s) => {
                const label =
                  'year' in s
                    ? 'WHO ' + s.year + ' guideline of ' + s.limit + ' µg/m³'
                    : s.phaseoutExposureBenefitPercent +
                      '% of the exposure reduction from a global fossil fuel phaseout';
                const target =
                  value.targetRelation &&
                  s.reductionPercent === value.targetPercent
                    ? 'does not meet'
                    : s.reductionPercent >= value.targetPercent
                      ? 'meets'
                      : 'below';
                return (
                  label +
                  ' — ' +
                  interval(s.residual) +
                  ' ' +
                  row.unit +
                  ' remaining, ' +
                  s.avoided +
                  ' fewer (' +
                  s.reductionPercent.toFixed(2) +
                  '% reduction, ' +
                  target +
                  ' the ' +
                  (value.targetRelation ? '>' : '') +
                  value.targetPercent +
                  '% target).'
                );
              }),
              locator + ' · ' + sourceUrl,
              ...value.gaps,
            ],
          },
        ],
        gaps: value.gaps,
        limitations: [...limitations, limit],
      };
    }
    if (
      verdict.verdict !== 'supported' ||
      !value.baseline ||
      value.status === 'held' ||
      value.status === 'gap'
    ) {
      const gaps = value.gaps.slice(0, 8);
      if (!gaps.length) return missing;
      const lines = [...gaps];
      if (
        !value.synthetic &&
        (value.coverage?.readings?.length || value.coverage?.primaryStudy)
      ) {
        const replay = inspectCoverage(
          value.input,
          (value.input.evidence ?? []).map((ref) => services.read(ref)),
        );
        const readings = replay.coverage.readings ?? [];
        const study = replay.coverage.primaryStudy;
        const comparison = value.coverage.articleComparison;
        if (comparison) {
          const form = value.input.evidence?.find(
            (r) => r.id === comparison.reviewId,
          );
          const article = value.input.evidence?.find(
            (r) => r.id === comparison.sourceId,
          );
          if (!value.screening || !form || !article) return missing;
          const delta = comparison.avoided;
          const amount =
            delta === undefined
              ? 'No comparison accepted.'
              : 'Conditional difference for ' +
                comparison.intervention +
                ' · ' +
                (delta === 0
                  ? 'no change'
                  : Math.abs(delta) +
                    (delta > 0 ? ' fewer ' : ' more ') +
                    comparison.measure.replaceAll('_', ' ')) +
                ' (' +
                comparison.usual +
                ' under usual conditions, ' +
                comparison.remaining +
                ' with intervention).';
          lines.push(
            'Submitted review · ' +
              comparison.verdict +
              '. ' +
              amount +
              ' Reviewer identity is unverified. No paired uncertainty or recommendation. ' +
              format.ref(article) +
              ' ' +
              format.ref(form),
          );
        }
        if (
          !isDeepStrictEqual(value.coverage.readings, readings) ||
          !isDeepStrictEqual(value.coverage.primaryStudy, study)
        )
          return missing;
        for (const [index, reading] of readings.entries()) {
          // Keep a two-arm comparison together in the short chat view.
          if (
            index >= 4 ||
            (index === 3 &&
              readings[index + 1]?.locator === reading.locator &&
              readings[index + 1]?.sourceId === reading.sourceId)
          )
            break;
          const source = value.input.evidence?.find(
            (r) => r.id === reading.sourceId,
          );
          if (!source) continue;
          if (
            study &&
            study.citationSourceId === source.id &&
            reading.citation === '[23]' &&
            reading.excess &&
            reading.year === study.year &&
            reading.value === study.value &&
            reading.measure === 'deaths'
          ) {
            const article = value.input.evidence?.find(
              (r) => r.id === study.sourceId,
            );
            const supplement = value.input.evidence?.find(
              (r) => r.id === study.supplementId,
            );
            if (!article || !supplement) return missing;
            lines.push(
              'Koplitz et al. estimated ' +
                study.value.toLocaleString('en-US') +
                ' excess deaths from smoke in Malaysia in ' +
                study.year +
                ' (95% CI ' +
                study.lower.toLocaleString('en-US') +
                '–' +
                study.upper.toLocaleString('en-US') +
                '). ' +
                study.population +
                ' ' +
                study.exposure +
                ' This model estimate still needs review and cannot establish deaths prevented. ' +
                [article, supplement, source]
                  .map((r) => format.ref(r))
                  .join(' '),
            );
            continue;
          }
          const {
            interval,
            measure,
            scenario,
            geography,
            year,
            citation,
            intervention,
            mentionedMonth,
            excess,
          } = reading;
          const reported =
            measure === 'valued_health_loss_usd'
              ? 'US$' +
                reading.value.toLocaleString('en-US') +
                ' in valued health losses'
              : reading.value.toLocaleString('en-US') +
                (excess ? ' excess ' : ' ') +
                measure.replaceAll('_', ' ');
          lines.push(
            'Unverified report for ' +
              geography +
              ' (' +
              [mentionedMonth, year].filter(Boolean).join(' ') +
              ') of ' +
              reported +
              (intervention
                ? ' with ' + intervention
                : scenario === 'usual'
                  ? ' under usual management'
                  : '') +
              (interval
                ? ' (95% CI ' + interval.lower + '–' + interval.upper + ')'
                : ' (interval unavailable in this passage)') +
              (citation ? ', citing ' + citation : '') +
              '. ' +
              format.ref(source),
          );
        }
      }
      if (value.leads?.length && !value.synthetic) {
        lines.push(
          'Exploratory questions from retained sources. Effects remain unverified.',
        );
        for (const lead of value.leads.slice(0, 3)) {
          const source = value.input.evidence?.find(
            (r) => r.id === lead.sourceId,
          );
          if (source && lead.question) {
            lines.push(lead.question + ' ' + format.ref(source));
            if (lead.design) {
              const { scope, start, end, implementer, action, check } =
                lead.design;
              lines.push(
                'Proposed test for ' +
                  scope +
                  ' (' +
                  start +
                  ' to ' +
                  end +
                  ') · ' +
                  implementer +
                  ' could lead the study. ' +
                  action +
                  ' ' +
                  check,
              );
            }
            for (const prompt of lead.checks ?? []) {
              const other = value.input.evidence?.find(
                (r) => r.id === prompt.sourceId,
              );
              if (other)
                lines.push(prompt.flags.join(' ') + ' ' + format.ref(other));
            }
          }
        }
      }
      if (
        product &&
        verdict.verdict === 'supported' &&
        value.baseline &&
        value.historical &&
        verified()
      ) {
        lines.unshift(
          'Reviewed historical baseline of ' +
            value.baseline +
            ' ' +
            (value.valuation
              ? 'MYR at ' + value.valuation.priceYear + ' prices'
              : value.unit) +
            ' under ordinary management.',
        );
      }
      return {
        sections: [
          {
            heading:
              (value.synthetic ? 'Synthetic exercise · ' : '') +
              (value.status === 'held'
                ? 'Comparison on hold'
                : 'Historical evidence gap'),
            lines,
          },
        ],
        gaps,
        limitations: [limit],
      };
    }
    if (!product || !verified()) return missing;
    const lines = [
      value.synthetic
        ? 'Klang, September 2019. Working adults under ordinary management.'
        : [
            value.account?.geography,
            value.account?.period,
            value.account?.population,
            value.account?.pollutant,
          ].join(' · '),
      'Estimated baseline of ' +
        value.baseline +
        ' ' +
        (value.valuation
          ? 'MYR at ' + value.valuation.priceYear + ' prices'
          : value.unit) +
        '. Target reduction of ' +
        (value.targetRelation ? 'over ' : 'at least ') +
        value.targetPercent +
        '%.' +
        (value.input.budgetMYR !== undefined
          ? ' Budget up to MYR ' + value.input.budgetMYR + '.'
          : ''),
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
        {
          heading:
            (value.synthetic
              ? 'Synthetic historical exercise'
              : 'Historical what-if comparison') +
            ' · ' +
            value.status,
          lines,
        },
      ],
      gaps: value.gaps,
      limitations: [
        limit,
        'Scenario counts do not establish probabilities or measured effects.',
      ],
    };
  },
};
