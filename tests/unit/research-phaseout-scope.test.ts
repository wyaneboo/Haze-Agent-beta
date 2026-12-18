import { expect, it } from 'vitest';
import { phaseoutQuestion } from '../../app/capabilities/research/assessment/phaseout.js';

const compare =
  'Compare deaths from ambient PM2.5 in Malaysia in 2019 under a global fossil fuel phaseout.';
it('recognises the beneficiary country, year, outcome and worldwide change together', () => {
  expect(phaseoutQuestion(compare, 'mortality')).toBe(true);
  expect(
    phaseoutQuestion(
      'How many PM2.5 deaths in Malaysia in 2019 could a global fossil-fuel phase-out have avoided?',
      'mortality',
    ),
  ).toBe(true);
});
it.each([
  ['global', 'local'],
  ['global', ''],
  ['2019', 'September 2019'],
  ['2019', '2020'],
  ['deaths', 'adult deaths'],
  ['Malaysia', 'Klang, Malaysia'],
  ['PM2.5', 'PM2.5 and ozone'],
  ['ambient', 'haze'],
  ['fossil fuel', 'coal'],
])('declines a change from %s to %s', (from, to) => {
  expect(phaseoutQuestion(compare.replace(from, to), 'mortality')).toBe(false);
});
