import { describe, it, expect } from 'vitest';
import { canonicalJson, contractHash } from '../../app/contracts/json.js';
import { revisionComparison } from '../../app/capabilities/research/changes.js';
import { replayUptake } from '../../app/capabilities/research/assessment/checker.js';
import {
  assessResearch,
  referenceEvidence,
  verifyResearch,
  evaluateBatch,
  researchConstraints,
  type AssessmentInput,
} from '../../app/capabilities/research/assessment.ts';

const query: AssessmentInput = {
  question:
    'How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?',
  category: 'productivity',
  mode: 'fixture',
  now: 5000,
  deadline: 7205000,
  targetPercent: 10,
  tolerancePercent: 10,
  caseCount: 100,
  maxIterations: 10,
  settingsRevision: 1,
  evidenceFingerprint: 'first',
};

describe('Historical reference exercise', () => {
  it('compares decisions against the exact preceding investigation on the same objective only', () => {
    const before = {
      id: 'first',
      objective_id: 'klang',
      finished_at: '2026-01-02T00:00:00Z',
      assessment: assessResearch(query),
    };
    const after = {
      ...before,
      id: 'next',
      predecessor: 'first',
      finished_at: '2026-01-03T00:00:00Z',
      assessment: assessResearch({ ...query, targetPercent: 35 }),
    };
    expect(revisionComparison(before, after)?.rows).toEqual(
      expect.arrayContaining([
        { label: 'Minimum reduction', before: '10%', after: '35%' },
        { label: 'Highest potential', before: 'Remote shifts', after: 'None' },
        { label: 'Most robust', before: 'Filtered workrooms', after: 'None' },
      ]),
    );
    expect(
      revisionComparison(before, { ...after, assessment: before.assessment })
        ?.rows,
    ).toEqual([]);
    expect(
      revisionComparison(before, { ...after, objective_id: 'other' }),
    ).toBeUndefined();
    expect(
      revisionComparison(before, { ...after, predecessor: 'different' }),
    ).toBeUndefined();
    expect(
      revisionComparison(before, { ...after, finished_at: null }),
    ).toBeUndefined();
    expect(
      revisionComparison(before, { ...after, assessment: null }),
    ).toBeUndefined();
    expect(
      revisionComparison(before, {
        ...after,
        assessment: { ...after.assessment, synthetic: false },
      }),
    ).toBeUndefined();
  });
  it('replays nonuniform grids with distinct external conditions and exact fractional thresholds', () => {
    for (const caseCount of [1, 3, 11, 37, 99, 100]) {
      const result = assessResearch({
        ...query,
        caseCount,
        targetPercent: 10.25,
        tolerancePercent: 9.5,
      });
      expect(
        new Set(result.manifest?.cases.map((row) => row.readiness)).size,
      ).toBe(caseCount);
      expect(verifyResearch(result, 'first')).toBe(true);
    }
  });
  it('keeps an incomplete grid out of the leaders even with a passing central estimate', () => {
    const evidence = referenceEvidence();
    evidence.studies[0]!.minUptake = '0.9';
    const result = assessResearch(query, evidence);
    expect(result.candidates[0]).toMatchObject({
      centralMet: true,
      robust: false,
      independentlyChecked: false,
    });
    expect(result.highestPotential).toEqual(['B']);
  });
  it('survives canonical task artifact storage but rejects a recalculated outer hash on wrong residuals', () => {
    const original = assessResearch(query);
    const stored = JSON.parse(canonicalJson(original)) as typeof original;
    expect(verifyResearch(stored, 'first')).toBe(true);
    stored.candidates[0]!.cases[0]!.remaining = '1';
    const { sha256, ...changed } = stored;
    expect(sha256).not.toBe(contractHash(changed));
    expect(
      verifyResearch({ ...changed, sha256: contractHash(changed) }, 'first'),
    ).toBe(false);
  });
  it('starts a shared two-hour dispute clock only on the first hold, independent of the five-minute task', () => {
    const input = { ...query, deadline: 305000 };
    const evidence = referenceEvidence();
    evidence.studies = evidence.studies.filter((s) => s.id === 'B');
    expect(assessResearch(input, evidence)).toMatchObject({
      deadline: null,
      rounds: 0,
      objections: [],
      status: 'provisional',
    });
    evidence.publication.days = '800';
    const disputed = assessResearch(input, evidence);
    expect(disputed).toMatchObject({
      deadline: 7205000,
      status: 'held',
      baseline: null,
    });
    expect(disputed.objections[0]).toMatchObject({
      state: 'open',
      candidate: 'baseline',
    });
  });
  it('pins superseded proposals with reviews independent of the task deadline', () => {
    const result = assessResearch({ ...query, deadline: 60000 });
    expect(result.deadline).toBe(7205000);
    expect(result.previousProposals).toMatchObject([
      { id: 'A', version: 1, uptake: null, independentlyChecked: false },
    ]);
    expect(
      result.reviews
        .filter((r) => r.candidate === 'A' && r.version === 1)
        .every((r) => r.claim === result.previousProposals[0]!.claim),
    ).toBe(true);
  });
  it('honours the stricter of policy and explicit targets and a single MYR ceiling', () => {
    const question =
      'Cut Klang haze workdays lost in September 2019 by 21.5% within RM 4,000';
    expect(researchConstraints(question, 15)).toEqual({
      targetPercent: 21.5,
      budgetMYR: 4000,
    });
    expect(researchConstraints(query.question, 20)).toEqual({
      targetPercent: 20,
    });
    expect(assessResearch({ ...query, question })).toMatchObject({
      highestPotential: ['A'],
      mostRobust: [],
      targetPercent: 21.5,
    });
    expect(
      assessResearch({
        ...query,
        question: question.replace('within', 'under'),
      }).highestPotential,
    ).toEqual([]);
  });
  it('rejects mixed scopes and unresolved constraints even with a keyword match', () => {
    for (const qualifier of [
      'and Ipoh',
      'in October 2019',
      'for construction workers',
      'from PM10',
      'due to ozone',
      'from wildfires',
      'for school staff',
      'in the first week',
      'within USD 1,000',
      'by 110%',
      'by no more than 25%',
      'between MYR 500 and MYR 2000',
    ]) {
      expect(
        assessResearch({
          ...query,
          question:
            'Klang workdays lost to haze in September 2019 ' + qualifier,
        }).baseline,
        qualifier,
      ).toBeNull();
    }
  });
  it('prevents reapplying uptake to population-wide evidence', () => {
    const evidence = referenceEvidence();
    const study = evidence.studies[1]!;
    study.effectBasis = 'population';
    study.uptake = null;
    study.reach = '0.1';
    const result = assessResearch(query, evidence);
    expect(result.candidates[1]).toMatchObject({
      centralPercent: 25,
      passes: 100,
      independentlyChecked: true,
    });
  });
  it('reconciles the physical account and records the monetary basis separately', () => {
    const result = assessResearch(query);
    expect(result).toMatchObject({
      baseline: '1000',
      unit: 'workdays',
      synthetic: true,
      account: { published: '1000', computed: '1000', difference: '0' },
      scientificallyQualified: false,
      operationalAuthority: false,
    });
    const money = assessResearch({
      ...query,
      category: 'financial_losses',
      question: 'Klang lost income in September 2019 from haze',
    });
    expect(money).toMatchObject({
      baseline: '100000',
      unit: 'MYR (2019)',
      account: { physical: '1000' },
    });
    expect(money.candidates.find((c) => c.id === 'A')).toMatchObject({
      avoided: '25000',
      netBenefitMYR: '21000',
    });
    expect(
      result.candidates.find((c) => c.id === 'A')?.netBenefitMYR,
    ).toBeNull();
  });
  it('blocks mismatched or absent baselines, disagreement and incompatible valuation periods', () => {
    const evidence = referenceEvidence();
    evidence.exposure.population = 'children';
    expect(assessResearch(query, evidence).baseline).toBeNull();
    const absent = referenceEvidence();
    absent.exposure.observed = null;
    expect(assessResearch(query, absent).baseline).toBeNull();
    const disputed = referenceEvidence();
    disputed.publication.days = '800';
    expect(assessResearch(query, disputed)).toMatchObject({
      baseline: null,
      status: 'held',
      account: { difference: '200' },
    });
    const value = referenceEvidence();
    value.wage.priceYear = 2024;
    expect(
      assessResearch(
        {
          ...query,
          category: 'financial_losses',
          question: 'Klang income in September 2019',
        },
        value,
      ).baseline,
    ).toBeNull();
  });
  it('keeps unvalidated external evidence separate from a synthetic comparison', () => {
    const evidence = [{ id: 'report', version: 1, sha256: 'a'.repeat(64) }];
    const now = Date.parse('2026-01-01T00:00:00Z');
    const actual = assessResearch({
      ...query,
      mode: 'live',
      evidence,
      now,
      deadline: now + 300000,
    });
    expect(actual).toMatchObject({
      status: 'gap',
      synthetic: false,
      baseline: null,
      candidates: [],
      highestPotential: [],
      sources: [{ id: 'report', validated: false }],
    });
    expect(actual.gaps.length).toBeGreaterThan(1);
    for (const change of [
      { mode: 'replay' },
      { question: 'Ipoh workdays in September 2019' },
      { question: 'Klang workdays lost by children in September 2019' },
      { question: 'Klang fire-specific workdays in September 2019' },
      { category: 'mortality' },
    ]) {
      expect(assessResearch({ ...query, ...change }).baseline).toBeNull();
    }
  });
  it('discovers alternatives and independently replays originals with a common grid', () => {
    const result = assessResearch(query);
    expect(result).toMatchObject({
      highestPotential: ['A'],
      mostRobust: ['B'],
      status: 'provisional',
    });
    expect(result.candidates.find((c) => c.id === 'A')).toMatchObject({
      version: 2,
      centralPercent: 25,
      passes: 72,
      robust: false,
      worstPercent: 3,
    });
    expect(result.candidates.find((c) => c.id === 'B')).toMatchObject({
      centralPercent: 20,
      passes: 94,
      robust: true,
      worstPercent: 9.25,
    });
    expect(result.candidates[0]?.cases.map((c) => c.id)).toEqual(
      result.candidates[1]?.cases.map((c) => c.id),
    );
    expect(result.objections).toContainEqual(
      expect.objectContaining({
        candidate: 'A',
        version: 1,
        state: 'resolved',
      }),
    );
    expect(result.history.length).toBeGreaterThan(1);
    expect(result.reviews.length).toBeGreaterThan(0);
    for (const check of result.reviews) {
      expect(check.kind).toBe('deterministic');
      expect(check.reason).toMatch(/deterministic/i);
      expect(check).not.toHaveProperty('slot');
      expect(check).not.toHaveProperty('wave');
    }
    expect(
      result.objections.every((o) => o.reason.includes('Deterministic')),
    ).toBe(true);
    expect(verifyResearch(result, 'first')).toBe(true);
    expect(verifyResearch(result, 'new')).toBe(false);
    expect(Object.isFrozen(result.candidates[0])).toBe(true);
    const changed = structuredClone(result);
    changed.candidates[0]!.cases[0]!.remaining = '0';
    expect(verifyResearch(changed, 'first')).toBe(false);
    expect(JSON.stringify(result).length).toBeLessThan(50000);
  });
  it('retains unsupported and conditional proposals without letting them lead', () => {
    const evidence = referenceEvidence();
    evidence.participation = null;
    evidence.studies[0]!.effect = '0.2';
    evidence.studies[1]!.population = 'schoolchildren';
    const result = assessResearch(query, evidence);
    expect(result.highestPotential).toEqual([]);
    expect(result.candidates.find((c) => c.id === 'A')).toMatchObject({
      breakEvenUptake: '0.5',
      centralPercent: null,
    });
    expect(result.candidates.find((c) => c.id === 'B')?.gaps.join()).toMatch(
      /population/i,
    );
    expect(result.candidates.find((c) => c.id === 'AB')?.gaps.join()).toMatch(
      /joint/i,
    );
    expect(result.objections.some((o) => o.state === 'open')).toBe(true);
  });
  it.each([
    'Joint',
    ' JOINT ',
    'Ｊｏｉｎｔ',
    'joint_action',
    'Combined interventions',
  ])(
    'keeps %s out of both rankings even with a complete single-action effect',
    (category) => {
      const evidence = referenceEvidence();
      const study = evidence.studies[1]!;
      study.effect = '1';
      const single = assessResearch(query, evidence).candidates[1]!;
      expect(single).toMatchObject({
        independentlyChecked: true,
        robust: true,
      });
      study.category = category;
      const result = assessResearch(query, evidence);
      expect(result.candidates[1]).toMatchObject({
        independentlyChecked: false,
        remaining: null,
        centralMet: null,
      });
      expect(result.candidates[1]!.gaps.join()).toMatch(/joint.*overlap/i);
      expect(result.highestPotential).toEqual(['A']);
      expect(result.mostRobust).toEqual([]);
      expect(replayUptake(query, '1000', study, single)).toBe(false);
    },
  );
  it('allows sourced new categories, preserves ties, and enforces a budget and a stricter target', () => {
    const evidence = referenceEvidence();
    evidence.studies.push({
      ...evidence.studies[1]!,
      id: 'C',
      category: 'novel design',
      name: 'Another option',
    });
    expect(assessResearch(query, evidence).mostRobust).toEqual(['B', 'C']);
    expect(assessResearch({ ...query, budgetMYR: 0 }).highestPotential).toEqual(
      [],
    );
    const strict = assessResearch({ ...query, targetPercent: 30 });
    expect(strict).toMatchObject({
      highestPotential: [],
      mostRobust: [],
      status: 'shortfall',
      bestShortfall: ['A'],
    });
  });
  it('keeps unaffected findings when time or iterations run out', () => {
    const limited = assessResearch({ ...query, maxIterations: 1 });
    expect(limited.highestPotential).toEqual(['B']);
    expect(limited.history).toHaveLength(1);
    expect(
      assessResearch({ ...query, now: query.deadline }).highestPotential,
    ).toEqual([]);
  });
});

describe('exact matched residuals', () => {
  const batch = (passes: number, tolerance = 10) =>
    evaluateBatch(
      '100',
      Array.from({ length: 100 }, (_, i) => ({
        id: String(i),
        remaining: i < passes ? '90' : '90.000000000001',
      })),
      100,
      10,
      tolerance,
    );
  it('tests inclusion before rounding and applies tolerance to the complete set', () => {
    expect(batch(90)).toMatchObject({ passes: 90, robust: true });
    expect(batch(89)).toMatchObject({ passes: 89, robust: false });
    expect(batch(99, 0).robust).toBe(false);
    expect(batch(100, 0).robust).toBe(true);
  });
  it('keeps missing, duplicate and invalid cases unresolved and worsening negative', () => {
    for (const baseline of ['0', '100']) {
      const output = evaluateBatch(
        baseline,
        [
          { id: 'a', remaining: '50' },
          { id: 'a', remaining: '50' },
          { id: 'b', remaining: null },
        ],
        4,
        10,
        10,
      );
      expect(output.unresolved).toBeGreaterThanOrEqual(3);
      expect(output.robust).toBe(false);
    }
    expect(
      evaluateBatch('100', [{ id: 'a', remaining: '110' }], 1, 10, 0),
    ).toMatchObject({ worstPercent: -10, passes: 0 });
  });
});
