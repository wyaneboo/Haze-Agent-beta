import { expect, it } from 'vitest';
import {
  ambientComparisons,
  ambientEndpoint,
  ambientReport,
  ambientReportSize,
} from '../../app/capabilities/research/assessment/ambient-report.js';

// Independent transcription of the two printed tables. Each cell lists the
// central estimate followed by the endpoints of its own published range.
it.each([
  [
    [28707, 17973, 42654, 16471, 10392, 24282, 8280, 5250, 12148],
    [12236, 20427],
  ],
  [
    [
      14000330, 11993114, 15966324, 6756786, 5766968, 7733515, 3452897, 2942287,
      3958406,
    ],
    [7243544, 10547433],
  ],
  [[9017, 5939, 12037, 2367, 1553, 3174], [6650]],
  [[6655, 3512, 9708, 1749, 917, 2568], [4906]],
  [
    [92498, 30190, 185062, 59737, 16532, 139552, 19932, 1868, 93541],
    [32761, 72566],
  ],
])(
  'subtracts the residual burden for %j and keeps ranges with their own estimate',
  (cells, differences) => {
    const { baseline, scenarios } = ambientComparisons(cells);
    expect(baseline).toEqual({
      value: cells[0],
      lower: cells[1],
      upper: cells[2],
    });
    expect(scenarios).toHaveLength(differences.length);
    for (const [i, avoided] of differences.entries()) {
      const first = 3 * (i + 1);
      const residual = {
        value: cells[first]!,
        lower: cells[first + 1]!,
        upper: cells[first + 2]!,
      };
      expect(scenarios[i]).toEqual({
        year: i === 0 ? 2005 : 2021,
        limit: i === 0 ? 10 : 5,
        residual,
        avoided,
        reductionPercent: expect.closeTo(
          100 * (1 - residual.value / baseline.value),
          8,
        ) as unknown,
      });
    }
  },
);

it('requires the exact reviewed public PDF bytes, including at the right length', () => {
  expect(ambientReport(new Uint8Array(0))).toBeUndefined();
  expect(ambientReport(new Uint8Array(ambientReportSize))).toBeUndefined();
  expect(ambientReport(new Uint8Array(ambientReportSize + 1))).toBeUndefined();
});

it.each([
  ['mortality', 'deaths', 'mortality'],
  ['productivity', 'workdays lost', 'sick_leave'],
  ['productivity', 'sick leave days', 'sick_leave'],
  ['public_health', 'adult asthma emergency visits', 'asthma_adults'],
  [
    'public_health',
    'asthma emergency room visits in children',
    'asthma_children',
  ],
  ['public_health', 'years lived with disability', 'disability'],
])(
  'matches the national annual scope for %s (%s)',
  (category, outcome, expected) => {
    expect(
      ambientEndpoint(
        'How could Malaysia have reduced ' +
          outcome +
          ' from ambient PM2.5 in 2019 by at least 10%?',
        category,
      ),
    ).toBe(expected);
  },
);

it.each([
  'Malaysia in September 2019',
  'Klang in Malaysia in 2019',
  'Malaysia in 2018',
  'Malaysia in 2019 and 2021',
  'Malaysia in 2019 from fires',
  'Malaysia in 2019 for children',
  'Malaysia in 2019 from NO2',
  'Malaysia in 2019 for women',
  'Malaysia in 2019 in adults over 65',
])('leaves unsupported scope unresolved for %s', (place) => {
  expect(
    ambientEndpoint('Deaths from ambient PM2.5 in ' + place, 'mortality'),
  ).toBeUndefined();
});

it('requires the requested pollutant, category, population and outcome', () => {
  expect(
    ambientEndpoint('Deaths from haze in Malaysia in 2019', 'mortality'),
  ).toBeUndefined();
  for (const endpoint of [
    'asthma',
    'asthma visits',
    'asthma emergency visits',
    'asthma emergency visits in children and adults',
    'workdays lost',
  ]) {
    expect(
      ambientEndpoint(
        endpoint + ' from all-source PM2.5 in Malaysia in 2019',
        'public_health',
      ),
    ).toBeUndefined();
  }
});
