import { z } from 'zod';
import type { Artifact, ArtifactRef } from '../../../contracts/artifacts.js';
import { artifactRefSchema } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import { interventionStudySchema } from '../../../contracts/research-evidence.js';
import {
  exactEvidenceRef,
  sameEvidenceRef,
} from '../../damage-evidence-review/science.js';
import { type CandidateResult, type Review, leaders } from './candidates.js';
import { exact } from './exact.js';
import { recordObjection, resolveRound, type Disputes } from './review.js';
import type { ResearchAssessment } from '../assessment.js';

export const disciplines = {
  epidemiology:
    'Check mortality or morbidity, population and exposure attribution.',
  environment:
    'Check exposure scope, occurrence period and historical comparison.',
  statistics:
    'Check the registered common case set and missing or repeated cases.',
  economics: 'Check valuation, implementation costs and the admitted budget.',
  operations:
    'Check implementation authority, capacity, dependencies and reach.',
  behaviour: 'Check the range and applicability of adoption evidence.',
  'red-team':
    'Challenge adverse effects, missing evidence and remaining objections.',
};
export type Discipline = keyof typeof disciplines;
export const requiredPanel = (category: string) =>
  (Object.keys(disciplines) as Discipline[]).filter(
    (k) =>
      k !== 'epidemiology' || ['mortality', 'public_health'].includes(category),
  );

function testClaim(
  area: Discipline,
  c: CandidateResult,
  value: ResearchAssessment,
  artifacts: readonly Artifact[],
) {
  const study = artifacts.flatMap((a) => {
    if (!c.sourceIds.includes(a.id)) return [];
    const parsed = interventionStudySchema.safeParse(a.content);
    return parsed.success && parsed.data.id === c.id ? [parsed.data] : [];
  })[0];
  if (!study || !value.account || !value.baseline) return false;
  const scope = study.applicability;
  switch (area) {
    case 'epidemiology':
      return (
        scope.endpoint === value.account.endpoint &&
        scope.unit === value.account.unit &&
        scope.population === value.account.population &&
        scope.attribution_basis !== 'unresolved'
      );
    case 'environment':
      return (
        value.account.geography === scope.geography.code &&
        value.account.pollutant === scope.attribution_basis &&
        value.account.period ===
          scope.occurrence_period.start +
            ' to ' +
            scope.occurrence_period.end &&
        value.account.comparator === scope.comparison_scenario
      );
    case 'statistics':
      return (
        !!value.manifest &&
        c.unresolved === 0 &&
        c.cases.length === value.caseCount &&
        c.passes + c.misses === value.caseCount &&
        new Set(c.cases.map((row) => row.id)).size === value.caseCount &&
        c.cases.every(
          (row, i) =>
            row.id === value.manifest?.cases[i]?.id && row.met !== null,
        )
      );
    case 'economics': {
      const cost = exact(c.costMYR),
        budget = exact(String(value.input.budgetMYR));
      return (
        cost !== null &&
        cost >= 0n &&
        (value.input.budgetMYR === undefined ||
          (budget !== null && cost <= budget)) &&
        (value.valuation
          ? value.valuation.proportional &&
            value.valuation.amount === value.baseline &&
            value.valuation.physical === value.account.physical &&
            study.priceYear === value.valuation.priceYear
          : String(study.priceYear) ===
            scope.occurrence_period.start.slice(0, 4))
      );
    }
    case 'operations':
      return (
        c.owner.trim() !== '' &&
        c.trigger.trim() !== '' &&
        c.approvals.length > 0 &&
        c.dependencies.length > 0 &&
        c.constraints.length > 0 &&
        Number(study.reach) > 0
      );
    case 'behaviour':
      return (
        c.uptake !== null &&
        exact(study.minUptake)! <= exact(c.uptake)! &&
        exact(c.uptake)! <= exact(study.maxUptake)!
      );
    case 'red-team':
      return (
        !c.gaps.length &&
        c.adverseEffects.length > 0 &&
        !value.objections.some(
          (o) =>
            o.state !== 'resolved' &&
            o.candidate === c.id &&
            o.version >= c.version,
        )
      );
  }
}

export function panelDecision(
  area: Discipline,
  assessment: ResearchAssessment,
  artifacts: readonly Artifact[],
  proposal: ArtifactRef,
) {
  return {
    schema_version: 'haze.research.domain-review.v1',
    area,
    proposal: exactEvidenceRef(proposal),
    findings: [...assessment.previousProposals, ...assessment.candidates].map(
      (c) => ({
        candidate: c.id,
        version: c.version,
        claim: c.claim,
        reviewer: area,
        kind: 'deterministic' as const,
        verdict: testClaim(area, c, assessment, artifacts)
          ? ('pass' as const)
          : ('hold' as const),
        reason: disciplines[area],
      }),
    ),
  };
}

const envelope = z.object({ area: z.string(), proposal: artifactRefSchema });
export function checkedVotes<T>(
  roles: readonly Discipline[],
  artifacts: readonly Artifact[],
  proposal: Artifact,
  reconstruct: (area: Discipline) => T,
) {
  const seen = new Set([proposal.assignment_id]);
  return roles.map((area) => {
    const votes = artifacts.filter(
      (a) =>
        a.kind === 'research.domain-review' &&
        envelope.safeParse(a.content).data?.area === area,
    );
    const vote = votes[0];
    const expected = reconstruct(area);
    if (
      votes.length !== 1 ||
      !vote ||
      !vote.assignment_id ||
      seen.has(vote.assignment_id) ||
      vote.producer.kind !== 'assignment' ||
      vote.task_id !== proposal.task_id ||
      vote.run_id !== proposal.run_id ||
      vote.objective_revision !== proposal.objective_revision ||
      !vote.dependencies.some((r) => sameEvidenceRef(r, proposal)) ||
      contractHash(vote.content) !== vote.sha256 ||
      vote.sha256 !== contractHash(expected)
    )
      throw new Error(
        'Missing, stale or conflicting independent review by ' + area + '.',
      );
    seen.add(vote.assignment_id);
    return {
      vote: exactEvidenceRef(vote),
      decision: expected,
      submittedAt: Date.parse(vote.created_at),
    };
  });
}

export function panelResult(
  value: ResearchAssessment,
  artifacts: readonly Artifact[],
  proposal: Artifact,
  reviewedAt?: number,
): ResearchAssessment {
  const checks = checkedVotes(
    requiredPanel(value.input.category),
    artifacts,
    proposal,
    (area) => panelDecision(area, value, artifacts, proposal),
  );
  const panel = checks.map((v) => v.vote);
  const reviews: Review[] = checks.flatMap((v) => v.decision.findings);
  // Prior records used admission time throughout. New records seal the
  // critic's check time and replay the first hold from the original votes.
  const checkedAt = reviewedAt ?? value.input.now;
  let firstMaterialAt = checkedAt;
  if (reviewedAt !== undefined) {
    const proposedAt = Date.parse(proposal.created_at);
    for (const { submittedAt, decision } of checks) {
      if (
        !Number.isSafeInteger(reviewedAt) ||
        !(proposedAt <= submittedAt && submittedAt <= reviewedAt)
      )
        throw new Error('Inconsistent intervention review timestamps.');
      if (decision.findings.some((r) => r.verdict === 'hold'))
        firstMaterialAt = Math.min(firstMaterialAt, submittedAt);
    }
  }
  let dispute: Disputes = {
    objections: value.objections,
    rounds: value.rounds,
    deadline: value.deadline,
  };
  const checkVersion = (c: CandidateResult) => {
    const independent =
      c.gaps.length === 0 && c.remaining !== null && c.unresolved === 0;
    reviews.push({
      reviewer: 'EvidenceCritic',
      claim: c.claim,
      candidate: c.id,
      version: c.version,
      verdict: independent ? 'pass' : 'hold',
      kind: 'deterministic',
      reason: independent
        ? 'Reconstructed the original residuals and thresholds.'
        : (c.gaps[0] ?? 'Incomplete calculation.'),
    });
    const findings = reviews.filter((r) => r.claim === c.claim);
    const dissent = findings.filter((r) => r.verdict === 'hold');
    const revision = value.previousProposals.find(
      (p) => p.id === c.id && p.version < c.version,
    );
    if (
      revision &&
      dispute.objections.some(
        (o) => o.state === 'open' && o.claim === revision.claim,
      ) &&
      !dispute.objections.some(
        (o) =>
          o.state === 'open' &&
          o.candidate === c.id &&
          o.claim !== revision.claim,
      )
    ) {
      dispute = resolveRound(
        dispute,
        checkedAt,
        {
          candidate: c.id,
          claim: c.claim,
          version: c.version,
          response:
            'Applied the reviewed local uptake estimate to the original study and recalculated all cases.',
          reviews: findings.map(({ claim, reviewer, verdict, reason }) => ({
            claim,
            reviewer,
            verdict,
            reason,
          })),
        },
        value.input.objectionRounds,
      );
    }
    for (const item of dissent) {
      if (
        !dispute.objections.some(
          (o) => o.claim === c.claim && o.reviewer === item.reviewer,
        )
      )
        dispute = recordObjection(
          dispute,
          checkedAt,
          {
            reviewer: item.reviewer,
            claim: c.claim,
            candidate: c.id,
            version: c.version,
            reason: item.reason,
          },
          value.input.objectionMinutes,
          firstMaterialAt,
        );
    }
    return {
      ...c,
      independentlyChecked:
        !dissent.length &&
        !dispute.objections.some(
          (o) => o.candidate === c.id && o.state !== 'resolved',
        ),
    };
  };
  for (const previous of value.previousProposals) checkVersion(previous);
  const candidates = value.candidates.map(checkVersion);
  const open = new Set(
    dispute.objections
      .filter((o) => o.state !== 'resolved')
      .map((o) => o.candidate),
  );
  const ranking = leaders(candidates, open);
  const gaps = value.gaps.filter(
    (g) =>
      g !== 'Independent review of the exact intervention plan is required.',
  );
  for (const hold of dispute.objections.filter((o) => o.state !== 'resolved')) {
    const explanation = hold.reviewer + ' — ' + hold.reason;
    if (!gaps.includes(explanation)) gaps.push(explanation);
  }
  const { sha256, ...body } = value;
  if (contractHash(body) !== sha256)
    throw new Error('The assessment changed before review.');
  const result = {
    ...body,
    ...ranking,
    ...dispute,
    candidates,
    reviews,
    gaps,
    status: ranking.highestPotential.length
      ? ('provisional' as const)
      : ranking.bestShortfall.length
        ? ('shortfall' as const)
        : ('held' as const),
    panel: { proposal: exactEvidenceRef(proposal), votes: panel },
    ...(reviewedAt !== undefined ? { criticReviewedAt: reviewedAt } : {}),
    history: [
      ...body.history,
      {
        action: 'Review the exact intervention versions',
        result:
          panel.length +
          ' specialist assignments, ' +
          open.size +
          ' held candidates',
        rationale:
          'A material objection blocks its candidate regardless of vote count.',
        sources: panel.map((v) => v.id),
      },
    ],
  };
  return { ...result, sha256: contractHash(result) };
}
