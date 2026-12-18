import { z } from 'zod';
import { artifactRefSchema } from './artifacts.js';
import { timestampSchema } from './common.js';
import type { ReportedQuantity } from './research-preview.js';

export const articleReviewVersion = 'haze.research.article-review.v1';

const hash = artifactRefSchema.shape.sha256;
const positive = z.int().positive();
const count = z.int().nonnegative();
const text = z.string().trim().min(1).max(2048);
const months = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const meaningful = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .refine((s) => s === s.trim());

const bindingSchema = z.strictObject({
  investigationId: z.uuid(),
  taskId: z.uuid(),
  runId: z.uuid(),
  objectiveId: z.uuid(),
  objectiveRevision: positive,
  settingsRevision: positive,
  assessmentSha256: hash,
});
export type ArticlePairBinding = z.infer<typeof bindingSchema>;

// Compared original counts only. Excess mortality, secondary citations and
// currency valuations have different meanings and cannot bind either arm.
const arm = z.strictObject({
  state: z.literal('needs_review'),
  method: z.literal('reported-quantity.v1'),
  sourceId: z.uuid(),
  rawSha256: hash,
  locator: meaningful(2048),
  geography: meaningful(120),
  year: z.int().min(1900).max(2099),
  mentionedMonth: z.enum(months).optional(),
  measure: z.enum(['deaths', 'hospital_admissions', 'lost_workdays']),
  interval: z
    .strictObject({ level: z.literal(95), lower: count, upper: count })
    .optional(),
});
export const articleReviewSubjectSchema = bindingSchema
  .extend({
    source: artifactRefSchema,
    usual: arm.extend({ scenario: z.literal('usual'), value: positive }),
    intervention: arm.extend({
      scenario: z.literal('intervention'),
      value: count,
      intervention: meaningful(60),
    }),
  })
  .refine(
    ({ source, usual, intervention }) =>
      source.id === usual.sourceId &&
      source.id === intervention.sourceId &&
      usual.locator === intervention.locator &&
      usual.rawSha256 === intervention.rawSha256 &&
      usual.measure === intervention.measure &&
      usual.geography === intervention.geography &&
      usual.year === intervention.year &&
      usual.mentionedMonth === intervention.mentionedMonth &&
      [usual, intervention].every(
        ({ value, interval }) =>
          !interval || (interval.lower <= value && value <= interval.upper),
      ),
  );
export type ArticleReviewSubject = z.infer<typeof articleReviewSubjectSchema>;

export const articleReviewSchema = z
  .strictObject({
    schema_version: z.literal(articleReviewVersion),
    subject: articleReviewSubjectSchema,
    reviewer: z.strictObject({
      name: text,
      qualification: text,
      disclosure: text,
      independent: z.literal(true),
    }),
    verdict: z.enum(['applicable', 'rejected', 'unresolved']),
    population: text,
    comparator: text,
    attribution: text,
    reason: text,
    limitations: z.array(text).min(1).max(32),
    unresolved: z.array(text).max(32),
    decidedAt: timestampSchema,
    expiresAt: timestampSchema,
  })
  .refine(({ verdict, unresolved, subject, decidedAt, expiresAt }) => {
    const { year, mentionedMonth } = subject.usual;
    const end = Date.UTC(
      year,
      mentionedMonth ? months.indexOf(mentionedMonth) + 1 : 12,
      1,
    );
    return (
      (verdict !== 'applicable' || unresolved.length === 0) &&
      Date.parse(decidedAt) >= end &&
      Date.parse(expiresAt) > Date.parse(decidedAt)
    );
  });
export type ArticleReview = z.infer<typeof articleReviewSchema>;

type ArticleSource = {
  id: string;
  version?: number | undefined;
  sha256: string;
  rawHash?: string | undefined;
  synthetic?: boolean | undefined;
};

export function articleReviewSubjects(
  binding: ArticlePairBinding,
  readings: readonly ReportedQuantity[],
  sources: readonly ArticleSource[],
): ArticleReviewSubject[] {
  const subjects: ArticleReviewSubject[] = [];
  for (const usual of readings) {
    if (usual.scenario !== 'usual') continue;
    const records = sources.filter((s) => s.id === usual.sourceId);
    const [source] = records;
    if (
      !source ||
      records.length !== 1 ||
      source.synthetic ||
      source.rawHash !== usual.rawSha256
    )
      continue;
    const { id, version, sha256 } = source;
    const article = readings.filter((r) => r.sourceId === id);
    if (article.some((r) => r.rawSha256 !== source.rawHash)) continue;
    const passage = article.filter((r) => r.locator === usual.locator);
    if (passage.length !== 2) continue;
    const intervention = passage.find((r) => r.scenario === 'intervention');
    const pair = articleReviewSubjectSchema.safeParse({
      ...binding,
      source: { id, version, sha256 },
      usual,
      intervention,
    });
    if (pair.success) subjects.push(pair.data);
  }
  return subjects;
}

/** Match against subjects reconstructed from retained evidence by the caller.
 * This validates a submitted opinion, including a dissenting one. It cannot
 * authenticate an identity or confer scientific or operational authority. */
export function validateArticleReview(
  raw: unknown,
  subjects: readonly ArticleReviewSubject[],
  now: number,
): ArticleReview | undefined {
  const review = articleReviewSchema.safeParse(raw).data;
  if (
    !review ||
    !(Date.parse(review.decidedAt) <= now && now < Date.parse(review.expiresAt))
  )
    return;
  // Parse both sides with the same closed schema to put even nested objects
  // in field order without requiring a Node-only hashing library.
  const matches = subjects.filter(
    (s) =>
      s.source.id === review.subject.source.id &&
      s.usual.locator === review.subject.usual.locator,
  );
  if (matches.length !== 1) return;
  const original = articleReviewSubjectSchema.safeParse(matches[0]).data;
  if (JSON.stringify(original) === JSON.stringify(review.subject))
    return review;
}
