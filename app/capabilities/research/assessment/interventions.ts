import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import {
  interventionStudySchema,
  localUptakeSchema,
  pairedResidualSchema,
  type PairedResiduals,
} from '../../../contracts/research-evidence.js';
import { sameEvidenceRef } from '../../damage-evidence-review/science.js';
import {
  compareExactResiduals,
  renderExactDecimal,
} from '../../damage-reduction-planning/exact-comparison.js';
import { type CandidateResult, manifest, simulate } from './candidates.js';
import { replayUptake, replayPairs } from './checker.js';
import { currentDecision, type reviewedBaseline } from './historical.js';
import type { AssessmentInput, Study } from './evidence.js';
import { operationalGaps } from './feasibility.js';
import { documentsOverlap, jointCategory } from './joint.js';
import { evaluateBatch, exact, fraction, withinBudget } from './exact.js';

type Baseline = NonNullable<ReturnType<typeof reviewedBaseline>['accepted']>;

// A partial import can identify an evidence gap, never a candidate.
const pairedHeader = pairedResidualSchema
  .pick({ schema_version: true, method: true, baseline: true, category: true })
  .strip();
const jointEvidenceGap =
  'Document how the joint study handles overlap and supply the central and case residuals for the combined actions.';

function observedUptake(
  study: Artifact,
  model: Study,
  baseline: Baseline,
  artifacts: readonly Artifact[],
  now: number,
) {
  const estimates = artifacts.flatMap((artifact) => {
    const parsed = localUptakeSchema.safeParse(artifact.content);
    return parsed.success &&
      sameEvidenceRef(parsed.data.study, study) &&
      contractHash(parsed.data.applicability) === contractHash(baseline.scope)
      ? [{ artifact, estimate: parsed.data }]
      : [];
  });
  const row = estimates[0];
  if (!row || estimates.length !== 1) return;
  const { estimate, artifact } = row;
  const value = exact(estimate.uptake)!;
  if (
    value < exact(model.minUptake)! ||
    value > exact(model.minUptake)! + exact(model.uptakeRange)!
  )
    return;
  const decision = currentDecision(
    artifact,
    estimate.method,
    [estimate.study, ...estimate.source_refs],
    artifacts,
    now,
  );
  if (decision) return { ...decision, uptake: estimate.uptake };
}

function paired(
  input: AssessmentInput,
  baseline: string,
  study: PairedResiduals,
  sourceIds: string[],
  grid: ReturnType<typeof manifest>,
) {
  const rows = grid.cases.map(({ id, readiness }) => {
    const values = study.cases.filter((r) => r.id === id);
    const row = values[0];
    const matched =
      row &&
      values.length === 1 &&
      exact(row.usual) === exact(baseline) &&
      exact(row.readiness) === exact(readiness);
    return { id, remaining: matched ? row.remaining : null };
  });
  const gaps: string[] = [];
  gaps.push(
    ...operationalGaps(study, study.applicability.occurrence_period.end),
  );
  const batch = evaluateBatch(
    baseline,
    rows,
    input.caseCount,
    input.targetPercent,
    input.tolerancePercent,
    input.targetRelation,
  );
  const cost = exact(study.costMYR)!;
  if (!withinBudget(cost, input.budgetMYR))
    gaps.push('Incremental cost exceeds the MYR budget.');
  if (batch.unresolved || study.cases.length !== input.caseCount)
    gaps.push('Missing, duplicate or incompatible paired residuals.');
  const base = exact(baseline)!,
    residual = exact(study.remaining)!;
  const comparison = compareExactResiduals(
    base,
    residual,
    fraction(input.targetPercent),
    input.targetRelation ?? 'at_least',
  );
  const candidate = {
    ...batch,
    id: study.id,
    name: study.name,
    version: 1,
    category: study.category,
    owner: study.owner,
    trigger: study.trigger,
    action: study.action,
    dependencies: study.dependencies,
    approvals: study.approvals,
    adverseEffects: study.adverseEffects,
    constraints: study.constraints,
    assumptions: [study.overlap, ...study.constraints],
    ...(study.feasibility && { feasibility: study.feasibility }),
    costMYR: study.costMYR,
    uptake: study.uptake,
    breakEvenUptake: null,
    sourceIds,
    gaps,
    remaining: study.remaining,
    avoided: comparison.absolute_reduction,
    centralMet: comparison.target_met,
    netBenefitMYR:
      input.category === 'financial_losses'
        ? renderExactDecimal(base - residual - cost)
        : null,
    centralPercent: (Number(base - residual) * 100) / Number(base),
  };
  if (!gaps.length && !replayPairs(input, baseline, study, candidate))
    gaps.push('Paired residuals did not replay independently.');
  return candidate;
}

export function studyCandidates(
  input: AssessmentInput,
  baseline: Baseline,
  artifacts: readonly Artifact[],
) {
  const grid = manifest(input.caseCount);
  const proposals: CandidateResult[] = [];
  const previous: CandidateResult[] = [];
  const steps: {
    action: string;
    result: string;
    rationale: string;
    sources: string[];
  }[] = [];
  const gaps: string[] = [];
  const studies = artifacts.flatMap((artifact) => {
    const parsed = interventionStudySchema.safeParse(artifact.content);
    const header = parsed.success
      ? parsed.data
      : pairedHeader.safeParse(artifact.content).data;
    if (
      !header ||
      !baseline.comparableOutputs.some((ref) =>
        sameEvidenceRef(header.baseline, ref),
      )
    )
      return [];
    if (!parsed.success) {
      if (jointCategory(header.category)) gaps.push(jointEvidenceGap);
      return [];
    }
    return [{ study: parsed.data, artifact }];
  });
  let expiresAt = baseline.expiresAt;
  const sources = new Set<string>();
  const { valuation } = baseline;
  const usual = valuation?.amount ?? baseline.baseline;
  for (const { study, artifact } of studies) {
    if (
      valuation &&
      (!valuation.proportional || study.method === 'paired-residuals.v1')
    ) {
      gaps.push(
        'A monetary comparison requires reviewed proportional valuation and a compatible intervention effect. Physical paired residuals cannot be interpreted as MYR.',
      );
      continue;
    }
    if (studies.filter((s) => s.study.id === study.id).length > 1) {
      gaps.push('Resolve conflicting versions of study ' + study.id + '.');
      continue;
    }
    if (
      contractHash(study.applicability) !== contractHash(baseline.scope) ||
      study.priceYear !==
        (valuation?.priceYear ??
          Number(baseline.scope.occurrence_period.start.slice(0, 4)))
    ) {
      gaps.push(
        'Check population, exposure, endpoint, period and price year for ' +
          study.id +
          '.',
      );
      continue;
    }
    const decision = currentDecision(
      artifact,
      study.method,
      [study.baseline, ...study.source_refs],
      artifacts,
      input.now,
    );
    if (!decision) {
      gaps.push(
        'Obtain an independent decision for the exact study and reach, uptake, effect and cost inputs for ' +
          study.id +
          '.',
      );
      continue;
    }
    if (
      study.method === 'paired-residuals.v1' &&
      !documentsOverlap(study.category, study.overlap)
    ) {
      gaps.push(study.id + ' — ' + jointEvidenceGap);
      continue;
    }
    const minimum = exact(study.minUptake)!;
    const maximum = exact(study.maxUptake)!;
    if (
      maximum <= minimum ||
      (study.uptake !== null &&
        (exact(study.uptake)! < minimum || exact(study.uptake)! > maximum))
    ) {
      gaps.push(
        'The central uptake must lie within a nonempty documented range for ' +
          study.id +
          '.',
      );
      continue;
    }
    if (proposals.length >= 16) {
      gaps.push('Further matched interventions remain for a later batch.');
      break;
    }
    const sourceIds = [
      ...new Set([...baseline.sourceIds, ...decision.sourceIds]),
    ];
    for (const id of sourceIds) sources.add(id);
    const proposal = (
      candidate: ReturnType<typeof simulate>,
    ): CandidateResult => ({
      ...candidate,
      claim: contractHash({
        candidate,
        studyHash: artifact.sha256,
        manifest: grid,
        baseline: study.baseline,
        valuation: valuation ?? null,
        target: input.targetPercent,
        ...(input.targetRelation
          ? { targetRelation: input.targetRelation }
          : {}),
        tolerance: input.tolerancePercent,
        settingsRevision: input.settingsRevision,
      }),
      independentlyChecked: false,
    });
    let candidate: ReturnType<typeof simulate>;
    if (study.method === 'paired-residuals.v1') {
      candidate = paired(input, baseline.baseline, study, sourceIds, grid);
    } else {
      const model: Study = {
        ...study,
        effectBasis: 'participant',
        uptakeRange: renderExactDecimal(maximum - minimum),
        geography: baseline.scope.geography.code,
        population: baseline.scope.population,
        period:
          baseline.scope.occurrence_period.start +
          ' to ' +
          baseline.scope.occurrence_period.end,
        endpoint: baseline.scope.endpoint,
        unit: valuation?.currency ?? baseline.scope.unit,
        comparator: baseline.scope.comparison_scenario,
        pollutant: baseline.scope.attribution_basis,
      };
      candidate = simulate(input, model, usual, grid, model.uptake, 1, {
        sourceIds,
      });
      if (
        model.uptake === null &&
        candidate.gaps.length === 1 &&
        (input.iterationsUsed ?? 0) + steps.length + 1 < input.maxIterations &&
        (input.dispute?.rounds ?? 0) + previous.length <
          (input.objectionRounds ?? 5)
      ) {
        const observation = observedUptake(
          artifact,
          model,
          baseline,
          artifacts,
          input.now,
        );
        if (observation) {
          previous.push(proposal(candidate));
          const updatedIds = [
            ...new Set([...sourceIds, ...observation.sourceIds]),
          ];
          candidate = simulate(
            input,
            model,
            usual,
            grid,
            observation.uptake,
            2,
            { sourceIds: updatedIds },
          );
          for (const id of observation.sourceIds) sources.add(id);
          if (Date.parse(expiresAt) > Date.parse(observation.expiresAt))
            expiresAt = observation.expiresAt;
        }
        steps.push({
          action: 'Check local uptake for ' + model.name,
          result: observation
            ? 'Recalculated version 2 using the matched observation.'
            : 'No single reviewed observation matched the study and its operational range.',
          rationale:
            'The first version lacks the participation estimate needed to calculate central damage.',
          sources: observation?.sourceIds ?? sourceIds,
        });
      }
      if (
        !candidate.gaps.length &&
        !replayUptake(input, usual, model, candidate, candidate.uptake)
      )
        candidate.gaps.push(
          'The independent reconstruction disagrees with the proposed residuals.',
        );
    }
    if (Date.parse(expiresAt) > Date.parse(decision.expiresAt))
      expiresAt = decision.expiresAt;
    // A method decision establishes applicability only. Exact independent plan
    // assignments must still return their verdicts before a candidate can lead.
    proposals.push(proposal(candidate));
  }
  return {
    proposals,
    previous,
    steps,
    gaps: [...new Set(gaps)],
    expiresAt,
    sources,
    grid,
  };
}
