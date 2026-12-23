import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { expect, it, vi, afterEach } from 'vitest';
import {
  ResearchDashboard,
  ResearchStatus,
  Library,
  LibraryResults,
  librarySearch,
  libraryPath,
} from './ResearchDashboard.tsx';
import * as researchApi from './research-api.ts';
import {
  ResearchIntent,
  advanceFor,
  replacementFor,
  runNextFor,
  researchHistorySchema,
  researchInvestigationSchema,
  researchLibrarySchema,
  researchObjectivesSchema,
  researchStatusSchema,
} from './research-api.ts';
import { ResearchForm } from './ResearchSettings.tsx';
import { ResearchResult, InvestigationProgress } from './ResearchPreview.tsx';
import { preparePairedUpdate } from './PairedEvidence.tsx';
import type { Settings, Status, InvestigationDetail } from './research-api.ts';

const cadence = { min: 2, normal: 10, max: 60 };
const settings: Settings = {
  categories: [
    { id: 'mortality', weight: 2, enabled: true },
    { id: 'productivity', weight: 2, enabled: true },
    { id: 'public_health', weight: 8, enabled: false },
    { id: 'financial_losses', weight: 0, enabled: false },
    { id: 'social_welfare', weight: 0, enabled: false },
  ],
  cadence: {
    news: cadence,
    literature: cadence,
    discovery: cadence,
    reassessment: cadence,
  },
  adaptive: true,
  concurrency: 2,
  iterations: 10,
  objectionMinutes: 90,
  objectionRounds: 3,
  idleMinutes: 15,
  target: 10,
  tolerance: 10,
  cases: 100,
  auto_reassess: true,
  investigate_uncertainty: true,
  retain_leaders: true,
  daily: { model_calls: null, tool_calls: null, searches: null },
};
const usage = { charged: 4, reserved: 2, limit: 20, available: 14 };
const status: Status = {
  state: 'stopped',
  mode: 'fixture',
  revision: 2,
  settings_revision: 1,
  settings,
  defaults: settings,
  last_activity: null,
  next_due: null,
  reason: 'Waiting for Start',
  backlog: 2,
  active: 0,
  remote_pending: ['external-task'],
  budget: {
    minimum: { max_model_calls: 27, max_tool_calls: 29 },
    model_calls: usage,
    tool_calls: usage,
    searches: usage,
    reset_at: '2026-12-17T16:00:00Z',
  },
  categories: { mortality: 50, productivity: 50 },
};
const render = (child: React.ReactNode) =>
  renderToStaticMarkup(<MemoryRouter>{child}</MemoryRouter>);
afterEach(() => vi.unstubAllGlobals());
function renderProvider(provider?: string, mode = 'live') {
  return render(
    <ResearchStatus
      status={researchStatusSchema.parse({
        ...status,
        mode,
        discovery_provider: provider,
      })}
      onControl={() => {}}
      disabled={false}
    />,
  );
}
it('shows the configured local questions before any unattended research begins', () => {
  const registered = researchStatusSchema.parse({
    ...status,
    mode: 'live',
    discovery_provider: 'europepmc',
    local_cases: [
      { category: 'mortality', question: 'Compare mortality for 2019.' },
      { category: 'productivity', question: 'Compare sick leave for 2019.' },
    ],
  });
  const html = render(
    <ResearchStatus
      status={registered}
      onControl={() => {}}
      disabled={false}
    />,
  );
  expect(html).toMatch(
    /Local evidence.*2 questions.*Mortality.*Compare mortality for 2019.*Productivity.*Compare sick leave for 2019/i,
  );
  expect(html).toMatch(/checks each file/i);
  expect(html).not.toMatch(/2015 case/i);
});
it('shows scheduled and one-off research on older servers without inferring ordinary chat routing', () => {
  const live = researchStatusSchema.parse({
    ...status,
    mode: 'live',
    discovery_provider: 'europepmc',
    manager_models: {
      scheduled: { provider: 'ollama', model: 'qwen2.5:7b' },
      one_off: { provider: 'nvidia', model: 'nvidia/one-off' },
    },
  });
  const html = render(
    <ResearchStatus status={live} onControl={() => {}} disabled={false} />,
  );
  expect(html).toMatch(
    /Scheduled Manager.*Ollama.*this computer.*qwen2\.5:7b/i,
  );
  expect(html).toMatch(/One-off haze research.*@task.*NVIDIA.*nvidia\/one-off/);
  expect(html).not.toContain('Ordinary chat');
  expect(html).toMatch(/Europe PMC searches academic literature/);
  expect(html.indexOf('qwen2.5:7b')).toBeLessThan(
    html.indexOf('Start Research'),
  );
  expect(html).toMatch(/aria-describedby="[^"]+ [^"]+"/);
});
it('distinguishes OpenAI research from compatible providers serving the same model', () => {
  const luna = {
    provider: 'openai',
    model: 'gpt-6-luna',
    connection: 'network',
  };
  const live = researchStatusSchema.parse({
    ...status,
    mode: 'live',
    manager_models: {
      scheduled: luna,
      one_off: luna,
      ordinary: { ...luna, provider: 'openai-compatible' },
    },
  });
  const html = render(
    <ResearchStatus status={live} onControl={() => {}} disabled={false} />,
  );
  expect(html.match(/OpenAI over the network · gpt-6-luna/g)).toHaveLength(2);
  expect(html).toContain(
    'OpenAI-compatible provider over the network · gpt-6-luna',
  );
  expect(html).not.toContain('Ollama');
});
it.each([
  ['stopped', 'Start Research'],
  ['paused', 'Resume'],
  ['running', 'Stop Research'],
])(
  'distinguishes local tracked research from network chat while %s',
  (state, control) => {
    const live = researchStatusSchema.parse({
      ...status,
      state,
      mode: 'live',
      discovery_provider: 'europepmc',
      manager_models: {
        scheduled: { provider: 'ollama', model: 'qwen2.5:7b' },
        one_off: { provider: 'ollama', model: 'qwen2.5:1.5b' },
        ordinary: {
          provider: 'nvidia',
          model: 'nvidia/chat',
          connection: 'network',
        },
      },
    });
    const html = render(
      <ResearchStatus status={live} onControl={() => {}} disabled={false} />,
    );
    const lines = html.split('</p>');
    expect(lines.find((line) => line.includes('Scheduled Manager'))).toContain(
      'qwen2.5:7b',
    );
    expect(
      lines.find((line) => line.includes('One-off haze research')),
    ).toMatch(/@task.*Ollama on this computer.*qwen2\.5:1\.5b/);
    expect(lines.find((line) => line.includes('Ordinary chat'))).toMatch(
      /other .*@task.*NVIDIA over the network.*nvidia\/chat/,
    );
    expect(html).toContain('conversation history');
    expect(html).toContain('Europe PMC searches academic literature');
    expect(html.indexOf('nvidia/chat')).toBeLessThan(html.indexOf(control));
    if (state !== 'running') {
      const ids = html.match(/aria-describedby="([^"]+)"/)?.[1]?.split(' ');
      expect(ids).toHaveLength(2);
      for (const id of ids ?? []) expect(html).toContain(`id="${id}"`);
    }
  },
);
it.each([
  ['fixture', 'Fixture decisions'],
  ['injected', 'Injected test model'],
  ['offline', 'No model configured'],
])('identifies %s without claiming a live model', (provider, label) => {
  const selection = { provider, model: null };
  const parsed = researchStatusSchema.parse({
    ...status,
    mode: provider === 'fixture' ? 'fixture' : 'live',
    manager_models: { scheduled: selection, one_off: selection },
  });
  const html = render(
    <ResearchStatus status={parsed} onControl={() => {}} disabled={false} />,
  );
  expect(html).toContain(label);
  expect(html).not.toMatch(/NVIDIA|Ollama/);
});
it('explains how to opt into search before starting an unconfigured server', () => {
  const html = renderProvider('unconfigured');
  expect(html).toMatch(/online search.*not configured/i);
  expect(html).toContain('HAZE_RESEARCH_LITERATURE=europepmc');
  expect(html).toContain('TAVILY_API_KEY');
  expect(html.indexOf('TAVILY_API_KEY')).toBeLessThan(
    html.indexOf('Start Research'),
  );
  expect(html).toMatch(/local.*2015.*if configured/i);
});
it('distinguishes literature-only discovery from general web and news search', () => {
  const literature = renderProvider('europepmc');
  expect(literature).toMatch(/Europe PMC.*academic literature only/i);
  expect(literature).toMatch(/general news.*unavailable/i);
  expect(literature).toMatch(/local.*2015.*if configured/i);
  expect(literature).not.toContain('TAVILY_API_KEY');
  expect(renderProvider('tavily')).toMatch(/Tavily.*web.*news/i);
  for (const mode of ['live', 'fixture', 'replay'])
    expect(renderProvider(undefined, mode)).not.toMatch(
      /Europe PMC|Tavily|online search/i,
    );
  expect(() => renderProvider('unknown-provider')).toThrow();
});
it('offers only eligible controls with daily limits and unresolved remote calls between tasks', () => {
  const html = (state: Status['state']) =>
    render(
      <ResearchStatus
        status={{ ...status, state }}
        onControl={() => {}}
        disabled={false}
      />,
    );
  expect(html('stopped')).toContain('Start Research');
  expect(html('stopped')).not.toContain('Resume');
  expect(html('running')).toContain('Pause');
  expect(html('running')).toContain('Stop Research');
  expect(html('paused')).toContain('Resume');
  expect(html('paused')).not.toContain('Start Research');
  expect(html('running')).toContain('/task/external-task');
  expect(html('running')).not.toContain('Awaiting remote cancellation');
  expect(html('stopped')).toContain('20');
  expect(html('stopped')).toContain('14');
  expect(html('stopped')).toContain('27 model calls');
  expect(html('stopped')).toContain('29 tool calls');
});
const nextInvestigation = {
  objective_id: 'ceaaa515-9bd9-4571-8471-1697af755b47',
  objective_revision: 7,
  next_due: '2030-07-24T12:30:00.000Z',
  category: 'productivity',
};
function idleStatus(changes: Record<string, unknown> = {}) {
  return researchStatusSchema.parse({
    ...budgetStatus(1),
    reason: 'Waiting for the next scheduled check.',
    backlog: 0,
    remote_pending: [],
    next_due: nextInvestigation.next_due,
    run_next: nextInvestigation,
    ...changes,
  });
}
function idlePanel(current: Status, error?: string) {
  const query = vi
    .spyOn(researchApi, 'useResearch')
    .mockImplementation((schema, path) =>
      path === 'status' ? { data: schema.parse(current), error } : {},
    );
  try {
    return render(<ResearchDashboard />);
  } finally {
    query.mockRestore();
  }
}
it('offers the scheduled category for an early investigation alongside the next check', () => {
  const current = idleStatus();
  const html = idlePanel(current);
  expect(html).toMatch(/Next check.*Productivity.*Run next investigation now/);
  expect(html).toContain('Pause');
  expect(html).not.toContain('Skip to next scheduled task');
  expect(html).not.toMatch(
    /<button[^>]*disabled[^>]*>Run next investigation now/,
  );
  expect(idlePanel(current, 'Status refresh failed.')).toMatch(
    /<button[^>]*disabled[^>]*>Run next investigation now/,
  );
});
it('withholds an early investigation without an idle scheduler and an advertised target', () => {
  for (const change of [
    { run_next: undefined },
    { state: 'stopped' },
    { state: 'paused' },
    { active: 1 },
    { backlog: 1 },
    { owned_work: waitingStatus().owned_work },
    { remote_pending: ['external-task'], run_next: undefined },
  ]) {
    expect(idlePanel(idleStatus(change))).not.toContain(
      'Run next investigation now',
    );
  }
});
it('keeps an eligible early check available alongside a historical provider warning', () => {
  const html = idlePanel(
    idleStatus({
      remote_pending: ['old-task'],
      remote_attempts: [
        {
          task_id: 'old-task',
          state: 'unknown',
          paused: false,
          replacement_authorised: true,
        },
      ],
    }),
  );
  expect(html).toContain('Replacement already authorised');
  expect(html).toContain('Run next investigation now');
});
it('posts the advertised schedule and reuses a retry key only for the same early investigation', async () => {
  const requests: RequestInit[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    expect(path).toBe('/api/research/run-next');
    requests.push(init);
    return Response.json(
      { error: { message: 'The schedule has changed.' } },
      { status: 409 },
    );
  });
  const intent = new ResearchIntent();
  const changed = {
    ...nextInvestigation,
    next_due: '2030-07-24T13:00:00.000Z',
  };
  for (const current of [
    idleStatus(),
    idleStatus(),
    idleStatus({ run_next: changed, next_due: changed.next_due }),
  ]) {
    const { payload } = runNextFor(current)!;
    await expect(intent.send('run-next', payload)).rejects.toThrow(
      'The schedule has changed.',
    );
  }
  expect(requests[0].method).toBe('POST');
  expect(JSON.parse(String(requests[0].body))).toEqual({
    schema_version: 'haze.research.run-next.v1',
    expected_revision: 2,
    objective_id: 'ceaaa515-9bd9-4571-8471-1697af755b47',
    objective_revision: 7,
    next_due: '2030-07-24T12:30:00.000Z',
  });
  const keys = requests.map((request) =>
    new Headers(request.headers).get('Idempotency-Key'),
  );
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[1]).not.toBe(keys[2]);
});
function budgetStatus(maxSearches?: number, limit = 1, reserved = 0) {
  const pool = { limit: 80, charged: 0, reserved: 0, available: 80 };
  return researchStatusSchema.parse({
    ...status,
    state: 'running',
    reason: 'Checking due work.',
    budget: {
      ...status.budget,
      minimum: { ...status.budget.minimum, max_searches: maxSearches },
      model_calls: pool,
      tool_calls: pool,
      searches: { limit, reserved, charged: 0, available: limit - reserved },
    },
  });
}
function budgetPanel(current: Status) {
  return render(
    <ResearchStatus status={current} onControl={() => {}} disabled={false} />,
  );
}
it('uses the next search reservation including zero and falls back for older servers', () => {
  const local = budgetPanel(budgetStatus(0, 0));
  expect(local).toContain('0 searches');
  expect(local).not.toMatch(
    /daily limits? too low|already charged or reserved/i,
  );
  const online = budgetPanel(budgetStatus(1));
  expect(online).toMatch(/29 tool calls and 1 search\b/);
  expect(online).not.toMatch(/daily limits? too low/i);
  expect(budgetPanel(budgetStatus())).toContain('29 searches');
});
it('distinguishes a persistently low search cap from a temporary reservation', () => {
  const blocked = budgetPanel(budgetStatus(2));
  expect(blocked).toMatch(/daily limit.*too low/i);
  expect(blocked).toMatch(/searches.*1.*need.*2/i);
  expect(blocked).toContain('Advanced settings');
  expect(blocked).not.toMatch(/already charged or reserved/i);
  const waiting = budgetPanel(budgetStatus(1, 1, 1));
  expect(waiting).toMatch(/already charged or reserved/i);
  expect(waiting).toContain('midnight in Kuala Lumpur');
  expect(waiting).not.toMatch(/daily limit.*too low/i);
  expect(
    budgetPanel({ ...budgetStatus(1, 1, 1), backlog: 0, active: 1 }),
  ).not.toMatch(/already charged or reserved/i);
});
it('warns on small draft limits without replacing an intentional zero or blocking Save', () => {
  const draft = (daily: Settings['daily'], minimum = 1) =>
    render(
      <ResearchForm
        status={budgetStatus(minimum)}
        value={{ ...settings, daily }}
        revision={status.revision}
        disabled={false}
        change={() => {}}
        reset={() => {}}
        save={() => {}}
      />,
    );
  const zero = draft({ model_calls: 26, tool_calls: 20, searches: 0 });
  expect(zero).toMatch(/daily limit.*too low/i);
  expect(zero).toMatch(/Model calls.*26.*need.*27/);
  expect(zero).toMatch(/Tool calls.*20.*need.*29/);
  expect(zero).toMatch(/Searches.*0.*need.*1/);
  expect(zero).toMatch(/Searches<input[^>]*value="0"/);
  expect(zero).not.toMatch(/<button[^>]*disabled[^>]*>Save settings/);
  expect(draft(settings.daily)).not.toMatch(/daily limit.*too low/i);
  expect(draft({ ...settings.daily, searches: 0 }, 0)).not.toMatch(
    /daily limit.*too low/i,
  );
});
it('links to open work and distinguishes task pauses from researcher pauses', () => {
  const work = (
    task_id: string,
    category: string,
    state: string,
    parked = false,
  ) => ({
    task_id,
    category,
    status: state,
    parked,
  });
  const current = budgetStatus(1);
  const html = budgetPanel(
    researchStatusSchema.parse({
      ...current,
      owned_work: [
        work('user/pause', 'mortality', 'paused'),
        work('yield', 'financial_losses', 'paused', true),
        work('waiting', 'public_health', 'waiting'),
        work('active', 'productivity', 'running'),
      ],
    }),
  );
  expect(html).toContain('aria-label="Background investigations"');
  expect(html).toMatch(
    /href="\/manager\/user%2Fpause".*Mortality.*Review or resume/i,
  );
  expect(html).toMatch(
    /href="\/manager\/yield".*Financial losses.*Paused by the researcher/i,
  );
  expect(html).toMatch(
    /href="\/manager\/waiting"[^>]*>Public health task<\/a> · Waiting/,
  );
  expect(html).toMatch(/href="\/manager\/active".*Productivity.*running/i);
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(budgetPanel(current)).not.toContain('Background investigations');
});
const waitingTask = '3fafdb08-edcc-493c-b125-efa2ec7f9c97';
const wait = {
  investigation_id: '3a18a971-2253-4319-abd2-707aa05f6122',
  run_id: '8f404450-d1e5-417e-beb7-c03756c9e3b4',
  decision_id: '76512f8d-4ea6-4dce-8d4e-506b4f47f34e',
  expected_state_revision: 12,
  reason: 'Waiting for a reviewed mortality estimate.',
};
function waitingStatus(changes: Record<string, unknown> = {}) {
  return researchStatusSchema.parse({
    ...status,
    state: 'running',
    active: 1,
    remote_pending: [],
    owned_work: [
      {
        task_id: waitingTask,
        category: 'mortality',
        status: 'waiting',
        parked: false,
        advance: wait,
        ...changes,
      },
    ],
  });
}
function waitingPanel(current: Status, disabled = false) {
  return render(
    <ResearchStatus
      status={current}
      onControl={() => {}}
      onAdvance={() => {
        throw Error('Skipping requires a click');
      }}
      disabled={disabled}
    />,
  );
}
it('shows why the Manager is waiting and what skipping the attempt will do before the manual button', () => {
  const current = waitingStatus();
  const html = waitingPanel(current);
  const [before, after] = html.split('Skip to next scheduled task');
  expect(after).toBeDefined();
  expect(before).toContain(wait.reason);
  expect(before).toContain('No pending operations');
  expect(before).toMatch(/cancel.*attempt.*history/i);
  expect(before).toMatch(/next.*eligible|next.*due/i);
  expect(before).not.toContain('check the task for questions');
  expect(html.match(/Skip to next scheduled task/g)).toHaveLength(1);
  expect(waitingPanel(current, true)).toMatch(
    /<button[^>]*disabled[^>]*>Skip to next scheduled task/,
  );
});
it('withholds skip when the scheduler or task state no longer supports it', () => {
  for (const current of [
    waitingStatus({ advance: undefined }),
    waitingStatus({ parked: true }),
    waitingStatus({ status: 'running' }),
    { ...waitingStatus(), state: 'paused' as const },
    { ...waitingStatus(), state: 'stopped' as const },
    { ...waitingStatus(), remote_pending: [waitingTask] },
  ]) {
    expect(waitingPanel(current)).not.toContain('Skip to next scheduled task');
  }
});
it('matches a waiting objective by both task and investigation before linking to its skip control', () => {
  const current = waitingStatus();
  const target = advanceFor(current, waitingTask, wait.investigation_id);
  expect(target).toBeDefined();
  expect(waitingPanel(current)).toContain('id="' + target!.id + '"');
  expect(advanceFor(current, waitingTask, null)).toBeUndefined();
  expect(advanceFor(current, waitingTask, wait.run_id)).toBeUndefined();
  expect(
    advanceFor(current, wait.run_id, wait.investigation_id),
  ).toBeUndefined();
});
it('posts only the reviewed task and revisions, preserving the retry key only for an unchanged wait', async () => {
  const requests: RequestInit[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    expect(path).toBe('/api/research/advance');
    requests.push(init);
    return Response.json(
      { error: { message: 'This task has changed.' } },
      { status: 409 },
    );
  });
  const intent = new ResearchIntent();
  const original = waitingStatus();
  const changed = waitingStatus({
    advance: { ...wait, expected_state_revision: 13 },
  });
  for (const current of [
    original,
    original,
    changed,
    { ...changed, revision: 3 },
  ]) {
    const { payload } = advanceFor(current, waitingTask)!;
    await expect(intent.send('advance', payload)).rejects.toThrow(
      'This task has changed.',
    );
  }
  expect(requests[0].method).toBe('POST');
  expect(JSON.parse(String(requests[0].body))).toEqual({
    schema_version: 'haze.research.advance.v1',
    expected_revision: 2,
    task_id: waitingTask,
    investigation_id: wait.investigation_id,
    run_id: wait.run_id,
    expected_state_revision: 12,
    decision_id: wait.decision_id,
  });
  const keys = requests.map((request) =>
    new Headers(request.headers).get('Idempotency-Key'),
  );
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toBe(keys[1]);
  expect(keys[1]).not.toBe(keys[2]);
  expect(keys[2]).not.toBe(keys[3]);
});
it('distinguishes pending receipts from unknown outcomes and explains manual recovery', () => {
  const html = render(
    <ResearchStatus
      status={{
        ...status,
        remote_pending: ['waiting', 'uncertain', 'historical'],
        remote_attempts: [
          { task_id: 'waiting', state: 'pending', paused: false },
          { task_id: 'uncertain', state: 'unknown', paused: true },
          { task_id: 'historical', state: 'unknown', paused: false },
        ],
      }}
      onControl={() => {}}
      disabled={false}
    />,
  );
  expect(html).toContain('/task/waiting');
  expect(html).toContain('/task/uncertain');
  expect(html).toMatch(/awaiting a remote receipt/i);
  expect(html).toMatch(/remote outcome unknown/i);
  expect(html).toMatch(/resume the task/i);
  expect(html.match(/resume the task/gi)).toHaveLength(1);
  expect(html).not.toContain('Awaiting remote cancellation');
});
const cancelledTask = 'f9062c68-58c8-44be-b39b-401ba99dfb18';
const replacement = {
  investigation_id: '76512f8d-4ea6-4dce-8d4e-506b4f47f34e',
  run_id: '8f404450-d1e5-417e-beb7-c03756c9e3b4',
  objective_id: '652592d5-b775-41fe-9f82-7c007ee36c5b',
  objective_revision: 7,
  attempt_ids: ['3a18a971-2253-4319-abd2-707aa05f6122'],
  question: 'Could Malaysia have reduced haze mortality in 2015?',
};
function cancelledStatus(changes: Record<string, unknown> = {}) {
  return researchStatusSchema.parse({
    ...status,
    mode: 'live',
    remote_pending: [cancelledTask],
    remote_attempts: [
      {
        task_id: cancelledTask,
        state: 'unknown',
        paused: false,
        replacement,
        ...changes,
      },
    ],
  });
}
function remotePanel(current: Status, disabled = false) {
  return render(
    <ResearchStatus
      status={current}
      onControl={() => {}}
      onReplace={() => {}}
      disabled={disabled}
    />,
  );
}
it('puts a separate confirmation and charge warning behind a closed review step', () => {
  const current = cancelledStatus();
  const html = remotePanel(current);
  expect(html).toContain('/task/' + cancelledTask);
  expect(html).toContain(replacement.question);
  const review = html.match(
    /<details><summary>Review replacement<\/summary>(.*?)<\/details>/,
  )?.[1];
  expect(review).toMatch(/unconfirmed/i);
  expect(review).toMatch(/earlier charges.*remain/i);
  expect(review).toMatch(/charged again/i);
  expect(review).toMatch(/linked investigation/i);
  expect(review).toMatch(/Start Research/);
  expect(review).toMatch(/<button[^>]*>Confirm replacement<\/button>/);
  expect(remotePanel(current, true)).toMatch(
    /<button[^>]*disabled[^>]*>Confirm replacement/,
  );
  expect(remotePanel({ ...current, state: 'paused' })).toMatch(
    /choose Resume/i,
  );
  expect(remotePanel({ ...current, state: 'running' })).not.toMatch(
    /choose (Resume|Start Research)/i,
  );
});
it('offers no replacement for a pending, paused, ineligible or already authorised call', () => {
  for (const change of [
    { replacement: undefined },
    { state: 'pending' },
    { paused: true },
    { replacement_authorised: true },
  ]) {
    expect(remotePanel(cancelledStatus(change))).not.toContain(
      'Review replacement',
    );
  }
  const authorised = remotePanel(
    cancelledStatus({ replacement: undefined, replacement_authorised: true }),
  );
  expect(authorised).toMatch(/replacement.*already authorised/i);
  expect(authorised).toMatch(/unconfirmed/i);
  expect(authorised).toContain('/task/' + cancelledTask);
  expect(authorised).not.toContain('Confirm replacement');
});
it('binds confirmation to the reviewed attempt set and retries only an identical replacement with the same key', async () => {
  const initial = cancelledStatus();
  const review = replacementFor(initial, cancelledTask)!;
  const changed = replacementFor(
    cancelledStatus({ replacement: { ...replacement, objective_revision: 8 } }),
    cancelledTask,
  )!;
  expect(changed.key).not.toEqual(review.key);
  expect(
    replacementFor({ ...initial, revision: 3 }, cancelledTask)?.key,
  ).not.toEqual(review.key);
  expect(
    replacementFor(
      cancelledStatus({
        replacement: { ...replacement, attempt_ids: [replacement.run_id] },
      }),
      cancelledTask,
    )?.key,
  ).not.toEqual(review.key);
  const requests: RequestInit[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    expect(path).toBe('/api/research/replace');
    requests.push(init);
    return Response.json(
      { error: { message: 'Review the changed investigation' } },
      { status: 409 },
    );
  });
  const intent = new ResearchIntent();
  for (const { payload } of [review, review, changed]) {
    await expect(intent.send('replace', payload)).rejects.toThrow(
      'Review the changed investigation',
    );
  }
  expect(requests[0].method).toBe('POST');
  expect(JSON.parse(String(requests[0].body))).toEqual({
    schema_version: 'haze.research.replace.v1',
    expected_revision: 2,
    task_id: cancelledTask,
    investigation_id: replacement.investigation_id,
    run_id: replacement.run_id,
    objective_id: replacement.objective_id,
    objective_revision: 7,
    attempt_ids: replacement.attempt_ids,
    confirm: true,
  });
  const keys = requests.map((request) =>
    new Headers(request.headers).get('Idempotency-Key'),
  );
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toEqual(keys[1]);
  expect(keys[1]).not.toEqual(keys[2]);
});
it('identifies degraded library matches and why they were retrieved', () => {
  const html = render(
    <LibraryResults
      data={{
        degraded: true,
        items: [
          {
            investigation_id: 'abc',
            summary: 'Exposure',
            reasons: ['Prior objection'],
          },
        ],
      }}
    />,
  );
  expect(html).toContain('Prior objection');
  expect(html).toContain('degraded');
});
it('filters by saved record type and restarts pagination without losing the search', () => {
  const html = render(<Library />);
  expect(html).toMatch(/Record type\s*<select/);
  expect(html).toMatch(/value="" selected="">All records/);
  let search = { query: 'fire & haze', kind: '', pages: [0] };
  const path = 'library?q=fire%20%26%20haze&limit=10&offset=0';
  expect(libraryPath(search)).toBe(path);
  for (const [kind, label] of Object.entries({
    investigation: 'Investigations',
    action: 'Actions',
    plan: 'Plans',
    simulation: 'Simulations',
  })) {
    expect(html).toContain(`value="${kind}">${label}<`);
    search = librarySearch(search, { next: 7 });
    search = librarySearch(search, { kind });
    expect(search.pages).toEqual([0]);
    expect(libraryPath(search)).toBe(path + '&kind=' + kind);
  }
  search = librarySearch(search, { next: 8 });
  expect(libraryPath(search)).toContain('offset=8&kind=simulation');
  expect(libraryPath(librarySearch(search, 'previous'))).toBe(
    path + '&kind=simulation',
  );
  expect(libraryPath(librarySearch(search, { query: 'smoke' }))).toBe(
    'library?q=smoke&limit=10&offset=0&kind=simulation',
  );
  expect(libraryPath(librarySearch(search, { kind: '' }))).toBe(path);
});
it('shows saved outcomes and caveats without repeating synthetic and review labels', () => {
  const data = researchLibrarySchema.parse({
    degraded: false,
    nextOffset: null,
    items: [
      {
        id: 'a',
        investigation_id: 'i',
        kind: 'action',
        summary: 'held · Trial action · Synthetic exercise · Exposure',
        synthetic: true,
        status: 'held',
        verification: ['held'],
        staleReason: 'Superseded proposal',
        projectedResult: '12 deaths avoided',
        passCount: 0,
        caseCount: 10,
        nextEvidence: ['Check assumptions.', 'Check assumptions.'],
        reasons: ['text'],
      },
      {
        id: 'b',
        investigation_id: 'i',
        kind: 'action',
        summary: 'Published scenario',
        status: 'gap',
        verification: ['conditional'],
        staleReason: null,
        caseCount: 0,
        passCount: 0,
        nextEvidence: ['Independent review needed.'],
        reasons: ['text'],
      },
    ],
  });
  const html = render(<LibraryResults data={data} />);
  expect(html.match(/synthetic exercise/gi)).toHaveLength(1);
  expect(html.match(/held/gi)).toHaveLength(1);
  expect(html).toContain('Superseded proposal');
  expect(html).toContain('12 deaths avoided');
  expect(html).toContain('0/10 cases met the target');
  expect(html.match(/Check assumptions\./g)).toHaveLength(1);
  expect(html.match(/Current record/g)).toHaveLength(1);
  expect(html).toMatch(/conditional.*evidence gap/i);
  expect(html).toContain('Independent review needed.');
  expect(html).not.toMatch(/0\/0|recommended|qualified/i);
});
it('has a neutral empty state for searches across record types', () => {
  expect(
    render(<LibraryResults data={{ degraded: false, items: [] }} />),
  ).toContain('No matching records.');
});
it('keeps a saved model hold visible even when the parent review was provisional', () => {
  const html = render(
    <LibraryResults
      data={{
        degraded: false,
        items: [
          {
            investigation_id: 'i',
            kind: 'simulation',
            summary: 'Historical · Synthetic · held model only · Target 10%',
            synthetic: true,
            status: 'provisional',
            staleReason: 'Scientific review expired',
            reasons: ['recent'],
            nextEvidence: ['Renew the review.', 'Retrieve original records.'],
          },
        ],
      }}
    />,
  );
  expect(html).toContain('held model only · Target 10%');
  expect(html).not.toMatch(/Current record|provisional/i);
  expect(html.match(/synthetic/gi)).toHaveLength(1);
  expect(html.match(/historical/gi)).toHaveLength(1);
  expect(html).toContain('Evidence needed (2)');
  expect(html).toContain('Retrieve original records.');
});
it('normalises enabled weights and prevents invalid or stale priorities and cadence from replacing live settings', () => {
  const form = (value: Settings, revision = 2) =>
    render(
      <ResearchForm
        status={status}
        value={value}
        revision={revision}
        disabled={false}
        change={() => {}}
        reset={() => {}}
        save={() => {}}
      />,
    );
  expect(form(settings)).toContain('50%');
  expect(form(settings)).toContain('News');
  expect(form(settings)).toMatch(
    /Shared objection deadline[^<]*<input[^>]+value="90"/,
  );
  expect(form(settings)).toMatch(/Objection rounds[^<]*<input[^>]+value="3"/);
  expect(form(settings)).toMatch(/Idle check[^<]*<input[^>]+value="15"/);
  expect(form(settings, 1)).toContain('role="alert"');
  expect(form(settings, 1)).toMatch(/<button[^>]*disabled[^>]*>Save settings/);
  expect(
    form({
      ...settings,
      categories: settings.categories.map((c) => ({ ...c, weight: 0 })),
    }),
  ).toContain('role="alert"');
  expect(
    form({
      ...settings,
      cadence: { ...settings.cadence, news: { min: 20, normal: 10, max: 60 } },
    }),
  ).toContain('role="alert"');
  expect(
    form({
      ...settings,
      categories: settings.categories.map((c) => ({ ...c, enabled: false })),
    }),
  ).toContain('idle');
});
it('retries a lost receipt with the same key and keeps stale revisions visible', async () => {
  const requests: RequestInit[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    expect(path).toBe('/api/research/settings');
    requests.push(init);
    return Response.json(
      { error: { message: 'Stale revision' } },
      { status: 409 },
    );
  });
  const intent = new ResearchIntent();
  for (const revision of [2, 2, 3])
    await expect(
      intent.send('settings', { settings, expected_revision: revision }),
    ).rejects.toThrow('Stale revision');
  expect(JSON.parse(String(requests[0].body))).toEqual({
    schema_version: 'haze.research.settings.v1',
    settings,
    expected_revision: 2,
  });
  const keys = requests.map((req) =>
    new Headers(req.headers).get('Idempotency-Key'),
  );
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).toEqual(keys[1]);
  expect(keys[1]).not.toEqual(keys[2]);
});
const detail: InvestigationDetail = {
  id: 'trace',
  objective_id: 'obj',
  objective_revision: 1,
  task_id: 'tracked',
  run_id: 'run',
  trigger: 'source updated',
  status: 'complete',
  started_at: '2026-09-01T00:00:00Z',
  finished_at: null,
  summary: 'Historical comparison',
  gaps: ['Missing exposure observations'],
  current: false,
  predecessor: 'prior',
  settings_revision: 1,
  activities: [{ role: 'Economist', status: 'reviewing' }],
  sources: [],
  assessment: {
    synthetic: true,
    status: 'provisional',
    gaps: [],
    baseline: '850',
    account: {
      geography: 'Klang',
      period: '2019-09',
      population: 'working adults',
      pollutant: 'all PM2.5',
      computed: '850',
      published: '852',
      difference: '2',
      method: 'exposure-v1',
    },
    manifest: {
      method: 'Operational readiness grid',
      assumption: 'Shared uptake',
    },
    unit: 'workdays',
    highestPotential: ['a'],
    mostRobust: [],
    candidates: [
      {
        id: 'a',
        name: 'Option A',
        action: 'Adjust hours',
        owner: 'Employers',
        trigger: 'Threshold',
        uptake: null,
        costMYR: '120',
        adverseEffects: ['Wage displacement'],
        approvals: ['Union approval'],
        dependencies: ['Shift roster'],
        constraints: ['Daily limit'],
        sourceIds: ['source'],
        remaining: '688.5',
        avoided: '161.5',
        independentlyChecked: true,
        claim: 'current-version',
        assumptions: [],
        centralPercent: 19,
        worstPercent: null,
        passes: 89,
        unresolved: 1,
        robust: false,
        gaps: ['Need uptake'],
        version: 1,
        cases: [{ id: 'missing', remaining: null, met: null }],
      },
    ],
    sources: [
      {
        id: 'source',
        locator: 'https://example.org/evidence',
        sha256: 'checksum',
      },
    ],
    reviews: [
      {
        candidate: 'a',
        version: 1,
        claim: 'current-version',
        reviewer: 'Reviewer 1',
        verdict: 'hold',
        reason: 'Missing uptake',
      },
      {
        candidate: 'a',
        version: 1,
        claim: 'another-version',
        reviewer: 'Another reviewer',
        verdict: 'pass',
        reason: 'Different version',
      },
    ],
    history: [],
    sha256: 'assessment-digest',
    caseCount: 100,
    targetPercent: 10,
    tolerancePercent: 10,
  },
};
it('keeps tracked progress, specialist activity and exact preview links together', () => {
  const html = render(<InvestigationProgress detail={detail} />);
  expect(html).toContain('/damage-account/tracked?investigation=trace');
  expect(html).toContain('/damage-reduction/tasks/tracked?investigation=trace');
  expect(html).toContain('Economist');
  expect(html).toContain('Missing exposure observations');
  expect(html).not.toMatch(/Open (uncertainty review|conditional preview)/i);
  expect(html).not.toContain('Task review details');
});
const lookupDiagnostic = JSON.stringify(
  [
    {
      code: 'unrecognized_keys',
      keys: ['artifacts', 'purpose'],
      path: [],
      message: 'Unrecognized keys in the lookup request'.repeat(5),
    },
  ],
  null,
  2,
);
const incompleteReview =
  'The exact assessment and independent review were not both completed.';
const failedLookup = {
  ...detail,
  assessment: null,
  status: 'failed',
  finished_at: '2026-09-01T00:00:10Z',
  summary: 'Klang — ' + lookupDiagnostic,
  gaps: [lookupDiagnostic, incompleteReview],
};
it.each([
  ['saved', failedLookup],
  [
    'new',
    {
      ...failedLookup,
      failure: {
        code: 'invalid_lookup_input',
        message: 'The Manager supplied invalid lookup inputs.',
      },
      gaps: [],
      summary: 'Klang — The Manager supplied invalid lookup inputs.',
    },
  ],
] as const)(
  'separates technical failures from evidence in %s investigations',
  (_, row) => {
    const saved = researchInvestigationSchema.parse(row);
    for (const html of [
      render(<InvestigationProgress detail={saved} />),
      render(<ResearchResult detail={saved} view="appraisal" />),
      render(<ResearchResult detail={saved} view="comparison" />),
    ]) {
      expect(html).toContain('Technical failure');
      expect(html).toMatch(/validation|lookup/i);
      expect(html).not.toMatch(
        /Evidence gaps|unrecognized_keys|artifacts|purpose/,
      );
    }
  },
);
it('shows the technical error when a saved summary describes only an evidence gap', () => {
  const gap = 'The historical episode has no confirmed year.';
  const saved = researchInvestigationSchema.parse({
    ...failedLookup,
    summary: 'Lost workdays — ' + gap,
    gaps: [gap, lookupDiagnostic],
  });
  for (const html of [
    render(<InvestigationProgress detail={saved} />),
    render(<ResearchResult detail={saved} view="comparison" />),
  ]) {
    expect(html).toContain('A tool request failed input validation.');
    expect(html).toContain('<li>' + gap + '</li>');
    expect(html).not.toContain('unrecognized_keys');
  }
});
it('keeps scientific gaps visible alongside a legacy failure across research views', () => {
  const gap = 'Missing exposure measurements.';
  const saved = researchInvestigationSchema.parse({
    ...failedLookup,
    gaps: [...failedLookup.gaps, gap],
  });
  expect(render(<InvestigationProgress detail={saved} />)).toContain(
    '<li>' + gap + '</li>',
  );
  const history = researchHistorySchema.parse({
    items: [failedLookup],
    total: 1,
  });
  const objectives = researchObjectivesSchema.parse({
    items: [
      {
        id: 'obj',
        question: 'Klang',
        category: 'mortality',
        origin: 'user',
        ongoing: false,
        revision: 1,
        status: 'failed',
        task_id: 'tracked',
        investigation_id: 'trace',
        next_due: null,
        reason: lookupDiagnostic,
        updated_at: failedLookup.finished_at,
      },
    ],
    total: 1,
  });
  const library = researchLibrarySchema.parse({
    items: [
      {
        investigation_id: 'trace',
        status: 'failed',
        reasons: ['recent'],
        summary: failedLookup.summary,
        nextEvidence: [lookupDiagnostic.slice(0, 240), incompleteReview, gap],
      },
    ],
    degraded: false,
    nextOffset: null,
  });
  expect(library.items[0]?.nextEvidence).toEqual([gap]);
  for (const text of [
    history.items[0]?.summary,
    objectives.items[0]?.reason,
    render(<LibraryResults data={library} />),
  ]) {
    expect(text).toContain('validation');
    expect(text).not.toMatch(/unrecognized_keys|artifacts|purpose/);
  }
});
it('retains structured evidence notes and handles legacy summaries without leads', () => {
  const note =
    '[{"code":"invalid_population","path":["Klang"],"missing":"study denominator"}]';
  const saved = researchInvestigationSchema.parse({
    ...failedLookup,
    gaps: [...failedLookup.gaps, note],
  });
  expect(saved.gaps).toEqual([note]);
  const library = researchLibrarySchema.parse({
    items: [
      {
        investigation_id: 'trace',
        status: 'failed',
        reasons: ['recent'],
        summary: failedLookup.summary,
      },
    ],
    degraded: false,
    nextOffset: null,
  });
  expect(library.items[0]?.summary).not.toContain('unrecognized_keys');
});
it('collapses only task review messages and leaves scientific gaps visible', () => {
  const id = '9f79ffa0-2194-4671-b213-6a2b159d4a59';
  const unresolved = `Independent review unresolved for ${id}.`;
  const excluded = `Work product was not included in the final selection: ${id}.`;
  const population = 'Independent review unresolved for the study population.';
  const uncertainty = `${unresolved} Paired uncertainty is missing.`;
  const mixed = {
    ...detail,
    gaps: [unresolved, population, excluded, uncertainty, unresolved],
  };
  for (const html of [
    render(<InvestigationProgress detail={mixed} />),
    render(<ResearchResult detail={mixed} view="comparison" />),
  ]) {
    const [visible, collapsed] = html.split(
      '<details><summary>Task review details</summary>',
    );
    expect(visible).toContain(`<li>${population}</li>`);
    expect(visible).toContain(`<li>${uncertainty}</li>`);
    expect(visible).not.toContain(`<li>${unresolved}</li>`);
    expect(visible).not.toContain(excluded);
    const messages = collapsed?.split('</details>')[0];
    expect(messages).toContain(`<li>${unresolved}</li>`);
    expect(messages).toContain(`<li>${excluded}</li>`);
    expect(messages?.match(/<li>/g)).toHaveLength(2);
  }
});
it.each([
  ['literature', 'Open uncertainty review', false],
  ['comparison', 'Open conditional preview', true],
] as const)('links to %s by task and record', (kind, label, current) => {
  const id = '4259c4c6-595a-42e4-a00b-dc06265e7b00';
  const linked = researchInvestigationSchema.parse({
    ...detail,
    assessment: null,
    related_investigation: {
      id,
      task_id: 'other & task',
      kind,
      status: 'complete',
      current,
    },
  });
  for (const [view, path] of [
    ['manager', '/damage-reduction/tasks'],
    ['comparison', '/damage-reduction/tasks'],
    ['appraisal', '/damage-account'],
  ] as const) {
    const html = render(
      view === 'manager' ? (
        <InvestigationProgress detail={linked} />
      ) : (
        <ResearchResult detail={linked} view={view} />
      ),
    );
    const anchor = html.match(new RegExp(`<a [^>]*>${label}</a>`))?.[0] ?? '';
    expect(anchor).toContain(
      `href="${path}/other%20%26%20task?investigation=${id}"`,
    );
    const description = anchor.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(description).toBeTruthy();
    const context = html.split(`id="${description}"`)[1]?.split('</p>')[0];
    expect(context).toContain(current ? 'Current' : 'Not current');
    expect(context).toMatch(/complete/i);
    expect(context).toMatch(/separate/i);
  }
});
it('compares completed revisions without promoting old leaders in either preview', () => {
  const updated: InvestigationDetail = {
    ...detail,
    current: true,
    finished_at: '2026-09-01T01:00:00Z',
    revision_comparison: {
      previous_id: 'prior',
      rows: [{ label: 'Most robust', before: 'Former option', after: 'None' }],
      note: 'The earlier option no longer qualifies.',
    },
  };
  for (const view of ['appraisal', 'comparison'] as const) {
    const html = render(<ResearchResult detail={updated} view={view} />);
    expect(html).toContain('What changed');
    expect(html).toContain('Former option');
    expect(html).toContain('The earlier option no longer qualifies.');
    expect(html).toContain('source updated');
    expect(
      render(
        <ResearchResult
          detail={{ ...updated, predecessor: 'other' }}
          view={view}
        />,
      ),
    ).not.toContain('Former option');
  }
});
it('shows the saved deadline and outstanding objection after a cancelled resolution task', () => {
  const expired: InvestigationDetail = {
    ...detail,
    assessment: null,
    status: 'cancelled',
    resolution: {
      status: 'expired',
      iterationsUsed: 3,
      maxIterations: 10,
      objectionRounds: 4,
      dispute: {
        rounds: 2,
        deadline: Date.parse('2026-09-01T02:00:00Z'),
        objections: [
          {
            candidate: 'baseline',
            reviewer: 'Epidemiologist',
            version: 1,
            state: 'expired',
            reason: 'Incompatible district boundary',
          },
        ],
      },
    },
  };
  for (const html of [
    render(<InvestigationProgress detail={expired} />),
    render(<ResearchResult detail={expired} view="appraisal" />),
  ]) {
    expect(html).toContain('2/4 rounds');
    expect(html).toContain('3/10 iterations');
    expect(html).toMatch(/deadline expired/i);
    expect(html).toContain('Incompatible district boundary');
    expect(html).toContain('Epidemiologist');
  }
});
it('shows leaders only while the provisional investigation is current in both views', () => {
  for (const current of [true, false]) {
    const investigation = { ...detail, current };
    for (const markup of [
      render(<InvestigationProgress detail={investigation} />),
      render(<ResearchResult detail={investigation} view="comparison" />),
    ]) {
      expect(markup.includes('Highest potential')).toBe(current);
      expect(markup.includes('Most robust')).toBe(current);
    }
  }
});
it('shows the operational evidence behind a held proposal when the saved record supplies it', () => {
  const assessment = detail.assessment!;
  const saved = researchInvestigationSchema.parse({
    ...detail,
    assessment: {
      ...assessment,
      status: 'held',
      highestPotential: [],
      candidates: [
        {
          ...assessment.candidates[0],
          independentlyChecked: false,
          feasibility: {
            availableCapacity: '0',
            requiredCapacity: '24',
            capacityUnit: 'shifts',
            approval: 'denied',
            dependencies: 'missing',
            availableFrom: '2019-10-01',
          },
        },
      ],
    },
  });
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toContain('0 shifts available');
  expect(html).toContain('24 shifts required');
  expect(html).toContain('Available from 2019-10-01');
  expect(html).toContain('Approval denied');
  expect(html).toContain('Dependencies missing');
  const legacy = render(<ResearchResult detail={detail} view="comparison" />);
  expect(legacy).not.toContain('Operational feasibility');
  expect(legacy).toContain('Union approval');
});
it('labels superseded simulations, separates gaps from passes and retains reviews and evidence', () => {
  const html = render(<ResearchResult detail={detail} view="comparison" />);
  for (const item of [
    'Synthetic',
    'No longer current',
    '89/100',
    'Unresolved',
    'Reviewer 1',
    'Missing uptake',
    'Employers',
    'assessment-digest',
    'Option A',
    'https://example.org/evidence',
  ])
    expect(html).toContain(item);
  const gap = render(
    <ResearchResult
      detail={{ ...detail, assessment: null }}
      view="appraisal"
    />,
  );
  expect(gap).toContain('Missing exposure observations');
  expect(gap).not.toContain('Option A');
  const baseline = render(<ResearchResult detail={detail} view="appraisal" />);
  expect(baseline).toContain('850 workdays');
  expect(baseline).not.toContain('Adjust hours');
});
it('links the exact saved research JSON and separates replaced proposals from current ones', () => {
  const assessment = detail.assessment!;
  const previous = {
    ...assessment.candidates[0]!,
    claim: 'another-version',
    action: 'Earlier proposal',
  };
  const html = render(
    <ResearchResult
      view="comparison"
      detail={{
        ...detail,
        assessment: { ...assessment, previousProposals: [previous] },
      }}
    />,
  );
  expect(html).toContain('href="/api/research/investigations/trace"');
  expect(html).toContain('download="research-trace.json"');
  expect(html).toContain('Earlier proposals');
  expect(html).toContain('Earlier proposal');
  expect(html).toContain('Different version');
});
it('keeps previous and current reviews separate and identifies both appraisal routes', () => {
  const preview = render(<ResearchResult detail={detail} view="comparison" />);
  expect(preview).not.toContain('Different version');
  for (const item of [
    'Union approval',
    'Shift roster',
    'Wage displacement',
    'Daily limit',
    '161.5',
    'Operational readiness grid',
  ])
    expect(preview).toContain(item);
  const appraisal = render(<ResearchResult detail={detail} view="appraisal" />);
  for (const item of ['852', 'exposure-v1', 'Klang', '2019-09'])
    expect(appraisal).toContain(item);
});
it('distinguishes running work from an earlier historical result', () => {
  const html = render(
    <InvestigationProgress
      detail={{ ...detail, assessment: null, status: 'running' }}
    />,
  );
  expect(html).not.toContain('No longer current');
  expect(html).toContain('running');
});

const historical: InvestigationDetail = {
  ...detail,
  predecessor: null,
  current: true,
  assessment: {
    ...detail.assessment!,
    synthetic: false,
    status: 'gap',
    manifest: null,
    highestPotential: [],
    candidates: [],
    historical: {
      methodOutput: 'source',
      locator: 'Appendix B, row 5',
      reviewedAt: '2026-10-21T12:00:00Z',
      expiresAt: '2027-10-21T12:00:00Z',
      uncertainty: 'Sensitivity range 790–910 days',
    },
    coverage: {
      discovered: 9,
      documents: 3,
      context: ['population', 'ambient_pm25'],
    },
    leads: [
      {
        sourceId: 'source',
        mechanism: 'mobile filtration units',
        stage: 'exploratory',
        design: {
          implementer: 'Building operators',
          scope: 'Klang',
          topic: 'indoor air filtration',
          action: 'Test filtration in occupied rooms.',
          start: '2019-09-01',
          end: '2019-09-30',
          check: 'Verify room capacity.',
        },
        locator: 'Section 2, paragraph 3',
      },
    ],
  },
};

it('shows the exact historical review, evidence coverage and uncertainty in the appraisal', () => {
  const html = render(<ResearchResult detail={historical} view="appraisal" />);
  expect(html).toContain('Appendix B, row 5');
  expect(html).toContain('Sensitivity range 790–910 days');
  expect(html).toContain('2026-10-21T12:00:00Z');
  expect(html).toContain('2027-10-21T12:00:00Z');
  expect(html).toContain('9 discovery links');
  expect(html).toContain('3 retained documents');
  expect(html).toMatch(/population/i);
  expect(html).toMatch(/ambient PM2\.5/i);
  expect(html).toContain('href="#source-source"');
  expect(html).not.toContain('Download review packet');
});

const paper = {
  id: '89eacd35-7997-40ae-a56a-4a4e6dd63dad',
  locator: 'https://example.org/article',
  rawHash: '2'.repeat(64),
  sha256: '1'.repeat(64),
  version: 2,
};
const reported = {
  state: 'needs_review',
  method: 'reported-quantity.v1',
  sourceId: paper.id,
  rawSha256: paper.rawHash,
  locator: 'Results, paragraph 4',
  geography: 'Malaysia',
  year: 2015,
  citation: 'Example study (2018)',
  measure: 'deaths',
  scenario: 'usual',
  value: 1530,
  interval: { level: 95, lower: 920, upper: 1980 },
};
function withReports(readings: unknown[]) {
  return researchInvestigationSchema.parse({
    ...historical,
    assessment: {
      ...historical.assessment,
      baseline: null,
      account: null,
      historical: undefined,
      sources: [...historical.assessment!.sources, paper],
      coverage: { ...historical.assessment!.coverage, readings },
    },
  });
}

it.each(['appraisal', 'comparison'] as const)(
  'keeps published figures out of %s scores and links each figure to the retained article',
  (view) => {
    const saved = withReports([
      reported,
      {
        ...reported,
        measure: 'hospital_admissions',
        scenario: 'intervention',
        value: 47,
        interval: undefined,
      },
    ]);
    const html = render(<ResearchResult detail={saved} view={view} />);
    expect(html).toContain('Reported figures awaiting review');
    expect(html).toContain('Excluded from estimates and rankings');
    expect(html).toContain('1,530 deaths');
    expect(html).toContain('95% interval 920–1,980');
    expect(html).toContain('47 hospital admissions');
    expect(html.match(/95% interval/g)).toHaveLength(1);
    expect(html).toContain('Usual conditions');
    expect(html).toContain('Intervention');
    expect(html).toContain('Year mentioned');
    expect(html).toContain('2015');
    expect(html).toContain('Malaysia');
    expect(html).toContain('Example study (2018)');
    expect(html).toContain(
      'href="#source-' + paper.id + '">Results, paragraph 4',
    );
    expect(html).toContain('id="source-' + paper.id + '"');
    expect(html).toContain(
      view === 'appraisal'
        ? 'Estimate unavailable'
        : 'No intervention cases were simulated.',
    );
  },
);

function reviewPacket(html: string) {
  const payload = html.match(/href="data:application\/json[^,]*,([^"]+)"/)?.[1];
  expect(payload).toBeDefined();
  return JSON.parse(decodeURIComponent(payload!));
}

const originalStudy = {
  id: '23eac640-f678-4ef1-a54f-d20942619bf1',
  locator: 'https://example.org/original.pdf',
  rawHash: 'a'.repeat(64),
  sha256: 'b'.repeat(64),
  version: 1,
};
const supplement = {
  id: 'c91240b7-543f-4b8f-945b-2580b2c8aa3b',
  locator: 'https://example.org/supplement.pdf',
  rawHash: 'c'.repeat(64),
  sha256: 'd'.repeat(64),
  version: 1,
};
const cited = {
  ...reported,
  scenario: 'unspecified',
  value: 6500,
  citation: '[23]',
  excess: true,
  interval: undefined,
};
const primaryStudy = {
  sourceId: originalStudy.id,
  supplementId: supplement.id,
  citationSourceId: paper.id,
  doi: '10.1088/1748-9326/11/9/094023',
  state: 'needs_review',
  year: 2015,
  value: 6500,
  lower: 1700,
  upper: 11300,
  population: 'Adults over 25',
  exposure: 'July to October smoke exposure, annual average',
  locator: 'Section 3.4, page 6',
  supplementLocator: 'Supplement, page 3',
};
function withPrimaryStudy(reading: unknown = cited) {
  const saved = withReports([reading]);
  return researchInvestigationSchema.parse({
    ...saved,
    assessment: {
      ...saved.assessment,
      sources: [...saved.assessment!.sources, originalStudy, supplement],
      coverage: { ...saved.assessment!.coverage, primaryStudy },
    },
  });
}

it.each(['appraisal', 'comparison'] as const)(
  'links the primary confidence interval to one cited estimate without inferring an intervention effect in %s',
  (view) => {
    const saved = withPrimaryStudy();
    const html = render(<ResearchResult detail={saved} view={view} />);
    expect(html.match(/6,500 excess deaths/g)).toHaveLength(1);
    expect(html).toContain('[23]');
    expect(html).toContain(
      'href="#source-' + paper.id + '">Results, paragraph 4',
    );
    expect(html).toContain('Primary study');
    expect(html).toContain('95% confidence interval 1,700–11,300');
    expect(html).toContain(primaryStudy.doi);
    expect(html).toContain(primaryStudy.population);
    expect(html).toContain(primaryStudy.exposure);
    expect(html).toContain(
      'href="#source-' + originalStudy.id + '">' + primaryStudy.locator,
    );
    expect(html).toContain(
      'href="#source-' + supplement.id + '">' + primaryStudy.supplementLocator,
    );
    expect(html).toContain('Applicability needs review');
    expect(html).toContain('No intervention effect');
    expect(html).toContain(
      view === 'appraisal'
        ? 'Estimate unavailable'
        : 'No intervention cases were simulated.',
    );
    const packet = reviewPacket(html);
    expect(packet.primaryStudy).toEqual(primaryStudy);
    expect(packet.readings).toHaveLength(1);
    expect(packet.readings[0]).not.toHaveProperty('interval');
    expect(packet.sources).toEqual([paper, originalStudy, supplement]);
    expect(packet.sourceChecks).toContainEqual({
      sourceId: originalStudy.id,
      status: 'retained',
    });
  },
);

it('keeps a missing supplement and a conflicting primary article out of the review packet sources', () => {
  const saved = withPrimaryStudy();
  saved.assessment!.sources = [
    paper,
    originalStudy,
    { ...originalStudy, version: 2 },
  ];
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toContain(
    primaryStudy.locator + ' · Conflicting article versions',
  );
  expect(html).toContain(
    primaryStudy.supplementLocator + ' · Source unavailable',
  );
  expect(html).not.toContain('href="#source-' + originalStudy.id + '"');
  expect(reviewPacket(html).sources).toEqual([paper]);
});

it.each([
  { sourceId: originalStudy.id },
  { value: 6400 },
  { year: 2016 },
  { rawSha256: '9'.repeat(64) },
])(
  'does not pair an unrelated citation with the primary study (%j)',
  (change) => {
    const saved = withPrimaryStudy({ ...cited, ...change });
    const html = render(<ResearchResult detail={saved} view="comparison" />);
    expect(html).not.toContain('95% confidence interval');
    expect(reviewPacket(html)).not.toHaveProperty('primaryStudy');
    expect(reviewPacket(html).sources).not.toContainEqual(supplement);
  },
);

it('preserves the reported intervention, month and excess qualifier for verification', () => {
  const reading = {
    ...reported,
    scenario: 'intervention',
    intervention: 'indoor air filtration',
    mentionedMonth: 'September',
    excess: true,
  };
  const saved = withReports([reading, reported]);
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toContain('1,530 excess deaths');
  expect(html).toContain('1,530 deaths');
  expect(html).toContain('Intervention · indoor air filtration');
  expect(html).toContain('Date mentioned');
  expect(html).toContain('September 2015');
  expect(reviewPacket(html).readings[0]).toMatchObject(reading);
});

it('downloads only the unreviewed readings, related source records and investigation context', () => {
  const saved = withReports([reported]);
  saved.sources = [
    { id: paper.id, version: paper.version, sha256: paper.sha256 },
  ];
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toContain('Download review packet');
  expect(html).toContain('download="review-trace.json"');
  const packet = reviewPacket(html);
  expect(packet).toMatchObject({
    state: 'needs_review',
    investigationId: saved.id,
    taskId: saved.task_id,
    assessmentSha256: saved.assessment!.sha256,
    synthetic: false,
    readings: [reported],
    sources: [paper],
    sourceChecks: [{ sourceId: paper.id, status: 'hash_match' }],
  });
  expect(packet).not.toHaveProperty('reviews');
  expect(packet).not.toHaveProperty('candidates');
});

it('omits empty packets and avoids links to missing article records', () => {
  const empty = render(
    <ResearchResult detail={withReports([])} view="appraisal" />,
  );
  expect(empty).not.toContain('Download review packet');
  const sourceId = 'b2485447-f367-47b5-a308-4e2d00e78d0f';
  const unknown = {
    ...reported,
    sourceId,
    scenario: 'unspecified',
    citation: undefined,
    interval: undefined,
  };
  const saved = withReports([
    { ...unknown, measure: 'lost_workdays' },
    { ...unknown, measure: 'valued_health_loss_usd' },
  ]);
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toContain('1,530 lost workdays');
  expect(html).toContain('USD 1,530 in health losses');
  expect(html).toContain('Unspecified');
  expect(html).toContain('Results, paragraph 4 · Source unavailable');
  expect(html).not.toContain('href="#source-' + sourceId + '"');
  expect(reviewPacket(html)).toMatchObject({
    sources: [],
    sourceChecks: [{ sourceId, status: 'missing' }],
  });
});

it('keeps artifact references while flagging a different version of an article', () => {
  const artifact = {
    id: '6aab789c-e90a-466a-8a35-563ab828b67e',
    version: 1,
    sha256: '3'.repeat(64),
  };
  const saved = withReports([
    { ...reported, rawSha256: '4'.repeat(64) },
    { ...reported, sourceId: artifact.id },
  ]);
  saved.sources = [artifact];
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toContain('Article version mismatch');
  expect(html).not.toContain('href="#source-' + paper.id + '"');
  expect(html).toContain('href="#source-' + artifact.id + '"');
  expect(html).toContain('Original file hash unavailable');
  expect(reviewPacket(html)).toMatchObject({
    sources: [],
    unverifiedReferences: [artifact],
    sourceChecks: [
      { sourceId: paper.id, status: 'hash_mismatch' },
      { sourceId: artifact.id, status: 'hash_unavailable' },
    ],
  });
  expect(JSON.stringify(reviewPacket(html))).not.toContain(paper.locator);
});

it('does not use an artifact checksum or a malformed hash to verify the original article', () => {
  const saved = withReports([reported]);
  saved.assessment!.sources = [
    { ...paper, rawHash: 'broken', sha256: reported.rawSha256 },
  ];
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toContain('Original file hash invalid');
  expect(reviewPacket(html)).toMatchObject({
    sources: [],
    sourceChecks: [{ sourceId: paper.id, status: 'hash_invalid' }],
  });
});

it.each(['version', 'checksum', 'original', 'reading'] as const)(
  'withholds links and exported sources if the same id has a conflicting %s',
  (conflict) => {
    const different = '4'.repeat(64);
    const saved = withReports(
      conflict === 'reading'
        ? [reported, { ...reported, rawSha256: different }]
        : [reported],
    );
    saved.sources = [
      {
        id: paper.id,
        version: conflict === 'version' ? 3 : paper.version,
        sha256: conflict === 'checksum' ? different : paper.sha256,
      },
    ];
    if (conflict === 'original') {
      saved.assessment!.sources.push({ ...paper, rawHash: different });
    }
    const html = render(<ResearchResult detail={saved} view="comparison" />);
    expect(html).toContain('Conflicting article versions');
    expect(html).not.toContain('href="#source-' + paper.id + '"');
    expect(
      html.split('id="source-' + paper.id + '"').length,
    ).toBeLessThanOrEqual(2);
    expect(reviewPacket(html)).toMatchObject({
      sources: [],
      unverifiedReferences: [],
      sourceChecks: [{ sourceId: paper.id, status: 'conflict' }],
    });
  },
);

it('shows exact local measurements with their scope and source while attributable damage is unknown', () => {
  const saved = researchInvestigationSchema.parse({
    ...historical,
    assessment: {
      ...historical.assessment,
      baseline: null,
      account: null,
      historical: undefined,
      coverage: {
        discovered: 1,
        documents: 0,
        context: ['ambient_pm25'],
        observations: [
          {
            input: 'ambient_pm25',
            value: 13.4567,
            unit: 'µg/m³',
            period: { start: '2019-09-01', end: '2019-09-30' },
            geography: { name: 'Klang', level: 'district' },
            sourceId: 'source',
            locator: 'Station 4, row 28',
          },
        ],
      },
    },
  });
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toContain('Measured local context');
  expect(html).toContain('Ambient PM2.5');
  expect(html).toContain('13.4567 µg/m³');
  expect(html).toContain('Klang (district)');
  expect(html).toContain('2019-09-01 to 2019-09-30');
  expect(html).toContain('href="#source-source">Station 4, row 28');
  expect(html).toMatch(/do not establish.*attributable/i);
  expect(html).toContain('Estimate unavailable');
});

it.each([
  ['financial_loss', 'Financial loss', true],
  ['social_welfare', 'Social welfare loss', false],
] as const)(
  'keeps the %s valuation separate from physical comparisons',
  (view, label, proportional) => {
    const valuation = {
      view,
      currency: 'MYR',
      priceYear: 2019,
      period: { start: '2019-09-01', end: '2019-09-30' },
      valuationDate: '2019-09-28',
      basis: 'Reviewed provider costs',
      endpoint: 'hospital_admissions',
      unit: 'admissions',
      amount: '2500',
      physical: '250',
      sourceIds: ['source'],
      proportional,
      sourceLocator: 'Table 3, row 2',
      components: ['Emergency care'],
      unitValue: '10',
      assumptions: ['Same hospital catchment'],
    };
    const saved = researchInvestigationSchema.parse({
      ...historical,
      assessment: {
        ...historical.assessment,
        valuation,
        baseline: '2500',
        unit: 'MYR',
        account: {
          ...historical.assessment!.account,
          unit: 'admissions',
          published: '250',
          computed: '250',
          difference: '0',
        },
      },
    });
    expect(saved.assessment?.valuation).toEqual(valuation);
    const html = render(<ResearchResult detail={saved} view="appraisal" />);
    expect(html).toContain(label);
    expect(html).toContain('2500 MYR (2019)');
    expect(html).toContain('250 admissions');
    expect(html).toContain('0 admissions');
    expect(html).not.toContain('250 MYR');
    expect(html).toContain('MYR 10');
    expect(html).toContain('2019-09-28');
    expect(html).toContain('2019-09-30');
    expect(html).toContain('Reviewed provider costs');
    expect(html).toContain('Emergency care');
    expect(html).toContain('Same hospital catchment');
    expect(html).toContain('Table 3, row 2');
    expect(html).toContain('href="#source-source">Valuation source 1');
    expect(html).toContain(
      proportional
        ? 'Proportional valuation supported'
        : 'Proportional valuation unavailable',
    );
  },
);

it('links exploratory mechanisms to originals without claiming the configured cases ran', () => {
  const html = render(<ResearchResult detail={historical} view="comparison" />);
  expect(html).toMatch(/exploratory/i);
  expect(html).toMatch(
    /<a [^>]*href="https:\/\/example.org\/evidence"[^>]*>mobile filtration units<\/a>/,
  );
  expect(html).toContain('Section 2, paragraph 3');
  expect(html).toMatch(
    /Proposed test.*Building operators.*Klang.*2019-09-01.*2019-09-30/,
  );
  expect(html).toContain('Test filtration in occupied rooms.');
  expect(html).toMatch(/no intervention cases were simulated/i);
  expect(html).not.toMatch(
    /100 cases|highest potential|most robust|review prompts/i,
  );
});

it.each([
  ['appraisal', true],
  ['comparison', true],
  ['appraisal', false],
  ['comparison', false],
] as const)(
  'groups review prompts under the exact retained documents in the %s preview with a design set to %s',
  (view, hasDesign) => {
    const archived = '12345678-9abc-4def-8000-123456789abc';
    const saved = researchInvestigationSchema.parse({
      ...historical,
      sources: [{ id: archived, version: 2, sha256: 'a'.repeat(64) }],
      assessment: {
        ...historical.assessment,
        sources: [
          ...historical.assessment!.sources,
          {
            id: 'study/2',
            locator: 'https://example.org/second',
            sha256: 'second',
          },
        ],
        leads: [
          {
            ...historical.assessment!.leads![0],
            ...(hasDesign ? {} : { design: undefined }),
            checks: [
              {
                sourceId: 'study/2',
                locator: 'Table 4, row 3',
                flags: ['Check for a null or inconclusive result.'],
              },
              {
                sourceId: archived,
                locator: 'Section 8',
                flags: [
                  'Review possible harms and unequal access.',
                  'Check the participation rate.',
                ],
              },
              {
                sourceId: 'missing',
                locator: 'javascript:bad()',
                flags: ['Check the <method> used.'],
              },
            ],
          },
        ],
      },
    });
    const html = render(<ResearchResult detail={saved} view={view} />);
    expect(html.includes('Proposed test')).toBe(hasDesign);
    expect(html).toMatch(/review prompts/i);
    expect(html).toMatch(/mention.*benefit.*disagreement.*independen/i);
    expect(html).toContain('id="source-study/2"');
    expect(html).toContain('id="source-' + archived + '"');
    expect(html).toMatch(
      /href="#source-study%2F2">Table 4, row 3<\/a>.*Check for a null or inconclusive result\..*Section 8/,
    );
    expect(html).toContain('href="#source-' + archived + '">Section 8</a>');
    expect(html).toMatch(
      /Section 8.*Review possible harms and unequal access\..*Check the participation rate\./,
    );
    expect(html).toContain('Check the &lt;method&gt; used.');
    expect(html).not.toMatch(
      /href="(?:javascript:|#source-missing)|highest potential|most robust|100 cases/i,
    );
  },
);

it('reports case counts from simulated rows and leaves untested options unscored', () => {
  const candidate = detail.assessment!.candidates[0];
  const result = {
    ...detail.assessment!,
    candidates: [
      {
        ...candidate,
        cases: Array.from({ length: 100 }, (_, i) => ({
          id: String(i),
          remaining: null,
          met: null,
        })),
      },
      {
        ...candidate,
        id: 'held',
        claim: 'held',
        name: 'Deferred',
        cases: [],
        passes: 0,
        unresolved: 100,
      },
    ],
  };
  const html = render(
    <ResearchResult
      detail={{ ...detail, assessment: result }}
      view="comparison"
    />,
  );
  expect(html).toMatch(/100 simulated cases/i);
  expect(html).not.toContain('0/100');
  expect(html).not.toContain('Simulation cases (0)');
});

const ambient: InvestigationDetail = {
  ...detail,
  predecessor: null,
  current: true,
  assessment: {
    ...detail.assessment!,
    synthetic: false,
    status: 'gap',
    candidates: [],
    manifest: null,
    account: null,
    highestPotential: [],
    baseline: null,
    ambient: {
      sourceId: 'source',
      sourceUrl: 'https://example.org/report.pdf',
      locator: 'Table 4, page 21',
      scope: 'Malaysia · 2019 · ambient PM2.5',
      row: {
        endpoint: 'mortality',
        label: 'Premature deaths',
        population: 'All residents',
        unit: 'deaths',
        baseline: { value: 800, lower: 720, upper: 880 },
        scenarios: [
          {
            year: 2021,
            limit: 5,
            residual: { value: 620, lower: 580, upper: 690 },
            avoided: 180,
            reductionPercent: 22.5,
          },
        ],
      },
      limitations: [
        'Published national estimates exclude district comparisons.',
      ],
    },
  },
};

it('distinguishes published national exposure scenarios from simulated or measured interventions', () => {
  const html = render(<ResearchResult detail={ambient} view="comparison" />);
  expect(html).toMatch(/published.*exposure scenarios/i);
  expect(html).toMatch(/conditional/i);
  expect(html).toContain('Premature deaths');
  expect(html).toContain('All residents');
  expect(html).toContain('Malaysia · 2019 · ambient PM2.5');
  expect(html).toContain('800');
  expect(html).toContain('720–880');
  expect(html).toContain('2021');
  expect(html).toContain('5 µg/m³');
  expect(html).toContain('WHO guideline');
  expect(html).not.toMatch(/fossil fuel phaseout/i);
  expect(html).toContain('620');
  expect(html).toContain('580–690');
  expect(html).toContain('180');
  expect(html).toContain('22.5%');
  expect(html).toContain('href="https://example.org/report.pdf"');
  expect(html).toContain('Table 4, page 21');
  expect(html).toContain(
    'Published national estimates exclude district comparisons.',
  );
  expect(html).toMatch(/<caption>/);
  expect(html).not.toMatch(
    /100 cases|highest potential|most robust|estimate unavailable/i,
  );
});

it('compares shares of global phaseout exposure benefits against the saved numeric target without qualifying actions', () => {
  const report = ambient.assessment!.ambient!;
  const saved = researchInvestigationSchema.parse({
    ...ambient,
    assessment: {
      ...ambient.assessment,
      targetPercent: 20,
      sources: [
        ...ambient.assessment!.sources,
        { id: 'half', locator: 'Table A', sha256: 'half-digest' },
        { id: 'full', locator: 'Table B', sha256: 'full-digest' },
      ],
      ambient: {
        ...report,
        row: {
          ...report.row,
          scenarios: [
            {
              phaseoutExposureBenefitPercent: 50,
              sourceId: 'half',
              residual: { value: 700, lower: 630, upper: 780 },
              avoided: 100,
              reductionPercent: 12.5,
            },
            {
              phaseoutExposureBenefitPercent: 100,
              sourceId: 'full',
              residual: { value: 640, lower: 590, upper: 700 },
              avoided: 160,
              reductionPercent: 20,
            },
          ],
        },
      },
    },
  });
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toMatch(/full worldwide fossil fuel phaseout/i);
  expect(html).toMatch(/exposure improvement/i);
  expect(html).toMatch(/do not measure.*emissions volume/i);
  expect(html).not.toMatch(
    /WHO guideline|µg\/m³|highest potential|most robust/i,
  );
  expect(html).toContain('Numeric target ≥ 20%');
  const rows = html.split('<tr>');
  expect(rows[2]).toMatch(
    /50%.*href="#source-half">700<.*630–780.*100.*12\.5%.*Below/,
  );
  expect(rows[3]).toMatch(
    /100%.*href="#source-full">640<.*590–700.*160.*20%.*Reached/,
  );
  expect(html).toMatch(/does not qualify an intervention/i);
});

it('keeps a near miss below the target even when the displayed reduction would round up', () => {
  const saved = structuredClone(ambient);
  const scenario = saved.assessment!.ambient!.row.scenarios[0]!;
  scenario.avoided = 79.97;
  scenario.residual = { value: 720.03, lower: 690, upper: 790 };
  scenario.reductionPercent = 9.99625;
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toMatch(/&lt;10%.*Below/);
});

it('shows a strict target from the saved assessment and excludes an exact tie', () => {
  const saved = researchInvestigationSchema.parse({
    ...ambient,
    assessment: {
      ...ambient.assessment,
      targetPercent: 22.5,
      targetRelation: 'greater_than',
      input: { budgetMYR: 4000 },
    },
  });
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toContain('Numeric target &gt; 22.5%');
  expect(html).toMatch(/22\.5%.*Not reached/);
  expect(html).toContain('Target &gt; 22.5% reduction');
  expect(html).toContain('Budget ≤ MYR 4,000');
});

const peatland = {
  baselineUSD: 1_300_000_000,
  remainingUSD: 980_000_000,
  avoidedUSD: 320_000_000,
  reductionPercent: 24.615384615384617,
  population: 31_186_100,
  edition: 2017,
  perResidentUSD: { baseline: '41.69', remaining: '31.42', avoided: '10.26' },
  limitations: [
    'The transferred value per DALY may understate Malaysian losses.',
  ],
  sourceIds: {
    study: 'article',
    supplement: 'methods',
    review: 'referees',
    thesis: 'chapter',
    population: 'health-facts',
  },
  scientificallyQualified: false,
};
function peatlandCase(report = peatland, targetPercent = 10) {
  return researchInvestigationSchema.parse({
    ...ambient,
    assessment: {
      ...ambient.assessment,
      ambient: undefined,
      peatland: report,
      targetPercent,
      sources: Object.values(report.sourceIds).map((id) => ({
        id,
        locator: id + '.pdf',
        sha256: 'digest-' + id,
      })),
    },
  });
}

it('offers an explicit paired update only on an eligible current comparison', () => {
  const previous = peatlandCase();
  const eligible = { ...previous, paired_update: true as const };
  const markup = render(<ResearchResult detail={eligible} view="comparison" />);
  expect(markup).toContain('Update paired evidence');
  expect(markup).toContain('Paired model results (JSON)');
  expect(markup).toContain('Live tasks may use model providers.');
  expect(markup).toMatch(/disabled[^>]*>Start reassessment/);
  expect(markup).toMatch(/previous.*history/i);
  expect(markup).toMatch(/cannot qualify/i);
  for (const other of [
    render(<ResearchResult detail={previous} view="comparison" />),
    render(<ResearchResult detail={eligible} view="appraisal" />),
    render(
      <ResearchResult
        detail={{ ...eligible, current: false }}
        view="comparison"
      />,
    ),
    render(
      <ResearchResult
        detail={{ ...ambient, paired_update: true }}
        view="comparison"
      />,
    ),
  ])
    expect(other).not.toContain('Update paired evidence');
});

const pairedStudy = '7'.repeat(64);
const pairedRelease = {
  schema_version: 'haze.research.peatland-pairs.v1',
  case: 'MY-2015-haze-peat-restoration',
  study_sha256: pairedStudy,
  unit: '2015 USD',
  source_locator: 'Software test only',
  issued_at: '2025-02-02T00:00:00Z',
  pairing_basis: 'same-model-draw',
  draws: [
    { id: 'first', baseline: 100, remaining: 75 },
    { id: 'second', baseline: 80, remaining: 95 },
  ],
};
function pairedDetail() {
  const saved = peatlandCase();
  saved.assessment!.sources[0].rawHash = pairedStudy;
  return {
    ...saved,
    id: '2078bd48-6d17-4767-a181-948ecf23647a',
    objective_id: '11718b6e-9585-462c-8b9d-cb46ee19ecce',
    objective_revision: 3,
    paired_update: true as const,
  };
}
const pairFile = (content: unknown) =>
  new File([JSON.stringify(content)], 'paired.json');

it('rejects malformed, mismatched and earlier paired data before storing a file', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const saved = pairedDetail();
  for (const file of [
    new File(['{'], 'paired.json'),
    pairFile({ ...pairedRelease, unit: 'MYR' }),
    pairFile({ ...pairedRelease, study_sha256: 'a'.repeat(64) }),
    pairFile({ ...pairedRelease, issued_at: '2099-01-01T00:00:00Z' }),
    pairFile({ ...pairedRelease, draws: pairedRelease.draws.slice(1) }),
  ])
    await expect(preparePairedUpdate(saved, file)).rejects.toThrow();
  saved.assessment!.peatland!.paired = {
    state: 'reported',
    sourceIds: ['db997a3d-89d6-4764-a82e-f4e31f2ce09d'],
    issuedAt: pairedRelease.issued_at,
    draws: 2,
    minAvoidedUSD: -15,
    maxAvoidedUSD: 25,
    minReduction: -18.75,
    maxReduction: 25,
  };
  await expect(
    preparePairedUpdate(saved, pairFile(pairedRelease)),
  ).rejects.toThrow(/later/i);
  expect(fetcher).not.toHaveBeenCalled();
});

it('imports only on confirmation and retries a lost reassessment receipt with the exact source and operation key', async () => {
  const source = {
    id: 'db997a3d-89d6-4764-a82e-f4e31f2ce09d',
    version: 1,
    sha256: 'f'.repeat(64),
  };
  const task_id = '2358a241-49f9-46f2-91e3-fc422abcea6c';
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        {
          schema_version: 'haze.artifact.v3',
          ...source,
          identity: { principal: 'test', workspace: 'test' },
          producer: { kind: 'user', id: 'test' },
          kind: 'source.import',
          created_at: '2025-02-03T00:00:00Z',
          dependencies: [],
          content: pairedRelease,
        },
        { status: 201 },
      ),
    )
    .mockRejectedValueOnce(new Error('Lost receipt'))
    .mockResolvedValueOnce(
      Response.json(
        {
          task_id,
          status_url: '/api/tasks/' + task_id,
          events_url: '/api/tasks/' + task_id + '/events',
        },
        { status: 201 },
      ),
    );
  vi.stubGlobal('fetch', fetcher);
  const saved = pairedDetail();
  const upload = await preparePairedUpdate(saved, pairFile(pairedRelease));
  expect(fetcher).not.toHaveBeenCalled();
  await expect(upload.send()).rejects.toThrow('Lost receipt');
  await expect(upload.send()).resolves.toBe(task_id);
  const path = '/api/research/objectives/' + saved.objective_id + '/paired';
  const calls = fetcher.mock.calls;
  expect(calls.map(([url]) => url)).toEqual(['/api/artifacts', path, path]);
  const operations = calls.map(([, init]) =>
    new Headers(init?.headers).get('Idempotency-Key'),
  );
  expect(operations[1]).toBeTruthy();
  expect(operations[1]).not.toBe(operations[0]);
  expect(operations[2]).toBe(operations[1]);
  expect(calls[1][1]?.body).toBe(calls[2][1]?.body);
  expect(JSON.parse(String(calls[1][1]?.body))).toEqual({
    schema_version: 'haze.research.paired-update.v1',
    expected_revision: 3,
    investigation_id: saved.id,
    source,
  });
});

function screenedCase(
  base = peatlandCase(),
  areas = ['epidemiology', 'economics', 'statistics', 'red-team'],
) {
  const ref = (n: number) => ({
    id: '6cf239fa-2534-43aa-89ee-' + String(n).padStart(12, '0'),
    version: 2,
    sha256: 'a'.repeat(64),
  });
  const study = ref(1);
  const votes = areas.map((_, i) => ref(10 + i));
  return {
    ...base,
    activities: [
      ...areas.map((discipline) => ({
        role: 'EvidenceCritic',
        discipline,
        status: 'completed',
      })),
      { role: 'EvidenceCritic', status: 'completed' },
    ],
    sources: [study, ref(2), ref(3), ...votes],
    assessment: {
      ...base.assessment!,
      screening: { calculation: ref(2), proposal: ref(3), votes },
      sources: [{ ...study, locator: 'Original publication' }],
      history: areas.map((area, i) => ({
        action: 'Screen evidence · ' + area,
        result: 'Unresolved finding for ' + area,
        rationale: 'Check the original evidence.',
        sources: [votes[i]!.id, study.id],
      })),
    },
  };
}

it('shows named automated checks and traces the exact saved records in both damage previews and task progress', () => {
  const raw = screenedCase();
  const saved = researchInvestigationSchema.parse(raw);
  const progress = render(<InvestigationProgress detail={saved} />);
  expect(progress).toContain('EvidenceCritic · Economics · completed');
  expect(progress).toContain('EvidenceCritic · completed');
  for (const view of ['appraisal', 'comparison'] as const) {
    const preview = render(<ResearchResult detail={saved} view={view} />);
    for (const html of [preview, progress]) {
      expect(html).toContain('aria-label="Automated specialist checks"');
      for (const name of [
        'Epidemiology',
        'Economics',
        'Statistics',
        'Red team',
      ])
        expect(html).toContain('<h3>' + name + '</h3>');
      expect(html).toContain('Unresolved finding for economics');
      expect(html).toMatch(/human review/i);
      expect(html).not.toMatch(/scientifically qualified|expert approved/i);
    }
    const checks = preview
      .split('aria-label="Automated specialist checks"')[1]!
      .split('</section>')[0]!;
    expect(preview).toContain('Economics · Check the original evidence.');
    for (const ref of [raw.sources[0]!, ...raw.assessment.screening.votes]) {
      expect(checks).toContain('href="#source-' + ref.id + '"');
      expect(preview).toContain('id="source-' + ref.id + '"');
    }
  }
});

it('withholds a source link if its retained version no longer agrees with the assessment', () => {
  const raw = screenedCase();
  const source = raw.sources[0]!;
  const saved = researchInvestigationSchema.parse({
    ...raw,
    sources: [
      { ...source, version: source.version + 1 },
      ...raw.sources.slice(1),
    ],
  });
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toContain('Source unavailable');
  expect(html).not.toContain('href="#source-' + source.id + '"');
  expect(html).toContain('Unresolved finding for epidemiology');
});

it('supports ambient comparisons and restoration follow-ups without inventing sources for an empty search', () => {
  const annual = screenedCase(ambient, [
    'environment',
    'statistics',
    'red-team',
  ]);
  const followUp = screenedCase(ambient, [
    'epidemiology',
    'statistics',
    'red-team',
    'operations',
    'behaviour',
  ]);
  const detail = researchInvestigationSchema.parse({
    ...followUp,
    assessment: {
      ...followUp.assessment,
      ambient: undefined,
      history: followUp.assessment.history.map((s) => ({
        ...s,
        sources: s.sources.slice(0, 1),
      })),
    },
  });
  const html = render(<ResearchResult detail={detail} view="comparison" />);
  expect(html).toContain('<h3>Operations</h3>');
  expect(html).toContain('<h3>Behaviour</h3>');
  expect(html).not.toContain('href="#source-' + followUp.sources[0]!.id + '"');
  expect(
    render(
      <InvestigationProgress
        detail={researchInvestigationSchema.parse(annual)}
      />,
    ),
  ).toContain('<h3>Environment</h3>');
});

it('keeps unbound history visible without presenting it as a specialist vote', () => {
  const raw = screenedCase();
  const vote = raw.assessment.screening.votes[0]!;
  for (const record of [
    { ...raw, assessment: { ...raw.assessment, screening: undefined } },
    {
      ...raw,
      sources: raw.sources.map((r) =>
        r.id === vote.id ? { ...r, sha256: 'b'.repeat(64) } : r,
      ),
    },
    {
      ...raw,
      assessment: {
        ...raw.assessment,
        history: [...raw.assessment.history, raw.assessment.history[0]],
      },
    },
  ]) {
    const saved = researchInvestigationSchema.parse(record);
    const html = render(<ResearchResult detail={saved} view="appraisal" />);
    expect(html).not.toContain('<h3>Epidemiology</h3>');
    expect(html).toContain('Screen evidence · epidemiology');
  }
});

it('reports a supplied range separately from chart precision and operational uncertainty', () => {
  const detail = peatlandCase();
  const paired = {
    state: 'reported',
    sourceIds: ['cb46cf8f-9933-4a9d-b837-0178a13a0f53'],
    draws: 3,
    issuedAt: '2025-01-01T00:00:00Z',
    minAvoidedUSD: -50,
    maxAvoidedUSD: 300,
    minReduction: -10,
    maxReduction: 20,
  };
  const saved = researchInvestigationSchema.parse({
    ...detail,
    assessment: {
      ...detail.assessment,
      peatland: { ...peatland, paired },
      sources: [
        ...detail.assessment!.sources,
        {
          id: paired.sourceIds[0],
          locator: 'pairs.json',
          sha256: 'pairs-digest',
        },
      ],
    },
  });
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toMatch(/3 paired.*-10.*20.*unverified/i);
  expect(html).toContain('href="#source-' + paired.sourceIds[0] + '"');
  expect(html).toContain('id="source-' + paired.sourceIds[0] + '"');
  expect(html).toContain('Submitted draws');
  expect(html).toContain('320,000,000');
  expect(html).not.toMatch(/highest potential|most robust/i);
});

it('shows the hypothetical Malaysian health valuation without promoting the chart estimate to an approved action', () => {
  const saved = peatlandCase();
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toMatch(/Malaysia.*2015.*peatland restoration/i);
  expect(html).toMatch(
    /hypothetical.*2\.49 million hectares.*Sumatra and Kalimantan/i,
  );
  expect(html).toContain('2015 USD');
  expect(html).toMatch(/disability-adjusted life years \(DALYs\)/i);
  expect(html).toMatch(/cash savings.*death counts/i);
  expect(html).toMatch(/approximate.*digitis.*Figure 5/i);
  expect(html).toMatch(/1,300,000,000.*980,000,000.*320,000,000/);
  expect(html).toMatch(/24\.62%.*Reached.*10%/);
  expect(html).toMatch(/regional emissions.*9\.45.*7\.27.*23\.07%.*24%.*23%/i);
  expect(html).toMatch(/keep.*separate from the Malaysian health valuation/i);
  expect(html).toContain('No independent expert approval');
  expect(html).toContain(peatland.limitations[0]);
  expect(html).toMatch(/31,186,100.*2017.*final/i);
  expect(html).toMatch(/Per resident.*41\.69.*31\.42.*10\.26/);
  expect(html).toMatch(/auxiliary.*national totals/i);
  for (const id of Object.values(peatland.sourceIds)) {
    expect(html).toContain('href="#source-' + id + '"');
    expect(html).toContain('id="source-' + id + '"');
  }
  expect(html).not.toMatch(
    /highest potential|most robust|estimate unavailable|no intervention cases/i,
  );
});

const regionalCheck = {
  method: 'kiely-regional-mortality.v1',
  geography: 'Equatorial Asia',
  year: 2015,
  unit: 'modeled deaths',
  monthly: { with_fires: 369294, no_fires: 325253, attributable: 44041 },
  fortnightly: { with_fires: 329178, no_fires: 273359, attributable: 55819 },
  restoration: { remaining: 43905, avoided: 11914 },
  approximation: { remaining: 43530, avoided: 12289 },
  ranking_eligible: false,
} as const;
it('separates the two regional weather refresh methods from the Malaysian restoration valuation in both previews', () => {
  const saved = researchInvestigationSchema.parse({
    ...peatlandCase(),
    regional_model_check: regionalCheck,
  });
  for (const view of ['appraisal', 'comparison'] as const) {
    const html = render(<ResearchResult detail={saved} view={view} />);
    const check = html.match(
      /<details><summary>Regional mortality check[^<]*<\/summary>(.*?)<\/details>/,
    )?.[1];
    expect(check).toMatch(/Equatorial Asia.*2015.*modeled deaths/i);
    expect(check).toMatch(/Monthly.*369,294.*325,253.*44,041/i);
    expect(check).toMatch(/15–16 days.*329,178.*273,359.*55,819/i);
    expect(check).toMatch(/55,819.*43,905.*11,914.*21\.3%/);
    expect(check).toMatch(/emissions approximation.*43,530.*12,289/i);
    expect(check).toMatch(/Malaysia.*unchanged/i);
    expect(check).toMatch(/excluded from.*ranking/i);
    expect(check).not.toMatch(/24\.62%|Reached|320,000,000/);
    expect(check).toMatch(
      /href="#source-chapter"[^>]*>[^<]*202–204[^<]*Table A\.2/,
    );
    expect(check).toMatch(/href="#source-article"[^>]*>[^<]*5 and 7/);
    expect(check).toMatch(/href="#source-methods"[^>]*>[^<]*4–5[^<]*Table S5/);
    expect(html).toMatch(/24\.62%.*Reached.*10%/);
    expect(html).toContain('Download research JSON');
  }
});
it('omits regional mortality checks for historical, unrelated or older records', () => {
  for (const saved of [
    peatlandCase(),
    { ...peatlandCase(), current: false, regional_model_check: regionalCheck },
    { ...ambient, regional_model_check: regionalCheck },
  ]) {
    expect(
      render(<ResearchResult detail={saved} view="comparison" />),
    ).not.toMatch(/Regional mortality check|55,819|43,905/);
  }
});

it('flags targets sensitive to the precision of the published chart', () => {
  const precision = {
    method: 'chart-resolution.v1',
    study: { segment: 40, scale: 498 },
    thesis: { segment: 18, scale: 219 },
    outcome: 'sensitive',
    rangeOverlap: true,
    lowerPercent: 23.157425963,
    upperPercent: 26.398390342,
  };
  const saved = peatlandCase(Object.assign({}, peatland, { precision }), 25);
  const html = render(<ResearchResult detail={saved} view="comparison" />);
  expect(html).toMatch(/23\.2%.*26\.4%/);
  expect(html).toMatch(/25%.*depends on.*precision/i);
  expect(html).toMatch(/Figure 4\.5.*18.*219.*overlap/i);
  expect(html).toMatch(/paired uncertainty/i);
});

it('keeps the earlier population estimate and compares before rounding in the appraisal', () => {
  const saved = peatlandCase(
    {
      ...peatland,
      edition: 2016,
      population: 30_485_200,
      perResidentUSD: {
        baseline: '42.64',
        remaining: '32.15',
        avoided: '10.50',
      },
    },
    24.62,
  );
  const html = render(<ResearchResult detail={saved} view="appraisal" />);
  expect(html).toMatch(/30,485,200.*2016.*estimate/i);
  expect(html).toMatch(/Per resident.*42\.64.*32\.15.*10\.50/);
  expect(html).toMatch(/1,300,000,000.*980,000,000.*320,000,000/);
  expect(html).toMatch(/Below.*24\.62%.*unrounded/i);
  expect(html).toContain('320,000,000 ÷ 1,300,000,000 × 100');
  expect(html).toContain('24.615384615384617%');
  expect(html).not.toMatch(/31,186,100|10\.26|Reached/);
});

it('separates the two submitted review decisions and keeps the historical comparison conditional', () => {
  const reviewId = '85a0d74f-1212-4dd7-b6f8-5cf898519742';
  const review = {
    state: 'recorded',
    sourceIds: [reviewId],
    national: 'applicable',
    perResident: 'rejected',
    decidedAt: '2026-12-15T00:00:00.000Z',
    expiresAt: '2027-12-15T00:00:00.000Z',
  };
  function withReview(value: unknown) {
    const input = peatlandCase();
    const saved = researchInvestigationSchema.parse({
      ...input,
      assessment: {
        ...input.assessment,
        peatland: { ...peatland, review: value },
      },
    });
    return render(<ResearchResult detail={saved} view="comparison" />);
  }
  const html = withReview(review);
  expect(html).toMatch(
    /Submitted review.*National estimate.*applicable.*Per resident.*rejected/,
  );
  expect(html).toContain('2027-12-15');
  expect(html).toMatch(/identity.*unverified/i);
  expect(html).not.toMatch(
    /still need separate review|highest potential|most robust/i,
  );
  for (const state of ['mismatch', 'expired', 'invalid', 'conflict']) {
    const gap = withReview({ state, sourceIds: [reviewId] });
    expect(gap).toMatch(/Review unavailable/i);
    expect(gap).toContain(state);
    expect(gap).not.toContain('applicable');
  }
});

it('rejects an approval flag or an unsupported population edition on the peatland replay', () => {
  expect(() =>
    peatlandCase({ ...peatland, scientificallyQualified: true }),
  ).toThrow();
  expect(() => peatlandCase({ ...peatland, edition: 2021 })).toThrow();
});

it('refuses invalid research changes before sending a mutation', async () => {
  vi.stubGlobal('fetch', async () => Response.json({}));
  await expect(
    new ResearchIntent().send('settings', {
      expected_revision: 2,
      settings: { ...settings, cases: 101 },
    }),
  ).rejects.toThrow(/cases/i);
});

it('reads earlier previews and rejects corrupted estimate ranges or unsafe original links', () => {
  for (const saved of [detail, historical, ambient]) {
    expect(researchInvestigationSchema.parse(saved)).toEqual(saved);
  }
  const report = ambient.assessment!.ambient!;
  for (const edit of [
    { sourceUrl: 'javascript:alert(1)' },
    {
      row: { ...report.row, baseline: { lower: 900, value: 800, upper: 810 } },
    },
  ]) {
    expect(
      researchInvestigationSchema.safeParse({
        ...ambient,
        assessment: { ...ambient.assessment, ambient: { ...report, ...edit } },
      }).success,
    ).toBe(false);
  }
});
