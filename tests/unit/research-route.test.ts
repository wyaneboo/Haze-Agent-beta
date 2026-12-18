import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ModelRouteRegistry } from '../../app/adapters/model-routes.js';
import type { AgentModel } from '../../app/adapters/agent-model.js';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import { researchBrief } from '../../app/agents/manager/instructions.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import type { TaskRecord } from '../../app/contracts/tasks.js';
import { createTaskHandler } from '../../app/tasks/http.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';

const alias = 'haze-sample-qwen2.5-7b-16k-v1:latest';
const config = {
  HAZE_PROVIDER: 'nvidia',
  HAZE_RESEARCH_OLLAMA_MODEL: alias,
  HAZE_RESEARCH_LITERATURE: 'europepmc',
};
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup(
  options: {
    mode?: 'fixture' | 'live';
    model?: AgentModel;
    env?: NodeJS.ProcessEnv;
  } = {},
) {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'haze-research-route-'));
  const handler = createTaskHandler({
    stateDirectory,
    mode: 'live',
    env: config,
    ...options,
    dispatchTask: () => undefined,
  });
  cleanup.push(async () => {
    await handler.close();
    await rm(stateDirectory, { recursive: true, force: true });
  });
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const read = (id: string) => runtime.store.read(id, localTaskIdentity);
  const snapshot = (task: TaskRecord) =>
    runtime.store.modelRoutes.snapshot(task.current_run_id)!;
  const status = () =>
    runtime.handleExtensionHttp({
      identity: localTaskIdentity,
      pathname: '/api/research/status',
      method: 'GET',
      query: new URLSearchParams(),
      body: undefined,
    }).body;
  const start = () => {
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, 'start'),
    );
    return read(repo.open().find((item) => item.owned)!.task_id);
  };
  return { runtime, start, snapshot, read, status };
}

function control(task: TaskRecord, action: 'pause' | 'continue') {
  return {
    schema_version: 'haze.task.control.v3',
    action,
    expected_objective_revision: task.objective_revision,
    expected_run_id: task.current_run_id,
    expected_generation: task.generation,
    expected_state_revision: task.state_revision,
  };
}

const chatQuestion =
  '@task How could Malaysia have reduced health losses from haze in 2015 by at least 10%?';
it('keeps local CPU inference opt-in and pins the mode for both types of research', async () => {
  const local = { ...config, HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias };
  const byDefault = new ModelRouteRegistry(local);
  const cpu = new ModelRouteRegistry({
    ...local,
    HAZE_RESEARCH_OLLAMA_CPU_ONLY: 'true',
  });
  const ordinary = new ModelRouteRegistry({
    ...local,
    HAZE_RESEARCH_OLLAMA_CPU_ONLY: 'false',
  });
  expect(cpu.snapshot()).toEqual(byDefault.snapshot());
  for (const group of [
    'scheduledResearchSnapshot',
    'interactiveResearchSnapshot',
  ] as const) {
    const current = cpu[group]()!.routes.Manager;
    expect(ordinary[group]()).toEqual(byDefault[group]());
    expect(current.route_id).not.toBe(
      byDefault[group]()!.routes.Manager.route_id,
    );
    await expect(
      byDefault.prepare(current, new AbortController().signal),
    ).rejects.toThrow(/no longer enabled/);
  }
  expect(
    () =>
      new ModelRouteRegistry({
        ...local,
        HAZE_RESEARCH_OLLAMA_CPU_ONLY: 'sometimes',
      }),
  ).toThrow(/CPU_ONLY/);
});
const submit = (message = chatQuestion) => ({
  schema_version: 'haze.manager.chat.request.v1',
  turn_id: randomUUID(),
  conversation_id: randomUUID(),
  message,
});

const luna = {
  ...config,
  HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias,
  HAZE_RESEARCH_CLOUD_PROFILE: 'luna',
  HAZE_MODEL_ROUTES_JSON: JSON.stringify({
    version: 1,
    profiles: {
      luna: {
        provider: 'openai-compatible',
        base_url: 'https://api.openai.com/v1/',
        model: 'gpt-6-luna',
        credential_env: 'OPENAI_API_KEY',
      },
    },
  }),
};

it('pins every new research role to OpenAI despite old Ollama settings and leaves chat on NVIDIA', async () => {
  const { runtime, status, snapshot, read, start } = await setup({
    env: { ...luna, OPENAI_API_KEY: 'test-openai-key' },
  });
  const selection = {
    provider: 'openai',
    model: 'gpt-6-luna',
    connection: 'network',
  };
  expect(status()).toMatchObject({
    manager_models: {
      scheduled: selection,
      one_off: selection,
      ordinary: { provider: 'nvidia', connection: 'network' },
    },
  });
  const reply = await runtime.managerChat(submit(), randomUUID());
  const interactive = read(reply.task!.task_id);
  expect(interactive.original_request.scope).not.toHaveProperty(
    'localResearchRoute',
  );
  for (const task of [interactive, start()]) {
    for (const route of Object.values(snapshot(task).routes)) {
      expect(route).toMatchObject({
        profile: 'luna',
        base_url: 'https://api.openai.com/v1',
        requested_model: 'gpt-6-luna',
        credential_ref: 'env:OPENAI_API_KEY',
      });
    }
  }
});

it('never uses Ollama when a research profile or its credentials are unavailable', async () => {
  expect(
    () =>
      new ModelRouteRegistry({
        ...luna,
        HAZE_RESEARCH_CLOUD_PROFILE: 'unknown',
      }),
  ).toThrow(/profile/i);
  const previous = new ModelRouteRegistry({
    ...config,
    HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias,
  });
  const calls: string[] = [];
  const env: NodeJS.ProcessEnv = { ...luna };
  const registry = new ModelRouteRegistry(env, (url) => {
    calls.push(url instanceof Request ? url.url : url.toString());
    return Promise.resolve(new Response(null, { status: 401 }));
  });
  const signal = new AbortController().signal;
  for (const name of [
    'scheduledResearchSnapshot',
    'interactiveResearchSnapshot',
  ] as const) {
    await expect(
      registry.prepare(previous[name]()!.routes.Manager, signal),
    ).rejects.toThrow(/no longer enabled/);
    await expect(
      registry.prepare(registry[name]()!.routes.Manager, signal),
    ).rejects.toThrow(/credential/);
  }
  expect(calls).toEqual([]);
  env.OPENAI_API_KEY = 'test-rejected-key';
  const route = registry.interactiveResearchSnapshot()!.routes.Manager;
  const model = await registry.prepare(route, signal);
  await expect(
    model.complete(
      {
        role: 'Manager',
        instruction: 'Return a JSON action.',
        context: {},
        json_mode: true,
      },
      signal,
    ),
  ).rejects.toThrow(/401/);
  expect(calls).toEqual(['https://api.openai.com/v1/chat/completions']);
});

it('pins a tracked research request locally while the scheduler and ordinary tasks retain their own provider', async () => {
  const env = {
    HAZE_PROVIDER: 'nvidia',
    HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias,
  };
  const { runtime, snapshot, read, status } = await setup({ env });
  const { task } = await runtime.managerChat(submit(), randomUUID());
  const oneOff = read(task!.task_id);
  const route = snapshot(oneOff).routes.Manager;
  expect(route).toMatchObject({
    profile: 'interactive-research',
    requested_model: alias,
    credential_ref: null,
  });
  expect(
    new Set(Object.values(snapshot(oneOff).routes).map((r) => r.route_id)),
  ).toEqual(new Set([route.route_id]));
  expect(oneOff.original_request.scope).toMatchObject({
    localResearchRoute: route.route_id,
  });
  expect(oneOff.original_request.scope).not.toHaveProperty(
    'unattendedResearch',
  );
  expect(() => runtime.admit(oneOff.original_request, randomUUID())).toThrow(
    /local research/i,
  );
  const repeat = await runtime.managerChat(submit(), randomUUID());
  expect(repeat.task!.task_id).toBe(oneOff.id);
  const ordinary = await runtime.managerChat(
    submit('@task Outline the agenda for a team retreat.'),
    randomUUID(),
  );
  expect(snapshot(read(ordinary.task!.task_id)).routes.Manager.provider).toBe(
    'nvidia',
  );
  expect(status()).toMatchObject({
    state: 'stopped',
    manager_models: {
      scheduled: { provider: 'nvidia' },
      one_off: { provider: 'ollama', model: alias, connection: 'loopback' },
      ordinary: { provider: 'nvidia' },
    },
  });
  // Unrelated pending operator work occupies both available task slots.
  const idle = await setup({ env });
  expect(idle.snapshot(idle.start()).routes.Manager.provider).toBe('nvidia');
});

it('does not re-enable a saved interactive route by scheduling the same local model', async () => {
  const { runtime, snapshot, read, start } = await setup({
    env: { ...config, HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias },
  });
  const reply = await runtime.managerChat(submit(), randomUUID());
  const original = read(reply.task!.task_id);
  const route = snapshot(original).routes.Manager;
  expect(route.profile).toBe('interactive-research');
  expect(snapshot(start()).routes.Manager.route_id).not.toBe(route.route_id);
  let calls = 0;
  for (const value of [undefined, 'qwen2.5:1.5b']) {
    const registry = new ModelRouteRegistry(
      { ...config, HAZE_RESEARCH_TASK_OLLAMA_MODEL: value },
      () => {
        calls++;
        return Promise.reject(new Error('reached transport'));
      },
    );
    await expect(
      registry.prepare(route, new AbortController().signal),
    ).rejects.toThrow(/no longer enabled/i);
  }
  expect(calls).toBe(0);
});

it('retains clarifications before spending a local research call', async () => {
  const { runtime, status } = await setup({
    env: { ...config, HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias },
  });
  const reply = await runtime.managerChat(
    submit(
      '@task How could Malaysia have reduced deaths and lost workdays from haze in 2015?',
    ),
    randomUUID(),
  );
  expect(reply.kind).toBe('clarification');
  expect(reply.task).toBeUndefined();
  expect(status()).toMatchObject({ state: 'stopped', active: 0 });
});

it('delivers a clarification directly to the exact local run while the ordinary provider is unavailable', async () => {
  const { runtime, read, snapshot } = await setup({
    env: { HAZE_PROVIDER: 'offline', HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias },
  });
  const request = submit();
  const first = await runtime.managerChat(request, randomUUID());
  const id = first.task!.task_id;
  const initial = read(id);
  const question = runtime.store.askQuestion(
    id,
    undefined,
    'Should the comparison cover all residents?',
  );
  const waiting = read(id);
  const answer = {
    ...submit('Yes, cover all residents.'),
    conversation_id: request.conversation_id,
    answer_to: {
      task_id: id,
      question_id: question.id,
      expected_objective_revision: waiting.objective_revision,
      expected_run_id: waiting.current_run_id,
      expected_generation: waiting.generation,
      expected_state_revision: waiting.state_revision,
    },
  };
  const updated = await runtime.managerChat(answer, randomUUID());
  expect(updated.kind).toBe('task_updated');
  expect(updated.task?.task_id).toBe(id);
  expect(read(id).current_run_id).toBe(initial.current_run_id);
  expect(snapshot(read(id)).routes.Manager.profile).toBe(
    'interactive-research',
  );
  expect(read(id).questions[0]?.status).toBe('answered');
  expect(await runtime.managerChat(answer, randomUUID())).toEqual(updated);
});

it('keeps exact chat retries pinned across restart and isolates fresh requests from other providers', async () => {
  const stateDirectory = await mkdtemp(
    join(tmpdir(), 'haze-research-identity-'),
  );
  const open = (env: NodeJS.ProcessEnv = {}) =>
    createTaskHandler({
      stateDirectory,
      mode: 'live',
      env: { HAZE_PROVIDER: 'nvidia', ...env },
      dispatchTask: () => undefined,
    });
  let current = open();
  cleanup.push(async () => {
    await current.close();
    await rm(stateDirectory, { recursive: true, force: true });
  });
  const request = submit();
  const original = await current.runtime.managerChat(request, randomUUID());
  const ids = new Set([original.task!.task_id]);
  for (const model of ['gpt-6-luna', alias, 'qwen2.5:1.5b']) {
    await current.close();
    current = open(
      model === 'gpt-6-luna'
        ? luna
        : { HAZE_RESEARCH_TASK_OLLAMA_MODEL: model },
    );
    expect(await current.runtime.managerChat(request, randomUUID())).toEqual(
      original,
    );
    const next = await current.runtime.managerChat(submit(), randomUUID());
    const id = next.task!.task_id;
    expect(ids.has(id)).toBe(false);
    ids.add(id);
    const task = current.runtime.store.read(id, localTaskIdentity);
    const route = current.runtime.store.modelRoutes.snapshot(
      task.current_run_id,
    )!.routes.Manager;
    expect(route.requested_model).toBe(model);
    expect(
      (await current.runtime.managerChat(submit(), randomUUID())).task!.task_id,
    ).toBe(id);
  }
}, 15000);

it('rejects unrecognised and cache-only interactive model configurations at startup', () => {
  expect(
    () =>
      new ModelRouteRegistry({
        HAZE_RESEARCH_TASK_OLLAMA_MODEL: 'cloud:latest',
      }),
  ).toThrow();
  expect(
    () =>
      new ModelRouteRegistry({
        HAZE_RESEARCH_TASK_OLLAMA_MODEL: alias,
        HAZE_MODEL_CACHE_MODE: 'cache-only',
      }),
  ).toThrow(/cache-only/);
});

it('pins every scheduled role locally without changing the interactive research provider', async () => {
  const { runtime, start, snapshot, read } = await setup();
  const reply = await runtime.managerChat(
    {
      schema_version: 'haze.manager.chat.request.v1',
      turn_id: randomUUID(),
      conversation_id: randomUUID(),
      message:
        '@task How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?',
    },
    randomUUID(),
  );
  expect(snapshot(read(reply.task!.task_id)).routes.Manager.provider).toBe(
    'nvidia',
  );
  const task = start();
  expect(task.original_request.scope).toMatchObject({
    unattendedResearch: true,
  });
  const routes = Object.values(snapshot(task).routes);
  expect(new Set(routes.map((r) => r.route_id)).size).toBe(1);
  expect(routes[0]).toMatchObject({
    provider: 'openai-compatible',
    requested_model: alias,
    credential_ref: null,
  });
  expect(
    new ModelRouteRegistry(config).snapshot().routes.Manager.provider,
  ).toBe('nvidia');
});

it('rejects caller-supplied scheduled scope even with an exact copy of a background task', async () => {
  const { runtime, start } = await setup();
  const { original_request } = start();
  expect(() => runtime.admit(original_request, randomUUID())).toThrow(
    /scheduled research/i,
  );
});

it('keeps the normal scheduled route when the local model is disabled', async () => {
  const disabled = await setup({ env: { HAZE_PROVIDER: 'nvidia' } });
  expect(disabled.status()).toMatchObject({
    manager_models: {
      scheduled: { provider: 'nvidia' },
      one_off: { provider: 'nvidia' },
    },
  });
  expect(disabled.snapshot(disabled.start()).routes.Manager.provider).toBe(
    'nvidia',
  );
});
it('keeps fixture tasks on their original route', async () => {
  const fixture = await setup({ mode: 'fixture' });
  expect(fixture.status()).toMatchObject({
    manager_models: {
      scheduled: { provider: 'fixture', model: null },
      one_off: { provider: 'fixture', model: null },
    },
  });
  expect(fixture.snapshot(fixture.start()).routes.Manager.provider).toBe(
    'nvidia',
  );
});
it('preserves injected model identity', async () => {
  const injected = await setup({
    model: {
      selection: { provider: 'scripted', model: 'no-inference' },
      complete: () => Promise.reject(new Error('Unexpected model invocation')),
    },
  });
  expect(injected.snapshot(injected.start()).routes.Manager.provider).toBe(
    'injected',
  );
  const status = injected.status();
  expect(status).toMatchObject({
    manager_models: {
      scheduled: { provider: 'injected', model: null },
      one_off: { provider: 'injected', model: null },
    },
  });
  expect(JSON.stringify(status)).not.toContain('no-inference');
});

it('shows the effective scheduled and one-off Managers before Start without endpoint or credential details', async () => {
  const { status } = await setup({
    env: {
      ...config,
      HAZE_MODEL_ROUTES_JSON: JSON.stringify({
        version: 1,
        profiles: {
          custom: {
            provider: 'openai-compatible',
            model: 'ordinary-model',
            base_url: 'https://private.example/api',
            credential_env: 'PRIVATE_MANAGER_CREDENTIAL',
          },
        },
      }),
      HAZE_AGENT_ROUTES_JSON: JSON.stringify({
        version: 1,
        routes: { Manager: 'custom' },
      }),
      PRIVATE_MANAGER_CREDENTIAL: 'sensitive-value',
    },
  });
  const before = status();
  expect(before).toMatchObject({
    state: 'stopped',
    active: 0,
    discovery_provider: 'europepmc',
    manager_models: {
      scheduled: { provider: 'ollama', model: alias },
      one_off: { provider: 'openai-compatible', model: 'ordinary-model' },
    },
  });
  expect(JSON.stringify(before)).not.toMatch(
    /private\.example|PRIVATE_MANAGER_CREDENTIAL|sensitive-value|credential_ref|base_url|127\.0\.0\.1/,
  );
});

it('fails closed when an operator opts into an unsupported model', () => {
  expect(
    () =>
      new ModelRouteRegistry({
        ...config,
        HAZE_RESEARCH_OLLAMA_MODEL: 'cloud:latest',
      }),
  ).toThrow();
});

it('does not turn cache-only execution or a strict local-only profile into fresh direct inference', () => {
  expect(
    () =>
      new ModelRouteRegistry({
        ...config,
        HAZE_MODEL_CACHE_MODE: 'cache-only',
      }),
  ).toThrow(/cache-only/);
  expect(
    () =>
      new ModelRouteRegistry({
        ...config,
        HAZE_MODEL_ROUTES_JSON: JSON.stringify({
          version: 1,
          profiles: {
            guarded: {
              provider: 'nvidia',
              model: 'restricted',
              policy: 'local-only',
            },
          },
        }),
        HAZE_AGENT_ROUTES_JSON: JSON.stringify({
          version: 1,
          routes: { Manager: 'guarded' },
        }),
      }),
  ).toThrow(/local-only/);
});

it.each([
  [4000, 850, false],
  [640, 640, false],
  [4000, 850, true],
])(
  'bounds the runtime at %i tokens (effective %i) with CPU-only mode %s',
  async (maximum, bound, cpuOnly) => {
    const captured: number[] = [];
    const instructions: string[] = [];
    const env = { ...config, HAZE_RESEARCH_OLLAMA_CPU_ONLY: String(cpuOnly) };
    class TestRegistry extends ModelRouteRegistry {
      override prepare(): Promise<AgentModel> {
        return Promise.resolve<AgentModel>({
          selection: { provider: 'openai-compatible', model: alias },
          complete: (input) => {
            captured.push(input.max_output_tokens!);
            instructions.push(input.instruction);
            const decision = fixtureDecision(input.context as ManagerContext);
            decision.action = {
              type: 'question',
              prompt: 'Can you do this research?',
            };
            return Promise.resolve(JSON.stringify(decision));
          },
        });
      }
    }
    const stateDirectory = await mkdtemp(
      join(tmpdir(), 'haze-research-budget-'),
    );
    const handler = createTaskHandler({
      stateDirectory,
      mode: 'live',
      env,
      modelRoutes: new TestRegistry(env),
      limits: { max_model_output_tokens: maximum },
    });
    cleanup.push(async () => {
      await handler.close();
      await rm(stateDirectory, { recursive: true, force: true });
    });
    const { runtime } = handler;
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    const repo = service.repository(localTaskIdentity);
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, 'start'),
    );
    const first = repo.open()[0]!;
    await expect
      .poll(
        () => runtime.store.read(first.task_id, localTaskIdentity).error?.code,
        { timeout: 10000 },
      )
      .toBe('unattended_question');
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, 'stop'),
    );
    expect(captured.length).toBeGreaterThanOrEqual(2);
    expect(new Set(captured)).toEqual(new Set([bound]));
    for (const instruction of instructions)
      expect(instruction.includes(researchBrief)).toBe(cpuOnly);
    const attempts = runtime.store
      .attempts(first.task_id, localTaskIdentity)
      .filter((a) => a.kind === 'model');
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts)
      expect(attempt.details).toMatchObject({ max_output_tokens: bound });
  },
  15000,
);

it('retains a saved native route on linked continuation even if the default provider changed', async () => {
  const first = await setup();
  const source = first.start();
  const admitted = first.snapshot(source);
  const { runtime, snapshot, read } = await setup({
    env: { HAZE_PROVIDER: 'offline' },
  });
  // A retained task without a coordinator record. Coordinator-owned tasks
  // reject direct Continue before this fallback is reached.
  const { task } = runtime.store.admit(
    source.original_request,
    localTaskIdentity,
    randomUUID(),
    {
      routeSnapshot: admitted,
      mode: 'live',
    },
  );
  runtime.control(task.id, control(task, 'pause'), randomUUID());
  runtime.control(task.id, control(read(task.id), 'continue'), randomUUID());
  const continued = read(task.id);
  expect(continued.current_run_id).not.toBe(task.current_run_id);
  expect(snapshot(continued)).toEqual(admitted);
});

it('requires preparation before native inference and rejects malformed retained routes without a network call', async () => {
  const { start, snapshot } = await setup();
  const route = snapshot(start()).routes.Manager;
  const calls: string[] = [];
  const routes = new ModelRouteRegistry(config, (url) => {
    calls.push(url instanceof Request ? url.url : url.toString());
    return Promise.reject(new Error('Unexpected model invocation'));
  });
  expect(() => routes.resolve(route)).toThrow(/prepare/i);
  await expect(
    routes.prepare(
      { ...route, base_url: 'https://unapproved.invalid' },
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  expect(calls).toEqual([]);
});

it('rechecks the model edition for each dispatch and refuses an old route after the opt-in changes', async () => {
  const requests: string[] = [];
  const inspect: typeof fetch = (url) => {
    requests.push(url instanceof Request ? url.url : url.toString());
    return Promise.resolve(
      Response.json({
        models: [
          {
            name: alias,
            digest:
              requests.length === 1
                ? '2a42d04ce261102e56a2a09a59174724cba6c125fe1b077b525eba69f5ec9a52'
                : 'new-edition',
          },
        ],
      }),
    );
  };
  const registry = new ModelRouteRegistry(config, inspect);
  const route = registry.scheduledResearchSnapshot()!.routes.Manager;
  const signal = new AbortController().signal;
  const model = await registry.prepare(route, signal);
  expect(model.selection.model).toBe(alias);
  await expect(registry.prepare(route, signal)).rejects.toThrow(/unavailable/i);
  for (const enabled of ['', 'qwen2.5:7b']) {
    const afterRestart = new ModelRouteRegistry(
      { ...config, HAZE_RESEARCH_OLLAMA_MODEL: enabled },
      inspect,
    );
    await expect(afterRestart.prepare(route, signal)).rejects.toThrow(
      /no longer enabled/,
    );
  }
  expect(requests).toEqual([
    'http://127.0.0.1:11434/api/tags',
    'http://127.0.0.1:11434/api/tags',
  ]);
});
