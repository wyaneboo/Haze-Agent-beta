import { it, expect } from 'vitest';
import {
  recordObjection,
  resolveRound,
  independentReview,
  type Disputes,
} from '../../app/capabilities/research/assessment/review.ts';

const second = 1000;
const start: Disputes = { deadline: null, rounds: 0, objections: [] };
const first = recordObjection(start, 0, {
  candidate: 'A',
  version: 1,
  claim: 'old',
  reviewer: 'Behaviour',
  reason: 'Missing uptake',
});
const both = recordObjection(first, second, {
  candidate: 'B',
  version: 1,
  claim: 'other',
  reviewer: 'Statistics',
  reason: 'Missing scenario',
});
const attempt = {
  candidate: 'A',
  version: 2,
  claim: 'new',
  response: 'Added uptake',
  reviews: [
    { reviewer: 'Behaviour', claim: 'new', verdict: 'pass' as const },
    { reviewer: 'EvidenceCritic', claim: 'new', verdict: 'pass' as const },
  ],
};

it('retains an original deadline through JSON recovery and closes every unresolved objection together', () => {
  const recovered = structuredClone(both);
  expect(recovered.deadline).toBe(7200000);
  const expired = resolveRound(recovered, 7200000, attempt);
  expect(expired.objections.map((o) => o.state)).toEqual([
    'expired',
    'expired',
  ]);
  expect(expired.rounds).toBe(0);
});
it('requires a documented change, original specialty and independent confirmation even after approvals', () => {
  for (const patch of [
    { claim: 'old' },
    { version: 1 },
    { response: '' },
    { reviews: attempt.reviews.slice(1) },
    { reviews: attempt.reviews.slice(0, 1) },
    {
      reviews: [
        ...attempt.reviews,
        { reviewer: 'Red team', verdict: 'hold' as const, claim: 'new' },
      ],
    },
  ]) {
    expect(
      resolveRound(both, second, { ...attempt, ...patch }).objections[0]?.state,
    ).toBe('open');
  }
  const updated = resolveRound(both, second, attempt);
  expect(updated.objections.map((o) => o.state)).toEqual(['resolved', 'open']);
  expect(updated.rounds).toBe(1);
  expect(
    resolveRound({ ...both, rounds: 5 }, second, attempt).objections[0]?.state,
  ).toBe('open');
});
it('keeps a revised-claim hold across recovery, omitted dissent and unchanged retries', () => {
  const challenged = resolveRound(both, second, {
    ...attempt,
    reviews: [
      ...attempt.reviews,
      { reviewer: 'Red team', verdict: 'hold', claim: 'new' },
    ],
  });
  const retry = resolveRound(structuredClone(challenged), second * 2, attempt);
  expect(retry.objections[0]?.state).toBe('open');
  expect(retry.objections).toContainEqual(
    expect.objectContaining({
      candidate: 'A',
      version: 2,
      claim: 'new',
      reviewer: 'Red team',
      state: 'open',
    }),
  );
  expect(retry.deadline).toBe(7200000);
  const next = (version: number, claim: string, includeDissent: boolean) =>
    resolveRound(retry, second * 3, {
      ...attempt,
      version,
      claim,
      reviews: [
        'Behaviour',
        'EvidenceCritic',
        ...(includeDissent ? ['Red team'] : []),
      ].map((reviewer) => ({ reviewer, claim, verdict: 'pass' })),
    });
  for (const blocked of [
    next(2, 'new', true),
    next(2, 'changed', true),
    next(3, 'new', true),
    next(3, 'changed', false),
  ]) {
    expect(
      blocked.objections.filter((o) => o.candidate === 'A').map((o) => o.state),
    ).toEqual(['open', 'open']);
  }
  const resolved = next(3, 'changed', true);
  expect(resolved.objections.map((o) => o.state)).toEqual([
    'resolved',
    'open',
    'resolved',
  ]);
});

it('forbids self review, changed dependencies and expert qualification by model votes', () => {
  const review = {
    author: 'WorkerShield',
    reviewer: 'EvidenceCritic',
    claim: 'current',
    expectedClaim: 'current',
    current: true,
  };
  expect(independentReview(review)).toEqual({
    independent: true,
    scientificallyQualified: false,
  });
  for (const patch of [
    { author: 'EvidenceCritic' },
    { expectedClaim: 'stale' },
    { current: false },
  ]) {
    expect(independentReview({ ...review, ...patch }).independent).toBe(false);
  }
});
