import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { EVIDENCE_RESEARCH_TOOL_IDS } from '../../app/contracts/evidence-tools.js';
import { createTaskHandler } from '../../app/tasks/http.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';

const question =
  'How could Klang have reduced the workdays lost to haze in September 2019 by at least 10%?';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function setup(mode: 'fixture' | 'live' = 'fixture') {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'haze-admission-'));
  const dispatched: string[] = [];
  const handler = createTaskHandler({
    stateDirectory,
    mode,
    env: {},
    dispatchTask: (id) => {
      dispatched.push(id);
    },
  });
  cleanup.push(async () => {
    await handler.close();
    await rm(stateDirectory, { recursive: true, force: true });
  });
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  const chat = (objective: string, extra: object = {}) =>
    runtime.managerChat(
      {
        schema_version: 'haze.manager.chat.request.v1',
        turn_id: randomUUID(),
        conversation_id: randomUUID(),
        message: '@task ' + objective,
        ...extra,
      },
      randomUUID(),
    );
  const read = (id: string) => runtime.store.read(id, localTaskIdentity);
  const create = (question: string, category?: string, extra: object = {}) =>
    runtime.handleExtensionHttp({
      pathname: '/api/research/objectives',
      method: 'POST',
      query: new URLSearchParams(),
      identity: localTaskIdentity,
      key: randomUUID(),
      body: {
        schema_version: 'haze.research.objective.v1',
        question,
        ...(category ? { category } : {}),
        ...extra,
      },
    }).body as { task_id: string; reused: boolean };
  return { chat, read, create, repo, service, runtime, dispatched };
}

it('prepares a public search for the episode without copying private chat text', async () => {
  const { chat, read, dispatched } = await setup();
  const message = question + ' Internal reference JAYA-97124.';
  expect((await chat(message)).kind).toBe('task_admitted');
  const task = read(dispatched[0]!);
  expect(task.original_request.objective).toBe(message);
  expect(task.original_request.scope).not.toHaveProperty('unattendedResearch');
  const { search } = task.original_request.scope as {
    search: { query: string };
  };
  expect(search.query).toMatch(/Klang.*September 2019/i);
  expect(search.query).not.toContain('JAYA');
});

it('records a scheduled Manager clarification failure separately from evidence gaps', async () => {
  const stateDirectory = await mkdtemp(join(tmpdir(), 'haze-unattended-'));
  const handler = createTaskHandler({
    stateDirectory,
    mode: 'live',
    env: {},
    model: {
      selection: { provider: 'scripted', model: 'delegates-to-operator' },
      complete({ context }) {
        const decision = fixtureDecision(context as ManagerContext);
        decision.action = {
          type: 'question',
          prompt:
            'How could Malaysia have reduced health losses from haze in 2015? Please provide your answer supported by the exact sources.',
        };
        return Promise.resolve(JSON.stringify(decision));
      },
    },
  });
  cleanup.push(async () => {
    await handler.close();
    await rm(stateDirectory, { recursive: true, force: true });
  });
  const { runtime } = handler;
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(localTaskIdentity);
  runtime.store.transaction(() => service.control(repo, 1, 'start'));
  const first = repo.open()[0]!;
  const read = () => runtime.store.read(first.task_id, localTaskIdentity);
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return (
          repo.byTask(first.task_id)?.finished_at || read().questions.length
        );
      },
      { timeout: 10000 },
    )
    .toBeTruthy();
  const task = read();
  expect(task.questions).toHaveLength(0);
  expect(task.original_request.scope).toMatchObject({
    unattendedResearch: true,
  });
  expect(task.usage.model_calls).toBe(2);
  expect(task.error?.code).toBe('unattended_question');
  const item = repo.byTask(first.task_id)!;
  expect(item.finished_at).toBeTruthy();
  expect(item.current).toBe(false);
  expect(item.failure?.code).toBe('unattended_question');
  expect(item.failure?.message).toMatch(/scheduled research/i);
  expect(item.gaps).toEqual([]);
  runtime.store.transaction(() =>
    service.control(repo, repo.state().revision, 'stop'),
  );
}, 15000);

it('keeps a previously queued restricted objective out of background dispatch', async () => {
  const { repo, service, runtime, dispatched } = await setup();
  const objective = objectiveFor(
    question + ' Do not go online.',
    'productivity',
    Date.now() - 1000,
  );
  objective.ongoing = true;
  repo.saveObjective(objective);
  runtime.store.transaction(() => service.control(repo, 1, 'start'));
  expect(dispatched.map((id) => repo.byTask(id)?.objective_id)).not.toContain(
    objective.id,
  );
  expect(repo.objective(objective.id).task_id).toBeNull();
  expect(dispatched.length).toBeGreaterThan(0);
});

it.each([
  'Which actions could have reduced health losses from haze in Malaysia in 2015? Stay off the web.',
  'Which measures could have reduced our health losses from haze in Malaysia in 2015?',
  'Estimate haze mortality. Do not go online.',
  'Please summarize my haze mortality estimate.',
  'Could you summarise the study on haze deaths and workdays lost?',
  'Please explain my existing haze damage estimate for mortality.',
  'Estimate haze mortality using my private files.',
  'Estimate haze mortality.',
  question + ' Do not look anything up on the internet.',
  question + ' Stay off the web.',
  question + ' Use the data I provided only.',
  question + ' Keep this local.',
  question + ' No outside sources.',
])(
  'keeps ordinary or unpermitted requests out of online research — %s',
  async (message) => {
    const { chat, read, repo, dispatched } = await setup();
    const response = await chat(message);
    expect(repo.open()).toHaveLength(0);
    expect(dispatched).toHaveLength(1);
    const task = read(response.task!.task_id);
    expect(task.original_request.scope).toBeUndefined();
    expect(
      task.permissions.tools.filter((id) =>
        EVIDENCE_RESEARCH_TOOL_IDS.some((tool) => tool === id),
      ),
    ).toEqual([]);
  },
);

it.each(['What actions', 'Which interventions', 'Which measures'])(
  'admits a dated request for suggestions through Manager — %s',
  async (opening) => {
    const { chat, read, repo } = await setup();
    const message =
      opening +
      ' could have reduced health losses from haze in Malaysia in 2015 by at least 15%?';
    const reply = await chat(message);
    const task = read(reply.task!.task_id);
    expect(task.original_request.objective).toBe(message);
    expect(task.original_request.scope).toMatchObject({
      research: { category: 'public_health' },
    });
    expect(repo.byTask(reply.task!.task_id)).toBeTruthy();
  },
);

it('blocks restricted research through the explicit endpoint too', async () => {
  const { create, dispatched } = await setup();
  expect(() => create('Research haze mortality. No outside sources.')).toThrow(
    /sources/i,
  );
  expect(dispatched).toHaveLength(0);
});

it('accepts an explicit request to research online even without a named episode', async () => {
  const { chat, read } = await setup();
  const response = await chat('Please research haze mortality online.');
  const task = read(response.task!.task_id);
  expect(task.permissions.tools).toContain('haze-web-search');
  expect(task.original_request.scope).toMatchObject({
    research: { category: 'mortality' },
  });
});

it.each([
  ['sick leave days', 'productivity'],
  ['years lived with disability', 'public_health'],
])(
  'admits the national PM2.5 outcome %s as one historical comparison',
  async (outcome, category) => {
    const { chat, read } = await setup();
    const reply = await chat(
      'How could Malaysia have reduced ' +
        outcome +
        ' from ambient PM2.5 in 2019 by at least 10%?',
    );
    const scope = read(reply.task!.task_id).original_request.scope as {
      search: { query: string };
    };
    expect(scope).toMatchObject({ research: { category } });
    expect(scope.search.query).toContain(outcome);
    expect(scope.search.query).toContain('ambient PM2.5');
    expect(scope.search.query).not.toContain('haze');
  },
);

it('asks for one outcome before admitting overlapping comparisons', async () => {
  const { chat, create, dispatched } = await setup();
  const mixed = question.replace('workdays', 'workdays and income');
  const reply = await chat(mixed);
  expect(reply.kind).toBe('clarification');
  expect(reply.paragraphs.join(' ')).toMatch(
    /workdays.*income|income.*workdays/i,
  );
  expect(() => create(mixed)).toThrow(/one outcome/i);
  expect(dispatched).toHaveLength(0);
});

it.each([
  [
    'financial losses from haze hospital admissions',
    'financial_losses',
    'hospital admissions',
  ],
  ['social welfare losses due to haze deaths', 'social_welfare', 'deaths'],
  [
    'financial losses from workdays lost to haze',
    'financial_losses',
    'workdays',
  ],
] as const)(
  'uses one monetary view for %s, retaining the physical endpoint',
  async (phrase, category, endpoint) => {
    const { chat, read, create } = await setup('live');
    const request = 'Research ' + phrase + ' in Malaysia in September 2015.';
    const reply = await chat(request);
    expect(reply.kind).toBe('task_admitted');
    const scope = read(reply.task!.task_id).original_request.scope as {
      search: { query: string };
    };
    expect(scope).toMatchObject({ research: { category } });
    expect(scope.search.query).toContain(endpoint);
    expect(create(request, category).task_id).toBe(reply.task!.task_id);
  },
);

it('still asks for one view when separate health and money outcomes are requested', async () => {
  const { chat, dispatched } = await setup();
  for (const subject of [
    'financial losses and hospital admissions',
    'social welfare losses from deaths and lost workdays',
    'financial losses from deaths and welfare losses',
  ]) {
    expect(
      (
        await chat(
          'Research ' + subject + ' from haze in Malaysia in September 2015.',
        )
      ).kind,
    ).toBe('clarification');
  }
  expect(dispatched).toHaveLength(0);
});

it('does not treat an expenditure cap as a second damage outcome', async () => {
  const { chat, read } = await setup();
  const reply = await chat(question + ' Keep costs below MYR 100.');
  expect(read(reply.task!.task_id).original_request.scope).toMatchObject({
    research: { category: 'productivity' },
  });
});

it('reuses equivalent work but never substitutes another requested category', async () => {
  const { create, repo, dispatched } = await setup();
  const request = 'Investigate the impact of the September 2019 haze on Klang.';
  const first = create(request, 'mortality');
  expect(create(request, 'mortality')).toMatchObject({
    task_id: first.task_id,
    reused: true,
  });
  const second = create(request, 'productivity');
  expect(dispatched).toEqual([first.task_id, second.task_id]);
  expect(repo.byTask(second.task_id)?.category).toBe('productivity');
});

it('does not join an investigation with older settings', async () => {
  const { create, service, repo, runtime } = await setup();
  const first = create(question);
  const state = repo.state();
  runtime.store.transaction(() =>
    service.configure(repo, state.revision, { ...state.settings, cases: 20 }),
  );
  const second = create(question);
  expect(second.task_id).not.toBe(first.task_id);
  expect(repo.byTask(second.task_id)?.settings_revision).toBe(2);
});

it('does not reuse a task whose evidence was superseded', async () => {
  const { create, repo } = await setup();
  const first = create(question);
  const objective = repo.objective(repo.byTask(first.task_id)!.objective_id);
  objective.fingerprint = 'updated-evidence';
  repo.saveObjective(objective);
  expect(create(question).task_id).not.toBe(first.task_id);
});

const grant = () => ({
  nightshift_permission_id: randomUUID(),
  nightshift_tools: [
    'nightshift.submit',
    'nightshift.result',
    'nightshift.cancel',
  ],
});

it('never joins an unprivileged chat request to privileged work or vice versa', async () => {
  const { chat, read } = await setup();
  const ordinary = await chat(question);
  const privileged = await chat(question, grant());
  expect(privileged.task!.task_id).not.toBe(ordinary.task!.task_id);
  expect(read(privileged.task!.task_id).permissions.tools).toContain(
    'nightshift.submit',
  );
  expect((await chat(question)).task!.task_id).toBe(ordinary.task!.task_id);
});

it('preserves the next one-task permission when an identical active task is reused', async () => {
  const { chat, read } = await setup();
  const previous = await chat(question, grant());
  const fresh = grant();
  const duplicate = await chat(question, fresh);
  expect(duplicate.task!.task_id).toBe(previous.task!.task_id);
  const independent = await chat('Investigate haze mortality in Klang.', fresh);
  expect(read(independent.task!.task_id).permissions.tools).toContain(
    'nightshift.submit',
  );
  expect(duplicate).toMatchObject({ nightshift_permission_consumed: false });
  expect(independent).toMatchObject({ nightshift_permission_consumed: true });
});

it('leaves the one-task permission available after a mixed-outcome clarification', async () => {
  const { chat, read } = await setup();
  const permission = grant();
  expect(
    (
      await chat(
        question.replace('workdays', 'income and workdays'),
        permission,
      )
    ).kind,
  ).toBe('clarification');
  const result = await chat(question, permission);
  expect(read(result.task!.task_id).permissions.tools).toContain(
    'nightshift.submit',
  );
});

it('pins exact authored originals in both Manager and direct objectives and rejects a changed hash', async () => {
  const { chat, create, read, repo, runtime } = await setup();
  const source = await chat('Organize the saved local documents.');
  const { id, version, sha256 } = runtime.store.saveArtifact(
    source.task!.task_id,
    localTaskIdentity,
    {
      kind: 'damage.evidence.capture',
      producer: { kind: 'service', id: 'damage-evidence-maintenance' },
      content: { capture_id: 'reviewed-original' },
    },
  );
  const context_refs = [{ id, version, sha256 }];
  const response = await chat(question, { context_refs });
  expect(response.kind).toBe('task_admitted');
  const taskId = response.task!.task_id;
  expect(repo.objective(repo.byTask(taskId)!.objective_id).inputs).toEqual(
    context_refs,
  );
  expect(read(taskId).original_request.context_refs).toEqual(context_refs);
  expect(create(question, 'productivity', { context_refs })).toMatchObject({
    task_id: taskId,
    reused: true,
  });
  expect(() =>
    create(question, 'productivity', {
      context_refs: [{ id, version, sha256: '0'.repeat(64) }],
    }),
  ).toThrow(/artifact|version|hash/i);
});

it('keeps an optional external job permission pending for an explicitly offline request', async () => {
  const { chat, read } = await setup();
  const permission = grant();
  const local = await chat(
    'Estimate haze mortality. Do not go online.',
    permission,
  );
  expect(read(local.task!.task_id).permissions.tools).not.toContain(
    'nightshift.submit',
  );
  expect(local).toMatchObject({ nightshift_permission_consumed: false });
  expect(
    read((await chat(question, permission)).task!.task_id).permissions.tools,
  ).toContain('nightshift.submit');
});

it('rejects conflicting evidence tool scopes before direct task dispatch', async () => {
  const { runtime, dispatched } = await setup();
  expect(() =>
    runtime.admit(
      {
        schema_version: 'haze.task.request.v3',
        objective: question,
        constraints: ['Do not go online.'],
        scope: { capability: 'damage-evidence-research' },
      },
      randomUUID(),
    ),
  ).toThrow(/sources|permission/i);
  expect(dispatched).toEqual([]);
});

it('does not dispatch an offline request to a live Manager without a local model route', async () => {
  const { chat, dispatched } = await setup('live');
  const response = await chat('Estimate haze mortality. Do not go online.');
  expect(response.kind).toBe('clarification');
  expect(response.paragraphs.join(' ')).toMatch(/local/i);
  expect(dispatched).toEqual([]);
});

it('keeps attached inputs out of public queries and does not use them as online permission', async () => {
  const { runtime, chat, read, dispatched } = await setup('live');
  const { id, version, sha256 } = runtime.importArtifact(
    {
      schema_version: 'haze.artifact.import.v3',
      filename: 'private-case-17.txt',
      media_type: 'text/plain',
      content_base64: Buffer.from('Confidential test string').toString(
        'base64',
      ),
    },
    randomUUID(),
  );
  const context_refs = [{ id, version, sha256 }];
  expect(
    (await chat(question + ' Do not go online.', { context_refs })).kind,
  ).toBe('clarification');
  expect(dispatched).toHaveLength(0);
  const response = await chat(question, { context_refs });
  const request = read(response.task!.task_id).original_request;
  expect(request.context_refs).toEqual(context_refs);
  const { search } = request.scope as { search: { query: string } };
  expect(search.query).not.toMatch(/private-case|confidential/i);
  expect(search.query).not.toContain(id);
});

it.each([
  ['news', /advisories/i],
  ['literature', /studies/i],
  ['discovery', /trials/i],
  ['reassessment', /evaluation/i],
] as const)(
  'targets %s evidence without sending private trigger text',
  async (activity, focus) => {
    const { runtime, service, repo, dispatched, read } = await setup();
    const objective = objectiveFor(
      question,
      'productivity',
      Date.now() - 500,
      'autonomous',
    );
    objective.trigger_code = activity;
    objective.reason = 'Private scheduler message';
    repo.saveObjective(objective);
    runtime.store.transaction(() => service.control(repo, 1, 'start'));
    const task = read(dispatched[0]!);
    const { search } = task.original_request.scope as {
      search: { query: string; topic: string };
    };
    expect(search.query).not.toContain('Private');
    expect(search.topic).toBe(activity === 'news' ? 'news' : 'general');
    expect(search.query).toMatch(focus);
  },
);
