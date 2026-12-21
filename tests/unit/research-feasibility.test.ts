import { expect, it } from 'vitest';
import {
  assessResearch,
  referenceEvidence,
  verifyResearch,
  type AssessmentInput,
} from '../../app/capabilities/research/assessment.js';

const request: AssessmentInput = {
  question: 'Reduce Klang haze workdays lost in September 2019 by 10%',
  mode: 'fixture',
  category: 'productivity',
  now: 5000,
  deadline: 725000,
  targetPercent: 10,
  tolerancePercent: 10,
  caseCount: 100,
  maxIterations: 10,
  evidenceFingerprint: 'feasibility',
  settingsRevision: 1,
};

// Make A the clear leader on both measures unless it cannot be delivered.
function compare(change: object) {
  const evidence = referenceEvidence();
  evidence.studies.length = 2;
  Object.assign(evidence.studies[0]!, { minUptake: '0.45', ...change });
  return assessResearch(request, evidence);
}

it.each([
  [{ constraints: ['Capacity: 0 seats'] }, /capacity/i],
  [{ constraints: ['zero capacity'] }, /capacity/i],
  [{ constraints: ['Capacity available: 0'] }, /capacity/i],
  [{ constraints: ['Capacity remaining: 0'] }, /capacity/i],
  [{ constraints: ['Available capacity (seats): 0'] }, /capacity/i],
  [{ constraints: ['Capacity is currently zero'] }, /capacity/i],
  [{ constraints: ['0% of capacity available'] }, /capacity/i],
  [{ constraints: ['0 workers available'] }, /capacity/i],
  [{ constraints: ['0 buses available'] }, /capacity/i],
  [{ constraints: ['0 of 12 seats available'] }, /capacity/i],
  [{ constraints: ['Staff: 0'] }, /capacity/i],
  [{ approvals: ['No permit'] }, /approval/i],
  [{ approvals: ['Employer approval was declined'] }, /approval/i],
  [{ approvals: ['Employer did not approve the plan'] }, /approval/i],
  [{ approvals: ['Consent has been declined'] }, /approval/i],
  [{ approvals: ['Approval not received'] }, /approval/i],
  [{ approvals: ['Consent has not been granted'] }, /approval/i],
  [{ dependencies: ['Unknown'] }, /dependenc/i],
  [{ dependencies: ['No power available'] }, /dependenc/i],
  [{ dependencies: ['No power'] }, /dependenc/i],
  [{ dependencies: ['No access to electricity'] }, /dependenc/i],
  [{ dependencies: ['No internet connection'] }, /dependenc/i],
  [{ dependencies: ['Secure access denied'] }, /dependenc/i],
  [{ dependencies: ['Power connection is not yet in place'] }, /dependenc/i],
  [
    { approvals: ['Employer granted consent', 'Worker consent denied'] },
    /approval/i,
  ],
  [{ approvals: ['No approval obtained'] }, /approval/i],
  [{ dependencies: ['Missing dependency: power'] }, /dependenc/i],
  [{ dependencies: ['Required dependency not satisfied'] }, /dependenc/i],
  [{ dependencies: ['Required secure access unavailable'] }, /dependenc/i],
  [{ dependencies: ['   '] }, /dependenc/i],
  [{ trigger: 'After the episode ends' }, /timing|episode/i],
  [{ trigger: 'After the end of the episode' }, /timing|episode/i],
  [{ trigger: 'Start after September 2019' }, /timing|episode/i],
  [{ trigger: 'Start after 2019-09' }, /timing|episode/i],
  [{ trigger: 'Starting in 2020' }, /timing|episode/i],
  [{ constraints: ['Capacity = ０．０'] }, /capacity/i],
  [{ trigger: 'Start 2019-10-01' }, /timing|episode/i],
  [{ trigger: 'Deploy 2019-10-01' }, /timing|episode/i],
  [{ trigger: 'Start 2019/10/01' }, /timing|episode/i],
  [{ trigger: 'Start 01/10/2019' }, /timing|episode/i],
  [{ trigger: 'Start 1 Oct. 2019' }, /timing|episode/i],
  [{ trigger: 'Effective 1-Oct-2019' }, /timing|episode/i],
  [{ trigger: 'Start after the haze clears' }, /timing|episode/i],
  [
    { trigger: 'Review in September 2019 and start 2019-10-01' },
    /timing|episode/i,
  ],
  [
    { trigger: 'Available in September 2019, starting in October 2019' },
    /timing|episode/i,
  ],
  [{ trigger: 'On 2019-10-01' }, /timing|episode/i],
  [{ trigger: 'Not before 2019-10-01' }, /timing|episode/i],
  [{ trigger: '1 October 2019' }, /timing|episode/i],
  [{ trigger: 'Starts after 30 September 2019' }, /timing|episode/i],
  [{ constraints: ['Earliest start: October 2019'] }, /timing|episode/i],
  [{ constraints: ['No seats available'] }, /capacity/i],
  [{ reach: '0' }, /capacity|reach/i],
] as const)('holds %j even after the uptake revision', (change, reason) => {
  const result = compare(change);
  expect(result.highestPotential).toEqual(['B']);
  expect(result.mostRobust).toEqual(['B']);
  expect(result.bestShortfall).toEqual([]);
  expect(result.candidates[0]).toMatchObject({ independentlyChecked: false });
  expect(result.candidates[0]?.gaps.join(' ')).toMatch(reason);
  expect(verifyResearch(result, 'feasibility')).toBe(true);
});

it('keeps a feasible option eligible on the final day of the episode', () => {
  const result = compare({
    trigger: 'Start 2019-09-30',
    dependencies: ['No missing dependencies'],
    approvals: ['No approval required'],
    constraints: ['Capacity: 0.5 shifts per worker'],
  });
  expect(result.highestPotential).toEqual(['A']);
  expect(result.mostRobust).toEqual(['A']);
});

it.each([
  {
    constraints: ['0 of 12 seats unavailable', '12 of 12 seats available'],
    approvals: ['Employer approved the plan'],
    dependencies: ['Required dependency satisfied'],
    trigger: 'Deploy 2019-09-30',
  },
  {
    constraints: [
      'No staff shortages',
      'No vehicles required',
      'No capacity constraints',
    ],
  },
  { constraints: ['No missing dependencies'] },
  { constraints: ['No workers are required', 'No buses needed'] },
  { dependencies: ['No electricity is needed', 'No access required'] },
  { dependencies: ['No internet connection required'] },
  { dependencies: ['No power outage expected'] },
  { trigger: 'Start 30/09/2019' },
  { trigger: 'Start 1 September 2019 and review on 2019-10-01' },
  { trigger: 'Start in September 2019. Review begins in October 2019.' },
  { trigger: 'Review starts in October 2019' },
  { approvals: ['No pending approvals', 'Approval is valid until 2019-12-31'] },
  { trigger: 'Available until October 2019' },
  { trigger: 'Begin 2019-09-01, review after the episode' },
])(
  'does not mistake documented readiness or a later expiry for a blocker: %j',
  (change) => {
    const result = compare(change);
    expect(result.highestPotential).toEqual(['A']);
    expect(result.mostRobust).toEqual(['A']);
  },
);
