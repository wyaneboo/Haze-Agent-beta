import { z } from 'zod';
import { artifactRefSchema } from './artifacts.js';

const text = z.string().trim().min(1).max(1024);

/** A valuation request binds evidence. Its amount must be reconstructed. */
export const researchValuationSchema = z
  .strictObject({
    schema_version: z.literal('haze.research.valuation.v1'),
    method: z.enum(['financial-incidence.v1', 'social-welfare.v1']),
    baseline: artifactRefSchema,
    account_inputs: artifactRefSchema,
    source_refs: z.array(artifactRefSchema).min(1).max(30),
    source_locator: text,
    basis: text,
    proportionality: z.discriminatedUnion('supported', [
      z.strictObject({ supported: z.literal(false) }),
      z.strictObject({
        supported: z.literal(true),
        source: artifactRefSchema,
        locator: text,
        rationale: text,
      }),
    ]),
  })
  .refine((v) => {
    const refs = [v.baseline, v.account_inputs, ...v.source_refs];
    return new Set(refs.map((r) => r.id)).size === refs.length;
  });
