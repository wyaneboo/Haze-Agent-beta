import {
  compareExactResiduals,
  EXACT_DECIMAL_SCALE as scale,
  renderExactDecimal as decimal,
} from '../../damage-reduction-planning/exact-comparison.ts';
import {
  type AssessmentInput,
  type ReferenceEvidence,
  type Study,
  digest,
  matchesScope,
} from './evidence.ts';
import {
  evaluateBatch,
  exact,
  fraction,
  product,
  withinBudget,
} from './exact.ts';
import { independentReview } from './review.ts';
import { operationalGaps, studyEnd } from './feasibility.js';
import { replayCandidate } from './checker.ts';
import { jointCategory } from './joint.ts';

export function manifest(count: number) {
  return {
    method: 'Shared operational readiness grid v1',
    assumption:
      'Uptake rises linearly with common readiness. Ordered stress tests, not probabilities.',
    cases: Array.from({ length: count }, (_, i) => ({
      id: 'grid-' + (i + 1),
      readiness: decimal(
        (BigInt(Math.floor((i * 10000) / count)) * scale) / 10000n,
      ),
    })),
  };
}

function portion(value: string) {
  const number = exact(value);
  return number !== null && number >= 0n && number <= scale ? number : null;
}

export function simulate(
  input: AssessmentInput,
  study: Study,
  baseline: string,
  grid: ReturnType<typeof manifest>,
  uptake = study.uptake,
  version = 1,
  reviewed?: { sourceIds: string[] },
) {
  const gaps: string[] = [];
  const {
    id,
    name,
    category,
    action,
    owner,
    trigger,
    dependencies,
    approvals,
    constraints,
    costMYR,
    adverseEffects,
    effectBasis,
  } = study;
  const participant = effectBasis === 'participant';
  const cost = exact(costMYR);
  if (!withinBudget(cost, input.budgetMYR))
    gaps.push('Incremental cost is unknown or exceeds the MYR budget.');
  const compatible = reviewed ? input.mode === 'live' : matchesScope(study);
  if (!compatible)
    gaps.push(
      'Mismatch in the population, timing, endpoint, units, exposure or comparator.',
    );
  if (jointCategory(category))
    gaps.push(
      'No joint method or paired residuals account for overlapping participation.',
    );
  if (
    !action.trim() ||
    !category.trim() ||
    !name.trim() ||
    !owner.trim() ||
    !trigger.trim() ||
    !dependencies.length ||
    !approvals.length ||
    !constraints.length
  )
    gaps.push('Missing mechanism, implementation requirements or approvals.');
  gaps.push(...operationalGaps(study, studyEnd(study)));
  const base = exact(baseline);
  const effect = portion(study.effect),
    reach = portion(study.reach),
    minimum = portion(study.minUptake),
    range = portion(study.uptakeRange);
  const relationship =
    participant && reach !== null && effect !== null
      ? product(reach, effect)
      : effectBasis === 'population'
        ? effect
        : null;
  if (relationship === null || base === null || base <= 0n)
    gaps.push(
      'A valid exposure relationship, effect and positive matched baseline are required.',
    );
  const eligible = gaps.length === 0;
  const threshold = fraction(input.targetPercent);
  const requested = exact(threshold)!;
  const breakEvenUptake =
    eligible &&
    participant &&
    relationship &&
    (input.targetRelation
      ? relationship > requested
      : relationship >= requested)
      ? (requested * scale) % relationship === 0n
        ? decimal((requested * scale) / relationship)
        : threshold + '/' + decimal(relationship)
      : null;
  const adoption = participant
    ? uptake === null
      ? null
      : portion(uptake)
    : scale;
  if (adoption === null)
    gaps.push('Obtain a compatible local uptake estimate.');
  function residual(share: bigint | null) {
    if (
      !eligible ||
      base === null ||
      relationship === null ||
      share === null ||
      share < 0n ||
      share > scale
    )
      return null;
    const avoided = product(base, relationship, share);
    return avoided !== null ? base - avoided : null;
  }
  const central = residual(adoption);
  if (eligible && adoption !== null && central === null)
    gaps.push(
      'Residual cannot be represented exactly at the supported precision.',
    );
  const comparison =
    central === null || base === null
      ? null
      : compareExactResiduals(
          base,
          central,
          threshold,
          input.targetRelation ?? 'at_least',
        );
  const rows = eligible
    ? grid.cases.map(({ id, readiness }) => {
        const offset =
          range === null ? null : product(range, exact(readiness)!);
        const value = residual(
          !participant
            ? scale
            : offset === null || minimum === null
              ? null
              : minimum + offset,
        );
        return { id, remaining: value === null ? null : decimal(value) };
      })
    : [];
  const batch = evaluateBatch(
    baseline,
    rows,
    input.caseCount,
    input.targetPercent,
    input.tolerancePercent,
    input.targetRelation,
  );
  if (eligible && batch.unresolved)
    gaps.push('Incomplete operational range or insufficient exact precision.');
  const avoided = comparison?.absolute_reduction ?? null;
  const netBenefitMYR =
    input.category === 'financial_losses' && avoided !== null && cost !== null
      ? decimal(exact(avoided)! - cost)
      : null;
  const sourceIds = reviewed?.sourceIds ?? [
    'study-' + id,
    'publication',
    'method',
    'exposure',
    ...(version > 1 ? ['participation'] : []),
    ...(input.category === 'financial_losses' ? ['wage'] : []),
  ];
  return {
    id,
    version,
    name,
    category,
    action,
    owner,
    trigger,
    dependencies,
    approvals,
    constraints,
    adverseEffects,
    costMYR,
    uptake,
    breakEvenUptake,
    sourceIds,
    assumptions: [
      participant
        ? 'Uptake and the effect among participants apply to the reached share.'
        : 'The reported population effect includes uptake.',
      ...constraints,
      ...dependencies,
    ],
    ...(study.feasibility && { feasibility: study.feasibility }),
    ...batch,
    remaining: comparison?.intervention_damage ?? null,
    avoided,
    netBenefitMYR,
    centralMet: comparison?.target_met ?? null,
    centralPercent:
      central !== null && base !== null
        ? (Number(base - central) * 100) / Number(base)
        : null,
    gaps,
  };
}

export type CandidateResult = ReturnType<typeof simulate> & {
  claim: string;
  independentlyChecked: boolean;
};
export interface Review {
  candidate: string;
  version: number;
  claim: string;
  reviewer: string;
  verdict: 'pass' | 'hold';
  reason: string;
  kind: 'deterministic';
}

export function review(
  input: AssessmentInput,
  reference: ReferenceEvidence,
  study: Study,
  baseline: string,
  proposal: ReturnType<typeof simulate>,
  batchId: string,
) {
  const claim = digest({ batchId, proposal });
  const replayed = replayCandidate(input, reference, baseline, study, proposal);
  const checks: [string, boolean, string][] = [
    [
      'Environmental science',
      matchesScope(study),
      'Match exposure, comparator and population',
    ],
    [
      'Behaviour',
      study.effectBasis === 'population' ||
        (proposal.uptake !== null && portion(proposal.uptake) !== null),
      'Verify local uptake',
    ],
    [
      'Statistics',
      proposal.unresolved === 0 && proposal.cases.length === input.caseCount,
      'Complete common case set',
    ],
    [
      'Policy',
      study.approvals.length > 0 && !!study.owner,
      'Identify consent and responsibility',
    ],
    [
      'Technology',
      !operationalGaps(study, studyEnd(study)).length,
      'Identify capacity and dependencies',
    ],
    [
      'Economics',
      withinBudget(exact(study.costMYR), input.budgetMYR),
      'Check incremental cost and budget',
    ],
    [
      'Red team',
      !proposal.gaps.length && !!study.adverseEffects.length,
      'Challenge applicability, feasibility and adverse effects',
    ],
    [
      'EvidenceCritic',
      replayed && !proposal.gaps.length,
      'Reconstruct pinned baseline, residuals and decisions',
    ],
  ];
  const reviews: Review[] = checks.map(([reviewer, pass, reason]) => ({
    candidate: proposal.id,
    claim,
    version: proposal.version,
    reviewer,
    reason: 'Deterministic check · ' + reason,
    kind: 'deterministic',
    verdict:
      pass &&
      independentReview({
        author: 'WorkerShield',
        reviewer,
        current: true,
        claim,
        expectedClaim: digest({ batchId, proposal }),
      }).independent
        ? 'pass'
        : 'hold',
  }));
  const independentlyChecked = reviews.every((r) => r.verdict === 'pass');
  return { candidate: { ...proposal, claim, independentlyChecked }, reviews };
}

export function leaders(
  candidates: CandidateResult[],
  unresolved: Set<string>,
) {
  const eligible = candidates.filter(
    (c) =>
      c.independentlyChecked &&
      !c.gaps.length &&
      !unresolved.has(c.id) &&
      c.remaining !== null,
  );
  function select(pool: CandidateResult[], robust = false) {
    // All candidates share a positive denominator. Minimum residual maximizes
    // reduction even when separate display percentages round to the same value.
    const lower = (a: CandidateResult, b: CandidateResult) => {
      const worst = robust
        ? exact(a.worstRemaining)! - exact(b.worstRemaining)!
        : 0n;
      return (worst || exact(a.remaining)! - exact(b.remaining)!) < 0n;
    };
    const top = pool.reduce<CandidateResult | null>(
      (best, c) => (!best || lower(c, best) ? c : best),
      null,
    );
    return top ? pool.filter((c) => !lower(top, c)).map((c) => c.id) : [];
  }
  const qualified = eligible.filter((c) => c.centralMet);
  return {
    highestPotential: select(qualified),
    mostRobust: select(
      qualified.filter((c) => c.robust),
      true,
    ),
    bestShortfall: select(eligible.filter((c) => !c.centralMet)),
  };
}
