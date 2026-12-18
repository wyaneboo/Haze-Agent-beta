import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  artifactSchema,
  type Artifact,
} from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import {
  exactEvidenceRef as ref,
  importPublishedPhysicalEffect,
} from '../../app/capabilities/damage-evidence-review/science.js';
import { reviewedBaseline } from '../../app/capabilities/research/assessment/historical.js';
import {
  assessResearch,
  verifyResearch,
  type AssessmentInput,
} from '../../app/capabilities/research/assessment.js';

// All values, decisions and records in these contract tests are fictional.
function record(content: unknown, service = false): Artifact {
  return artifactSchema.parse({
    schema_version: 'haze.artifact.v3',
    kind: 'source.import',
    producer: { kind: service ? 'service' : 'user', id: 'test-only' },
    identity: { principal: 'test', workspace: 'test' },
    id: randomUUID(),
    version: 1,
    content,
    dependencies: [],
    sha256: contractHash(content),
    created_at: '2026-11-01T00:00:00Z',
    evidence_origin: service ? 'derived' : 'user_supplied',
  });
}
const period = { start: '2015-09-01', end: '2015-09-30' };
const applicability = {
  geography: {
    country_code: 'MY',
    level: 'country',
    code_system: 'ISO-3166-1',
    code: 'MY',
    boundary_version: '2015',
  },
  occurrence_period: period,
  population: 'all residents',
  endpoint: 'hospital_admissions',
  unit: 'admissions',
  attribution_basis: 'published_haze',
  exposure_duration: 'September 2015',
  comparison_scenario: 'no-haze',
};
const expert = {
  verdict: 'applicable',
  expert: {
    name: 'Test only',
    qualification: 'Contract test',
    decision_basis: 'Exercise only',
  },
  decided_at: '2026-11-10T00:00:00Z',
  expires_at: '2027-01-01T00:00:00Z',
  limitations: ['Test only'],
  unresolved_questions: [],
};
const now = Date.parse('2026-12-15T00:00:00Z');
function setup(
  financial = false,
  change: (inputs: ReturnType<typeof account>) => void = () => {},
) {
  const original = record('Test original for hospital admissions.');
  const published = record({
    schema_version: 'haze.damage.published-effect.v1',
    effect_id: 'admissions',
    quantity: 250,
    applicability,
    source_refs: [ref(original)],
    source_locator: 'Table 1',
  });
  const invocation = {
    schema_version: 'haze.damage.method-invocation.v1',
    method_id: 'damage.published-physical-effect.v1',
    method_version: '1',
    applicability,
    inputs: [ref(published), ref(original)],
    source_location: { artifact: ref(published), locator: 'Table 1' },
    parameters: { effect_id: 'admissions' },
    uncertainty: { interpretation: 'not_quantified', basis: 'Test only' },
  };
  const output = record(
    importPublishedPhysicalEffect(invocation, [published, original]),
    true,
  );
  const approval = record({
    schema_version: 'haze.damage.scientific-review.v1',
    ...expert,
    reviewed_output: ref(output),
    reviewed_inputs: invocation.inputs,
    method_id: invocation.method_id,
    method_version: '1',
    applicability,
  });
  const cost = record(
    'Test admission cost including proportionality and provider financing.',
  );
  const inputs = account(original, cost, output, approval);
  change(inputs);
  const saved = record(inputs);
  const method = financial ? 'financial-incidence.v1' : 'social-welfare.v1';
  const valuation = record({
    schema_version: 'haze.research.valuation.v1',
    method,
    baseline: ref(output),
    account_inputs: ref(saved),
    source_refs: [ref(cost)],
    basis: 'Test cost per admission',
    source_locator: 'Table 2',
    proportionality: {
      supported: true,
      source: ref(cost),
      locator: 'Table 3',
      rationale: 'Constant marginal cost in the study.',
    },
  });
  const decision = record({
    schema_version: 'haze.research.method-decision.v1',
    ...expert,
    expires_at: '2026-12-31T00:00:00Z',
    subject: ref(valuation),
    method,
    inputs: [ref(output), ref(saved), ref(cost)],
  });
  const records = [
    original,
    published,
    output,
    approval,
    cost,
    saved,
    valuation,
    decision,
  ];
  const input: AssessmentInput = {
    mode: 'live',
    now,
    deadline: now + 300000,
    caseCount: 10,
    maxIterations: 10,
    settingsRevision: 1,
    targetPercent: 10,
    tolerancePercent: 10,
    evidenceFingerprint: 'test',
    category: financial ? 'financial_losses' : 'social_welfare',
    question:
      'Estimate ' +
      (financial ? 'financial losses' : 'social welfare losses') +
      ' from haze hospital admissions in Malaysia in September 2015.',
    evidence: records.map(ref),
  };
  return { input, records, cost, decision, valuation, output, saved };
}
function account(
  original: Artifact,
  cost: Artifact,
  output: Artifact,
  approval: Artifact,
) {
  const money = { currency: 'MYR', price_year: 2015 };
  const terms = { ...money, valuation_date: '2015-09-30' };
  const row = {
    endpoint_id: applicability.endpoint,
    geography: 'Malaysia',
    population_stratum: applicability.population,
    status: 'available',
    origin: 'imported',
  };
  const scope = {
    schema_version: 'haze.damage.scope.v1',
    account_id: 'admissions',
    event_id: 'test',
    intended_use: 'Test only',
    source_scope: 'Test',
    smoke_boundary: 'Test',
    source_fire_boundary: 'Test',
    countries: ['Malaysia'],
    social_boundary_members: ['payer', 'provider'],
    population: applicability.population,
    emissions_period: period,
    effect_period: period,
    ...terms,
    endpoints: [applicability.endpoint],
    historical_scenario_id: 'historical',
    baseline_scenario_id: applicability.comparison_scenario,
    approved_method_ids: [
      'damage.imported-quantity.v1',
      'damage.declared-unit-value.v1',
      'damage.accounting.v1',
    ],
    reporting: {
      schema_version: 'haze.damage.reporting.v2',
      reporting_type: 'historical_account',
      applicability,
      assumptions: [],
      scientific_bindings: [
        { method_output: ref(output), expert_review: ref(approval) },
      ],
    },
  };
  const payment = {
    entry_id: 'payment',
    effect_id: 'admissions',
    transaction_id: 'pay',
    payer: 'payer',
    recipient: 'provider',
    payer_in_boundary: true,
    recipient_in_boundary: true,
    amount: 2500,
    ...money,
    financing_type: 'resource_financing',
    source_refs: [ref(cost)],
  };
  return {
    schema_version: 'haze.damage.inputs.v1',
    scope,
    source_refs: [ref(original), ref(cost)],
    manifest: [],
    limitations: [],
    effects: [
      {
        ...row,
        effect_id: 'admissions',
        scenario_id: 'historical',
        baseline_id: applicability.comparison_scenario,
        geography_id: applicability.geography,
        period,
        quantity: 250,
        unit: applicability.unit,
        causal_method: 'Test',
        applicability: 'Test',
        uncertainty: { interpretation: 'not_quantified', basis: 'Test' },
        accounting_lens: 'social_welfare',
        overlap_group: 'episode',
        included: true,
        unit_value_id: 'fee',
        source_refs: [ref(original)],
      },
    ],
    coverage: [{ ...row, monetary_inclusion: true, reason: 'Test' }],
    unit_values: [
      {
        unit_value_id: 'fee',
        method_id: 'damage.declared-unit-value.v1',
        method_version: '1',
        compatible_unit: applicability.unit,
        amount: 10,
        ...terms,
        horizon: period,
        transfer_assumptions: 'None',
        discount_assumptions: 'None',
        included_components: ['care'],
        applicability: 'Test',
        source_refs: [ref(cost)],
      },
    ],
    incidence: [
      payment,
      {
        ...payment,
        entry_id: 'transfer',
        transaction_id: 'internal',
        financing_type: 'transfer',
        amount: 300,
      },
    ],
    scenarios: [
      {
        scenario_id: 'historical',
        kind: 'historical',
        comparator_id: applicability.comparison_scenario,
        description: 'Test',
        effectiveness: 'None',
        adoption: 'None',
        maintenance: 'None',
        durability: 'None',
        displacement: 'None',
        costs_and_adverse_effects: 'None',
      },
    ],
  };
}

it.each([true, false])(
  'keeps one declared monetary view with physical baseline and exact sources (financial=%s)',
  (financial) => {
    const { input, records, cost } = setup(financial);
    const { accepted } = reviewedBaseline(input, records);
    expect(accepted).toMatchObject({
      baseline: '250',
      expiresAt: '2026-12-31T00:00:00.000Z',
      scope: applicability,
      valuation: {
        view: financial ? 'financial_loss' : 'social_welfare',
        currency: 'MYR',
        priceYear: 2015,
        period,
        valuationDate: period.end,
        physical: '250',
        amount: '2500',
        unit: 'admissions',
        endpoint: 'hospital_admissions',
        proportional: true,
      },
    });
    expect(accepted?.sourceIds).toContain(cost.id);
    const assessment = assessResearch(input, undefined, records);
    expect(assessment).toMatchObject({
      baseline: '2500',
      unit: 'MYR',
      account: { physical: '250', unit: 'admissions' },
      scientificallyQualified: false,
    });
    expect(verifyResearch(assessment, 'test', records)).toBe(true);
    expect(
      verifyResearch(
        assessment,
        'test',
        records.filter((r) => r.id !== cost.id),
      ),
    ).toBe(false);
  },
);

const changes: [string, (inputs: ReturnType<typeof account>) => void][] = [
  [
    'unqualified currency',
    (a) => {
      a.scope.currency = 'USD';
    },
  ],
  [
    'wrong valuation date',
    (a) => {
      a.unit_values[0]!.valuation_date = '2015-09-01';
    },
  ],
  [
    'wrong valuation period',
    (a) => {
      a.unit_values[0]!.horizon = { ...period, end: '2015-09-29' };
    },
  ],
  [
    'wrong physical unit',
    (a) => {
      a.unit_values[0]!.compatible_unit = 'deaths';
    },
  ],
  [
    'different historical quantity',
    (a) => {
      a.effects[0]!.quantity = 255;
    },
  ],
  [
    'wrong endpoint',
    (a) => {
      a.scope.endpoints = ['deaths'];
    },
  ],
  [
    'conflicting reporting type',
    (a) => {
      a.scope.reporting.reporting_type = 'achieved_reduction';
    },
  ],
  [
    'different price year throughout',
    (a) => {
      a.scope.price_year = 2016;
      a.scope.valuation_date = '2016-09-30';
      Object.assign(a.unit_values[0]!, {
        price_year: 2016,
        valuation_date: '2016-09-30',
      });
      for (const item of a.incidence) item.price_year = 2016;
    },
  ],
  [
    'excluded coverage',
    (a) => {
      a.coverage[0]!.monetary_inclusion = false;
    },
  ],
  [
    'synthetic input',
    (a) => {
      a.effects[0]!.origin = 'synthetic';
    },
  ],
  [
    'doubled valuation component',
    (a) => {
      a.unit_values[0]!.included_components.push('care');
    },
  ],
  [
    'duplicate transfer identifier',
    (a) => {
      a.incidence[1]!.transaction_id = 'pay';
    },
  ],
  [
    'inexact resource financing',
    (a) => {
      a.incidence[0]!.amount = 2500.00000001;
    },
  ],
  [
    'no financing',
    (a) => {
      a.incidence.splice(0, 1);
    },
  ],
  [
    'overlap',
    (a) => {
      a.effects.push({ ...a.effects[0]!, effect_id: 'overlap' });
    },
  ],
  [
    'unreconciled transfer outside boundary',
    (a) => {
      a.incidence[1]!.recipient = 'other';
      a.incidence[1]!.recipient_in_boundary = false;
    },
  ],
];
it.each(changes)(
  'preserves physical baseline while withholding the valuation for %s',
  (_, change) => {
    const { input, records } = setup(true, change);
    const result = reviewedBaseline(input, records);
    expect(result.accepted?.baseline).toBe('250');
    expect(result.accepted?.valuation).toBeUndefined();
    expect(result.issues.join(' ')).toMatch(/valuation|monetary/i);
  },
);

it('requires a current expert decision and all original inputs for this exact valuation', () => {
  const { input, records, decision, cost, valuation } = setup();
  const dissent = record({
    ...(decision.content as object),
    verdict: 'rejected',
  });
  const cases = [
    records.slice(0, -1),
    [...records, dissent],
    [...records, record(valuation.content)],
    [
      ...records.slice(0, -1),
      { ...decision, producer: { kind: 'assignment' as const, id: 'bot' } },
    ],
    records.filter((a) => a.id !== cost.id),
    records.map((a) => (a.id === cost.id ? { ...a, content: 'altered' } : a)),
    records.map((a) =>
      a.id === cost.id
        ? { ...a, evidence_origin: 'synthetic_fixture' as const }
        : a,
    ),
  ];
  for (const artifacts of cases)
    expect(
      reviewedBaseline(input, artifacts).accepted?.valuation,
    ).toBeUndefined();
  expect(
    reviewedBaseline(
      { ...input, now: Date.parse('2026-12-31T00:00:00Z') },
      records,
    ).accepted?.valuation,
  ).toBeUndefined();
  const noValue = assessResearch(
    { ...input, evidence: records.slice(0, -1).map(ref) },
    undefined,
    records.slice(0, -1),
  );
  expect(noValue).toMatchObject({
    baseline: null,
    account: { physical: '250' },
    candidates: [],
    highestPotential: [],
  });
});

it('keeps a historical valuation separate from support for a proportional intervention', () => {
  const { input, records, decision, valuation } = setup(false, (a) => {
    a.incidence = [];
  });
  const basis = record({
    ...(valuation.content as object),
    proportionality: { supported: false },
  });
  const approved = record({
    ...(decision.content as object),
    subject: ref(basis),
  });
  const retained = [...records.slice(0, -2), basis, approved];
  expect(reviewedBaseline(input, retained).accepted?.valuation).toMatchObject({
    amount: '2500',
    proportional: false,
  });
  const foreign = record({
    ...(valuation.content as object),
    proportionality: {
      supported: true,
      source: ref(record('Other study')),
      locator: 'Other study',
      rationale: 'Unrelated test',
    },
  });
  const unbound = [
    ...records.slice(0, -2),
    foreign,
    record({ ...(decision.content as object), subject: ref(foreign) }),
  ];
  expect(reviewedBaseline(input, unbound).accepted?.valuation).toBeUndefined();
});

it.each([
  'websearch.capture',
  'research.acquisition',
  'damage.evidence.capture',
  'research.proposals',
  'assignment.summary',
])('never uses %s as an unvalidated numerical original', (kind) => {
  const { input, records } = setup();
  const question = 'Malaysia haze hospital admissions in September 2015';
  const physical = { ...input, category: 'public_health', question };
  expect(reviewedBaseline(physical, records).accepted?.baseline).toBe('250');
  const replaced = records.map((a, i) => (i === 0 ? { ...a, kind } : a));
  expect(reviewedBaseline(physical, replaced).accepted).toBeUndefined();
});

it('uses specifically typed imported evidence and rejects logs disguised as user evidence', () => {
  const { input, records } = setup();
  const physical = {
    ...input,
    category: 'public_health',
    question: 'Malaysia haze hospital admissions in September 2015',
  };
  const kinds = [
    'damage.original-evidence',
    'damage.published-effect',
    'damage.method-output',
    'damage.scientific-review',
  ];
  const typed = records.map((a, i) => ({ ...a, kind: kinds[i] ?? a.kind }));
  expect(reviewedBaseline(physical, typed).accepted?.baseline).toBe('250');
  const log = record({
    schema_version: 'haze.research.acquisition.v1',
    steps: [],
  });
  const tainted = records.map((a, i) =>
    i === 0 ? { ...a, dependencies: [ref(log)] } : a,
  );
  expect(
    reviewedBaseline(physical, [...tainted, log]).accepted,
  ).toBeUndefined();
});

it('uses the monetary amount for a separately supported proportional study and verifies the exact account again', () => {
  const { input, records, output, cost, valuation, decision } = setup(true);
  const study = record({
    schema_version: 'haze.research.intervention-study.v1',
    method: 'matched-uptake.v1',
    baseline: ref(output),
    applicability,
    source_refs: [ref(cost)],
    source_locator: 'Table 4, tests only',
    id: 'shuttle',
    name: 'Transport',
    category: 'transport',
    action: 'Offer enclosed transport',
    owner: 'Office',
    trigger: 'Before a shift',
    approvals: ['Route approval'],
    dependencies: ['Capacity'],
    constraints: ['Seats'],
    adverseEffects: ['Longer commutes'],
    costMYR: '500',
    priceYear: 2015,
    reach: '0.8',
    effect: '0.5',
    uptake: '0.5',
    minUptake: '0.1',
    maxUptake: '0.6',
  });
  const approval = record({
    schema_version: 'haze.research.method-decision.v1',
    ...expert,
    subject: ref(study),
    method: 'matched-uptake.v1',
    inputs: [ref(output), ref(cost)],
  });
  const all = [...records, study, approval];
  const result = assessResearch(
    { ...input, evidence: all.map(ref) },
    undefined,
    all,
  );
  expect(result).toMatchObject({
    account: { physical: '250' },
    baseline: '2500',
    unit: 'MYR',
    candidates: [{ remaining: '2000', avoided: '500', centralPercent: 20 }],
  });
  expect(verifyResearch(result, 'test', all)).toBe(true);
  const historicalOnly = record({
    ...(valuation.content as object),
    proportionality: { supported: false },
  });
  const historicalDecision = record({
    ...(decision.content as object),
    subject: ref(historicalOnly),
  });
  const unscaled = [
    ...records.slice(0, -2),
    historicalOnly,
    historicalDecision,
    study,
    approval,
  ];
  expect(
    assessResearch(
      { ...input, evidence: unscaled.map(ref) },
      undefined,
      unscaled,
    ),
  ).toMatchObject({
    baseline: '2500',
    candidates: [],
    highestPotential: [],
  });
});

it('does not reclassify a reviewed resource payment as lost income or social welfare', () => {
  const { input, records } = setup(true);
  for (const category of ['income losses', 'social welfare losses']) {
    const request = {
      ...input,
      category:
        category === 'income losses' ? 'financial_losses' : 'social_welfare',
      question: input.question.replace('financial losses', category),
    };
    expect(
      reviewedBaseline(request, records).accepted?.valuation,
    ).toBeUndefined();
  }
});

it('detects any financing discrepancy even if floating point checks consider it negligible', () => {
  const { input, records } = setup(false, (a) => {
    a.incidence[0]!.amount = 2500.00000001;
  });
  expect(reviewedBaseline(input, records).accepted?.valuation).toBeUndefined();
});
