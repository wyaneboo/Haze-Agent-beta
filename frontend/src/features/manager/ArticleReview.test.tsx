import { MemoryRouter } from 'react-router';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { articleResponseIssue, ChatPanel } from '../chat/ChatPanel.tsx';
import {
  articleReviewSchema,
  articleReviewSubjects,
} from '../../../../app/contracts/research-article-review.ts';
import {
  researchInvestigationSchema,
  type InvestigationDetail,
} from './research-api.ts';
import { ResearchResult } from './ResearchPreview.tsx';

const paper = {
  id: '89eacd35-7997-40ae-a56a-4a4e6dd63dad',
  version: 2,
  sha256: 'a'.repeat(64),
};
const response = { ...paper, id: '75edfb60-963f-41b9-bdf2-cbe1c84564e5' };
const source = {
  ...paper,
  rawHash: 'b'.repeat(64),
  locator: 'https://example.org/paper',
};
const binding = {
  investigationId: '8124da7e-af45-4e2c-b98d-59bffb62405c',
  objectiveId: 'e23bc8c9-0999-44e0-a1bd-fabd279f50d3',
  taskId: '0a4b6501-1869-4d78-ae2f-14bf7e9008c6',
  runId: '48f60a0b-42d2-400b-86fb-248ae1169678',
  objectiveRevision: 2,
  settingsRevision: 1,
  assessmentSha256: 'c'.repeat(64),
};
const question = 'How could Malaysia have reduced haze deaths in 2015?';
const readings = ['Results A', 'Results B'].flatMap((locator, index) => {
  const common = {
    state: 'needs_review',
    method: 'reported-quantity.v1',
    sourceId: source.id,
    rawSha256: source.rawHash,
    locator,
    geography: 'Malaysia',
    year: 2015,
    measure: 'deaths',
    interval: { level: 95, lower: 900, upper: 1100 },
  } as const;
  return [
    { ...common, scenario: 'usual' as const, value: 1000 },
    {
      ...common,
      scenario: 'intervention' as const,
      value: 1040 - index,
      intervention: 'Filtration',
    },
  ];
});
const subjects = articleReviewSubjects(binding, readings, [source]);
function record(comparison?: unknown) {
  return researchInvestigationSchema.parse({
    id: binding.investigationId,
    task_id: binding.taskId,
    run_id: binding.runId,
    objective_id: binding.objectiveId,
    objective_revision: 2,
    settings_revision: 1,
    status: 'gap',
    trigger: 'Study',
    started_at: '2026-01-01T00:00:00Z',
    finished_at: '2026-01-01T00:01:00Z',
    current: true,
    predecessor: null,
    summary: 'Review the reported comparison.',
    gaps: [],
    sources: [paper, response],
    activities: [],
    article_review: comparison ? undefined : { question, subjects },
    assessment: {
      synthetic: false,
      status: 'gap',
      baseline: null,
      unit: 'deaths',
      gaps: [],
      highestPotential: [],
      mostRobust: [],
      candidates: [],
      sources: [source],
      reviews: [],
      history: [],
      sha256: binding.assessmentSha256,
      caseCount: 100,
      targetPercent: 10,
      tolerancePercent: 10,
      manifest: null,
      coverage: {
        discovered: 1,
        documents: 1,
        context: [],
        readings,
        articleComparison: comparison,
      },
    },
  });
}
const render = (
  detail: InvestigationDetail,
  view: 'comparison' | 'appraisal' = 'comparison',
) =>
  renderToStaticMarkup(
    <MemoryRouter>
      <ResearchResult detail={detail} view={view} />
    </MemoryRouter>,
  );
const opinion = {
  verdict: 'applicable',
  usual: 1000,
  remaining: 1040,
  avoided: -40,
  measure: 'deaths',
  intervention: 'Filtration',
  reviewId: response.id,
  sourceId: source.id,
  expiresAt: '2030-05-01T00:00:00Z',
  reason: 'Matches the source population.',
  limitations: ['Reported values are rounded.'],
  unresolved: [],
  population: 'Adults in Malaysia',
  comparator: 'Usual conditions',
  attribution: 'Fire smoke only',
};
it.each(['comparison', 'appraisal'] as const)(
  'offers a separate blank response per original pair in %s',
  (view) => {
    const html = render(record(), view);
    expect(html).toContain('Download review packet (JSON)');
    expect(html).toContain('Prepare article review in Manager');
    expect(html).toContain('@task ' + question);
    const forms = [
      ...html.matchAll(
        /download="article-response-[^"]+\.json" href="data:application\/json;charset=utf-8,([^"]+)"/g,
      ),
    ];
    expect(forms).toHaveLength(2);
    for (const [index, match] of forms.entries()) {
      const value = JSON.parse(decodeURIComponent(match[1]));
      expect(value.subject).toEqual(subjects[index]);
      expect(value).toMatchObject({
        schema_version: 'haze.research.article-review.v1',
        verdict: '',
        reviewer: { name: '', independent: false },
        decidedAt: '',
        expiresAt: '',
      });
      expect(articleReviewSchema.safeParse(value).success).toBe(false);
    }
  },
);
it('omits forms for historical, synthetic or conflicting source versions', () => {
  const item = record();
  const result = item.assessment!;
  for (const invalid of [
    { ...item, current: false },
    { ...item, assessment: { ...result, synthetic: true } },
    { ...item, sources: [{ ...paper, version: 3 }] },
    { ...item, settings_revision: 3 },
    { ...item, article_review: undefined },
  ])
    expect(render(invalid)).not.toMatch(
      /article-response-|Prepare article review/,
    );
});
it('accepts a completed opinion only for the draft investigation', () => {
  const completed = {
    schema_version: 'haze.research.article-review.v1',
    subject: subjects[0],
    reviewer: {
      name: 'Test reviewer',
      qualification: 'Test qualification',
      disclosure: 'Test disclosure',
      independent: true,
    },
    verdict: 'unresolved',
    population: opinion.population,
    comparator: opinion.comparator,
    attribution: opinion.attribution,
    reason: opinion.reason,
    limitations: opinion.limitations,
    unresolved: ['Check local uptake.'],
    decidedAt: '2026-01-03T01:00:00Z',
    expiresAt: opinion.expiresAt,
  };
  expect(
    articleResponseIssue(binding.investigationId, completed),
  ).toBeUndefined();
  expect(articleResponseIssue(binding.taskId, completed)).toMatch(
    /different investigation/,
  );
  for (const invalid of [
    { ...completed, reviewer: { ...completed.reviewer, independent: false } },
    { ...completed, verdict: 'applicable' },
    { ...completed, limitations: [] },
    { ...completed, subject: { ...subjects[0], settingsRevision: 0 } },
  ])
    expect(articleResponseIssue(binding.investigationId, invalid)).toMatch(
      /completed article response/,
    );
});
it('prefills one article response request without sending or offering a mixed upload', () => {
  const run = {
    events: [],
    status: 'idle' as const,
    statusText: 'Idle',
    startedAt: null,
    serviceLabel: 'Test',
    ask: vi.fn(),
    cancel: vi.fn(),
    reset: vi.fn(),
    task: null,
    operationPending: false,
    operationError: null,
    receipt: null,
    control: vi.fn(),
    update: vi.fn(),
    importSource: vi.fn(),
    capabilities: [],
    capabilitiesError: null,
    latestAnswer: null,
  };
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <ChatPanel
        run={run}
        prefill={{
          articleReviewId: binding.investigationId,
          question: '@task ' + question,
          focusItemId: null,
        }}
      />
    </MemoryRouter>,
  );
  expect(html).toContain('Attach the completed article response');
  expect(html).toMatch(/type="file"[^>]*accept="\.json"/);
  expect(html).not.toContain('Use existing references');
  expect(html).toContain('@task ' + question);
  expect(html).toMatch(/<button[^>]*disabled[^>]*>Send<\/button>/);
  expect(run.importSource).not.toHaveBeenCalled();
  expect(run.ask).not.toHaveBeenCalled();
});
it.each(['comparison', 'appraisal'] as const)(
  'shows the signed conditional result and reviewer limits in %s',
  (view) => {
    const html = render(record(opinion), view);
    expect(html).toMatch(/Conditional article comparison.*applicable/i);
    expect(html).toContain('1,000');
    expect(html).toContain('1,040');
    expect(html).toContain('40 more deaths');
    expect(html).toContain('4% higher');
    expect(html).toContain('no paired interval');
    expect(html).toMatch(/identity.*unverified/i);
    expect(html).toMatch(/Current record.*2030-05-01/);
    expect(html).toContain('Reported values are rounded.');
    expect(html).toContain('Fire smoke only');
    expect(html).toContain('Adults in Malaysia');
    expect(html).toContain('href="#source-' + response.id + '"');
    expect(html).not.toMatch(
      /Highest potential|most robust|Prepare article review|Estimate unavailable/i,
    );
  },
);
it('shows zero and positive signed results, and keeps historical and disputed opinions distinct', () => {
  expect(render(record({ ...opinion, remaining: 1000, avoided: 0 }))).toMatch(
    /No difference/,
  );
  expect(() => record({ ...opinion, avoided: 40 })).toThrow();
  expect(render(record({ ...opinion, remaining: 980, avoided: 20 }))).toContain(
    '20 fewer deaths',
  );
  expect(render({ ...record(opinion), current: false })).toContain(
    'Historical record',
  );
  for (const verdict of ['rejected', 'unresolved']) {
    const html = render(
      record({
        ...opinion,
        verdict,
        avoided: undefined,
        unresolved: ['Check local uptake.'],
      }),
    );
    expect(html).toContain(verdict);
    expect(html).toContain('Check local uptake.');
    expect(html).not.toMatch(
      /more deaths|fewer deaths|No difference|% higher|% lower/i,
    );
    expect(() => record({ ...opinion, verdict })).toThrow();
  }
});
