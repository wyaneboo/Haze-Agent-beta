import { expect, it } from 'vitest';
import type { DamageApplicability } from '../../app/contracts/damage-evidence-review.js';
import { applicable } from '../../app/capabilities/research/assessment/historical.js';
import { historicalPeriod } from '../../app/capabilities/research/assessment/materials.js';
import { topics } from '../../app/capabilities/research/policy.js';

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

function matches(
  question: string,
  edits: Partial<DamageApplicability> = {},
  category = 'mortality',
) {
  return applicable(
    {
      question,
      category,
      mode: 'live',
      now: 1,
      deadline: 2,
      settingsRevision: 1,
      targetPercent: 10,
      caseCount: 100,
      tolerancePercent: 10,
      maxIterations: 10,
      evidenceFingerprint: 'test',
    },
    { ...national, ...edits },
  );
}

it.each([
  'Kuching, Malaysia in September 2019',
  'Miri Malaysia in September 2019',
  'Malaysia for all residents except children in September 2019',
  'Malaysia among ages 65+ in September 2019',
  'Malaysia among people with asthma in September 2019',
  'Malaysia during 10 September 2019',
  'Malaysia during September 10th, 2019',
  'Malaysia during the first week of September 2019',
  'Malaysia from 2019-09-01 and 2019-09-30',
  'Malaysia during September 2019 relative to 2010-01-01',
  'Malaysia in September 2019 versus a different reference exposure',
  'Malaysia in September 2019 from PM2.5 from all sources',
])(
  'withholds a national monthly result for a different or unresolved scope in %s',
  (part) => {
    expect(matches('How many haze deaths in ' + part + '?')).toBe(false);
  },
);

it('rejects a baseline already incorporating an intervention or a different exposure period', () => {
  const question =
    'How many haze deaths in Malaysia under usual management in September 2019?';
  expect(matches(question)).toBe(true);
  expect(
    matches(question, {
      comparison_scenario: 'same haze, alternate shuttle policy',
    }),
  ).toBe(false);
  expect(
    matches(question, { exposure_duration: 'one week of August 2011' }),
  ).toBe(false);
  expect(
    matches(question, { exposure_duration: 'first week of September 2019' }),
  ).toBe(false);
  expect(matches(question, { exposure_duration: '30 days' })).toBe(true);
});

it('requires a single exact place, population and exposure basis', () => {
  const geography = {
    ...national.geography,
    level: 'district' as const,
    code: 'Klang',
  };
  const district = { geography, population: 'working adults' };
  const q =
    'How many haze deaths among working adults in Klang, Selangor in September 2019?';
  expect(matches(q, district)).toBe(true);
  for (const place of [
    'Klang and Ipoh',
    'Klang and Miri',
    'Klang Valley',
    'Klang, Johor',
    'Ipoh excluding Klang',
  ])
    expect(matches(q.replace('Klang, Selangor', place), district)).toBe(false);
  expect(
    matches(
      q.replace('working adults', 'working adults and children'),
      district,
    ),
  ).toBe(false);
  expect(matches(q.replace('working adults', 'adults'), district)).toBe(false);
  const pm =
    'How many deaths from PM2.5 from all sources in Malaysia in September 2019?';
  expect(
    matches(pm, {
      attribution_basis: 'all_pm25',
      comparison_scenario: 'no PM2.5',
    }),
  ).toBe(true);
  expect(matches(pm, { attribution_basis: 'all_pm25' })).toBe(false);
  expect(
    matches(pm.replace('deaths', 'fire deaths'), {
      attribution_basis: 'selected_fire',
    }),
  ).toBe(false);
});

it('accepts exact month, continuous range and individual date windows only', () => {
  expect(
    matches(
      'How could Malaysia reduce deaths from haze in September 2019 by at least 10%?',
    ),
  ).toBe(true);
  expect(
    matches('Estimate Malaysian haze mortality from 2019-09-01 to 2019-09-30.'),
  ).toBe(true);
  expect(historicalPeriod('September to November 2019')).toEqual({
    start: '2019-09-01',
    end: '2019-11-30',
  });
  expect(historicalPeriod('September and November 2019')).toBeUndefined();
  expect(historicalPeriod('2019-09-01 plus September 2019')).toBeUndefined();
  expect(historicalPeriod('10 September 2019')).not.toEqual(
    national.occurrence_period,
  );
  expect(historicalPeriod('September 10, 2019')).not.toEqual(
    national.occurrence_period,
  );
  expect(historicalPeriod('2019-09-10')).toEqual({
    start: '2019-09-10',
    end: '2019-09-10',
  });
});

it.each([
  ['financial_losses', 'financial'],
  ['social_welfare', 'social welfare'],
])('requires a compatible physical quantity for %s', (category, view) => {
  const q =
    'Estimate ' +
    view +
    ' losses from haze hospital admissions in Malaysia in September 2019.';
  const admissions = { endpoint: 'hospital_admissions', unit: 'admissions' };
  expect(matches(q, admissions, category)).toBe(true);
  expect(matches(q, { ...admissions, unit: 'cases' }, category)).toBe(false);
  expect(
    matches(q.replace('hospital admissions', 'health'), admissions, category),
  ).toBe(false);
  expect(
    matches(
      q.replace('hospital admissions', 'hospital admissions and deaths'),
      admissions,
      category,
    ),
  ).toBe(false);
  expect(
    matches(q.replace('hospital admissions', 'mortality'), {}, category),
  ).toBe(true);
  expect(matches(q, { ...admissions, population: 'children' }, category)).toBe(
    false,
  );
});

it.each([
  'Research haze deaths in Malaysia in September 2019 using online sources.',
  'Investigate haze mortality in Malaysia in September 2019. Use the attached evidence.',
  'Calculate deaths from haze in Malaysia in September 2019 using the web.',
  'How could Malaysia reduce deaths from haze in September 2019? Keep costs below MYR 100.',
])(
  'preserves exact scope when the request describes the evidence or budget — %s',
  (question) => {
    expect(matches(question)).toBe(true);
  },
);

it.each(['Malaysia', 'Klang'])(
  'matches the generated episode objective for %s',
  (place) => {
    const geography =
      place === 'Malaysia'
        ? national.geography
        : { ...national.geography, level: 'district' as const, code: place };
    const question = (topic: string) =>
      'How could ' +
      place +
      ' have reduced ' +
      topic +
      ' in September 2019? Verify the historical episode and assess feasible interventions.';
    expect(matches(question(topics.mortality), { geography })).toBe(true);
    expect(
      matches(
        question(topics.public_health),
        { geography, endpoint: 'hospital_admissions', unit: 'admissions' },
        'public_health',
      ),
    ).toBe(true);
    expect(
      matches(
        question(topics.productivity),
        { geography, endpoint: 'lost_workdays', unit: 'days' },
        'productivity',
      ),
    ).toBe(true);
  },
);
