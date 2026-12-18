import { z } from 'zod';
import { timestampSchema } from './common.js';

const text = z.string().trim().min(1).max(2048);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const verdict = z.enum(['applicable', 'rejected', 'unresolved']);
const finding = z
  .strictObject({
    verdict,
    basis: text,
    unresolved_questions: z.array(text).max(32),
  })
  .refine((f) => f.verdict !== 'applicable' || !f.unresolved_questions.length);

export const peatlandReviewVersion = 'haze.research.peatland-review.v1';

/** An externally supplied opinion. Never grants a workflow permission. */
export const peatlandDecisionSchema = z.strictObject({
  schema_version: z.literal(peatlandReviewVersion),
  case: z.literal('MY-2015-haze-peat-restoration'),
  method: z.literal('my-2015.v1'),
  intended_use: z.literal(
    'malaysia-national-and-per-resident-2015-usd-historical-only',
  ),
  edition: z.union([z.literal(2016), z.literal(2017)]),
  sha256: z.strictObject({
    manifest: hash,
    study: hash,
    supplement: hash,
    review: hash,
    thesis: hash,
    population: hash,
    population_record: hash,
  }),
  expert: z.strictObject({
    name: text,
    qualification: text,
    independent: z.literal(true),
    disclosure: text,
  }),
  national: finding,
  per_resident: finding,
  limitations: z.array(text).min(1).max(32),
  decided_at: timestampSchema,
  expires_at: timestampSchema,
});

// Project only the scope and verdicts into summaries. The original record
// retains the expert's identity, rationale, disclosures and limitations.
export const peatlandReviewSchema = z.discriminatedUnion('state', [
  z.strictObject({
    state: z.literal('recorded'),
    sourceIds: z.array(z.uuid()).length(1),
    national: verdict,
    perResident: verdict,
    decidedAt: timestampSchema,
    expiresAt: timestampSchema,
  }),
  z.strictObject({
    state: z.enum(['invalid', 'expired', 'mismatch', 'conflict']),
    sourceIds: z.array(z.uuid()).min(1),
  }),
]);
export type PeatlandReview = z.infer<typeof peatlandReviewSchema>;
