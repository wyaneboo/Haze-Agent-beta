import { z } from 'zod';
import { artifactRefSchema } from './artifacts.js';
import { timestampSchema } from './common.js';

export const categories = [
  'mortality',
  'public_health',
  'financial_losses',
  'social_welfare',
  'productivity',
] as const;
export type Category = (typeof categories)[number];
export const categorySchema = z.enum(categories);
const minutes = z
  .int()
  .min(1)
  .max(7 * 24 * 60);
const cadence = z
  .strictObject({ min: minutes, normal: minutes, max: minutes })
  .refine((c) => c.min <= c.normal && c.normal <= c.max);
const allowance = z.int().min(0).max(1_000_000).nullable();
export const settingsSchema = z.strictObject({
  categories: z
    .array(
      z.strictObject({
        id: categorySchema,
        enabled: z.boolean(),
        weight: z.number().min(0).max(10000),
      }),
    )
    .length(5)
    .refine(
      (rows) =>
        new Set(rows.map((r) => r.id)).size === 5 &&
        (!rows.some((r) => r.enabled) ||
          rows.some((r) => r.enabled && r.weight > 0)),
    ),
  cadence: z.strictObject({
    news: cadence,
    literature: cadence,
    discovery: cadence,
    reassessment: cadence,
  }),
  adaptive: z.boolean(),
  concurrency: z.int().min(1).max(2),
  iterations: z.int().min(1).max(10),
  objectionMinutes: z.int().min(1).max(120).default(120),
  objectionRounds: z.int().min(1).max(5).default(5),
  idleMinutes: minutes.default(30),
  target: z.number().min(10).max(100),
  tolerance: z.number().min(0).max(10),
  cases: z.int().min(1).max(100),
  auto_reassess: z.boolean(),
  investigate_uncertainty: z.boolean(),
  retain_leaders: z.boolean(),
  daily: z.strictObject({
    model_calls: allowance,
    tool_calls: allowance,
    searches: allowance,
  }),
});
export type Settings = z.infer<typeof settingsSchema>;

const expected_revision = z.int().positive();
export const researchPairedUpdateSchema = z.strictObject({
  schema_version: z.literal('haze.research.paired-update.v1'),
  expected_revision,
  investigation_id: z.uuid(),
  source: artifactRefSchema,
});
export type ResearchPairedUpdate = z.infer<typeof researchPairedUpdateSchema>;

export const researchControlSchema = z.strictObject({
  schema_version: z.literal('haze.research.control.v1'),
  expected_revision,
  action: z.enum(['start', 'stop', 'pause', 'resume']),
});
export const researchAdvanceTarget = z.object({
  investigation_id: z.uuid(),
  run_id: z.uuid(),
  expected_state_revision: expected_revision,
  decision_id: z.string().min(1).max(128),
});
export const researchAdvanceSchema = z.strictObject({
  schema_version: z.literal('haze.research.advance.v1'),
  expected_revision,
  task_id: z.uuid(),
  ...researchAdvanceTarget.shape,
});
export type ResearchAdvance = z.infer<typeof researchAdvanceSchema>;
export const researchRunNextTarget = z.object({
  objective_id: z.uuid(),
  objective_revision: expected_revision,
  next_due: timestampSchema,
});
export const researchRunNextSchema = z.strictObject({
  schema_version: z.literal('haze.research.run-next.v1'),
  expected_revision,
  ...researchRunNextTarget.shape,
});
export type ResearchRunNext = z.infer<typeof researchRunNextSchema>;
export const researchSettingsRequestSchema = z.strictObject({
  schema_version: z.literal('haze.research.settings.v1'),
  expected_revision,
  settings: settingsSchema,
});
export const researchPromoteSchema = z.strictObject({
  schema_version: z.literal('haze.research.promote.v1'),
  expected_revision,
});
export const researchReplacementTarget = z.object({
  investigation_id: z.uuid(),
  run_id: z.uuid(),
  objective_id: z.uuid(),
  objective_revision: expected_revision,
  attempt_ids: z.array(z.uuid()).min(1).max(1000),
});
export const researchReplaceSchema = z.strictObject({
  schema_version: z.literal('haze.research.replace.v1'),
  expected_revision,
  task_id: z.uuid(),
  ...researchReplacementTarget.shape,
  confirm: z.literal(true),
});
export type ResearchReplacement = z.infer<typeof researchReplaceSchema>;
export const researchObjectiveRequestSchema = z.strictObject({
  schema_version: z.literal('haze.research.objective.v1'),
  question: z.string().trim().min(3).max(16000),
  category: categorySchema.optional(),
  context_refs: z.array(artifactRefSchema).max(32).optional(),
});
