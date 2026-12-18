import { expect, it } from 'vitest';
import { articlePairScope } from '../../app/capabilities/research/assessment/article-scope.js';

it.each([
  ['mortality', 'Research haze deaths in Malaysia in 2015.'],
  [
    'productivity',
    'How could Klang have reduced workdays lost to haze in September 2019 by at least 10%?',
  ],
  [
    'public_health',
    'How could Kuala Lumpur have reduced haze-related hospital admissions in January 2014? Verify the historical episode and assess feasible interventions.',
  ],
  [
    'mortality',
    'How could Malaysia have reduced deaths attributable to haze in 2015? Verify the historical episode and assess feasible interventions.',
  ],
  [
    'mortality',
    'Choose the maximum damage reduction for deaths from haze in Malaysia in 2015.',
  ],
  [
    'productivity',
    'Research how to reduce lost workdays due to haze in Klang during September 2019 by at least 12.5 percent.',
  ],
  [
    'public_health',
    'Investigate hospital admissions due to haze in Penang in 2016.',
  ],
  [
    'public_health',
    'What actions could have reduced haze hospital admissions in Johor Bahru in 2016?',
  ],
  [
    'mortality',
    'How could we have reduced the number of haze deaths in Malaysia in 2015?',
  ],
  ['mortality', 'Research how to reduce deaths from haze in Malaysia in 2015.'],
])(
  'accepts an exact %s count in the requested episode: %s',
  (category, question) => {
    expect(articlePairScope(question, category)).toBe(true);
  },
);

it.each([
  ['mortality', 'Research asthma deaths from haze in Malaysia in 2015.'],
  ['mortality', 'Research deaths from ambient PM2.5 in Malaysia in 2015.'],
  ['mortality', 'Research haze and smoke deaths in Malaysia in 2015.'],
  ['mortality', 'Research haze deaths among children in Malaysia in 2015.'],
  [
    'mortality',
    'Research haze deaths in Malaysia in 2015 with air filtration.',
  ],
  [
    'mortality',
    'Research haze deaths and hospital admissions in Malaysia in 2015.',
  ],
  ['mortality', 'Research haze mortality rates in Malaysia in 2015.'],
  [
    'public_health',
    'Research haze-related asthma emergency visits in Malaysia in 2015.',
  ],
  ['public_health', 'Research health losses from haze in Malaysia in 2015.'],
  [
    'public_health',
    'Research hospital admissions for adults due to haze in Penang in 2016.',
  ],
  [
    'productivity',
    'Research sick leave days attributable to haze in Klang in 2019.',
  ],
  [
    'productivity',
    'Research lost workdays from haze in Klang in September 2019 under MYR 10.',
  ],
  ['productivity', 'Research haze deaths in Malaysia in 2015.'],
  ['financial_losses', 'Research haze deaths in Malaysia in 2015.'],
  ['mortality', 'Research haze deaths in Malaysia.'],
  ['mortality', 'Research haze deaths in 2015.'],
  ['mortality', 'Research haze deaths in Malaysia and Singapore in 2015.'],
  ['mortality', 'Research haze deaths in Klang and Ipoh in Malaysia in 2015.'],
  ['mortality', 'Research haze deaths in Malaysia in 2015 and 2016.'],
  [
    'mortality',
    'Research haze deaths in Malaysia in September to October 2015.',
  ],
  ['mortality', 'Research haze deaths in Malaysia on 12 September 2015.'],
  ['mortality', 'Research haze deaths in Malaysia before September 2015.'],
  [
    'mortality',
    'Research haze deaths in Malaysia in September 2015 for Klang.',
  ],
  [
    'mortality',
    'Research haze deaths in Malaysia in 2015. Verify the historical episode and assess feasible interventions for children.',
  ],
  ['mortality', 'Research haze deaths in Malaysia in 2015 by at most 10%.'],
  [
    'mortality',
    'How could Malaysia reduce deaths from haze in 2015 by at least 101%?',
  ],
  [
    'mortality',
    'How could Malaysia reduce deaths from haze in 2015 by 10% or 20%?',
  ],
])(
  'does not widen a qualified or ambiguous %s request: %s',
  (category, question) => {
    expect(articlePairScope(question, category)).toBe(false);
  },
);
