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
import { researchConstraints } from './assessment/constraints.ts';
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

interface Source {
  id: string;
  version: number;
  sha256: string;
  locator: string;
  validated: boolean;
  synthetic: boolean;
}

interface Assessment {
  status: 'gap' | 'held' | 'provisional' | 'shortfall';
  synthetic: boolean;
  baseline: string | null;
  unit: string;
  input: AssessmentInput;
  settingsRevision: number;
  targetPercent: number;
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
  sources: Source[];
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
): ResearchAssessment {
  const input = structuredClone(request);
  const constraints = researchConstraints(input.question, input.targetPercent);
  input.targetPercent = constraints.targetPercent;
  if (constraints.budgetMYR !== undefined)
    input.budgetMYR = Math.min(
      input.budgetMYR ?? Infinity,
      constraints.budgetMYR,
    );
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
    unit: money
      ? 'MYR (2019)'
      : category === 'productivity'
        ? 'workdays'
        : 'unresolved',
    targetPercent,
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
  if (!synthetic) {
    output.sources = (input.evidence ?? []).map(
      ({ id, version, sha256, locator }) => ({
        id,
        version,
        sha256,
        locator: locator ?? 'artifact:' + id,
        validated: false,
        synthetic: false,
      }),
    );
    output.gaps.push(
      'A matched original publication and local exposure, comparator, population and rate inputs are needed for ' +
        category +
        '.',
      'Validate the historical method and independently reconstruct the matched baseline.',
      'Confirm intervention applicability, reach, uptake, costs and matched residuals or an effect among participants.',
      'A current human expert review and a genuine upstream change with reassessment are outstanding.',
    );
    if (mode !== 'live')
      output.gaps.push('Replay cannot establish a live claim.');
    output.history.push({
      action: 'Check evidence coverage',
      result: output.sources.length + ' unvalidated artifacts',
      rationale: 'Numerical methods are gated pending historical validation.',
      sources: output.sources.map((s) => s.id),
    });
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
  let disputes: Disputes = { deadline: null, rounds: 0, objections: [] };
  if (!baseline || !replayBaseline(reference, money, baseline)) {
    if (held) {
      output.status = 'held';
      Object.assign(
        output,
        recordObjection(disputes, now, {
          candidate: 'baseline',
          version: 1,
          claim: digest({ input, account, sources: output.sources }),
          reviewer: 'EvidenceCritic',
          reason:
            'Deterministic check found conflicting published and calculated baselines.',
        }),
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
      disputes = recordObjection(disputes, now, {
        candidate: study.id,
        version: 1,
        claim: checked.candidate.claim,
        reason: dissent.reason,
        reviewer: dissent.reviewer,
      });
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
    output.history.length < input.maxIterations &&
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
      disputes = resolveRound(disputes, now, {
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
      });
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
) {
  const { sha256, ...value } = record;
  const { input, evidence, baseline } = value;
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
