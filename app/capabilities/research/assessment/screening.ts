import type { Artifact } from '../../../contracts/artifacts.js';
import type { TaskRecord } from '../../../contracts/tasks.js';
import { isDeepStrictEqual } from 'node:util';
import { draft, proposalDraft } from './draft.js';
import { contractHash } from '../../../contracts/json.js';
import {
  exactEvidenceRef,
  sameEvidenceRef,
} from '../../damage-evidence-review/science.js';
import { assessResearch, type ResearchAssessment } from '../assessment.js';
import { checkedVotes, type Discipline } from './panel.js';
import { peatlandQuestion } from './peatland.js';
import { registeredCheck } from './registered-check.js';
import { reviewScope } from '../publications.js';
import { implementationCheck } from './restoration-feasibility.js';

// Select reviewers for the scope of a reported result before a scored
// intervention exists. No screening decision can qualify a calculation.
export function screeningRoles(
  input: Pick<
    ResearchAssessment['input'],
    'category' | 'question' | 'fieldReview'
  >,
): Discipline[] {
  const { category, question } = input;
  // Include these checks in the admitted calculation so earlier signed
  // or saved review records still reconstruct their original panel.
  if (
    input.fieldReview === 'peatland-implementation.v1' &&
    reviewScope(input)?.pmcid === 'PMC8639972'
  )
    return [
      'epidemiology',
      'operations',
      'behaviour',
      'statistics',
      'red-team',
    ];
  if (peatlandQuestion(question, category))
    return ['epidemiology', 'economics', 'statistics', 'red-team'];
  const scope = ['mortality', 'public_health'].includes(category)
    ? 'epidemiology'
    : category === 'financial_losses'
      ? 'economics'
      : 'environment';
  return [scope, 'statistics', 'red-team'];
}
export function screeningDecision(
  area: Discipline,
  value: ResearchAssessment,
  proposal: Artifact,
  artifacts: readonly Artifact[] = [],
) {
  if (
    value.synthetic ||
    value.input.mode !== 'live' ||
    value.baseline !== null ||
    value.candidates.length ||
    !screeningRoles(value.input).includes(area)
  )
    throw new Error('Invalid exploratory review scope.');
  const coverage = value.coverage;
  const readings = coverage?.readings ?? [];
  const primary = coverage?.primaryStudy;
  const leads = value.leads ?? [];
  const flags = leads.flatMap((lead) => lead.checks ?? []);
  const sources = new Set(readings.map((r) => r.sourceId));
  if (primary) {
    sources.add(primary.sourceId);
    sources.add(primary.supplementId);
  }
  let reason: string;
  const registered = registeredCheck(area, value, artifacts);
  const review = reviewScope(value.input);
  if (area === 'operations' || area === 'behaviour') {
    const implementation = implementationCheck(area, value, artifacts);
    sources.clear();
    for (const source of implementation.sources) sources.add(source);
    reason = implementation.reason;
  } else if (registered) {
    sources.clear();
    for (const source of registered.sources) sources.add(source);
    reason = registered.reason;
  } else if (area === 'red-team') {
    for (const lead of leads) sources.add(lead.sourceId);
    for (const check of flags) sources.add(check.sourceId);
    const prompts = [...new Set(flags.flatMap((check) => check.flags))];
    reason = prompts.length
      ? prompts.join(' ')
      : leads.length
        ? 'An intervention was mentioned. Independent evidence of potential harms, feasibility and lack of benefit remains unresolved.'
        : review
          ? 'The search did not establish a matching intervention effect for ' +
            review.intervention +
            '. Check feasibility, harms and competing explanations before using the published scenario.'
          : 'No intervention was identified for comparison. Check competing explanations before proposing one.';
  } else if (area === 'statistics') {
    const usual = readings.filter((r) => r.scenario === 'usual');
    const pair = usual.some((r) =>
      readings.some(
        (other) =>
          other.scenario === 'intervention' &&
          other.geography === r.geography &&
          other.year === r.year &&
          other.mentionedMonth === r.mentionedMonth &&
          other.locator === r.locator &&
          other.rawSha256 === r.rawSha256 &&
          r.measure === other.measure &&
          r.sourceId === other.sourceId,
      ),
    );
    reason =
      (pair
        ? 'Reported arms need a matched population and comparator.'
        : 'No matching pair of reported arms was established.') +
      ' Require paired uncertainty for the difference. ' +
      (primary
        ? 'The published interval describes the historical burden only.'
        : review && !readings.length
          ? 'No independently matched quantities were available for ' +
            review.outcome +
            '.'
          : readings.filter((r) => r.interval).length +
            ' of ' +
            readings.length +
            ' reported quantities have individual intervals.');
  } else if (primary) {
    reason =
      primary.population +
      ' ' +
      primary.exposure +
      ' Check population coverage and the reference exposure before using this estimate.';
  } else {
    reason = readings.length
      ? 'Check whether the reported ' +
        [...new Set(readings.map((r) => r.measure.replaceAll('_', ' ')))].join(
          ', ',
        ) +
        ' match the requested population, exposure and usual management.'
      : 'No reported quantity was matched to the requested outcome and population.';
  }
  return {
    schema_version: 'haze.research.screening.v1',
    area,
    proposal: exactEvidenceRef(proposal),
    kind: 'deterministic',
    state: 'needs_review',
    reason,
    sources: [...sources],
  };
}
export function screeningResult(
  value: ResearchAssessment,
  artifacts: readonly Artifact[],
  proposal: Artifact,
): ResearchAssessment {
  const checks = checkedVotes(
    screeningRoles(value.input),
    artifacts,
    proposal,
    (area) => screeningDecision(area, value, proposal, artifacts),
  );
  const { sha256, ...body } = value;
  const calculations = artifacts.filter(
    (a) =>
      a.kind === 'research.calculation' &&
      a.task_id === proposal.task_id &&
      a.run_id === proposal.run_id,
  );
  const calculation = calculations[0];
  if (
    calculations.length !== 1 ||
    !calculation ||
    calculation.objective_revision !== proposal.objective_revision ||
    calculation.producer.kind !== 'assignment' ||
    !calculation.assignment_id ||
    calculation.assignment_id === proposal.assignment_id ||
    !proposal.dependencies.some((r) => sameEvidenceRef(r, calculation)) ||
    value.input.evidence?.some(
      (ref) =>
        !artifacts.some(
          (a) =>
            sameEvidenceRef(ref, a) && contractHash(a.content) === a.sha256,
        ),
    ) ||
    contractHash(calculation.content) !== calculation.sha256 ||
    !isDeepStrictEqual(calculation.content, draft(value)) ||
    !isDeepStrictEqual(proposal.content, proposalDraft(value, calculation)) ||
    contractHash(body) !== sha256 ||
    value.screening ||
    value.panel ||
    proposal.kind !== 'research.proposals' ||
    proposal.producer.kind !== 'assignment' ||
    contractHash(proposal.content) !== proposal.sha256
  )
    throw new Error('Invalid screening inputs.');
  const result = {
    ...body,
    screening: {
      calculation: exactEvidenceRef(calculation),
      proposal: exactEvidenceRef(proposal),
      votes: checks.map((c) => c.vote),
    },
    history: [
      ...body.history,
      ...checks.map(({ vote, decision }) => ({
        action: 'Screen evidence · ' + decision.area,
        result: decision.reason,
        rationale:
          value.peatland || value.ambient
            ? 'Check the conditional estimate against the registered sources. Scientific review remains open.'
            : 'Check the exploratory evidence before scoring. This automated check leaves scientific review open.',
        sources: [vote.id, ...decision.sources],
      })),
    ],
  };
  return { ...result, sha256: contractHash(result) };
}

export function replayScreening(
  value: ResearchAssessment,
  artifacts: readonly Artifact[],
  task: Pick<
    TaskRecord,
    'id' | 'current_run_id' | 'objective_revision' | 'assignments'
  >,
  review: Artifact,
) {
  try {
    const { sha256, ...body } = value;
    const screen = value.screening;
    const proposal =
      screen && artifacts.find((a) => sameEvidenceRef(a, screen.proposal));
    const record = review.content;
    if (
      !screen ||
      review.kind !== 'research.assessment' ||
      review.task_id !== task.id ||
      review.run_id !== task.current_run_id ||
      review.objective_revision !== task.objective_revision ||
      !record ||
      typeof record !== 'object' ||
      Array.isArray(record) ||
      !isDeepStrictEqual(record.proposals, screen.proposal) ||
      !isDeepStrictEqual(record.calculation, screen.calculation) ||
      !isDeepStrictEqual(record.assessment, value) ||
      contractHash(record) !== review.sha256
    )
      return false;
    const roles = [
      'research.account',
      'research.propose',
      ...screeningRoles(value.input).map((r) => 'research.domain.' + r),
    ];
    const refs = [screen.calculation, screen.proposal, ...screen.votes];
    if (
      refs.some((ref, i) => {
        const artifact = artifacts.find((a) => sameEvidenceRef(a, ref));
        return (
          !artifact ||
          artifact.producer.kind !== 'assignment' ||
          artifact.producer.id !== artifact.assignment_id ||
          !review.dependencies.some((r) => sameEvidenceRef(r, ref)) ||
          !task.assignments.some(
            (a) =>
              a.id === artifact.assignment_id &&
              a.revision === artifact.assignment_revision &&
              a.run_id === task.current_run_id &&
              a.objective_revision === task.objective_revision &&
              a.status === 'completed' &&
              a.definition_id === roles[i] &&
              a.outputs.some((r) => sameEvidenceRef(r, ref)),
          )
        );
      })
    )
      return false;
    if (
      !proposal ||
      contractHash(body) !== sha256 ||
      value.input.evidence?.some(
        (ref) =>
          !artifacts.some(
            (a) =>
              sameEvidenceRef(ref, a) && contractHash(a.content) === a.sha256,
          ),
      )
    )
      return false;
    const base = assessResearch(value.input, undefined, artifacts);
    return screeningResult(base, artifacts, proposal).sha256 === sha256;
  } catch {
    return false;
  }
}
