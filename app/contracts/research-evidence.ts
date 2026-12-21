import { z } from 'zod';
import { artifactRefSchema } from './artifacts.js';
import { damageApplicabilitySchema } from './damage-evidence-review.js';
import { reductionDecimalSchema } from './damage-reduction.js';
import { identifierSchema, timestampSchema } from './common.js';

const text = z.string().trim().min(1).max(1024);
const refs = z
  .array(artifactRefSchema)
  .min(1)
  .max(32)
  .refine((values) => new Set(values.map((a) => a.id)).size === values.length);
const quantity = reductionDecimalSchema.refine((q) => !q.startsWith('-'));
const fraction = quantity.refine(
  (q) => q === '0' || q === '1' || q.startsWith('0.'),
);
const conditions = z.array(text).min(1).max(16);

/** All capacity quantities use the same unit for this proposed action. */
export const operationalFeasibilitySchema = z.strictObject({
  availableCapacity: quantity,
  requiredCapacity: quantity,
  capacityUnit: text,
  approval: z.enum(['granted', 'not-required', 'pending', 'denied']),
  dependencies: z.enum(['ready', 'missing', 'unknown']),
  availableFrom: z.iso.date(),
});
export type OperationalFeasibility = z.infer<
  typeof operationalFeasibilitySchema
>;

/** Evidence captured for a mechanism. The calculation creates all scenario rows. */
const study = z.strictObject({
  schema_version: z.literal('haze.research.intervention-study.v1'),
  baseline: artifactRefSchema,
  applicability: damageApplicabilitySchema,
  source_refs: refs,
  source_locator: text,
  id: identifierSchema,
  name: text,
  category: text,
  action: text,
  owner: text,
  trigger: text,
  feasibility: operationalFeasibilitySchema.optional(),
  approvals: conditions,
  dependencies: conditions,
  constraints: conditions,
  adverseEffects: conditions,
  costMYR: quantity,
  priceYear: z.int().min(1900).max(2200),
  reach: fraction,
  uptake: fraction.nullable(),
  minUptake: fraction,
  maxUptake: fraction,
});
export const pairedResidualSchema = study.extend({
  method: z.literal('paired-residuals.v1'),
  overlap: text,
  remaining: quantity,
  cases: z
    .array(
      z.strictObject({
        id: identifierSchema,
        readiness: fraction,
        usual: quantity,
        remaining: quantity.nullable(),
      }),
    )
    .max(100),
});
export const interventionStudySchema = z.discriminatedUnion('method', [
  study.extend({ method: z.literal('matched-uptake.v1'), effect: fraction }),
  pairedResidualSchema,
]);
export type PairedResiduals = z.infer<typeof pairedResidualSchema>;

/** An observation belongs to one mechanism and population, never an entire category. */
export const localUptakeSchema = z.strictObject({
  schema_version: z.literal('haze.research.local-uptake.v1'),
  method: z.literal('local-uptake.v1'),
  study: artifactRefSchema,
  applicability: damageApplicabilitySchema,
  uptake: fraction,
  source_refs: refs,
  source_locator: text,
});

/** Two matched outcome totals, never raw pollutant readings. */
export const attributableContrastSchema = z
  .strictObject({
    schema_version: z.literal('haze.research.attributable-contrast.v1'),
    method: z.literal('paired-burdens.v1'),
    applicability: damageApplicabilitySchema,
    observed: quantity,
    counterfactual: quantity,
    observed_locator: text,
    reference_locator: text,
    uncertainty: text,
    source_refs: refs,
  })
  .refine((r) => r.observed_locator !== r.reference_locator);

/** Only a reviewed choice among all comparable estimates can settle a dispute. */
export const reconciliationSchema = z.strictObject({
  schema_version: z.literal('haze.research.reconciliation.v1'),
  method: z.literal('adjudicate-estimates.v1'),
  estimates: refs.refine((values) => values.length >= 2),
  selected: artifactRefSchema,
  rationale: text,
  shared_sources: text,
});

/** Decisions apply to one retained method input and its exact source versions. */
export const researchDecisionSchema = z.strictObject({
  schema_version: z.literal('haze.research.method-decision.v1'),
  subject: artifactRefSchema,
  inputs: refs,
  method: z.enum([
    'paired-burdens.v1',
    'adjudicate-estimates.v1',
    'matched-uptake.v1',
    'local-uptake.v1',
    'paired-residuals.v1',
    'financial-incidence.v1',
    'social-welfare.v1',
  ]),
  verdict: z.enum(['applicable', 'rejected', 'unresolved']),
  expert: z.strictObject({
    name: text,
    qualification: text,
    decision_basis: text,
  }),
  decided_at: timestampSchema,
  expires_at: timestampSchema,
  unresolved_questions: z.array(text).max(64),
  limitations: z.array(text).max(64),
});
