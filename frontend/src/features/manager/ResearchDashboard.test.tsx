import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { expect, it, vi, afterEach } from 'vitest';
import { ResearchStatus, LibraryResults } from './ResearchDashboard.tsx';
import { ResearchIntent } from './research-api.ts';
import { ResearchForm } from './ResearchSettings.tsx';
import { ResearchResult, InvestigationProgress } from './ResearchPreview.tsx';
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
it('offers only eligible controls with daily limits and outstanding cancellations between tasks', () => {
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
  expect(html('stopped')).toContain('20');
  expect(html('stopped')).toContain('14');
  expect(html('stopped')).toContain('27 model calls');
  expect(html('stopped')).toContain('29 tool calls');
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
