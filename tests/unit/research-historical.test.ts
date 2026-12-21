import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createExecutionRegistry } from '../../app/composition.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import { expect, it } from 'vitest';
import {
  artifactSchema,
  type Artifact,
} from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import { pairedResidualSchema } from '../../app/contracts/research-evidence.js';
import { replayPairs } from '../../app/capabilities/research/assessment/checker.js';
import {
  importPublishedPhysicalEffect,
  exactEvidenceRef as ref,
} from '../../app/capabilities/damage-evidence-review/science.js';
import {
  assessResearch,
  verifyResearch,
  type AssessmentInput,
} from '../../app/capabilities/research/assessment.js';
import {
  draft,
  proposalDraft,
} from '../../app/capabilities/research/assessment/draft.js';
import {
  panelDecision,
  panelResult,
  requiredPanel,
} from '../../app/capabilities/research/assessment/panel.js';

// Contract tests only. The local test authority and quantities below are fictional.
const now = Date.parse('2026-12-15T04:00:00Z');
const request: AssessmentInput = {
  category: 'mortality',
  mode: 'live',
  now,
  deadline: now + 300000,
  evidenceFingerprint: 'test',
  question:
    'How could Malaysia reduce deaths from haze in September 2015 by at least 10%?',
  targetPercent: 10,
  caseCount: 100,
  tolerancePercent: 10,
  maxIterations: 10,
  settingsRevision: 1,
};
function record(
  content: unknown,
  producer: 'user' | 'service' | 'assignment' = 'user',
): Artifact {
  return artifactSchema.parse({
    schema_version: 'haze.artifact.v3',
    kind: 'source.import',
    producer: { kind: producer, id: 'software-test' },
    identity: { workspace: 'test', principal: 'test' },
    id: randomUUID(),
    version: 1,
    content,
    dependencies: [],
    created_at: '2026-12-12T00:00:00Z',
    sha256: contractHash(content),
    evidence_origin: producer === 'user' ? 'user_supplied' : 'derived',
  });
}
const scope = {
  geography: {
    country_code: 'MY',
    level: 'country',
    code_system: 'ISO-3166-1',
    code: 'MY',
    boundary_version: '2015',
  },
  occurrence_period: { start: '2015-09-01', end: '2015-09-30' },
  population: 'all residents',
  endpoint: 'mortality',
  unit: 'expected_deaths',
  attribution_basis: 'published_haze',
  exposure_duration: 'September 2015',
  comparison_scenario: 'no-haze',
};
function reviewed(quantity = 250, save: typeof record = record) {
  const original = save(
    'Original software test row for Malaysia, September 2015.',
  );
  const published = save({
    schema_version: 'haze.damage.published-effect.v1',
    effect_id: 'mortality',
    quantity,
    applicability: scope,
    source_refs: [ref(original)],
    source_locator: 'Table 1',
  });
  const invocation = {
    schema_version: 'haze.damage.method-invocation.v1',
    method_id: 'damage.published-physical-effect.v1',
    method_version: '1',
    applicability: scope,
    inputs: [ref(published), ref(original)],
    source_location: { artifact: ref(published), locator: 'Table 1' },
    parameters: { effect_id: 'mortality' },
    uncertainty: { interpretation: 'not_quantified', basis: 'Test only' },
  };
  const output = save(
    importPublishedPhysicalEffect(invocation, [published, original]),
    'service',
  );
  const decision = save({
    schema_version: 'haze.damage.scientific-review.v1',
    reviewed_output: ref(output),
    reviewed_inputs: invocation.inputs,
    method_id: invocation.method_id,
    method_version: '1',
    applicability: scope,
    verdict: 'applicable',
    expert: {
      name: 'Contract test',
      qualification: 'Test only',
      decision_basis: 'Exercise only',
    },
    decided_at: '2026-12-13T00:00:00Z',
    expires_at: '2027-01-01T00:00:00Z',
    limitations: ['Test only'],
    unresolved_questions: [],
  });
  return {
    original,
    published,
    output,
    decision,
    all: [original, published, output, decision],
  };
}
function evaluate(
  artifacts: Artifact[],
  changes: Partial<AssessmentInput> = {},
) {
  return assessResearch(
    { ...request, evidence: artifacts.map(ref), ...changes },
    undefined,
    artifacts,
  );
}
it('imports and independently reconstructs an applicable current published baseline without inventing a proposal', () => {
  const { all, decision } = reviewed();
  const result = evaluate(all);
  expect(result).toMatchObject({
    synthetic: false,
    baseline: '250',
    unit: 'expected_deaths',
    account: { published: '250', computed: null, geography: 'MY' },
    candidates: [],
    highestPotential: [],
    status: 'gap',
    scientificallyQualified: false,
  });
  expect(result.gaps.join(' ')).not.toMatch(/match a published estimate/i);
  expect(result.gaps.join(' ')).toMatch(/intervention/i);
  expect(result.sources.find((s) => s.id === decision.id)?.validated).toBe(
    true,
  );
  expect(verifyResearch(result, 'test', all)).toBe(true);
  expect(verifyResearch(result, 'test', all.slice(1))).toBe(false);
  expect(evaluate(reviewed(212).all).baseline).toBe('212');
});
it('keeps expiry, synthetic ancestry, missing originals, wrong scope and dissent out of the current baseline', () => {
  const { all, original, published, output, decision } = reviewed();
  for (const changed of [
    all.slice(0, -1),
    all.slice(1),
    [
      original,
      published,
      output,
      { ...decision, producer: { kind: 'assignment' as const, id: 'bot' } },
    ],
    [
      { ...original, evidence_origin: 'synthetic_fixture' as const },
      published,
      output,
      decision,
    ],
    [{ ...original, content: 'tampered' }, published, output, decision],
    [...all, record({ ...(decision.content as object), verdict: 'rejected' })],
  ])
    expect(evaluate(changed).baseline).toBeNull();
  for (const question of [
    'Malaysia deaths from haze in September 2016',
    'Ipoh mortality September 2015',
    'Malaysia deaths among children September 2015',
    'Malaysia fire-attributed deaths during September 2015',
    'Malaysia lost workdays September 2015',
  ])
    expect(evaluate(all, { question }).baseline).toBeNull();
  expect(
    evaluate(all, {
      now: Date.parse('2027-02-01T00:00:00Z'),
      deadline: Date.parse('2027-02-02T00:00:00Z'),
    }).baseline,
  ).toBeNull();
  expect(evaluate(all, { mode: 'replay' }).baseline).toBeNull();
});
it('holds conflicting independently reviewed published estimates rather than choosing the largest', () => {
  const result = evaluate([...reviewed().all, ...reviewed(120).all]);
  expect(result).toMatchObject({
    status: 'held',
    baseline: null,
    highestPotential: [],
  });
  expect(result.gaps.join(' ')).toMatch(/disagree|conflict/i);
});

it('resolves a disputed baseline only against the full retained set with a new reviewed reconciliation before the original deadline', () => {
  const a = reviewed(),
    b = reviewed(190);
  const disputed = [...a.all, ...b.all];
  const held = evaluate(disputed);
  const dispute = {
    objections: held.objections,
    rounds: held.rounds,
    deadline: held.deadline,
  };
  const correction = record({
    schema_version: 'haze.research.reconciliation.v1',
    method: 'adjudicate-estimates.v1',
    estimates: [ref(a.output), ref(b.output)],
    selected: ref(b.output),
    rationale:
      'The revised count corrects double counting of the original admissions.',
    shared_sources: 'The two test estimates cover the same population.',
  });
  const decision = record({
    schema_version: 'haze.research.method-decision.v1',
    subject: ref(correction),
    inputs: [ref(a.output), ref(b.output)],
    method: 'adjudicate-estimates.v1',
    verdict: 'applicable',
    decided_at: '2026-12-13T00:00:00Z',
    expires_at: '2026-12-28T00:00:00Z',
    expert: {
      name: 'Test only',
      qualification: 'Contract test',
      decision_basis: 'Checked the correction.',
    },
    unresolved_questions: [],
    limitations: ['Testing only.'],
  });
  const records = [...disputed, correction, decision];
  const firstReview = assessResearch(
    { ...request, objectionMinutes: 1, evidence: disputed.map(ref) },
    undefined,
    disputed,
    now + 90_000,
  );
  expect(firstReview.deadline).toBe(now + 150_000);
  const recheck = (reviewedAt: number) =>
    assessResearch(
      {
        ...request,
        now: now + 100_000,
        evidence: records.map(ref),
        dispute: { ...dispute, deadline: firstReview.deadline },
      },
      undefined,
      records,
      reviewedAt,
    );
  const timely = recheck(now + 149_999);
  expect(timely.baseline).toBe('190');
  expect(verifyResearch(timely, 'test', records)).toBe(true);
  expect(recheck(now + 150_000)).toMatchObject({
    baseline: null,
    deadline: firstReview.deadline,
    objections: [expect.objectContaining({ state: 'expired' })],
  });
  const result = evaluate(records, { dispute });
  expect(result).toMatchObject({
    baseline: '190',
    rounds: 1,
    deadline: held.deadline,
    objections: [expect.objectContaining({ state: 'resolved' })],
    account: { published: '190' },
    historical: { expiresAt: '2026-12-28T00:00:00.000Z' },
  });
  expect(verifyResearch(result, 'test', records)).toBe(true);
  expect(
    result.history.find((s) => /reconcile/i.test(s.action))?.result,
  ).toContain('250');
  for (const incomplete of [
    records.slice(0, -1),
    [...b.all, correction, decision],
    [...records, ...reviewed(240).all],
  ]) {
    expect(evaluate(incomplete, { dispute }).baseline).toBeNull();
  }
  expect(
    evaluate(records, {
      dispute,
      now: held.deadline!,
      deadline: held.deadline! + 60000,
    }).baseline,
  ).toBeNull();
});
function intervention(
  baseline: Artifact,
  source: Artifact,
  changes: Record<string, unknown> = {},
  save: typeof record = record,
) {
  const study = save({
    schema_version: 'haze.research.intervention-study.v1',
    method: 'matched-uptake.v1',
    baseline: ref(baseline),
    applicability: scope,
    source_refs: [ref(source)],
    source_locator: 'Table 2, tests only',
    id: 'transport',
    name: 'Shuttle service',
    category: 'transport',
    action: 'Offer enclosed transport on affected days.',
    owner: 'Transport office',
    trigger: 'Before a work shift',
    approvals: ['Route approval'],
    dependencies: ['Capacity'],
    constraints: ['Maximum seats'],
    adverseEffects: ['Longer commutes'],
    costMYR: '500',
    priceYear: 2015,
    reach: '0.8',
    ...(changes.method === 'paired-residuals.v1' ? {} : { effect: '0.5' }),
    uptake: '0.5',
    minUptake: '0.1',
    maxUptake: '0.6',
    ...changes,
  });
  const decision = save({
    schema_version: 'haze.research.method-decision.v1',
    subject: ref(study),
    inputs: [ref(baseline), ref(source)],
    method: changes.method ?? 'matched-uptake.v1',
    verdict: 'applicable',
    decided_at: '2026-10-01T00:00:00Z',
    expires_at: '2027-01-01T00:00:00Z',
    expert: {
      name: 'Test only',
      qualification: 'Software exercise',
      decision_basis: 'Test only',
    },
    unresolved_questions: [],
    limitations: ['Test only'],
  });
  return [study, decision];
}
it('retains each intervention bound to an agreeing current estimate in either retrieval order', () => {
  const a = reviewed(),
    b = reviewed();
  const first = intervention(a.output, a.original);
  const second = intervention(b.output, b.original, { id: 'ventilation' });
  for (const inputs of [
    [...a.all, ...b.all],
    [...b.all, ...a.all],
  ]) {
    const result = evaluate([...inputs, ...first, ...second]);
    expect(result.candidates.map((c) => c.id)).toEqual([
      'transport',
      'ventilation',
    ]);
  }
});
it('derives a new candidate and matched cases from reviewed intervention evidence and recomputes after revision', () => {
  const { all, output, original } = reviewed();
  const study = intervention(output, original);
  const result = evaluate([...all, ...study]);
  expect(result.candidates).toHaveLength(1);
  expect(result.candidates[0]).toMatchObject({
    id: 'transport',
    remaining: '200',
    avoided: '50',
    centralPercent: 20,
    passes: 70,
    robust: false,
  });
  expect(result.candidates[0]?.cases).toHaveLength(100);
  expect(verifyResearch(result, 'test', [...all, ...study])).toBe(true);
  const revised = evaluate([
    ...all,
    ...intervention(output, original, { effect: '0.25' }),
  ]);
  expect(revised.candidates[0]).toMatchObject({
    remaining: '225',
    centralPercent: 10,
    centralMet: true,
  });
  expect(evaluate([...all, study[0]!]).highestPotential).toEqual([]);
  expect(
    evaluate([...all, ...study], { budgetMYR: 100 }).highestPotential,
  ).toEqual([]);
  expect(
    evaluate([...all, ...study], {
      question: 'Malaysia mortality from haze September 2016',
    }).candidates,
  ).toEqual([]);
});

it('respects normalized strict thresholds in reviewed uptake and paired studies', () => {
  const { all, output, original } = reviewed();
  const evidence = [
    ...all,
    ...intervention(output, original),
    ...intervention(output, original, {
      id: 'pair',
      method: 'paired-residuals.v1',
      category: 'joint',
      overlap: 'Joint study controls for repeated participants',
      remaining: '200',
      cases: [
        { id: 'grid-1', readiness: '0', usual: '250', remaining: '200' },
        { id: 'grid-2', readiness: '0.5', usual: '250', remaining: '199' },
      ],
    }),
  ];
  const question = request.question.replace(
    'at least 10%',
    'over ２０％ within ＭＹＲ ２，０１５',
  );
  const result = evaluate(evidence, { question, caseCount: 2 });
  expect(result.input.budgetMYR).toBe(2015);
  expect(result.targetPercent).toBe(20);
  expect(result.candidates).toHaveLength(2);
  for (const candidate of result.candidates) {
    expect(candidate.centralMet).toBe(false);
    expect(candidate.gaps).toEqual([]);
  }
  expect(result.candidates.find(({ id }) => id === 'pair')).toMatchObject({
    passes: 1,
    misses: 1,
    robust: false,
  });
  expect(verifyResearch(result, 'test', evidence)).toBe(true);
});

it('never silently falls back to the minimum target or an unlimited budget on impossible constraints', () => {
  const { all, output, original } = reviewed();
  const evidence = [...all, ...intervention(output, original)];
  for (const question of [
    'How could Malaysia reduce deaths from haze in September 2015 by at least 115%?',
    'How could Malaysia reduce deaths from haze in September 2015 under MYR 0?',
    'How could Malaysia reduce deaths from haze in September 2015 under MYR 99999999999999999?',
  ]) {
    const result = evaluate(evidence, { question });
    expect(result.candidates).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/target|budget/);
  }
});

it('ranks only the reviewed joint residuals against the common panel grid', () => {
  const { all, output, original } = reviewed();
  const pair = {
    method: 'paired-residuals.v1',
    category: 'JOINT',
    overlap: 'The linked records count each worker once across both actions.',
    remaining: '180',
    cases: [
      { id: 'grid-1', readiness: '0', usual: '250', remaining: '200' },
      { id: 'grid-2', readiness: '0.5', usual: '250', remaining: '180' },
    ],
  };
  const paired = intervention(output, original, { ...pair, id: 'paired' });
  const inputs = [
    ...all,
    ...intervention(output, original, {
      id: 'bundle',
      category: 'Joint',
      minUptake: '0.4',
      effect: '1',
    }),
    ...intervention(output, original),
    ...paired,
    ...intervention(output, original, {
      ...pair,
      id: 'missing',
      remaining: '100',
      cases: [pair.cases[0]],
    }),
  ];
  const { records, value, proposal } = reviewPanel(inputs, { caseCount: 2 });
  const result = panelResult(value, records, proposal);
  expect(result.candidates).toMatchObject([
    { id: 'bundle', remaining: null, centralMet: null },
    { id: 'transport', remaining: '200', independentlyChecked: true },
    { id: 'paired', remaining: '180', independentlyChecked: true },
    { id: 'missing', unresolved: 1, independentlyChecked: false },
  ]);
  expect(result.highestPotential).toEqual(['paired']);
  expect(result.mostRobust).toEqual(['paired']);
  expect(result.gaps.join(' ')).toMatch(/joint.*overlap/i);
  expect(verifyResearch(result, 'test', records)).toBe(true);
  const study = pairedResidualSchema.parse(paired[0]!.content);
  const candidate = result.candidates[2]!;
  for (const mismatch of [
    { id: 'another-study' },
    { overlap: 'TBD' },
    { overlap: 'No correction for overlap' },
    { overlap: 'Overlap adjustment still needed' },
  ]) {
    expect(
      replayPairs(result.input, '250', { ...study, ...mismatch }, candidate),
    ).toBe(false);
  }
});

it('requests the missing joint evidence instead of scoring partial studies', () => {
  const { all, output, original } = reviewed();
  for (const missing of [
    { overlap: '' },
    { remaining: null },
    { cases: null },
  ]) {
    const study = intervention(output, original, {
      method: 'paired-residuals.v1',
      category: 'Joint',
      overlap: 'Disjoint cohorts',
      remaining: '150',
      cases: [{ id: 'grid-1', readiness: '0', usual: '250', remaining: '180' }],
      ...missing,
    });
    const result = evaluate([...all, ...study], { caseCount: 1 });
    expect(result.candidates).toEqual([]);
    expect(result.gaps.join(' ')).toMatch(/overlap.*residuals/i);
  }
});

it('requires matched joint residuals and never fills in missing or duplicate rows', () => {
  const { all, output, original } = reviewed();
  const cases = [
    { id: 'grid-1', readiness: '0', usual: '250', remaining: '260' },
    { id: 'grid-2', readiness: '0.5', usual: '250', remaining: '210' },
  ];
  const pair = (
    rows: typeof cases,
    overlap = 'Joint study controls for repeated participants',
  ) =>
    evaluate(
      [
        ...all,
        ...intervention(output, original, {
          method: 'paired-residuals.v1',
          category: 'jOiNt',
          overlap,
          remaining: '220',
          cases: rows,
        }),
      ],
      { caseCount: 2 },
    );
  const result = pair(cases);
  expect(result.candidates[0]).toMatchObject({
    centralPercent: 12,
    passes: 1,
    misses: 1,
    unresolved: 0,
    worstPercent: -4,
    robust: false,
    avoided: '30',
  });
  expect(
    pair([cases[0]!, cases[0]!]).candidates[0]?.unresolved,
  ).toBeGreaterThan(0);
  expect(
    pair([{ ...cases[0]!, usual: '230' }, cases[1]!]).candidates[0]?.unresolved,
  ).toBe(1);
  expect(pair([cases[0]!]).candidates[0]?.robust).toBe(false);
  expect(pair(cases, '').candidates).toEqual([]);
  for (const missing of [
    'Unknown',
    'TBD',
    'No overlap data',
    'No correction for overlap',
    'No overlap correction was made',
    'No overlap analysis was conducted',
    'No overlap study available',
    'Overlap adjustment still needed',
    'Adjustment for overlap required',
    'Overlap was not accounted for',
    'See source',
  ]) {
    const unsupported = pair(cases, missing);
    expect(unsupported.candidates, missing).toEqual([]);
    expect(unsupported.gaps.join(' '), missing).toMatch(/overlap/i);
  }
  for (const documented of [
    'Disjoint cohorts',
    'No overlap between groups',
    'The joint study corrected for overlap using matched records.',
    'Overlap adjustment applied to linked worker records.',
  ]) {
    expect(pair(cases, documented).candidates[0]?.remaining, documented).toBe(
      '220',
    );
  }
});

it('does not reset a material dispute when a new task finds only one of the original estimates', () => {
  const { all } = reviewed();
  const result = evaluate([...all, ...reviewed(100).all], {
    objectionMinutes: 15,
  });
  expect(result.deadline).toBe(now + 900000);
  const dispute = {
    objections: result.objections,
    deadline: result.deadline,
    rounds: result.rounds,
  };
  const next = evaluate(all, { now: now + 60000, dispute, iterationsUsed: 1 });
  expect(next).toMatchObject({
    status: 'held',
    baseline: null,
    deadline: now + 900000,
  });
  expect(next.objections[0]?.state).toBe('open');
  const expired = evaluate(all, {
    now: now + 910000,
    deadline: now + 1200000,
    dispute,
    iterationsUsed: 1,
  });
  expect(expired).toMatchObject({ baseline: null, deadline: now + 900000 });
  expect(expired.objections[0]?.state).toBe('expired');
  expect(expired.followUp).toBeUndefined();
});

it('allows the independent route to account for the matched difference in two reviewed burdens', () => {
  const { all } = reviewed();
  const pair = record({
    schema_version: 'haze.research.attributable-contrast.v1',
    applicability: scope,
    observed: '500.5',
    counterfactual: '250.5',
    source_refs: [ref(all[0]!)],
    observed_locator: 'Table 1 row 1',
    reference_locator: 'Table 1 row 2',
    uncertainty: 'Matched point estimates only',
    method: 'paired-burdens.v1',
  });
  const decision = record({
    schema_version: 'haze.research.method-decision.v1',
    subject: ref(pair),
    inputs: [ref(all[0]!)],
    method: 'paired-burdens.v1',
    verdict: 'applicable',
    decided_at: '2026-10-01T00:00:00Z',
    expires_at: '2027-01-01T00:00:00Z',
    expert: {
      name: 'Test only',
      qualification: 'Software exercise',
      decision_basis: 'Test only',
    },
    unresolved_questions: [],
    limitations: ['Test only'],
  });
  expect(evaluate([all[0]!, pair, decision])).toMatchObject({
    baseline: '250',
    account: { computed: '250', published: null },
  });
  expect(evaluate([all[0]!, pair]).baseline).toBeNull();
  expect(evaluate([...all, pair, decision])).toMatchObject({
    baseline: '250',
    account: { computed: '250', published: '250', difference: '0' },
  });
  expect(
    evaluate([...reviewed(270).all, all[0]!, pair, decision]),
  ).toMatchObject({ status: 'held', baseline: null });
});

function participation(
  study: Artifact,
  save: typeof record = record,
  uptake = '0.5',
) {
  const source = save('Test follow-up survey of participants');
  const estimate = save({
    schema_version: 'haze.research.local-uptake.v1',
    method: 'local-uptake.v1',
    study: ref(study),
    applicability: scope,
    uptake,
    source_refs: [ref(source)],
    source_locator: 'Supplement 1',
  });
  const decision = save({
    schema_version: 'haze.research.method-decision.v1',
    subject: ref(estimate),
    inputs: [ref(study), ref(source)],
    method: 'local-uptake.v1',
    verdict: 'applicable',
    decided_at: '2026-12-13T00:00:00Z',
    expires_at: '2026-12-31T00:00:00Z',
    expert: {
      name: 'Test reviewer',
      qualification: 'Test only',
      decision_basis: 'Test only',
    },
    unresolved_questions: [],
    limitations: ['Test only'],
  });
  return [source, estimate, decision];
}
function reviewPanel(inputs: Artifact[], overrides: Partial<AssessmentInput>) {
  const value = evaluate(inputs, overrides);
  const task_id = randomUUID();
  const run_id = randomUUID();
  const issued = (
    kind: string,
    content: unknown,
    elapsed: number,
    parents: Artifact[],
  ) =>
    artifactSchema.parse({
      ...record(content, 'assignment'),
      kind,
      task_id,
      run_id,
      objective_revision: 1,
      assignment_id: randomUUID(),
      assignment_revision: 1,
      created_at: new Date(now + elapsed).toISOString(),
      dependencies: parents.map(ref),
    });
  const calculation = issued(
    'research.calculation',
    draft(value),
    70_000,
    inputs,
  );
  const proposal = issued(
    'research.proposals',
    proposalDraft(value, calculation),
    75_000,
    [calculation],
  );
  // Approvals arrive first. The last reviewer in the panel order objects
  // twenty seconds before the behaviour reviewer does.
  const votes = requiredPanel(request.category).map((area) =>
    issued(
      'research.domain-review',
      panelDecision(area, value, inputs, proposal),
      area === 'red-team' ? 90_000 : area === 'behaviour' ? 110_000 : 80_000,
      [proposal],
    ),
  );
  const records = [...inputs, calculation, proposal, ...votes];
  return { records, value, proposal, votes };
}

it('reviews operational facts against the episode for both methods and ranks the feasible alternative', () => {
  const { all, original, output } = reviewed();
  const ready = {
    availableCapacity: '8',
    requiredCapacity: '8',
    capacityUnit: 'vehicles',
    approval: 'granted',
    dependencies: 'ready',
    availableFrom: '2015-09-30',
  };
  const inputs = [
    ...all,
    ...intervention(output, original, { minUptake: '0.4', feasibility: ready }),
    ...[
      { availableCapacity: '0' },
      { availableCapacity: '7.99' },
      { approval: 'denied' },
      { dependencies: 'missing' },
      { availableFrom: '2015-10-01' },
    ].flatMap((change, i) =>
      intervention(output, original, {
        id: 'blocked-' + i,
        effect: '1',
        minUptake: '0.4',
        feasibility: { ...ready, ...change },
      }),
    ),
    ...intervention(output, original, {
      id: 'combined',
      method: 'paired-residuals.v1',
      category: 'joint',
      overlap: 'Joint study controls for repeated participants',
      remaining: '100',
      cases: [{ id: 'grid-1', readiness: '0', usual: '250', remaining: '100' }],
      constraints: ['Zero capacity'],
      feasibility: ready,
    }),
  ];
  const { records, value, proposal } = reviewPanel(inputs, { caseCount: 1 });
  const result = panelResult(value, records, proposal);
  expect(result.highestPotential).toEqual(['transport']);
  expect(result.mostRobust).toEqual(['transport']);
  expect(result.candidates).toHaveLength(7);
  expect(
    result.reviews.filter(
      (r) => r.reviewer === 'operations' && r.verdict === 'hold',
    ),
  ).toHaveLength(6);
  expect(
    result.candidates
      .slice(1)
      .every((c) => !c.independentlyChecked && c.gaps.length > 0),
  ).toBe(true);
  expect(verifyResearch(result, 'test', records)).toBe(true);
});

it('starts the shared minute at the first material panel vote and rejects a late confirmation on replay', () => {
  const { all, original, output } = reviewed();
  const study = intervention(output, original, { uptake: null });
  const inputs = [...all, ...study, ...participation(study[0]!)];
  const { records, value, proposal, votes } = reviewPanel(inputs, {
    objectionMinutes: 1,
  });
  const timely = panelResult(value, records, proposal, now + 149_999);
  expect(timely.deadline).toBe(now + 150_000);
  expect(timely.criticReviewedAt).toBe(now + 149_999);
  expect(timely.highestPotential).toEqual(['transport']);
  expect(timely.objections.every((o) => o.state === 'resolved')).toBe(true);
  const late = panelResult(value, records, proposal, now + 150_000);
  expect(late.deadline).toBe(now + 150_000);
  expect(late.highestPotential).toEqual([]);
  expect(late.objections.every((o) => o.state === 'expired')).toBe(true);
  expect(late.candidates[0]?.independentlyChecked).toBe(false);
  const legacy = panelResult(value, records, proposal);
  expect(legacy.deadline).toBe(now + 60_000);
  expect(legacy.highestPotential).toEqual(['transport']);
  for (const result of [timely, late, legacy])
    expect(verifyResearch(structuredClone(result), 'test', records)).toBe(true);
  const altered = records.map((r) =>
    r.id === votes.at(-1)!.id
      ? { ...r, created_at: new Date(now + 91_000).toISOString() }
      : r,
  );
  expect(verifyResearch(timely, 'test', altered)).toBe(false);
  expect(() => panelResult(value, records, proposal, now + 95_000)).toThrow(
    /timestamp/i,
  );
});
it('revises a missing uptake only with a current reviewed observation linked to the same study and within the investigation limit', () => {
  const { all, original, output } = reviewed();
  const [first, approval] = intervention(output, original, { uptake: null });
  const records = [...all, first!, approval!];
  const update = participation(first!);
  const result = evaluate([...records, ...update]);
  expect(result.previousProposals[0]).toMatchObject({
    version: 1,
    uptake: null,
    remaining: null,
  });
  expect(result.candidates[0]).toMatchObject({
    version: 2,
    uptake: '0.5',
    remaining: '200',
    independentlyChecked: false,
  });
  expect(result.highestPotential).toEqual([]);
  expect(result.candidates[0]!.claim).not.toBe(
    result.previousProposals[0]!.claim,
  );
  expect(result.historical?.expiresAt).toContain('2026-12-31');
  expect(
    result.history.some(
      (s) => s.sources.includes(update[1]!.id) && /uptake/i.test(s.action),
    ),
  ).toBe(true);
  for (const extra of [
    update.slice(0, -1),
    participation(first!, record, '0.8'),
    participation(intervention(output, original)[0]!),
    [...update, ...participation(first!, record, '0.4')],
  ])
    expect(
      evaluate([...records, ...extra]).candidates[0]?.remaining,
    ).toBeNull();
  expect(
    evaluate([...records, ...update], { maxIterations: 1 }).candidates[0]
      ?.remaining,
  ).toBeNull();
});
it.each(['baseline', 'interventions', 'over budget', 'revised'])(
  'reviews the exact %s through the registered live task plan',
  async (variant) => {
    const stateDirectory = await mkdtemp(join(tmpdir(), 'research-published-'));
    let originalDisclosed = false;
    const runtime = new TaskRuntime({
      mode: 'live',
      stateDirectory,
      env: {},
      registry: createExecutionRegistry({ mode: 'live', env: {} }),
      model: {
        selection: { provider: 'scripted', model: 'test' },
        complete(input) {
          if (
            JSON.stringify(input.context).includes('Original software test row')
          )
            originalDisclosed = true;
          return Promise.resolve(
            JSON.stringify(fixtureDecision(input.context as ManagerContext)),
          );
        },
      },
    });
    try {
      const save = (content: unknown) =>
        runtime.store.importArtifact(
          {
            schema_version: 'haze.artifact.import.v3',
            filename: 'evidence.json',
            media_type: 'application/json',
            content_base64: Buffer.from(JSON.stringify(content)).toString(
              'base64',
            ),
          },
          localTaskIdentity,
          randomUUID(),
        ).artifact;
      const { all, original, output } = reviewed(250, save);
      if (variant === 'revised') {
        const inputs = intervention(output, original, { uptake: null }, save);
        all.push(...inputs, ...participation(inputs[0]!, save));
      } else if (variant !== 'baseline')
        all.push(...intervention(output, original, {}, save));
      const { task_id } = runtime.admit(
        taskRequestSchema.parse({
          schema_version: 'haze.task.request.v3',
          objective: request.question,
          scope: {
            capability: 'damage-evidence-research',
            research: {
              ...request,
              ...(variant === 'over budget' ? { budgetMYR: 10 } : {}),
            },
          },
          context_refs: all.map(ref),
        }),
        'qualified-baseline',
      );
      let task = runtime.store.read(task_id, localTaskIdentity);
      for (
        let i = 0;
        i < 300 && ['queued', 'running'].includes(task.status);
        i++
      ) {
        await delay(30);
        task = runtime.store.read(task_id, localTaskIdentity);
      }
      expect(
        task.status,
        JSON.stringify(
          task.error ??
            task.assignments.map((a) => [a.definition_id, a.status, a.error]),
        ),
      ).toBe('completed');
      expect(task.result?.answer).toContain('250 expected_deaths');
      expect(originalDisclosed).toBe(false);
      if (variant === 'interventions' || variant === 'revised') {
        expect(task.result?.answer).toContain('Shuttle service');
        expect(task.result?.answer).toContain('70/100');
        expect(task.result?.answer).toContain('highest potential');
        const reviewers = task.assignments.filter((a) =>
          a.definition_id?.startsWith('research.domain.'),
        );
        expect(reviewers.map((a) => a.definition_id)).toEqual(
          expect.arrayContaining([
            'research.domain.epidemiology',
            'research.domain.statistics',
            'research.domain.red-team',
          ]),
        );
        expect(new Set(reviewers.map((a) => a.id)).size).toBeGreaterThanOrEqual(
          3,
        );
        expect(reviewers.every((a) => a.status === 'completed')).toBe(true);
        if (variant === 'revised') {
          const assessment = task.assignments
            .flatMap((a) => a.outputs)
            .map((r) => runtime.store.artifact(r.id, localTaskIdentity, r))
            .find((a) => a.kind === 'research.assessment')!;
          expect(assessment.content).toMatchObject({
            assessment: {
              rounds: 1,
              previousProposals: [expect.objectContaining({ version: 1 })],
              candidates: [
                expect.objectContaining({
                  version: 2,
                  independentlyChecked: true,
                }),
              ],
              objections: expect.arrayContaining([
                expect.objectContaining({
                  reviewer: 'behaviour',
                  version: 1,
                  state: 'resolved',
                }),
              ]) as unknown,
            },
          });
        }
      } else {
        expect(task.result?.answer).toMatch(
          variant === 'baseline' ? /intervention/i : /budget/i,
        );
        expect(task.result?.answer).not.toMatch(/highest potential/);
      }
      expect(task.result?.answer).not.toMatch(/Klang|most robust/);
      const checks = Object.fromEntries(
        (task.result?.review.checks ?? []).map((c) => [
          runtime.store.artifact(c.artifact.id, localTaskIdentity, c.artifact)
            .kind,
          c.verdict,
        ]),
      );
      expect(checks).toMatchObject({
        'research.calculation': 'supported',
        'research.proposals':
          variant === 'interventions' || variant === 'revised'
            ? 'supported'
            : 'needs_review',
      });
    } finally {
      await runtime.close();
      await rm(stateDirectory, { recursive: true, force: true });
    }
  },
);
