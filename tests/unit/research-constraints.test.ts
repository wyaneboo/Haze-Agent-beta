import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  assessResearch,
  referenceEvidence,
  researchConstraints,
  verifyResearch,
  type AssessmentInput,
} from '../../app/capabilities/research/assessment.js';
import { invalidComparisonConstraints } from '../../app/capabilities/research/assessment/constraints.js';
import { ambientEndpoint } from '../../app/capabilities/research/assessment/ambient-report.js';
import { peatlandQuestion } from '../../app/capabilities/research/assessment/peatland.js';
import { articlePairScope } from '../../app/capabilities/research/assessment/article-scope.js';
import { revisionComparison } from '../../app/capabilities/research/changes.js';
import { setup } from './helpers/research-reuse.js';

const question =
  'How could Klang have reduced workdays lost to haze in September 2019';
const input: AssessmentInput = {
  question,
  category: 'productivity',
  mode: 'fixture',
  now: 5000,
  deadline: 7205000,
  targetPercent: 10,
  tolerancePercent: 10,
  caseCount: 100,
  maxIterations: 10,
  settingsRevision: 1,
  evidenceFingerprint: 'constraints',
};

it.each(['30%', '３０％', '３０ per cent', '≥ 30 percent'])(
  'keeps the original request and enforces %s together with the MYR ceiling',
  (limit) => {
    const text = question + ' by ' + limit + ' under ＲＭ４，０００．０１?';
    const result = assessResearch({ ...input, question: text });
    expect(result.input).toMatchObject({ question: text, budgetMYR: 4000 });
    expect(result).toMatchObject({
      targetPercent: 30,
      highestPotential: [],
      mostRobust: [],
      bestShortfall: ['A'],
    });
    expect(verifyResearch(result, 'constraints')).toBe(true);
  },
);

it.each(['over 20%', 'more than ２０％', 'above 20 percent', '>20%'])(
  'enforces %s in central comparisons, shared cases, both rankings and replay',
  (limit) => {
    const result = assessResearch({
      ...input,
      question: question + ' by ' + limit,
    });
    expect(result).toMatchObject({
      targetPercent: 20,
      targetRelation: 'greater_than',
      highestPotential: ['A'],
      mostRobust: [],
      bestShortfall: ['B'],
    });
    expect(result.candidates.find(({ id }) => id === 'B')).toMatchObject({
      independentlyChecked: true,
      centralPercent: 20,
      centralMet: false,
      passes: 13,
    });
    expect(verifyResearch(result, 'constraints')).toBe(true);
  },
);

it('uses the stricter actual requirement and does not tighten a higher settings floor', () => {
  expect(researchConstraints('over 20%', 25)).toEqual({ targetPercent: 25 });
  const result = assessResearch({
    ...input,
    targetPercent: 25,
    question: question + ' by over 20%',
  });
  expect(result.highestPotential).toEqual(['A']);
  expect(
    assessResearch({
      ...input,
      question: question + ' by ≥20% within ＲＭ６０００',
    }).candidates[1]?.centralMet,
  ).toBe(true);
  expect(
    assessResearch({
      ...input,
      question: question + ' by 20% < ＭＹＲ４０００',
    }).highestPotential,
  ).toEqual([]);
});

it('preserves a strict inequality and the effective cap in saved revision comparisons', () => {
  const previous = {
    id: 'one',
    objective_id: 'klang',
    finished_at: '2026-01-01',
    assessment: assessResearch({ ...input, question: question + ' by 20%' }),
  };
  const assessment = assessResearch({
    ...input,
    question: question + ' by over 20% under RM 4000',
  });
  expect(
    revisionComparison(previous, {
      ...previous,
      id: 'two',
      predecessor: 'one',
      assessment,
    })?.rows,
  ).toEqual(
    expect.arrayContaining([
      { label: 'Minimum reduction', before: '20%', after: '>20%' },
      { label: 'Budget (MYR)', before: 'Unspecified', after: '3999.99' },
    ]),
  );
});

it('holds the economics review when exact cost exceeds the cap even if both round to the same number', () => {
  const evidence = referenceEvidence();
  evidence.studies[1]!.costMYR = '20000.000000000001';
  const result = assessResearch(
    { ...input, question: question + ' within RM20000' },
    evidence,
  );
  expect(
    result.reviews.find(
      ({ candidate, reviewer }) =>
        candidate === 'B' && reviewer === 'Economics',
    )?.verdict,
  ).toBe('hold');
  expect(result.highestPotential).toEqual(['A']);
  expect(result.mostRobust).toEqual([]);
});

it('preserves the operator across parentheses and budget wording', () => {
  const result = assessResearch({
    ...input,
    question: question + ' by over (２０％) under a budget of MYR 6000?',
  });
  expect(result.input).toMatchObject({
    targetPercent: 20,
    targetRelation: 'greater_than',
    budgetMYR: 5999.99,
  });
  expect(result.highestPotential).toEqual(['A']);
  expect(result.mostRobust).toEqual([]);
  expect(result.candidates[1]?.gaps.join(' ')).toMatch(/budget/i);
});

it.each([
  'under an RM4000 budget',
  'under the RM 4,000 budget',
  'under budget: MYR 4000',
  'below a ＭＹＲ４０００ budget',
])('keeps exact-cost plans out of both rankings for %s', (limit) => {
  const text = question + ' by 10% ' + limit + '?';
  const result = assessResearch({ ...input, question: text });
  expect(result.input).toMatchObject({ question: text, budgetMYR: 3999.99 });
  expect(result.candidates[0]?.gaps.join(' ')).toMatch(/budget/i);
  expect(result.highestPotential).toEqual([]);
  expect(result.mostRobust).toEqual([]);
});

it.each([
  'over a 20% reduction',
  'over the target of ２０％',
  'more than a target of 20 percent',
])(
  'keeps a strict threshold for %s without discarding other qualifiers',
  (limit) => {
    const text = question + ' by ' + limit;
    const result = assessResearch({ ...input, question: text });
    expect(result.input).toMatchObject({
      question: text,
      targetPercent: 20,
      targetRelation: 'greater_than',
    });
    expect(result.candidates[1]?.centralMet).toBe(false);
    expect(result.bestShortfall).toEqual(['B']);
    expect(
      assessResearch({ ...input, question: text + ' for teachers only' })
        .baseline,
    ).toBeNull();
  },
);

it('does not mistake a sentence boundary for a decimal comma', () => {
  expect(
    researchConstraints(question + ', over 20% within RM 6000', 10),
  ).toEqual({
    targetPercent: 20,
    targetRelation: 'greater_than',
    budgetMYR: 6000,
  });
});

it('matches registered historical comparisons with the same target syntax', () => {
  expect(
    peatlandQuestion(
      'How could Malaysia have reduced health losses from haze in 2015 by over ２０％?',
      'public_health',
    ),
  ).toBe(true);
  expect(
    ambientEndpoint(
      'Maximise damage reduction for deaths from ambient PM2.5 in Malaysia in 2019 by >20 percent.',
      'mortality',
    ),
  ).toBe('mortality');
  expect(
    articlePairScope(
      'How could Malaysia reduce deaths from haze in 2015 by more than ２０％?',
      'mortality',
    ),
  ).toBe(true);
});

const ambiguous = [
  'over an RM500 budget',
  'under an RM4000 budget or RM5000',
  'by no more than a 20% reduction',
  'by under (20%)',
  'by 20 to (30%)',
  'by over: 20% or 30%',
  'over a budget of MYR 3000',
  'by 10% or ３０％',
  'by 20–30%',
  'by no more than 30%',
  'by over 100%',
  'by -20%',
  'by 20,5%',
  'by twenty percent',
  'within RM 3,000 or ＭＹＲ ４０００',
  'within RM 4,00',
  'within RM 4000.001',
  'under RM 0',
  'with a budget of 4000',
  'within USD 4000',
  'over RM 4000',
  'by 20% or 30',
  'by more than 20',
  'with a target of 30',
  'within RM 4 000',
  'within RM 4 million',
  'within 4000',
  'at least RM 4000',
  'by 20% or less',
  'by 15/20%',
  'by １５％ ／ ２０',
  'with a budget between 3,000 and RM 4,000',
  'within RM 5,000 / 6,000',
  'under RM 6,000 or more',
  'within RM 4,000 per month',
  'within MYR 4000/worker',
  'with a budget of RM 4,000 per worker',
];
it.each(ambiguous)(
  'leaves no ranked result for ambiguous or unsupported limits, %s',
  (limit) => {
    const objective = question + ' ' + limit;
    expect(invalidComparisonConstraints(objective)).toBe(true);
    const result = assessResearch({ ...input, question: objective });
    expect(result.gaps.join(' ')).toMatch(/target|budget/i);
    expect(result.candidates).toEqual([]);
  },
);

it('asks in tracked chat before dispatching any work or reserving searches', async () => {
  const { runtime, repo, searches } = await setup();
  for (const limit of [
    'by 10% or ３０％',
    'with a budget of 4000',
    'by 15/20%',
    'within RM 4,000 per worker',
    'with a budget between 3000 and RM 4000',
  ]) {
    const reply = await runtime.managerChat(
      {
        schema_version: 'haze.manager.chat.request.v1',
        turn_id: randomUUID(),
        conversation_id: randomUUID(),
        message: '@task ' + question + ' ' + limit + '?',
      },
      randomUUID(),
    );
    expect(reply).toMatchObject({
      kind: 'clarification',
      paragraphs: [expect.stringMatching(/target.*MYR budget/i)],
    });
  }
  expect(repo.open()).toEqual([]);
  expect(searches).toEqual([]);
});
