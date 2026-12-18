import { expect, it } from 'vitest';
import {
  peatlandQuestion,
  nationalHealthLoss,
  chartPrecision,
} from '../../app/capabilities/research/assessment/peatland.js';

const question =
  'How could Malaysia have reduced health losses from haze in 2015 by at least 10%?';
it('checks resolution against the actual target before display rounding', () => {
  expect(chartPrecision(10)).toMatchObject({
    outcome: 'above',
    rangeOverlap: true,
    study: { segment: 40, scale: 498 },
    thesis: { segment: 18, scale: 219 },
  });
  const check = chartPrecision(25);
  expect(check.lowerPercent).toBeCloseTo(23.157425963, 8);
  expect(check.upperPercent).toBeCloseTo(26.398390342, 8);
  expect(check.outcome).toBe('sensitive');
  expect(chartPrecision(23.157425963).outcome).toBe('above');
  expect(chartPrecision(23.1574259631).outcome).toBe('sensitive');
  expect(chartPrecision(26.398390342).outcome).toBe('sensitive');
  expect(chartPrecision(26.3983903421).outcome).toBe('below');
});
it.each(['What actions', 'Which intervention', 'Which measures'])(
  'recognises the request for proposals without dropping scope — %s',
  (opening) => {
    const request =
      opening +
      ' could have reduced health losses from haze in Malaysia in 2015 by at least 15%?';
    expect(peatlandQuestion(request, 'public_health')).toBe(true);
    for (const extra of [
      'using masks',
      'in September',
      'among children',
      'in Klang',
      'without restoration',
    ]) {
      expect(
        peatlandQuestion(
          request.replace('?', ' ' + extra + '?'),
          'public_health',
        ),
      ).toBe(false);
    }
  },
);
it('finds the national episode without requiring a user proposal', () => {
  expect(peatlandQuestion(question, 'public_health')).toBe(true);
  expect(
    peatlandQuestion(
      'Research how peatland restoration could have reduced health losses from haze in Malaysia in August to October 2015.',
      'public_health',
    ),
  ).toBe(true);
  expect(
    peatlandQuestion(
      'Research Malaysia 2015 haze health costs per resident.',
      'public_health',
    ),
  ).toBe(true);
  expect(
    peatlandQuestion(
      'How could restoring 2.49 million hectares in Sumatra and Kalimantan have reduced health losses from haze in Malaysia in 2015?',
      'public_health',
    ),
  ).toBe(true);
});
it.each([
  'How could Malaysia have reduced health losses from haze in 2015 without peatland restoration?',
  'What health losses from 2015 haze would peatland restoration in Malaysia have avoided?',
  'How could Malaysian peatland restoration have reduced health losses from haze in 2015?',
  'How could Malaysia have reduced health losses from haze in 2015 by restoring its peatlands?',
  'How could Malaysia have reduced health losses from haze in 2015 by restoring 5 million hectares in Sumatra and Kalimantan?',
  'Compare health losses from haze in Malaysia in 2015 with restored peatlands in Malaysia.',
  'Research actual economic health losses from the 2015 Malaysia haze in MYR.',
])('does not impose a conflicting location, action or currency on %s', (q) => {
  expect(peatlandQuestion(q, 'public_health')).toBe(false);
});
it.each([
  ['2015', '2019'],
  ['2015', 'September 2015'],
  ['Malaysia', 'Klang, Malaysia'],
  ['health losses', 'deaths'],
  ['health losses', 'hospital bills'],
  ['health losses', 'health losses in children'],
  ['haze', 'all PM2.5'],
  ['haze', 'only Indonesian fires'],
  ['haze', 'haze using masks'],
])('declines to transfer %s to %s', (from, to) => {
  expect(peatlandQuestion(question.replace(from, to), 'public_health')).toBe(
    false,
  );
});
it('derives the approximate avoided loss from the Figure 5 geometry without using regional totals', () => {
  expect(nationalHealthLoss()).toEqual({
    baselineUSD: 1300000000,
    remainingUSD: 980000000,
    avoidedUSD: 320000000,
    reductionPercent: (100 * 320) / 1300,
  });
});
