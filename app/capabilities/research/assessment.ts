import {
  type AssessmentInput,
  type ReferenceEvidence,
  appraise,
  capture,
  digest,
  referenceEvidence,
  scopeGaps,
} from './assessment/evidence.ts';
import {
  type CandidateResult,
  type Review,
  manifest,
  simulate,
  review,
  leaders,
} from './assessment/candidates.ts';
import { replayBaseline, replayCandidate } from './assessment/checker.ts';
import {
  type Disputes,
  recordObjection,
  resolveRound,
} from './assessment/review.ts';
import { fraction } from './assessment/exact.ts';
import {
  applyResearchConstraints,
  constraintClarification,
  invalidComparisonConstraints,
  researchConstraints,
} from './assessment/constraints.ts';
import type { Artifact, ArtifactRef } from '../../contracts/artifacts.js';
import { panelResult } from './assessment/panel.js';
import { screeningResult } from './assessment/screening.js';
import { inspectCoverage } from './assessment/coverage.js';
import { historicalScopeGap } from './assessment/calendar.js';
import { reviewedBaseline } from './assessment/historical.js';
import {
  monetaryView,
  type ResearchValuation,
} from './assessment/valuation.js';
import { studyCandidates } from './assessment/interventions.js';
import { acquisitionSteps } from './assessment/originals.js';
import { regionalStep } from './assessment/regional.js';
import { ambientComparison } from './assessment/ambient.js';
import {
  isPeatlandInput,
  peatlandComparison,
  peatlandQuestion,
} from './assessment/peatland.js';
import { sameEvidenceRef } from '../damage-evidence-review/science.js';
import { compareArticle } from './assessment/article-review.js';
export { researchConstraints };

export { referenceEvidence, type AssessmentInput, type ReferenceEvidence };
export { type CandidateResult };
export { evaluateBatch } from './assessment/exact.ts';

interface Step {
  action: string;
  result: string;
  rationale: string;
  sources: string[];
}

export interface ResearchSource {
  id: string;
  version: number;
  sha256: string;
  locator: string;
  validated: boolean;
  synthetic: boolean;
}

interface Assessment {
  valuation?: ResearchValuation;
  ambient?: NonNullable<ReturnType<typeof ambientComparison>>;
  peatland?: NonNullable<ReturnType<typeof peatlandComparison>>;
  leads?: ReturnType<typeof inspectCoverage>['leads'];
  historical?: {
    methodOutput: string;
    locator: string;
    expiresAt: string;
    reviewedAt?: string;
    uncertainty: string;
  };
  panel?: { proposal: ArtifactRef; votes: ArtifactRef[] };
  /** Sealed by EvidenceCritic. Earlier assessments used the admission clock. */
  criticReviewedAt?: number;
  screening?: {
    calculation: ArtifactRef;
    proposal: ArtifactRef;
    votes: ArtifactRef[];
  };
  followUp?: 'literature' | 'discovery' | 'reassessment';
  coverage?: ReturnType<typeof inspectCoverage>['coverage'] & {
    articleComparison?: NonNullable<ReturnType<typeof compareArticle>>;
  };
  status: 'gap' | 'held' | 'provisional' | 'shortfall';
  synthetic: boolean;
  baseline: string | null;
  unit: string;
  input: AssessmentInput;
  settingsRevision: number;
  targetPercent: number;
  targetRelation?: 'greater_than';
  tolerancePercent: number;
  caseCount: number;
  gaps: string[];
  highestPotential: string[];
  mostRobust: string[];
  bestShortfall: string[];
  candidates: CandidateResult[];
  previousProposals: CandidateResult[];
  reviews: Review[];
  history: Step[];
  sources: ResearchSource[];
  objections: Disputes['objections'];
  rounds: number;
  deadline: number | null;
  evidence: ReferenceEvidence | null;
  account: ReturnType<typeof appraise>['account'] | null;
  manifest: ReturnType<typeof manifest> | null;
  scientificallyQualified: false;
  operationalAuthority: false;
  empiricallyEvaluated: false;
  version: 1;
}

export type ResearchAssessment = Assessment & { sha256: string };

function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}

function seal(value: Assessment): ResearchAssessment {
  return freeze({ ...value, sha256: digest(value) });
}

function invalidPolicy(input: AssessmentInput) {
  if (
    !Number.isInteger(input.caseCount) ||
    input.caseCount < 1 ||
    input.caseCount > 100 ||
    !Number.isInteger(input.maxIterations) ||
    input.maxIterations < 1 ||
    input.maxIterations > 10 ||
    input.targetPercent < 10 ||
    input.targetPercent > 100 ||
    input.tolerancePercent < 0 ||
    input.tolerancePercent > 10 ||
    !Number.isFinite(input.now) ||
    !Number.isFinite(input.deadline)
  )
    return true;
  try {
    fraction(input.targetPercent);
    fraction(input.tolerancePercent);
    return false;
  } catch {
    return true;
  }
}

export function assessResearch(
  request: AssessmentInput,
  exercise?: ReferenceEvidence,
  artifacts: readonly Artifact[] = [],
  criticReviewedAt?: number,
): ResearchAssessment {
  const input = structuredClone(request);
  applyResearchConstraints(input);
  const {
    mode,
    category,
    targetPercent,
    tolerancePercent,
    caseCount,
    settingsRevision,
    now,
    deadline,
  } = input;
  const synthetic = mode === 'fixture';
  const money = category === 'financial_losses';
  const output: Assessment = {
    version: 1,
    input,
    synthetic,
    status: 'gap',
    baseline: null,
    unit:
      !synthetic && monetaryView(category)
        ? 'MYR'
        : money
          ? 'MYR (2019)'
          : category === 'productivity'
            ? 'workdays'
            : 'unresolved',
    targetPercent,
    ...(input.targetRelation ? { targetRelation: input.targetRelation } : {}),
    tolerancePercent,
    caseCount,
    settingsRevision,
    gaps: [],
    highestPotential: [],
    mostRobust: [],
    bestShortfall: [],
    candidates: [],
    previousProposals: [],
    reviews: [],
    history: [],
    sources: [],
    objections: [],
    rounds: 0,
    deadline: null,
    evidence: null,
    account: null,
    manifest: null,
    scientificallyQualified: false,
    operationalAuthority: false,
    empiricallyEvaluated: false,
  };
  const prior: Disputes = input.dispute ?? {
    deadline: null,
    rounds: 0,
    objections: [],
  };
  if (input.dispute) {
    Object.assign(output, prior);
    if (
      prior.deadline === null ||
      prior.deadline <= now ||
      prior.rounds >= (input.objectionRounds ?? 5) ||
      (input.iterationsUsed ?? 0) >= input.maxIterations
    ) {
      output.status = 'held';
      if (prior.deadline !== null && prior.deadline <= now)
        output.objections = prior.objections.map((o) =>
          o.state === 'open' ? { ...o, state: 'expired' } : o,
        );
      output.gaps.push(
        'The objection deadline or investigation limit was reached. Unresolved claims remain on hold.',
      );
      return seal(output);
    }
  }
  if (invalidComparisonConstraints(input.question)) {
    output.gaps.push(constraintClarification);
    return seal(output);
  }
  if (!synthetic) {
    const gap = mode === 'live' && historicalScopeGap(input.question, now);
    if (gap) {
      output.gaps.push(gap);
      return seal(output);
    }
    const pinned = artifacts.filter((a) =>
      input.evidence?.some((ref) => sameEvidenceRef(ref, a)),
    );
    const report = inspectCoverage(input, pinned);
    Object.assign(output, report);
    const retrieval = acquisitionSteps(pinned);
    const regional = regionalStep(pinned);
    if (regional) output.history.push(regional);
    output.history.push(...retrieval);
    if (mode !== 'live')
      output.gaps.push('Replay cannot establish a live claim.');
    output.history.push({
      action: 'Check evidence coverage',
      result:
        report.coverage.discovered +
        ' discovery links, ' +
        report.coverage.documents +
        ' retained documents and ' +
        report.coverage.context.length +
        ' matched context fields.',
      rationale: 'Numerical methods are gated pending historical validation.',
      sources: output.sources.map((s) => s.id),
    });
    if (mode !== 'live' || invalidPolicy(input) || now >= deadline)
      return seal(output);
    if (input.articleReviewHash) {
      const comparison = compareArticle(
        input,
        pinned,
        report.coverage.readings ?? [],
      );
      if (!comparison) {
        output.gaps.unshift(
          'The attached review does not match both original counts or is no longer valid.',
        );
        return seal(output);
      }
      output.coverage = { ...report.coverage, articleComparison: comparison };
      output.history.push({
        action: 'Reopen the reviewed article and check both reported counts',
        result:
          comparison.avoided === undefined
            ? 'Reviewer response · ' +
              comparison.verdict +
              '. No difference calculated.'
            : comparison.usual +
              ' − ' +
              comparison.remaining +
              ' = ' +
              comparison.avoided +
              ' ' +
              comparison.measure.replaceAll('_', ' '),
        rationale:
          'The independent response is self-declared. Paired uncertainty and evidence of feasibility are still required.',
        sources: [comparison.sourceId, comparison.reviewId],
      });
      output.gaps = [
        comparison.verdict === 'applicable'
          ? 'A conditional difference between published counts cannot establish causal impact or paired uncertainty.'
          : 'The reviewer has not supported this comparison. Keep the reported counts separate.',
        'Reviewer identity and independence are unverified. Scientific qualification, feasibility and ranking remain open.',
        ...comparison.unresolved,
      ];
      return seal(output);
    }
    const peatlandScope = peatlandQuestion(input.question, input.category);
    const suppliedStudy = pinned.some(
      (a) =>
        !(peatlandScope && isPeatlandInput(a)) &&
        (a.producer.kind === 'user' ||
          ![
            'damage.evidence.capture',
            'research.acquisition',
            'websearch.capture',
          ].includes(a.kind)),
    );
    if (!suppliedStudy && peatlandScope) {
      const peatland = peatlandComparison(
        pinned,
        now,
        input.chartMethod === 'chart-resolution.v1' ? targetPercent : undefined,
        input.targetRelation,
      );
      if (!peatland) {
        output.gaps = [
          'Confirm the original Kiely study, supplement, journal review, earlier thesis and one verified 2015 population release before reporting the comparison.',
        ];
        return seal(output);
      }
      output.peatland = peatland;
      output.unit = '2015 USD';
      const ids = peatland.sourceIds;
      const opinion = peatland.review;
      const reviewStatus =
        opinion?.state === 'recorded'
          ? 'The submitted review marks the national estimate as ' +
            opinion.national +
            ' and the per-resident calculation as ' +
            opinion.perResident +
            '. The app has not verified the reviewer’s identity or independence.'
          : opinion
            ? {
                expired:
                  'The supplied review has expired. Obtain a current decision.',
                invalid:
                  'The supplied review is incomplete or invalid. Check its fields, provenance and dates.',
                conflict:
                  'Multiple reviews were supplied. Provide one reconciled decision for this release.',
                mismatch:
                  'The supplied review covers a different release or source. Obtain a decision for these exact inputs.',
              }[opinion.state]
            : 'Application-specific review is pending.';
      output.history.push(
        {
          action:
            'Compare prior restoration of 2.49 million hectares in Sumatra and Kalimantan with historical fires',
          rationale:
            'Use the p. 2 baseline and only the Malaysian health segment in Figure 5. The regional cost change between publications is outside this outcome.',
          result:
            '40 pixels over a 498-pixel scale of USD 4 billion, rounded to the nearest USD 10 million. About USD ' +
            peatland.avoidedUSD / 1e6 +
            ' million avoided.',
          sources: [ids.study, ids.supplement, ids.thesis],
        },
        {
          action:
            'Recalculate each per-resident amount from the national totals',
          rationale:
            'Only the denominator depends on the Ministry of Health population release.',
          result:
            'Health Facts ' +
            peatland.edition +
            ' · ' +
            peatland.population +
            ' residents · USD ' +
            peatland.perResidentUSD.avoided +
            ' avoided per resident.',
          sources: [ids.study, ids.population],
        },
        {
          action: 'Check the scope of the independent review',
          rationale:
            'Journal referees assessed the manuscript. The chart extraction and valuation transfer require a separate decision.',
          result: reviewStatus,
          sources: [ids.review, ...(opinion?.sourceIds ?? [])],
        },
      );
      output.gaps = opinion
        ? [
            reviewStatus,
            'Scientific qualification and a paired uncertainty estimate remain outstanding. No operational recommendation is issued.',
          ]
        : [
            'Independent expert assessment of this Malaysia-specific application and a paired uncertainty estimate are missing. No operational recommendation is issued.',
          ];
      const pairs = peatland.paired;
      if (pairs?.state === 'reported') {
        output.gaps = [
          reviewStatus,
          pairs.draws +
            ' paired draws supplied. The source and pairing remain unverified. Independent review of these inputs is required before using them as uncertainty evidence. No operational recommendation is issued.',
        ];
      } else if (pairs) {
        output.gaps.push(
          pairs.state === 'conflict'
            ? 'Conflicting paired submissions. Supply a single reconciled national release.'
            : 'Invalid paired submission. Check the original study, release date, units and matched draw IDs.',
        );
      }
      return seal(output);
    }
    const ambient = suppliedStudy
      ? undefined
      : ambientComparison(input.question, input.category, pinned);
    if (ambient) {
      output.ambient = ambient;
      output.history.push({
        action: 'Check the published annual exposure comparison',
        result: ambient.row.scenarios.length + ' matched exposure scenarios',
        rationale:
          'The exact national table is retained. An exposure target alone cannot establish an operational effect.',
        sources: [
          ambient.sourceId,
          ...ambient.row.scenarios.flatMap((s) =>
            'sourceId' in s ? [s.sourceId] : [],
          ),
        ],
      });
      output.gaps = [
        'No operational intervention, joint uncertainty model or expert qualification has been established for the published exposure scenarios.',
      ];
    }
    const { accepted, conflict, issues, disputeClaim, reconciliation } =
      reviewedBaseline(input, pinned);
    const previous = prior.objections.find(
      (o) => o.candidate === 'baseline' && o.state === 'open',
    );
    if (criticReviewedAt !== undefined && (previous || conflict)) {
      if (!Number.isSafeInteger(criticReviewedAt) || criticReviewedAt < now)
        throw new Error('Inconsistent baseline review timestamp.');
      output.criticReviewedAt = criticReviewedAt;
    }
    if (previous) {
      const supported =
        reconciliation &&
        prior.objections.every(
          (o) =>
            o.candidate !== 'baseline' ||
            o.state !== 'open' ||
            o.claim === disputeClaim,
        );
      const claim = supported ? reconciliation.claim : previous.claim;
      const reason = supported
        ? reconciliation.rationale
        : conflict
          ? 'The original estimates still disagree.'
          : 'The earlier disagreement still needs documented reconciliation of both original estimates.';
      Object.assign(
        output,
        resolveRound(
          prior,
          criticReviewedAt ?? now,
          {
            candidate: 'baseline',
            claim,
            version: supported
              ? Math.max(
                  ...prior.objections
                    .filter((o) => o.candidate === 'baseline')
                    .map((o) => o.version),
                ) + 1
              : previous.version,
            response: reason,
            reviews: [
              {
                claim,
                reviewer: 'EvidenceCritic',
                verdict: supported ? 'pass' : 'hold',
                reason,
              },
            ],
          },
          input.objectionRounds,
        ),
      );
      if (
        output.objections.some(
          (o) => o.candidate === 'baseline' && o.state !== 'resolved',
        )
      ) {
        output.gaps.unshift(reason);
        output.status = 'held';
        if (
          disputeClaim !== previous.claim &&
          report.coverage.discovered > report.coverage.documents &&
          output.rounds < (input.objectionRounds ?? 5)
        )
          output.followUp = 'literature';
        return seal(output);
      }
    }
    if (!accepted) {
      output.gaps.unshift(...issues);
      if (conflict) {
        output.status = 'held';
        const claim = disputeClaim;
        Object.assign(
          output,
          recordObjection(
            prior,
            criticReviewedAt ?? now,
            {
              claim,
              candidate: 'baseline',
              version: 1,
              reviewer: 'EvidenceCritic',
              reason: issues.at(-1)!,
            },
            input.objectionMinutes,
          ),
        );
        if (report.coverage.discovered > report.coverage.documents)
          output.followUp = 'literature';
      }
      return seal(output);
    }
    const {
      scope,
      baseline,
      method,
      sourceIds,
      locator,
      uncertainty,
      expiresAt,
    } = accepted;
    const monetary = monetaryView(category);
    output.baseline = monetary
      ? (accepted.valuation?.amount ?? null)
      : baseline;
    output.unit = monetary ? 'MYR' : scope.unit;
    output.historical = {
      methodOutput: accepted.output.id,
      locator,
      uncertainty,
      expiresAt,
      reviewedAt: accepted.reviewedAt,
    };
    output.account = {
      geography: scope.geography.code,
      period:
        scope.occurrence_period.start + ' to ' + scope.occurrence_period.end,
      population: scope.population,
      comparator: scope.comparison_scenario,
      pollutant: scope.attribution_basis,
      endpoint: scope.endpoint,
      unit: scope.unit,
      physical: baseline,
      published: accepted.published,
      computed: accepted.computed,
      difference: accepted.difference,
      method,
      sharedSources: accepted.sharedSources,
    };
    for (const source of output.sources)
      source.validated = sourceIds.includes(source.id);
    if (reconciliation)
      output.history.push({
        action: 'Reconcile conflicting historical estimates',
        result: reconciliation.result,
        rationale: reconciliation.rationale + ' ' + reconciliation.overlap,
        sources: reconciliation.sourceIds,
      });
    output.history.push({
      action: 'Reconstruct the reviewed historical effect',
      result: 'Matched the original quantity, scope and expert decision.',
      rationale:
        'The original and review bind the same method, inputs and version.',
      sources: sourceIds,
    });
    if (monetary) {
      if (!accepted.valuation) {
        output.gaps = issues;
        return seal(output);
      }
      output.valuation = accepted.valuation;
      output.history.push({
        action: 'Check the historical valuation against the physical account',
        result:
          accepted.valuation.view +
          ' at ' +
          accepted.valuation.priceYear +
          ' MYR prices',
        rationale: accepted.valuation.basis,
        sources: accepted.valuation.sourceIds,
      });
    }
    const studies = studyCandidates(
      {
        ...input,
        iterationsUsed: (input.iterationsUsed ?? 0) + retrieval.length,
      },
      accepted,
      pinned,
    );
    output.candidates = studies.proposals;
    output.previousProposals = studies.previous;
    output.history.push(...studies.steps);
    output.gaps = studies.gaps;
    if (!studies.proposals.length)
      output.gaps.push(
        'The reviewed baseline still needs a matched intervention study with implementation constraints and an independent comparison.',
      );
    else {
      output.historical.expiresAt = studies.expiresAt;
      for (const s of output.sources)
        if (studies.sources.has(s.id)) s.validated = true;
      output.manifest = studies.grid;
      output.history.push({
        action: 'Calculate matched interventions from current studies',
        result: studies.proposals.length + ' candidate comparisons',
        rationale:
          'Use the same historical baseline and a common grid of operational conditions.',
        sources: [...studies.sources],
      });
      output.status = 'held';
      for (const candidate of output.candidates) {
        output.gaps.push(...candidate.gaps);
      }
      output.gaps.push(
        'Independent review of the exact intervention plan is required.',
      );
    }
    return seal(output);
  }
  output.gaps.push(...scopeGaps(input));
  if (invalidPolicy(input))
    output.gaps.push(
      'Unsupported case count, iteration limit or percentage precision.',
    );
  if (now >= deadline) output.gaps.push('The task deadline has elapsed.');
  if (output.gaps.length) return seal(output);

  const reference = exercise ? structuredClone(exercise) : referenceEvidence();
  if (
    reference.studies.length > 16 ||
    new Set(reference.studies.map((s) => s.id)).size !==
      reference.studies.length
  ) {
    output.gaps.push('Supply at most 16 distinct reference studies.');
    return seal(output);
  }
  output.evidence = reference;
  output.sources = capture(reference);
  const { baseline, account, gaps, held } = appraise(reference, money);
  output.account = account;
  output.gaps.push(...gaps);
  let disputes: Disputes = prior;
  if (!baseline || !replayBaseline(reference, money, baseline)) {
    if (held) {
      output.status = 'held';
      Object.assign(
        output,
        recordObjection(
          disputes,
          now,
          {
            candidate: 'baseline',
            version: 1,
            claim: digest({ input, account, sources: output.sources }),
            reviewer: 'EvidenceCritic',
            reason:
              'Deterministic check found conflicting published and calculated baselines.',
          },
          input.objectionMinutes,
        ),
      );
    }
    if (baseline)
      output.gaps.push('Independent baseline reconstruction failed.');
    return seal(output);
  }
  output.baseline = baseline;
  const grid = manifest(caseCount);
  output.manifest = grid;
  const batchId = digest({ input, account, grid, sources: output.sources });
  for (const study of reference.studies) {
    const initial = simulate(input, study, baseline, grid);
    const checked = review(input, reference, study, baseline, initial, batchId);
    output.candidates.push(checked.candidate);
    output.reviews.push(...checked.reviews);
    for (const dissent of checked.reviews.filter((r) => r.verdict === 'hold')) {
      disputes = recordObjection(
        disputes,
        now,
        {
          candidate: study.id,
          version: 1,
          claim: checked.candidate.claim,
          reason: dissent.reason,
          reviewer: dissent.reviewer,
        },
        input.objectionMinutes,
      );
    }
  }
  output.history.push({
    action: 'Discover and simulate actions from matched studies',
    result:
      output.candidates.filter((c) => c.independentlyChecked).length +
      ' independently checked',
    rationale:
      'Test proposals against the same ordinary-management baseline and operational grid.',
    sources: output.sources.map((s) => s.id),
  });
  const participation = reference.participation;
  if (
    participation &&
    (input.iterationsUsed ?? 0) + output.history.length < input.maxIterations &&
    disputes.deadline !== null &&
    now < disputes.deadline
  ) {
    const index = reference.studies.findIndex(
      (s) =>
        s.id === participation.id &&
        s.uptake === null &&
        s.population === participation.population &&
        s.effectBasis === 'participant',
    );
    const study = reference.studies[index];
    if (study) {
      const revision = simulate(
        input,
        study,
        baseline,
        grid,
        participation.uptake,
        2,
      );
      const checked = review(
        input,
        reference,
        study,
        baseline,
        revision,
        batchId,
      );
      output.previousProposals.push(output.candidates[index]!);
      output.candidates[index] = checked.candidate;
      output.reviews.push(...checked.reviews);
      const response =
        'Recalculate ' +
        study.id +
        ' with matched local participation ' +
        participation.uptake;
      disputes = resolveRound(
        disputes,
        now,
        {
          candidate: study.id,
          version: 2,
          claim: checked.candidate.claim,
          response,
          reviews: checked.reviews.map(
            ({ reviewer, claim, verdict, reason }) => ({
              reviewer,
              claim,
              verdict,
              reason,
            }),
          ),
        },
        input.objectionRounds,
      );
      output.history.push({
        action: response,
        result: checked.candidate.independentlyChecked
          ? 'Revision checked'
          : 'Revision held',
        rationale:
          'Local uptake determines whether participant effects can meet the target.',
        sources: revision.sourceIds,
      });
    }
  }
  Object.assign(output, disputes);
  const open = new Set(
    disputes.objections
      .filter((o) => o.state !== 'resolved')
      .map((o) => o.candidate),
  );
  Object.assign(output, leaders(output.candidates, open));
  for (const candidate of output.candidates) {
    for (const gap of candidate.gaps)
      output.gaps.push(candidate.name + ' — ' + gap);
    if (!candidate.independentlyChecked && !candidate.gaps.length)
      output.gaps.push(candidate.name + ' — independent review incomplete.');
  }
  output.status = output.highestPotential.length
    ? 'provisional'
    : output.bestShortfall.length
      ? 'shortfall'
      : open.size
        ? 'held'
        : 'gap';
  return seal(output);
}

// Re-open a saved record against the current evidence revision. Integrity of the
// envelope alone is insufficient: reconstruct each checked decision as well.
export function verifyResearch(
  record: ResearchAssessment,
  currentFingerprint: string,
  artifacts: readonly Artifact[] = [],
) {
  const { sha256, ...value } = record;
  const { input, evidence, baseline } = value;
  if (input.mode === 'live') {
    if ((value.ambient || value.peatland) && !baseline) {
      const screen = value.screening;
      const proposal =
        screen && artifacts.find((a) => sameEvidenceRef(screen.proposal, a));
      if (
        !proposal ||
        value.synthetic ||
        input.evidenceFingerprint !== currentFingerprint ||
        digest(value) !== sha256
      )
        return false;
      try {
        const base = assessResearch(input, undefined, artifacts);
        return screeningResult(base, artifacts, proposal).sha256 === sha256;
      } catch {
        return false;
      }
    }
    if (
      !baseline ||
      value.synthetic ||
      !value.historical ||
      input.evidenceFingerprint !== currentFingerprint ||
      digest(value) !== sha256
    )
      return false;
    try {
      const base = assessResearch(
        input,
        undefined,
        artifacts,
        value.criticReviewedAt,
      );
      if (!value.panel) return base.sha256 === sha256;
      const panel = value.panel;
      const proposal = artifacts.find((a) =>
        sameEvidenceRef(panel.proposal, a),
      );
      if (
        !proposal ||
        proposal.kind !== 'research.proposals' ||
        digest(proposal.content) !== proposal.sha256
      )
        return false;
      return (
        panelResult(base, artifacts, proposal, value.criticReviewedAt)
          .sha256 === sha256
      );
    } catch {
      return false;
    }
  }
  if (
    digest(value) !== sha256 ||
    input.evidenceFingerprint !== currentFingerprint ||
    !evidence ||
    !baseline ||
    !value.synthetic ||
    input.mode !== 'fixture'
  )
    return false;
  if (
    digest(capture(evidence)) !== digest(value.sources) ||
    !replayBaseline(evidence, input.category === 'financial_losses', baseline)
  )
    return false;
  for (const candidate of value.candidates.filter(
    (c) => c.independentlyChecked,
  )) {
    const study = evidence.studies.find((s) => s.id === candidate.id);
    if (!study || !replayCandidate(input, evidence, baseline, study, candidate))
      return false;
  }
  return assessResearch(input, evidence).sha256 === sha256;
}
