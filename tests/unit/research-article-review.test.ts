import { expect, it } from 'vitest';
import {
  articleReviewSubjects,
  articleReviewVersion,
  articleReviewSchema,
  validateArticleReview,
  type ArticlePairBinding,
} from '../../app/contracts/research-article-review.js';
import type { ReportedQuantity } from '../../app/contracts/research-preview.js';

const uuid = (n: number) => '5b0e9c6e-3995-4815-b488-00000000000' + n;
const binding: ArticlePairBinding = {
  investigationId: uuid(1),
  taskId: uuid(2),
  runId: uuid(3),
  objectiveId: uuid(4),
  objectiveRevision: 2,
  settingsRevision: 3,
  assessmentSha256: 'a'.repeat(64),
};
const source = { id: uuid(5), version: 4, sha256: 'b'.repeat(64) };
const retained = { ...source, rawHash: 'c'.repeat(64) };
const usual: ReportedQuantity = {
  state: 'needs_review',
  method: 'reported-quantity.v1',
  sourceId: source.id,
  rawSha256: retained.rawHash,
  locator: 'Excerpt sentence 4',
  geography: 'Klang',
  year: 2019,
  mentionedMonth: 'September',
  measure: 'lost_workdays',
  scenario: 'usual',
  value: 42,
  interval: { level: 95, lower: 32, upper: 62 },
};
const intervention: ReportedQuantity = {
  ...usual,
  scenario: 'intervention',
  intervention: 'paid rest breaks',
  value: 24,
  interval: { level: 95, lower: 13, upper: 37 },
};
const subject = { ...binding, source, usual, intervention };
const now = Date.parse('2026-12-01T08:00:00Z');
const decision = {
  schema_version: 'haze.research.article-review.v1',
  subject,
  reviewer: {
    name: 'Example',
    qualification: 'Example qualification',
    independent: true,
    disclosure: 'Example declaration',
  },
  verdict: 'applicable',
  population: 'Employees covered by the study',
  comparator: 'Usual working conditions',
  attribution: 'Workdays lost to haze',
  reason: 'Matched study populations and timing',
  limitations: ['One study only'],
  unresolved: [],
  decidedAt: '2026-12-01T16:00:00+08:00',
  expiresAt: '2027-01-01T00:00:00Z',
};

it('prepares the original pair for review and checks a reply even if JSON keys were reordered', () => {
  const subjects = articleReviewSubjects(
    binding,
    [intervention, usual],
    [retained],
  );
  expect(subjects).toEqual([subject]);
  expect(articleReviewVersion).toBe(decision.schema_version);
  const reply = {
    ...decision,
    subject: {
      intervention,
      usual,
      source: { version: 4, sha256: source.sha256, id: source.id },
      ...binding,
    },
  };
  expect(validateArticleReview(reply, subjects, now)).toEqual(decision);
  expect(
    articleReviewSchema.safeParse({
      ...decision,
      scientificallyQualified: true,
    }).success,
  ).toBe(false);
});

const subjects = () =>
  articleReviewSubjects(binding, [usual, intervention], [retained]);
it('keeps signed comparisons intact and refuses a zero denominator', () => {
  for (const value of [0, 42, 60]) {
    const next = {
      ...intervention,
      value,
      interval: { level: 95 as const, lower: 0, upper: 70 },
    };
    expect(
      articleReviewSubjects(binding, [usual, next], [retained])[0]?.intervention
        .value,
    ).toBe(value);
  }
  expect(
    articleReviewSubjects(
      binding,
      [{ ...usual, value: 0, interval: undefined }, intervention],
      [retained],
    ),
  ).toEqual([]);
});

it('requires exactly one original of each kind at the same locator with matching scope and raw bytes', () => {
  for (const change of [
    { rawSha256: 'e'.repeat(64) },
    { sourceId: uuid(9) },
    { locator: 'Excerpt sentence 5' },
    { year: 2018 },
    { mentionedMonth: undefined },
    { geography: 'Selangor' },
    { measure: 'deaths' },
    { interval: { level: 95, lower: 27, upper: 40 } },
    { excess: true },
    { citation: '[5]' },
    { intervention: '   ' },
  ] as const) {
    const changed = { ...intervention, ...change };
    expect(
      articleReviewSubjects(binding, [usual, changed], [retained]),
    ).toEqual([]);
    expect(
      articleReviewSchema.safeParse({
        ...decision,
        subject: { ...subject, intervention: changed },
      }).success,
    ).toBe(false);
  }
  for (const rows of [
    [usual],
    [intervention],
    [usual, intervention, intervention],
    [usual, usual, intervention],
    [usual, intervention, { ...intervention, intervention: 'remote work' }],
    [
      usual,
      intervention,
      { ...usual, locator: 'Another locator', rawSha256: 'e'.repeat(64) },
    ],
    [usual, { ...intervention, intervention: undefined }],
    [
      { ...usual, measure: 'valued_health_loss_usd' },
      { ...intervention, measure: 'valued_health_loss_usd' },
    ],
  ] as const)
    expect(articleReviewSubjects(binding, rows, [retained])).toEqual([]);
});

it('supports distinct passages without combining them or resolving a duplicate by order', () => {
  const other = { ...usual, locator: 'Excerpt sentence 2' };
  const another = { ...intervention, locator: other.locator };
  const pairs = articleReviewSubjects(
    binding,
    [usual, another, other, intervention],
    [retained],
  );
  expect(pairs).toHaveLength(2);
  expect(validateArticleReview(decision, pairs, now)).toEqual(decision);
  const changed = { ...pairs[0]!, usual: { ...pairs[0]!.usual, value: 41 } };
  expect(
    validateArticleReview(decision, [changed, ...pairs], now),
  ).toBeUndefined();
  expect(
    validateArticleReview(decision, [...pairs, ...pairs], now),
  ).toBeUndefined();
});

it('declines ambiguous or incomplete retained article provenance', () => {
  for (const records of [
    [],
    [retained, retained],
    [retained, { ...retained, version: 1 }],
    [retained, { ...retained, sha256: 'd'.repeat(64) }],
    [{ ...retained, rawHash: undefined }],
    [{ ...retained, rawHash: 'f'.repeat(64) }],
    [{ ...retained, version: 0 }],
    [{ ...retained, version: undefined }],
    [{ ...retained, synthetic: true }],
    [{ ...retained, sha256: 'fake' }],
  ] as const)
    expect(
      articleReviewSubjects(binding, [usual, intervention], records),
    ).toEqual([]);
});

it('binds both original observations, uncertainty bounds, source revision, investigation and settings', () => {
  for (const change of [
    { investigationId: uuid(8) },
    { taskId: uuid(8) },
    { runId: uuid(8) },
    { objectiveId: uuid(8) },
    { objectiveRevision: 1 },
    { settingsRevision: 2 },
    { assessmentSha256: 'f'.repeat(64) },
    { source: { ...source, version: 5 } },
    { source: { ...source, sha256: 'e'.repeat(64) } },
    { source: { ...source, id: uuid(8) } },
    { usual: { ...usual, value: 41 } },
    { usual: { ...usual, interval: { level: 95, lower: 31, upper: 62 } } },
    {
      intervention: {
        ...intervention,
        interval: { level: 95, lower: 12, upper: 37 },
      },
    },
    { intervention: { ...intervention, value: 25 } },
    { intervention: { ...intervention, intervention: 'remote work' } },
    { usual: { ...usual, locator: 'Other' } },
    { intervention: { ...intervention, locator: 'Other' } },
  ]) {
    expect(
      validateArticleReview(
        { ...decision, subject: { ...subject, ...change } },
        subjects(),
        now,
      ),
    ).toBeUndefined();
  }
});

it('requires a current dated declaration and never treats an applicable decision with unresolved questions as complete', () => {
  const ready = subjects();
  for (const change of [
    { schema_version: 'haze.research.article-review.v2' },
    { schema_version: undefined },
    { verdict: 'approved' },
    { unresolved: ['Exposure?'] },
    { limitations: [] },
    { reviewer: { ...decision.reviewer, independent: false } },
    { population: '  ' },
    { attribution: '' },
    { decidedAt: '2026-12-01' },
    { decidedAt: '2026-12-01T08:00:01Z' },
    { expiresAt: decision.decidedAt },
    { decidedAt: '2019-01-01T00:00:00Z' },
    { expiresAt: '2026-11-31T00:00:00Z' },
    {
      subject: {
        ...subject,
        usual: { ...usual, method: 'reported-quantity.v2' },
      },
    },
  ])
    expect(
      validateArticleReview({ ...decision, ...change }, ready, now),
    ).toBeUndefined();
  expect(validateArticleReview(decision, ready, NaN)).toBeUndefined();
  expect(
    validateArticleReview(decision, ready, Date.parse(decision.expiresAt)),
  ).toBeUndefined();
  expect(
    validateArticleReview(decision, ready, Date.parse(decision.expiresAt) - 1),
  ).toEqual(decision);
  for (const verdict of ['unresolved', 'rejected']) {
    const response = {
      ...decision,
      verdict,
      unresolved: ['Study participation unclear.'],
    };
    expect(validateArticleReview(response, ready, now)).toEqual(response);
  }
});
