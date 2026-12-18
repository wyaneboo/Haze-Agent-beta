import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { EffectiveModelRoute } from '../contracts/model-routes.js';
import {
  AgentModelResponseError,
  AgentModelOutcomeUnknownError,
  readCompletion,
  type AgentModel,
  type AgentModelInput,
  type AgentModelReceipt,
} from './agent-model.js';

const base = 'http://127.0.0.1:11434/api';
const scheduledContract = 'ollama-scheduled-research-v1';
const interactiveContract = 'ollama-interactive-research-v1';
export const RESEARCH_OLLAMA_MAX_OUTPUT = 850;
const settings = {
  num_ctx: 8192,
  num_batch: 128,
  num_thread: 3,
  temperature: 0,
} as const;
const cpuSettings = { ...settings, num_gpu: 0 } as const;
// Local aliases are mutable. Check the actual installed edition before spending
// a model call. This adapter cannot pull weights or create or update aliases.
const editions = new Map([
  [
    'qwen2.5:1.5b',
    '65ec06548149b04c096a120e4a6da9d4017ea809c91734ea5631e89f96ddc57b',
  ],
  [
    'haze-sample-qwen2.5-7b-16k-v1:latest',
    '2a42d04ce261102e56a2a09a59174724cba6c125fe1b077b525eba69f5ec9a52',
  ],
  [
    'qwen2.5:7b',
    '845dbda0ea48ed749caafd9e6037047aa19acfcfd82e704d7ca97d631a0b697e',
  ],
]);
function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export function isResearchOllamaRoute(route: EffectiveModelRoute) {
  return (
    route.capability_contract.id === scheduledContract ||
    route.capability_contract.id === interactiveContract
  );
}
export function researchOllamaRoute(
  model: string,
  kind: 'scheduled' | 'interactive' = 'scheduled',
  cpuOnly = false,
): EffectiveModelRoute {
  const contractId =
    kind === 'interactive' ? interactiveContract : scheduledContract;
  const digest = editions.get(model);
  if (!digest)
    throw new Error(
      'Select an installed Qwen 2.5 1.5B or 7B model with a supported digest for local research.',
    );
  const contract = Object.freeze({
    version: 1 as const,
    id: contractId,
    hash: hash({
      contractId,
      digest,
      settings: cpuOnly ? cpuSettings : settings,
      ...(cpuOnly ? { brief: 'research-manager.v1' } : {}),
      max: RESEARCH_OLLAMA_MAX_OUTPUT,
    }),
  });
  const data = {
    version: 1 as const,
    profile: kind + '-research' + (cpuOnly ? '-cpu' : ''),
    provider: 'openai-compatible' as const,
    requested_model: model,
    base_url: base,
    credential_ref: null,
    capability_contract: contract,
    policy: 'provider-default' as const,
  };
  return Object.freeze({ ...data, route_id: 'route-' + hash(data) });
}

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const contextSchema = z.object({
  purpose: z.literal('decision'),
  request: z.object({
    scope: z.object({
      capability: z.literal('damage-evidence-research'),
      unattendedResearch: z.literal(true).optional(),
      localResearchRoute: z.string().optional(),
      research: z.object({}),
    }),
  }),
  decision_id: z.string().min(1),
  run_id: z.uuid(),
  generation: z.int().positive(),
  objective_revision: z.int().positive(),
  plan_revision: z.int().nonnegative(),
  event_cursor: z.int().nonnegative(),
  assignments: z.array(z.object({ status: z.string() })),
  reference_catalog: z.array(z.unknown()).optional(),
  nightshift_selected_inputs: z.array(z.unknown()).max(0).optional(),
});
const invalidContract = () =>
  new Error(
    'The local research model requires a registered Manager decision matching its pinned research route.',
  );

// Scheduled research publishes the reconstructed assessment separately.
// Keep the model's explanatory text within its existing token reservation.
// Never truncate an actual response, a source or an authority identifier.
function boundText(
  definitions: unknown,
  value: unknown,
  characters: number,
  items = 2,
) {
  if (!record(value)) return;
  // The runtime shares short text definitions through local JSON refs.
  // Inline a fresh copy for this field only. Other fields keep their bounds.
  if (
    typeof value.$ref === 'string' &&
    value.$ref.startsWith('#/$defs/') &&
    record(definitions)
  ) {
    const text = definitions[value.$ref.slice('#/$defs/'.length)];
    if (record(text) && text.type === 'string') {
      delete value.$ref;
      Object.assign(value, text);
    }
  }
  if (value.type === 'string') {
    value.maxLength = Math.min(
      characters,
      typeof value.maxLength === 'number' ? value.maxLength : characters,
    );
  } else if (value.type === 'array' && record(value.items)) {
    value.maxItems = Math.min(
      items,
      typeof value.maxItems === 'number' ? value.maxItems : items,
    );
    boundText(definitions, value.items, characters);
  }
}
// Only constrain the wire format. The original authority schema and all
// dispatch, dependency and review checks apply to the returned proposal.
function nativeSchema(input: AgentModelInput, route: EffectiveModelRoute) {
  const result = contextSchema.safeParse(input.context);
  const schema = structuredClone(input.output_schema);
  if (
    !result.success ||
    input.role !== 'Manager' ||
    !input.json_mode ||
    !record(schema) ||
    !record(schema.properties) ||
    !record(schema.properties.action) ||
    !Array.isArray(schema.required)
  )
    throw invalidContract();
  const context = result.data;
  const interactive = route.capability_contract.id === interactiveContract;
  const scope = context.request.scope;
  if (
    interactive
      ? scope.unattendedResearch || scope.localResearchRoute !== route.route_id
      : !scope.unattendedResearch || scope.localResearchRoute !== undefined
  )
    throw invalidContract();
  const brief = (value: unknown, chars: number, items = 2) =>
    boundText(schema.$defs, value, chars, items);
  const initial = !context.assignments.length;
  const active = context.assignments.some((a) =>
    ['queued', 'running', 'paused'].includes(a.status),
  );
  const props = schema.properties;
  const primary = schema.properties.action;
  const branches: unknown[] = Array.isArray(primary.anyOf)
    ? primary.anyOf
    : [primary];
  const options: unknown[] = branches.flatMap((v: unknown): unknown[] =>
    record(v) && Array.isArray(v.oneOf) ? v.oneOf : [v],
  );
  const retained = [];
  for (const branch of options) {
    if (
      !record(branch) ||
      !record(branch.properties) ||
      !record(branch.properties.type)
    )
      throw invalidContract();
    const kind = branch.properties.type.const;
    if (kind === 'question') {
      if (!interactive) throw invalidContract();
      if (active) continue;
      brief(branch.properties.prompt, 240);
    } else if (
      kind === 'apply_plan' &&
      initial &&
      record(branch.properties.template)
    ) {
      const handles = branch.properties.template.enum;
      const handle = 'plan:damage-evidence-research';
      if (!Array.isArray(handles) || !handles.includes(handle))
        throw invalidContract();
      branch.properties.template.enum = [handle];
    } else if (kind === 'finalize' && !initial && !active) {
      delete branch.properties.nightshift_unresolved_jobs;
      const sources = branch.properties.sources;
      if (
        record(sources) &&
        record(sources.items) &&
        Array.isArray(sources.items.enum) &&
        sources.items.enum.length &&
        Array.isArray(branch.required)
      ) {
        const markers = sources.items.enum.map((h: unknown) => {
          if (typeof h !== 'string' || !/^ref:\d+$/u.test(h))
            throw invalidContract();
          return '[' + h + ']';
        });
        branch.properties.answer = {
          type: 'object',
          required: ['text', 'citations'],
          additionalProperties: false,
          properties: {
            text: {
              type: 'string',
              minLength: 1,
              maxLength: 360,
              description: 'Brief text without inline markers.',
            },
            citations: {
              type: 'array',
              items: { type: 'string', enum: markers },
              maxItems: markers.length,
              description:
                'Explicitly cite the sources for this text once each, in order.',
            },
          },
        };
        delete branch.properties.sources;
        branch.required = branch.required.filter(
          (name: unknown) => name !== 'sources',
        );
      }
      for (const field of ['sources', 'work_products']) {
        const selection = branch.properties[field];
        if (record(selection) && selection.maxItems === 0)
          branch.properties[field] = { const: [] };
        else if (
          record(selection) &&
          record(selection.items) &&
          Array.isArray(selection.items.enum)
        )
          selection.maxItems = selection.items.enum.length;
      }
    } else if (kind === 'wait' && active) {
      // Only wait while there is outstanding work.
    } else if (
      kind === 'inspect' &&
      !initial &&
      context.reference_catalog?.length
    ) {
      // Keep the dynamic unread handle list verbatim.
    } else continue;
    brief(branch.properties.reason, 200);
    brief(branch.properties.answer, 360);
    brief(branch.properties.uncertainty, 96);
    brief(branch.properties.unfinished, 96);
    retained.push(branch);
  }
  if (!retained.length) throw invalidContract();
  // The native decoder accepts a subset of the provider schema. The runtime
  // validates the full union, including the cross-field constraints in allOf.
  delete schema.allOf;
  delete props.recovery_of;
  props.action = { anyOf: retained };
  for (const key of [
    'run_id',
    'generation',
    'objective_revision',
    'plan_revision',
    'event_cursor',
  ] as const)
    props[key] = { const: context[key] };
  props.id = { const: context.decision_id };
  brief(props.explanation, 200);
  if (!context.reference_catalog?.length) props.references = { const: [] };
  else if (record(props.references))
    props.references.maxItems = context.reference_catalog.length;
  if (!initial) delete props.interpretation;
  else {
    const interpretation = props.interpretation;
    if (!record(interpretation) || !record(interpretation.properties))
      throw invalidContract();
    const fields = interpretation.properties;
    brief(fields.scope, 240);
    brief(fields.intended_use, 120);
    brief(fields.deliverables, 96, 3);
    brief(fields.assumptions, 96);
    brief(fields.stopping_conditions, 96);
    if (!schema.required.includes('interpretation'))
      schema.required.push('interpretation');
  }
  return schema;
}

function bodyFor(
  input: AgentModelInput,
  model: string,
  route: EffectiveModelRoute,
) {
  const max = input.max_output_tokens;
  if (
    !max ||
    !Number.isSafeInteger(max) ||
    max < 1 ||
    max > RESEARCH_OLLAMA_MAX_OUTPUT ||
    !input.instruction.trim() ||
    input.instruction.length > 12000
  )
    throw invalidContract();
  const format = nativeSchema(input, route);
  const cpuOnly = route.profile.endsWith('-cpu');
  const guidance =
    route.capability_contract.id === interactiveContract
      ? 'You are answering a tracked research request. Use the registered plan when the question is clear. Only ask for clarification if the user must resolve a material ambiguity. Missing study evidence is a gap for you to report.'
      : 'Scheduled research has no operator.';
  const messages = [
    {
      role: 'system',
      content:
        'You are Manager.\n' +
        input.instruction +
        '\n' +
        guidance +
        ' Return one short JSON decision. Keep each text field to one short sentence. The service publishes the checked assessment separately.' +
        (cpuOnly
          ? ' Choose one action permitted by the native schema. Use apply_plan only initially. Never repeat a reference.'
          : ' Choose an available action from required_json_schema. Respect holds, record gaps and leave unavailable evidence out of all selections. Never repeat a reference.\nrequired_json_schema:\n' +
            JSON.stringify(format)),
    },
    { role: 'user', content: JSON.stringify(input.context) },
  ];
  const body = JSON.stringify({
    model,
    messages,
    format,
    stream: false,
    keep_alive: '30s',
    options: {
      ...(cpuOnly ? cpuSettings : settings),
      num_predict: max,
    },
  });
  if (Buffer.byteLength(body) > 131072) throw invalidContract();
  return body;
}

function validCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}
function reply(
  value: unknown,
  model: string,
  max: number,
  status: number,
  retryAt?: number,
) {
  const raw = record(value) ? value : {};
  const receipt: AgentModelReceipt = {
    response_model:
      typeof raw.model === 'string' && raw.model.length <= 256
        ? raw.model
        : null,
    response_id: null,
    input_tokens: validCount(raw.prompt_eval_count),
    output_tokens: validCount(raw.eval_count),
    response_status:
      typeof raw.done_reason === 'string' && raw.done_reason.length <= 64
        ? raw.done_reason
        : null,
    http_status: status,
    ...(retryAt ? { retry_at: retryAt } : {}),
  };
  if (
    status !== 200 ||
    raw.done !== true ||
    raw.done_reason !== 'stop' ||
    raw.model !== model ||
    !receipt.input_tokens ||
    receipt.input_tokens >= settings.num_ctx ||
    !receipt.output_tokens ||
    receipt.output_tokens > max ||
    receipt.input_tokens + receipt.output_tokens > settings.num_ctx ||
    !record(raw.message) ||
    raw.message.role !== 'assistant' ||
    typeof raw.message.content !== 'string' ||
    !raw.message.content.trim() ||
    raw.message.content.length > 12000
  )
    throw new AgentModelResponseError(
      raw.done_reason === 'length'
        ? 'The local Manager reached its output limit. The incomplete decision was discarded.'
        : 'Local research inference returned an incomplete or incompatible response (HTTP ' +
            status +
            ').',
      receipt,
      null,
    );
  return { text: raw.message.content.trim(), receipt };
}

// Preserve only the retry deadline. Never copy provider error bodies or headers
// into the scheduler's state or send them to other investigations.
function retryDeadline(response: Response) {
  const value = response.headers.get('Retry-After')?.trim();
  if (!value) return;
  const now = Date.now();
  const time = /^\d+$/.test(value)
    ? now + Number(value) * 1000
    : value.endsWith(' GMT')
      ? Date.parse(value)
      : NaN;
  return time > now && time <= 253402300799999 ? time : undefined;
}
export class LocalResearchUnavailable extends Error {
  constructor(readonly retryAt?: number) {
    super(
      'The pinned Ollama model is unavailable on this computer. Check the local server and installed model edition.',
    );
  }
}

// Transport or stream cancellation may stall. Stop waiting at the model
// deadline even if the transport never settles. Never dispatch a retry.
async function localRequest(
  fetcher: typeof fetch,
  path: '/tags' | '/chat',
  caller: AbortSignal,
  body?: string,
) {
  caller.throwIfAborted();
  const limit = new AbortController();
  const signal = AbortSignal.any([caller, limit.signal]);
  const timer = setTimeout(
    () => limit.abort(),
    path === '/tags' ? 5000 : 120000,
  );
  let onAbort: () => void;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Local request aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const send = async () => {
    const response = await fetcher(base + path, {
      redirect: 'error',
      signal,
      ...(body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
          }),
    });
    if (!response.ok || signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
      return {
        status: response.status,
        value: undefined,
        retryAt: retryDeadline(response),
      };
    }
    const value = await readCompletion(response, signal);
    signal.throwIfAborted();
    return { status: response.status, value, retryAt: undefined };
  };
  try {
    return await Promise.race([send(), aborted]);
  } catch (error) {
    caller.throwIfAborted();
    if (limit.signal.aborted && path === '/chat')
      throw new AgentModelOutcomeUnknownError(
        'Local research inference timed out.',
      );
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort!);
  }
}

export async function prepareResearchOllama(
  route: EffectiveModelRoute,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<AgentModel> {
  signal.throwIfAborted();
  const model = route.requested_model;
  const kind =
    route.capability_contract.id === interactiveContract
      ? 'interactive'
      : 'scheduled';
  if (
    !model ||
    !isDeepStrictEqual(
      route,
      researchOllamaRoute(model, kind, route.profile.endsWith('-cpu')),
    )
  )
    throw new Error(
      'The saved local research route no longer matches its pinned configuration.',
    );
  try {
    const { value: tags, retryAt } = await localRequest(
      fetcher,
      '/tags',
      signal,
    );
    if (retryAt) throw new LocalResearchUnavailable(retryAt);
    if (
      !record(tags) ||
      !Array.isArray(tags.models) ||
      tags.models.filter(
        (entry: unknown) => record(entry) && entry.name === model,
      ).length !== 1 ||
      !tags.models.some(
        (entry: unknown) =>
          record(entry) &&
          entry.name === model &&
          entry.digest === editions.get(model),
      )
    )
      throw new Error();
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof LocalResearchUnavailable) throw error;
    throw new LocalResearchUnavailable();
  }
  const completeWithReceipt = async (
    input: AgentModelInput,
    caller: AbortSignal,
  ) => {
    caller.throwIfAborted();
    const body = bodyFor(input, model, route);
    try {
      const { value, status, retryAt } = await localRequest(
        fetcher,
        '/chat',
        caller,
        body,
      );
      return reply(value, model, input.max_output_tokens!, status, retryAt);
    } catch (error) {
      caller.throwIfAborted();
      if (
        error instanceof AgentModelResponseError ||
        error instanceof AgentModelOutcomeUnknownError
      )
        throw error;
      throw new AgentModelOutcomeUnknownError(
        'The local model did not return a verifiable receipt.',
      );
    }
  };
  return {
    selection: { provider: route.provider, model },
    completeWithReceipt,
    async complete(input, caller) {
      return (await completeWithReceipt(input, caller)).text;
    },
  };
}
