import { expect, it } from 'vitest';
import { createManagerReferenceContract } from '../../app/orchestration/manager-reference-contract.js';
import { managerDecisionSchema } from '../../app/contracts/manager.js';
import { resolveAgentModel } from '../../app/adapters/agent-model.js';

const id = '11111111-1111-4111-8111-111111111111';
const source = { id, version: 1, sha256: 'a'.repeat(64) };
const calculation = { ...source, id: '22222222-2222-4222-8222-222222222222' };
const held = { ...source, id: '33333333-3333-4333-8333-333333333333' };
const checkpoint = {
  decision_id: 'decision',
  run_id: id,
  generation: 1,
  objective_revision: 1,
  plan_revision: 1,
  event_cursor: 9,
};
it.each([true, false])(
  'keeps cloud research citations separate from work products and held proposals (scheduled %s)',
  async (scheduled) => {
    const ctx = {
      purpose: 'decision',
      ...checkpoint,
      request: {
        objective: 'Compare health losses',
        scope: {
          capability: 'damage-evidence-research',
          ...(scheduled ? { unattendedResearch: true } : {}),
          research: {
            question: 'Compare health losses',
            category: 'public_health',
          },
        },
        context_refs: [],
      },
      assignments: [{ id, status: 'completed' }],
      artifacts: [
        { ref: source, kind: 'damage.evidence.capture', current: true },
        { ref: calculation, kind: 'research.calculation', current: true },
        { ref: held, kind: 'research.proposals', current: true },
      ],
      reviews: [
        { artifact: held, verdict: 'needs_review' },
        { artifact: calculation, verdict: 'supported' },
      ],
      inspections: [],
      corrections: [],
      capabilities: [],
    };
    const contract = createManagerReferenceContract(
      ctx,
      managerDecisionSchema,
      undefined,
      { citationList: true },
    );
    const wire = JSON.stringify(contract.outputSchema);
    expect(wire).toContain('"citations"');
    expect(wire).toContain('"[ref:1]"');
    expect(wire).toContain('one sentence');
    expect(wire).not.toContain('"[ref:2]"');
    expect(wire).not.toContain('"[ref:3]"');
    expect(wire.includes('"const":"question"')).toBe(!scheduled);
    const { decision_id, ...keys } = checkpoint;
    const proposal = {
      ...keys,
      id: decision_id,
      explanation: 'Publish the conditional result.',
      references: [],
      action: {
        type: 'finalize',
        answer: { text: 'Conditional estimate.', citations: ['[ref:1]'] },
        work_products: ['ref:2'],
        uncertainty: [],
        unfinished: [],
      },
    };
    // A separate runtime instance parses the response. Never relax validation for the wire format.
    const parser = createManagerReferenceContract(ctx).schema;
    expect(parser.parse(proposal).action).toMatchObject({
      answer: 'Conditional estimate. [E1]',
      sources: [source],
      work_products: [calculation],
    });
    for (const patch of [
      { sources: ['ref:1'] },
      { answer: { text: 'Held.', citations: ['[ref:3]'] } },
      { answer: { text: 'Calculation.', citations: ['[ref:2]'] } },
      { answer: { text: 'Duplicate.', citations: ['[ref:1]', '[ref:1]'] } },
      { answer: { text: 'Unselected [ref:3]', citations: [] } },
      { answer: { text: 'a'.repeat(361), citations: ['[ref:1]'] } },
      { work_products: [] },
    ])
      expect(
        parser.safeParse({
          ...proposal,
          action: { ...proposal.action, ...patch },
        }).success,
      ).toBe(false);

    const requests: Record<string, unknown>[] = [];
    const model = resolveAgentModel(
      {
        HAZE_PROVIDER: 'openai-compatible',
        HAZE_PROVIDER_BASE_URL: 'https://api.openai.com/v1',
        HAZE_MODEL: 'gpt-6-luna',
        HAZE_PROVIDER_API_KEY: 'unit-test-only',
      },
      async (_url, init) => {
        requests.push(
          (await new Response(init?.body).json()) as Record<string, unknown>,
        );
        return Response.json({
          id: 'fixture',
          model: 'gpt-6-luna',
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: JSON.stringify(proposal) },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 12 },
        });
      },
    );
    const complete = (context: unknown) =>
      model.complete(
        {
          role: 'Manager',
          instruction: 'Return a JSON decision.',
          context,
          json_mode: true,
          output_schema: contract.outputSchema,
        },
        new AbortController().signal,
      );
    const request = { ...ctx, reference_catalog: contract.referenceCatalog };
    await complete(request);
    const strict = requests[0]?.response_format;
    expect(strict).toMatchObject({
      type: 'json_schema',
      json_schema: {
        strict: true,
        schema: {
          additionalProperties: false,
          properties: {
            event_cursor: { enum: [checkpoint.event_cursor] },
          },
        },
      },
    });
    const final = 'json_schema.schema.properties.action.anyOf.0.properties';
    expect(strict).toHaveProperty(final + '.type.enum', ['finalize']);
    expect(strict).toHaveProperty(
      final + '.answer.properties.citations.items',
      {
        type: 'string',
        enum: ['[ref:1]'],
      },
    );
    expect(strict).toHaveProperty(
      final + '.answer.properties.text.maxLength',
      360,
    );
    expect(strict).toHaveProperty(final + '.work_products.items', {
      type: 'string',
      enum: ['ref:2'],
    });
    const format = JSON.stringify(strict);
    expect(format.includes('"question"')).toBe(!scheduled);
    expect(format).toContain('"inspect"');
    expect(format).not.toMatch(/"uniqueItems"|"oneOf"|"allOf"|"\$ref"/);
    expect(JSON.stringify(contract.outputSchema)).toBe(wire);
    // Requests with outstanding work or corrections retain the full runtime
    // plan choices. A provider format can never reassign work on their behalf.
    for (const other of [
      { ...request, assignments: [{ status: 'running' }] },
      { ...request, corrections: [{ passage: 'Revise the scope.' }] },
      { ...request, nightshift_selected_inputs: [{ id }] },
      { ...request, request: { scope: { capability: 'other' } } },
    ])
      await complete(other);
    expect(
      requests
        .slice(1)
        .every(
          (r) => JSON.stringify(r.response_format) === '{"type":"json_object"}',
        ),
    ).toBe(true);
  },
);
