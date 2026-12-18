import { expect, it } from 'vitest';
import {
  assessResearch,
  type AssessmentInput,
} from '../../app/capabilities/research/assessment.js';
import {
  ambientEndpoint,
  phaseoutQuestion,
} from '../../app/capabilities/research/assessment/ambient-report.js';
import {
  invalidComparisonConstraints,
  researchConstraints,
} from '../../app/capabilities/research/assessment/constraints.js';
import { applicable } from '../../app/capabilities/research/assessment/historical.js';
import { peatlandQuestion } from '../../app/capabilities/research/assessment/peatland.js';
import type { DamageApplicability } from '../../app/contracts/damage-evidence-review.js';

const input: AssessmentInput = {
  question:
    'Choose the maximum damage reduction for workdays lost to haze in Klang in September 2019.',
  category: 'productivity',
  mode: 'fixture',
  now: 5000,
  deadline: 7205000,
  targetPercent: 10,
  tolerancePercent: 10,
  caseCount: 100,
  maxIterations: 10,
  settingsRevision: 1,
  evidenceFingerprint: 'optimisation',
};
const national: DamageApplicability = {
  geography: {
    country_code: 'MY',
    level: 'country',
    code_system: 'ISO-3166-1',
    code: 'MY',
    boundary_version: '2019',
  },
  occurrence_period: { start: '2019-09-01', end: '2019-09-30' },
  population: 'all residents',
  endpoint: 'mortality',
  unit: 'expected_deaths',
  attribution_basis: 'published_haze',
  exposure_duration: 'September 2019',
  comparison_scenario: 'no-haze',
};

it.each([
  'How could Malaysia have maximized damage reduction for health losses from haze in 2015?',
  'How could Malaysia have maximised damage reduction for health losses from haze in 2015?',
  'Maximize damage reduction for health losses from haze in Malaysia in 2015.',
  'Maximise damage reduction for health losses from haze in Malaysia in 2015.',
  'Choose the maximum damage reduction for health losses from haze in Malaysia in 2015.',
])('preserves the national health loss comparison for %s', (question) => {
  expect(peatlandQuestion(question, 'public_health')).toBe(true);
});

it('keeps the national exposure and global phaseout scopes distinct', () => {
  const q =
    'Maximise damage reduction for deaths from ambient PM2.5 in Malaysia in 2019.';
  expect(ambientEndpoint(q, 'mortality')).toBe('mortality');
  expect(phaseoutQuestion(q, 'mortality')).toBe(false);
  const phaseout = q + ' Under a global fossil fuel phaseout.';
  expect(phaseoutQuestion(phaseout, 'mortality')).toBe(true);
  expect(ambientEndpoint(phaseout, 'mortality')).toBeUndefined();
  for (const qualifier of [
    'in Klang',
    'in September',
    'among children',
    'under MYR 100',
    'for haze fires',
  ]) {
    expect(ambientEndpoint(q + ' ' + qualifier, 'mortality')).toBeUndefined();
    expect(phaseoutQuestion(phaseout + ' ' + qualifier, 'mortality')).toBe(
      false,
    );
  }
});

it('retains the budget, target and exact date in the matched historical study', () => {
  const question =
    'Choose the maximum damage reduction for haze deaths in Malaysia in September 2019 by at least 15.5%. Keep costs below MYR 1,000.10.';
  const matches = (text: string) =>
    applicable(
      { ...input, mode: 'live', category: 'mortality', question: text },
      national,
    );
  expect(matches(question)).toBe(true);
  expect(researchConstraints(question, 10)).toEqual({
    targetPercent: 15.5,
    budgetMYR: 1000.09,
  });
  expect(researchConstraints(question, 20).targetPercent).toBe(20);
  expect(matches(question.replace('September', 'August'))).toBe(false);
  expect(matches(question + ' For municipal employees.')).toBe(false);
  expect(invalidComparisonConstraints(question + ' Also require 40%.')).toBe(
    true,
  );
  expect(invalidComparisonConstraints(question + ' Or spend MYR 200.')).toBe(
    true,
  );
});

it('runs the existing comparison and preserves the original wording without assuming success or relaxing constraints', () => {
  const result = assessResearch(input);
  expect(result.input.question).toBe(input.question);
  expect(result.status).toBe('provisional');
  expect(result.highestPotential.length).toBeGreaterThan(0);
  expect(result.targetPercent).toBe(10);
  const constrained = assessResearch({
    ...input,
    question: input.question + ' Target 90% with a budget of MYR 1.',
  });
  expect(constrained.input.budgetMYR).toBe(1);
  expect(constrained.targetPercent).toBe(90);
  expect(constrained.highestPotential).toEqual([]);
  expect(constrained.mostRobust).toEqual([]);
  expect(
    assessResearch({
      ...input,
      question: input.question + ' For teachers only.',
    }).status,
  ).toBe('gap');
});

it.each([
  'Maximise damage reduction for health losses from haze in Klang in Malaysia in 2015.',
  'Maximise damage reduction for health losses from haze in Malaysia in September 2015.',
  'Maximise damage reduction for health losses from haze in Malaysia in 2015 under MYR 10.',
  'Maximise damage reduction for health from haze in Malaysia in 2015.',
  'Maximise damage reduction for health losses from haze in Malaysia in 2015 using unverified data.',
  'Do not maximise damage reduction for health losses from haze in Malaysia in 2015.',
  'Choose a maximum 20% reduction for health losses from haze in Malaysia in 2015.',
  'Maximise health costs from haze in Malaysia in 2015.',
])('does not discard unsupported intent or scope in %s', (question) => {
  expect(peatlandQuestion(question, 'public_health')).toBe(false);
});
