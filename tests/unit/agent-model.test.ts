import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAgentModel } from '../../app/adapters/agent-model.js';

const selected = {
  HAZE_PROVIDER: 'openai-compatible',
  HAZE_MODEL: 'selected-model',
  HAZE_PROVIDER_BASE_URL: 'https://example.com/v1/',
  HAZE_PROVIDER_API_KEY: 'test-server-secret',
};
const input = {
  role: 'HazeOps',
  instruction: 'Summarize the supplied observations without inventing data.',
  context: { crew: 'Klang', station: 'sample-station', pm25: 35 },
};

function completion(
  content = 'Observed conditions support the proposed schedule.',
) {
  return Response.json({
    choices: [
      { finish_reason: 'stop', message: { role: 'assistant', content } },
    ],
  });
}

function run(fetcher: typeof fetch, env: NodeJS.ProcessEnv = selected) {
  return resolveAgentModel(env, fetcher).complete(
    input,
    new AbortController().signal,
  );
}

function requestUrl(input: Parameters<typeof fetch>[0]) {
  return new URL(input instanceof Request ? input.url : input);
}

async function lightningRequest(schema: unknown) {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(completion('{"type":"finish"}'));
  await resolveAgentModel(
    { HAZE_PROVIDER: 'nvidia', NVIDIA_API_KEY: 'test-key' },
    fetcher,
  ).complete(
    {
      ...input,
      json_mode: true,
      output_schema: schema,
      max_output_tokens: 1200,
    },
    new AbortController().signal,
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
  return JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string) as {
    model: string;
    max_tokens: number;
    messages: { role: string; content: string }[];
    response_format: {
      type: string;
      json_schema?: { name: string; strict: boolean; schema: unknown };
    };
  };
}

const actionBranches = ['finish', 'question'].map((type) => ({
  type: 'object',
  properties: { type: { const: type } },
  required: ['type'],
  additionalProperties: false,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('office agent model adapter', () => {
  it.each([
    ['https://api.openai.com/v1/', 'gpt-6-luna', 'openai-key'],
    ['https://other.example/v1', 'gpt-6-luna', 'test-server-secret'],
    ['https://api.openai.com/v1', 'another-model', 'test-server-secret'],
  ])('selects the credential for %s and %s', async (baseUrl, model, key) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(completion());
    await run(fetcher, {
      ...selected,
      HAZE_PROVIDER_BASE_URL: baseUrl,
      HAZE_MODEL: model,
      OPENAI_API_KEY: 'openai-key',
    });
    expect(fetcher.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: `Bearer ${key}`,
    });
  });

  it('sends Luna JSON actions to OpenAI within the output budget without temperature', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion('{"ok":true}'));
    const model = resolveAgentModel(
      {
        ...selected,
        HAZE_PROVIDER_BASE_URL: 'https://api.openai.com/v1',
        HAZE_MODEL: 'gpt-6-luna',
      },
      fetcher,
    );
    await model.complete(
      { ...input, json_mode: true, max_output_tokens: 4000 },
      new AbortController().signal,
    );
    const [url, request] = fetcher.mock.calls[0]!;
    expect(requestUrl(url).href).toBe(
      'https://api.openai.com/v1/chat/completions',
    );
    const body: unknown = JSON.parse(request?.body as string);
    expect(body).toMatchObject({
      model: 'gpt-6-luna',
      max_completion_tokens: 4000,
      reasoning_effort: 'none',
      response_format: { type: 'json_object' },
    });
    expect(body).not.toHaveProperty('temperature');
  });

  it('runs credential-free sample inference locally and retains unaltered response text and receipts', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation((url) =>
      Promise.resolve(
        requestUrl(url).pathname === '/api/show'
          ? Response.json({ parameters: 'num_ctx 16384' })
          : Response.json({
              id: 'local-response',
              model: 'qwen2.5:7b',
              usage: { prompt_tokens: 10, completion_tokens: 4 },
              choices: [
                {
                  finish_reason: 'stop',
                  message: { role: 'assistant', content: '{"type":"finish"}' },
                },
              ],
            }),
      ),
    );
    const result = await resolveAgentModel({ SAMPLE_MODE: 'true' }, fetcher)
      .completeWithReceipt!(
      { ...input, max_output_tokens: 191 },
      new AbortController().signal,
    );
    expect(result.text).toBe('{"type":"finish"}');
    expect(result.receipt).toMatchObject({
      response_id: 'local-response',
      response_model: 'qwen2.5:7b',
      response_status: 'stop',
      input_tokens: 10,
      output_tokens: 4,
    });
    expect(result.receipt.synthetic).toBeUndefined();
    expect(fetcher).toHaveBeenCalledWith(
      new URL('http://127.0.0.1:11434/v1/chat/completions'),
      expect.objectContaining({
        headers: { 'Content-Type': 'application/json' },
        redirect: 'error',
      }),
    );
    const inference = fetcher.mock.calls.find(
      ([url]) => requestUrl(url).pathname === '/v1/chat/completions',
    );
    expect(JSON.parse(inference?.[1]?.body as string)).toMatchObject({
      max_tokens: 191,
    });
    expect(inference?.[1]?.body).not.toContain('max_completion_tokens');
  });

  it('requires credentials for a hosted sample model and for non-sample local inference', () => {
    expect(() =>
      resolveAgentModel({
        ...selected,
        SAMPLE_MODE: 'true',
        HAZE_PROVIDER_API_KEY: '',
      }),
    ).toThrow('API_KEY');
    expect(() =>
      resolveAgentModel({
        ...selected,
        HAZE_PROVIDER_BASE_URL: 'http://localhost:11434/v1',
        HAZE_PROVIDER_API_KEY: '',
      }),
    ).toThrow('API_KEY');
  });
  it('distinguishes an interrupted request without a receipt from a known HTTP rejection', async () => {
    const interrupted = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error('private network failure'));
    await expect(run(interrupted)).rejects.toMatchObject({
      outcome: 'unknown',
    });
    expect(interrupted).toHaveBeenCalledTimes(1);
    const rejected = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('private upstream detail', { status: 401 }),
      );
    const error: unknown = await run(rejected).catch(
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty('outcome', 'unknown');
    expect(String(error)).not.toContain('private');
  });

  it('requests native JSON output for schema-validated agent actions', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion('{"type":"finish"}'));
    await resolveAgentModel(selected, fetcher).complete(
      { ...input, json_mode: true, max_output_tokens: 191 },
      new AbortController().signal,
    );
    const body = JSON.parse(
      fetcher.mock.calls[0]?.[1]?.body as string,
    ) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.max_completion_tokens).toBe(191);
  });
  // Live NVIDIA routes returned 503 under load; the request was never processed.
  it('resends a bounded number of times only when the provider is overloaded', async () => {
    vi.useFakeTimers();
    try {
      const overloaded = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 429 }))
        .mockResolvedValue(completion());
      const result = run(overloaded);
      await vi.runAllTimersAsync();
      expect(JSON.stringify(await result)).toContain(
        'Observed conditions support the proposed schedule.',
      );
      expect(overloaded).toHaveBeenCalledTimes(3);

      const rejected = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(null, { status: 400 }));
      const failure = run(rejected).catch((error: unknown) => error);
      await vi.runAllTimersAsync();
      expect(String(await failure)).toContain('HTTP 400');
      expect(rejected).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it('retains real provider receipts and bounded redacted partial text when generation is incomplete', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: 'partial-id',
        model: 'selected-model',
        usage: { prompt_tokens: 13, completion_tokens: 191 },
        choices: [
          {
            finish_reason: 'length',
            message: {
              role: 'assistant',
              content: 'partial test-server-secret JSON',
            },
          },
        ],
      }),
    );
    const failure: unknown = await run(fetcher).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({
      receipt: {
        response_id: 'partial-id',
        response_model: 'selected-model',
        input_tokens: 13,
        output_tokens: 191,
      },
      output: 'partial [redacted] JSON',
    });
    expect(String(failure)).toContain('complete, nonempty');
  });
  it('rejects length-limited responses even when their text is valid JSON and reports the admitted limit', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        id: 'length-limited-json',
        model: 'selected-model',
        usage: { prompt_tokens: 13, completion_tokens: 191 },
        choices: [
          {
            finish_reason: 'length',
            message: {
              role: 'assistant',
              content: '{"answer":"test-server-secret"}',
            },
          },
        ],
      }),
    );
    const failure: unknown = await resolveAgentModel(selected, fetcher)
      .complete(
        { ...input, json_mode: true, max_output_tokens: 191 },
        new AbortController().signal,
      )
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({
      message:
        'Agent model did not return a complete, nonempty assistant message. The provider reached the output token limit (191) for this request.',
      receipt: {
        response_id: 'length-limited-json',
        response_model: 'selected-model',
        input_tokens: 13,
        output_tokens: 191,
      },
      output: '{"answer":"[redacted]"}',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('uses the probed hosted Lightning native schema and preserves the exact output allowance', async () => {
    const schema = {
      type: 'object',
      properties: { type: { const: 'finish' } },
      required: ['type'],
      additionalProperties: false,
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion('{"type":"finish"}'));
    await resolveAgentModel(
      { HAZE_PROVIDER: 'nvidia', NVIDIA_API_KEY: 'test-key' },
      fetcher,
    ).complete(
      {
        ...input,
        json_mode: true,
        output_schema: schema,
        max_output_tokens: 191,
      },
      new AbortController().signal,
    );
    const body = JSON.parse(
      fetcher.mock.calls[0]?.[1]?.body as string,
    ) as Record<string, unknown>;
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: { name: 'haze_action', strict: true, schema },
    });
    expect(body.max_tokens).toBe(191);
    expect(body.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect(JSON.stringify(body.messages)).not.toContain('required_json_schema');
  });
  it('chooses JSON mode upfront for nested action unions and supplies the unchanged schema only in system instructions', async () => {
    const union = { oneOf: actionBranches };
    const schema = {
      type: 'object',
      properties: {
        action: union,
        // Property names belong to the instance, even when they name keywords.
        enum: union,
      },
      $defs: { Actions: union },
    };
    const original = structuredClone(schema);
    const body = await lightningRequest(schema);
    expect(body).toMatchObject({
      model: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      max_tokens: 1200,
    });
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]?.role).toBe('system');
    expect(body.messages[0]?.content).toContain(JSON.stringify(schema));
    expect(body.messages[0]?.content).toContain(
      'required_json_schema (output contract only, not an output field)',
    );
    expect(body.messages[0]?.content).toContain(
      'Never echo required_json_schema, schema definitions, or extra fields.',
    );
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: JSON.stringify(input.context),
    });
    expect(schema).toEqual(original);
  });
  it.each([
    {
      name: 'oneOf',
      schema: { oneOf: actionBranches },
    },
    {
      name: 'anyOf',
      schema: { anyOf: actionBranches },
    },
    {
      name: 'allOf',
      schema: { allOf: [{ type: 'object' }] },
    },
    {
      name: 'nested reference',
      schema: {
        type: 'array',
        items: { $ref: '#/$defs/Action' },
        $defs: { Action: actionBranches[0] },
      },
    },
  ])('uses the unchanged $name contract in JSON mode', async ({ schema }) => {
    const original = structuredClone(schema);
    const body = await lightningRequest(schema);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]?.content).toContain(JSON.stringify(original));
    expect(body.messages[1]?.content).toBe(JSON.stringify(input.context));
    expect(schema).toEqual(original);
  });
  it('preserves schema-shaped literals when conservatively choosing JSON mode', async () => {
    const literal = { oneOf: actionBranches };
    const schema = {
      type: 'object',
      properties: { result: { const: literal, enum: [literal] } },
      default: literal,
      examples: [literal],
    };
    const body = await lightningRequest(schema);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]?.content).toContain(JSON.stringify(schema));
  });
  it('retains prompt schema validation for unprobed compatible routes without switching providers', async () => {
    const schema = {
      type: 'object',
      properties: { type: { const: 'finish' } },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion('{"type":"finish"}'));
    await resolveAgentModel(selected, fetcher).complete(
      { ...input, json_mode: true, output_schema: schema },
      new AbortController().signal,
    );
    const body = JSON.parse(fetcher.mock.calls[0]?.[1]?.body as string) as {
      response_format: unknown;
      messages: { role: string; content: string }[];
      model: string;
    };
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.messages[0]?.content).toContain(JSON.stringify(schema));
    expect(body.messages[1]).toEqual({
      role: 'user',
      content: JSON.stringify(input.context),
    });
    expect(body.model).toBe('selected-model');
  });

  it.each([1, 191, 1200, 2400])(
    'passes an admitted output allowance of %i unchanged to each provider',
    async (tokens) => {
      for (const provider of ['nvidia', 'openai-compatible']) {
        const fetcher = vi.fn<typeof fetch>().mockResolvedValue(completion());
        await resolveAgentModel(
          { ...selected, HAZE_PROVIDER: provider },
          fetcher,
        ).complete(
          { ...input, max_output_tokens: tokens },
          new AbortController().signal,
        );
        const body = JSON.parse(
          fetcher.mock.calls[0]?.[1]?.body as string,
        ) as Record<string, unknown>;
        expect(
          body[provider === 'nvidia' ? 'max_tokens' : 'max_completion_tokens'],
        ).toBe(tokens);
      }
    },
  );

  it.each([0, -1, 16_385, 1.5, Infinity])(
    'rejects an unadmitted output allowance %s before network access',
    async (tokens) => {
      const fetcher = vi.fn<typeof fetch>();
      await expect(
        resolveAgentModel(selected, fetcher).complete(
          { ...input, max_output_tokens: tokens },
          new AbortController().signal,
        ),
      ).rejects.toThrow('bounded');
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each([{}, { HAZE_PROVIDER: 'offline' }])(
    'requires a real provider for %j without issuing a request',
    (env) => {
      const fetcher = vi.fn<typeof fetch>();
      expect(() => resolveAgentModel(env, fetcher)).toThrow('offline mode');
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each(['true', '1', 'yes'])(
    'retains configured model inference with SAMPLE_MODE=%s',
    async (sampleMode) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          id: 'configured-response',
          model: 'selected-model',
          usage: { prompt_tokens: 11, completion_tokens: 5 },
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: '{"type":"finish"}' },
            },
          ],
        }),
      );
      const model = resolveAgentModel(
        { ...selected, SAMPLE_MODE: sampleMode },
        fetcher,
      );
      const result = await model.completeWithReceipt!(
        input,
        new AbortController().signal,
      );
      expect(result.text).toBe('{"type":"finish"}');
      expect(result.receipt).toMatchObject({
        response_model: 'selected-model',
        response_id: 'configured-response',
        input_tokens: 11,
        output_tokens: 5,
        http_status: 200,
      });
      expect(result.receipt.synthetic).toBeUndefined();
      expect(fetcher).toHaveBeenCalledExactlyOnceWith(
        new URL('https://example.com/v1/chat/completions'),
        expect.objectContaining({
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer test-server-secret',
          },
          redirect: 'error',
        }),
      );
    },
  );

  it.each([
    { HAZE_PROVIDER: 'nvidia' },
    { HAZE_PROVIDER: 'nvidia', SAMPLE_MODE: 'true' },
    { ...selected, HAZE_PROVIDER_API_KEY: '' },
  ])('rejects a missing key before network access for %j', (env) => {
    const fetcher = vi.fn<typeof fetch>();
    expect(() => resolveAgentModel(env, fetcher)).toThrow('API_KEY');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    { ...selected, HAZE_PROVIDER: 'secret-invalid-provider' },
    { ...selected, HAZE_MODEL: '' },
    { ...selected, HAZE_PROVIDER_BASE_URL: '' },
    {
      ...selected,
      HAZE_PROVIDER_BASE_URL: 'https://user:secret@example.com/v1',
    },
    {
      ...selected,
      HAZE_PROVIDER_BASE_URL: 'https://example.com/v1?key=secret',
    },
    { ...selected, HAZE_PROVIDER_BASE_URL: 'https://example.com/v1#secret' },
    { ...selected, HAZE_PROVIDER_BASE_URL: 'file:///secret' },
  ])('sanitizes invalid configuration %j', (env) => {
    const fetcher = vi.fn<typeof fetch>();
    expect(() => resolveAgentModel(env, fetcher)).toThrow();
    try {
      resolveAgentModel(env, fetcher);
    } catch (error) {
      expect(String(error)).not.toContain('secret');
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends one authenticated completion with a system role and JSON evidence context', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(completion('  Validated schedule.  '));
    const model = resolveAgentModel(
      { ...selected, SAMPLE_MODE: 'false' },
      fetcher,
    );
    expect(model.selection).toEqual({
      provider: 'openai-compatible',
      model: 'selected-model',
    });
    expect(fetcher).not.toHaveBeenCalled();

    await expect(
      model.complete(input, new AbortController().signal),
    ).resolves.toBe('Validated schedule.');

    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      new URL('https://example.com/v1/chat/completions'),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-server-secret',
        },
        body: JSON.stringify({
          model: 'selected-model',
          messages: [
            {
              role: 'system',
              content: `You are ${input.role}.\n${input.instruction}`,
            },
            { role: 'user', content: JSON.stringify(input.context) },
          ],
          max_completion_tokens: 1200,
          stream: false,
        }),
        signal: expect.any(AbortSignal) as AbortSignal,
        redirect: 'error',
      },
    );
    expect(fetcher.mock.calls[0]?.[1]?.body).not.toContain(
      'test-server-secret',
    );
  });

  it.each(['NVIDIA_API_KEY', 'HAZE_PROVIDER_API_KEY'])(
    'uses the NVIDIA model, endpoint and inference options with %s',
    async (keyName) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(completion());
      const model = resolveAgentModel(
        { HAZE_PROVIDER: 'nvidia', [keyName]: 'test-server-secret' },
        fetcher,
      );
      expect(model.selection.model).toBe(
        'nvidia/nemotron-3.5-lightning-30b-a3b',
      );
      await model.complete(input, new AbortController().signal);
      expect(fetcher.mock.calls[0]?.[0]).toEqual(
        new URL('https://integrate.api.nvidia.com/v1/chat/completions'),
      );
      expect(fetcher.mock.calls[0]?.[1]?.body).toContain('"max_tokens":1200');
      expect(fetcher.mock.calls[0]?.[1]?.body).toContain(
        '"chat_template_kwargs":{"enable_thinking":false}',
      );
      expect(fetcher.mock.calls[0]?.[1]?.body).not.toContain(
        'max_completion_tokens',
      );
    },
  );

  it('preserves explicit NVIDIA model and base URL overrides', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(completion());
    await run(fetcher, { ...selected, HAZE_PROVIDER: 'nvidia' });
    expect(fetcher.mock.calls[0]?.[0]).toEqual(
      new URL('https://example.com/v1/chat/completions'),
    );
    expect(fetcher.mock.calls[0]?.[1]?.body).toContain(
      '"model":"selected-model"',
    );
    expect(fetcher.mock.calls[0]?.[1]?.body).not.toContain(
      'chat_template_kwargs',
    );
  });

  it.each([
    { choices: [] },
    {
      choices: [
        { finish_reason: 'stop', message: { role: 'assistant', content: ' ' } },
      ],
    },
    {
      choices: [
        {
          finish_reason: 'stop',
          message: { role: 'assistant', content: null },
        },
      ],
    },
    {
      choices: [
        { finish_reason: 'stop', message: { role: 'user', content: 'text' } },
      ],
    },
    { choices: [{ message: { role: 'assistant', content: 'text' } }] },
    {
      choices: [
        {
          finish_reason: 'length',
          message: { role: 'assistant', content: 'partial' },
        },
      ],
    },
    {
      choices: [
        {
          finish_reason: 'tool_calls',
          message: { role: 'assistant', content: 'partial' },
        },
      ],
    },
    {
      choices: [
        {
          finish_reason: 'content_filter',
          message: { role: 'assistant', content: 'partial' },
        },
      ],
    },
  ])(
    'rejects missing, empty, or incomplete assistant output %j',
    async (body) => {
      await expect(
        run(vi.fn<typeof fetch>().mockResolvedValue(Response.json(body))),
      ).rejects.toThrow('complete, nonempty assistant message');
    },
  );

  it.each([
    new Response('not JSON'),
    new Response('x'.repeat(65_537)),
    new Response(null),
    completion('x'.repeat(12_001)),
  ])('rejects invalid and oversized responses', async (response) => {
    await expect(
      run(vi.fn<typeof fetch>().mockResolvedValue(response)),
    ).rejects.toThrow(/Agent model/);
  });

  it('bounds the streamed body even when its content-length header is absent', async () => {
    let cancelled = false;
    let reads = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        reads += 1;
        controller.enqueue(new Uint8Array(32_768));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      run(vi.fn<typeof fetch>().mockResolvedValue(new Response(body))),
    ).rejects.toThrow('size limit');
    expect(cancelled).toBe(true);
    expect(reads).toBeLessThanOrEqual(4);
  });

  it('rejects oversized or nonserializable context before requesting a model', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const model = resolveAgentModel(selected, fetcher);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const context of [cyclic, 'x'.repeat(131_073), undefined]) {
      await expect(
        model.complete({ ...input, context }, new AbortController().signal),
      ).rejects.toThrow('bounded, JSON-serializable');
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sanitizes upstream HTTP bodies and network errors without retrying', async () => {
    for (const fetcher of [
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('upstream-secret', { status: 401 })),
      vi
        .fn<typeof fetch>()
        .mockRejectedValue(new Error('URL contains upstream-secret')),
    ]) {
      const error: unknown = await run(fetcher).catch(
        (value: unknown) => value,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain('secret');
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });

  it('redacts the credential if an upstream message unexpectedly echoes it', async () => {
    await expect(
      run(
        vi
          .fn<typeof fetch>()
          .mockResolvedValue(completion('Echo test-server-secret')),
      ),
    ).resolves.toBe('Echo [redacted]');
  });

  it.each([
    { status: 401, body: 'provider-secret', responseStatus: null },
    { status: 200, body: 'invalid JSON', responseStatus: null },
    {
      status: 200,
      body: JSON.stringify({
        choices: [
          {
            finish_reason: 'length',
            message: { role: 'assistant', content: 'partial' },
          },
        ],
      }),
      responseStatus: 'length',
    },
  ])(
    'retains safe known response status for rejected or malformed replies $status/$responseStatus',
    async ({ status, body, responseStatus }) => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(body, { status }));
      const failure: unknown = await run(fetcher).catch(
        (error: unknown) => error,
      );
      expect(failure).toMatchObject({
        receipt: {
          http_status: status,
          response_status: responseStatus,
          response_id: null,
          response_model: null,
          input_tokens: null,
          output_tokens: null,
        },
      });
      expect(JSON.stringify(failure)).not.toContain('provider-secret');
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );

  it('returns the actual provider model and usage receipt from the same completion', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: 'provider-resolved-model-v2',
        id: 'response-123',
        usage: { prompt_tokens: 219, completion_tokens: 37 },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: '  Cited evidence summary.  ',
            },
          },
        ],
      }),
    );
    const model = resolveAgentModel(selected, fetcher);
    expect(model.selection.model).toBe('selected-model');
    await expect(
      model.completeWithReceipt?.(input, new AbortController().signal),
    ).resolves.toEqual({
      text: 'Cited evidence summary.',
      receipt: {
        response_model: 'provider-resolved-model-v2',
        response_id: 'response-123',
        input_tokens: 219,
        output_tokens: 37,
        response_status: 'stop',
        http_status: 200,
      },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps absent receipt fields unknown instead of inferring the configured model', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(completion());
    const model = resolveAgentModel(selected, fetcher);
    const result = await model.completeWithReceipt?.(
      input,
      new AbortController().signal,
    );
    expect(result?.receipt).toEqual({
      response_model: null,
      response_id: null,
      input_tokens: null,
      output_tokens: null,
      response_status: 'stop',
      http_status: 200,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('bounds and sanitizes receipt metadata without inventing usage', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: 'x'.repeat(257),
        id: `echo-${selected.HAZE_PROVIDER_API_KEY}`,
        usage: { prompt_tokens: '219', completion_tokens: -1 },
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: `Echo ${selected.HAZE_PROVIDER_API_KEY}`,
            },
          },
        ],
      }),
    );
    const result = await resolveAgentModel(
      selected,
      fetcher,
    ).completeWithReceipt?.(input, new AbortController().signal);
    expect(result).toEqual({
      text: 'Echo [redacted]',
      receipt: {
        response_model: null,
        response_id: 'echo-[redacted]',
        input_tokens: null,
        output_tokens: null,
        response_status: 'stop',
        http_status: 200,
      },
    });
    expect(JSON.stringify(result)).not.toContain(
      selected.HAZE_PROVIDER_API_KEY,
    );
  });

  it('preserves zero token counts and rejects fractional or unsafe reported counts', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: 45,
        id: '',
        usage: { prompt_tokens: 0, completion_tokens: 0.5 },
        choices: [
          {
            finish_reason: 'stop',
            message: { role: 'assistant', content: 'Summary.' },
          },
        ],
      }),
    );
    const result = await resolveAgentModel(
      selected,
      fetcher,
    ).completeWithReceipt?.(input, new AbortController().signal);
    expect(result?.receipt).toEqual({
      response_model: null,
      response_id: null,
      input_tokens: 0,
      output_tokens: null,
      response_status: 'stop',
      http_status: 200,
    });
  });

  it('does not request a model when already cancelled', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const controller = new AbortController();
    controller.abort(new Error('secret-reason'));
    await expect(
      resolveAgentModel(selected, fetcher).complete(input, controller.signal),
    ).rejects.toMatchObject({
      name: 'AbortError',
      message: 'Agent model request was cancelled.',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('propagates cancellation to the upstream request and rejects even if fetch ignores it', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const controller = new AbortController();
    const pending = resolveAgentModel(selected, fetcher).complete(
      input,
      controller.signal,
    );
    controller.abort(new Error('secret-reason'));
    await expect(pending).rejects.toMatchObject({
      name: 'AbortError',
      message: 'Agent model request was cancelled.',
    });
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  it('bounds an unresponsive provider to 120 seconds and aborts the request', async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const pending = run(fetcher);
    const rejected = expect(pending).rejects.toThrow(
      'timed out after 120 seconds',
    );
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('aborts a stalled response stream when cancelled', async () => {
    let cancelled = false;
    const controller = new AbortController();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          cancel() {
            cancelled = true;
          },
        }),
      ),
    );
    const pending = resolveAgentModel(selected, fetcher).complete(
      input,
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled).toBe(true);
  });
});
