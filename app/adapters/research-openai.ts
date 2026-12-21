import { z } from 'zod';
import type { AgentModelInput } from './agent-model.js';

const completedResearch = z.object({
  purpose: z.literal('decision'),
  request: z.object({
    scope: z.object({
      capability: z.literal('damage-evidence-research'),
      research: z.object({}),
      unattendedResearch: z.boolean().optional(),
    }),
  }),
  decision_id: z.string().min(1).max(128),
  run_id: z.uuid(),
  generation: z.int().positive(),
  objective_revision: z.int().positive(),
  plan_revision: z.int().positive(),
  event_cursor: z.int().nonnegative(),
  assignments: z.array(z.object({ status: z.literal('completed') })).min(1),
  corrections: z.array(z.unknown()).max(0),
  nightshift_selected_inputs: z.array(z.unknown()).max(0).optional(),
  nightshift_chain_grants: z.never().optional(),
  reference_catalog: z
    .array(z.object({ handle: z.string().regex(/^ref:\d+$/) }))
    .min(1)
    .max(200),
});

const choices = z.object({
  items: z.object({ enum: z.array(z.string()).min(1) }),
});
const reviewed = z.object({
  type: z.object({ const: z.literal('finalize') }),
  answer: z.object({ properties: z.object({ citations: choices }) }),
  work_products: choices.extend({ minItems: z.literal(1) }),
});
const actionSchema = z.object({
  properties: z.object({
    action: z.object({
      oneOf: z.array(
        z.object({
          properties: z.looseObject({ type: z.object({ const: z.string() }) }),
        }),
      ),
    }),
  }),
});

const object = (properties: Record<string, unknown>) => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const exact = (value: string | number) => ({
  type: typeof value === 'string' ? 'string' : 'integer',
  enum: [value],
});
const selection = (values: string[], minItems = 0, maxItems = 256) => ({
  type: 'array',
  items: { type: 'string', enum: values },
  minItems,
  maxItems: Math.min(values.length, maxItems),
});
const text = (maxLength: number) => ({
  type: 'string',
  minLength: 1,
  maxLength,
});
const notes = { type: 'array', items: text(4096), maxItems: 64 };

// Only a finished, reviewed plan has this small decision space. Keep the
// original runtime contract for planning, corrections and outstanding work.
// This is a wire format. The Manager still validates the complete proposal,
// including unique citations, held reviews and exact checkpoint identity.
export function openAIResearchSchema(input: AgentModelInput) {
  if (input.role !== 'Manager' || !input.json_mode) return;
  const result = completedResearch.safeParse(input.context);
  if (!result.success) return;
  const schema = actionSchema.safeParse(input.output_schema);
  if (!schema.success) return;
  const ctx = result.data;
  const actions = schema.data.properties.action.oneOf.map((a) => a.properties);
  const branch = (kind: string) => actions.find((a) => a.type.const === kind);
  const final = reviewed.safeParse(branch('finalize'));
  if (!final.success) return;
  const markers = final.data.answer.properties.citations.items.enum;
  const products = final.data.work_products.items.enum;
  const allowed = [
    object({
      type: exact('finalize'),
      answer: object({ text: text(360), citations: selection(markers) }),
      work_products: selection(products, 1),
      uncertainty: notes,
      unfinished: notes,
    }),
  ];
  const unread = choices.safeParse(branch('inspect')?.artifacts);
  if (unread.success)
    allowed.push(
      object({
        type: exact('inspect'),
        artifacts: selection(unread.data.items.enum, 1, 32),
      }),
    );
  if (!ctx.request.scope.unattendedResearch && branch('question'))
    allowed.push(object({ type: exact('question'), prompt: text(2000) }));
  return object({
    id: exact(ctx.decision_id),
    run_id: exact(ctx.run_id),
    generation: exact(ctx.generation),
    objective_revision: exact(ctx.objective_revision),
    plan_revision: exact(ctx.plan_revision),
    event_cursor: exact(ctx.event_cursor),
    explanation: text(4096),
    references: selection(ctx.reference_catalog.map((r) => r.handle)),
    action: { anyOf: allowed },
  });
}
