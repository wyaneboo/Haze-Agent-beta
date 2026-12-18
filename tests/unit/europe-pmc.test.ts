import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  europePmcResults,
  fetchEuropePmcSearch,
} from '../../app/adapters/haze-sources/europe-pmc.js';
import {
  WEB_SEARCH_RESPONSE_BYTES,
  type WebSearchQuery,
} from '../../app/contracts/web-search.js';
import { publicResearchQuery } from '../../app/capabilities/research/policy.js';
import { searchFocus } from '../../app/capabilities/research/discovery.js';
import { interventionQuery } from '../../app/capabilities/research/assessment/retrieval.js';

const base: WebSearchQuery = {
  schema_version: 'haze.websearch.query.v1',
  catalog: 'europepmc',
  query:
    'Malaysia deaths attributable to haze interventions feasibility field trials alternative interventions',
  max_results: 5,
  topic: 'general',
};
const request = (overrides: Partial<WebSearchQuery> = {}) =>
  fetchEuropePmcSearch(
    { ...base, ...overrides },
    new AbortController().signal,
    Date.now() + 30000,
  );
const transport =
  vi.fn<(url: string, options?: RequestInit) => Promise<Response>>();
const bytes = (...result: unknown[]) =>
  Buffer.from(JSON.stringify({ resultList: { result } }));
const article = {
  pmcid: 'PMC123456',
  isOpenAccess: 'Y',
  inEPMC: 'Y',
  title: 'Haze and PM<sub>2.5</sub> in Malaysia.',
  abstractText: '<h4>Methods</h4>Assessed haze mortality in 2015.',
  firstPublicationDate: '2020-10-09',
  url: 'https://untrusted.invalid/',
};

beforeEach(() => {
  transport
    .mockReset()
    .mockImplementation(() => Promise.resolve(new Response(bytes(article))));
  vi.stubGlobal('fetch', transport);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('maps the default autonomous discovery search to a bounded public open-access query and retains the exact bytes', async () => {
  const fetched = await request();
  const url = new URL(transport.mock.calls[0]![0]);
  expect(url.origin + url.pathname).toBe(
    'https://www.ebi.ac.uk/europepmc/webservices/rest/search',
  );
  expect(url.searchParams.get('format')).toBe('json');
  expect(url.searchParams.get('pageSize')).toBe('5');
  expect(url.searchParams.get('resultType')).toBe('core');
  const terms = url.searchParams.get('query')!;
  for (const term of [
    'OPEN_ACCESS:Y',
    'IN_EPMC:Y',
    'Malaysia',
    'haze',
    'mortality',
    'intervention',
  ])
    expect(terms).toContain(term);
  expect(terms).not.toContain(base.query);
  expect(terms).not.toContain('RESULTS:');
  expect(fetched.raw).toEqual(bytes(article));
  expect(europePmcResults(fetched.raw)).toEqual([
    {
      title: 'Haze and PM2.5 in Malaysia.',
      url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC123456/fullTextXML',
      content: 'Methods Assessed haze mortality in 2015.',
      published_date: '2020-10-09',
    },
  ]);
});

it('also searches cited mortality and cross-border fire-control papers in national discovery while preserving the year', async () => {
  await request({ query: base.query.replace('Malaysia ', 'Malaysia 2016 ') });
  const terms = new URL(transport.mock.calls[0]![0]).searchParams.get('query')!;
  expect(terms).toContain('TITLE_ABS:"2016"');
  expect(terms).toContain('(Malaysia OR Malaysian) AND 2016 AND (');
  expect(terms).toContain('INTRO:haze AND INTRO:deaths AND INTRO:2016');
  expect(terms).toContain('TITLE:peatland');
  expect(terms).not.toMatch(/PMC\d+|2015/);
});

it.each([
  ['2015', undefined, 'exposure OR response'],
  [
    '2017',
    'Missing baseline at private client QX314',
    'exposure OR response OR uncertainty OR sensitivity OR burden OR baseline',
  ],
] as const)(
  'finds national mortality in results or cited passages and keeps the literature focus on every branch for %s',
  async (year, gap, intent) => {
    const query = [
      publicResearchQuery('Malaysia haze deaths in ' + year, 'mortality'),
      searchFocus('literature', gap),
    ].join(' ');
    await request({ query });
    const terms = new URL(transport.mock.calls[0]![0]).searchParams.get(
      'query',
    )!;
    expect(terms).toMatch(/^OPEN_ACCESS:Y AND IN_EPMC:Y AND \(\(/);
    expect(terms).toContain('TITLE_ABS:"' + year + '"');
    expect(terms).toContain(
      'RESULTS:(Malaysia OR Malaysian) AND RESULTS:' + year,
    );
    expect(terms).toContain('INTRO:haze AND INTRO:deaths AND INTRO:' + year);
    expect(terms).toMatch(/RESULTS:.*"peatland fires".*mortality OR deaths/);
    expect(terms.endsWith(')) AND (' + intent + ')')).toBe(true);
    expect(terms).not.toMatch(
      /QX314|client|private|PUB_YEAR|FIRST_PDATE|PMC\d+/i,
    );
  },
);

it.each([
  'Malaysia haze deaths',
  'Malaysia haze deaths in September 2015',
  'Klang haze deaths in 2015',
  'Malaysia deaths from ambient PM2.5 in 2015',
])('does not widen the literature search for %s', async (question) => {
  const query = [
    publicResearchQuery(question, 'mortality'),
    searchFocus('literature', 'missing baseline'),
  ].join(' ');
  await request({ query });
  const terms = new URL(transport.mock.calls[0]![0]).searchParams.get('query')!;
  expect(terms).not.toMatch(/RESULTS:|INTRO:|TITLE:peatland/);
  expect(terms).toContain(
    'exposure OR response OR uncertainty OR sensitivity OR burden OR baseline',
  );
});

it('preserves episode, place and intervention selectors without treating the episode as publication time', async () => {
  const task = interventionQuery(
    {
      question: 'Klang deaths from haze in September 2015',
      category: 'mortality',
    },
    'clean air shelters',
  );
  await request(task);
  const url = new URL(transport.mock.calls[0]![0]);
  const terms = url.searchParams.get('query')!;
  expect(terms).toMatch(/Klang/);
  expect(terms).toMatch(/September 2015/);
  expect(terms).toMatch(/clean air shelters/);
  expect(terms).not.toMatch(/INTRO:haze|TITLE:peatland/);
  expect(terms).not.toMatch(
    /PUB_YEAR|FIRST_PDATE|P_PDATE|DATE:|adverse effects null results/i,
  );
});

it.each([
  ['workplace protections', 'occupational exposure'],
  ['school protections', 'school closures'],
  ['community assistance', 'social support'],
  ['transport measures', 'traffic restrictions'],
  ['health service access', 'access to care'],
  ['building protection', 'indoor air quality'],
  ['fire prevention', 'fire management'],
] as const)(
  'expands the public topic %s using fixed scientific terms',
  async (topic, synonym) => {
    const task = interventionQuery(
      {
        category: 'mortality',
        question: 'Haze deaths in Malaysia in 2015. Private client QX314.',
        catalog: 'europepmc',
      },
      topic,
    );
    await request(task);
    const terms = new URL(transport.mock.calls[0]![0]).searchParams.get(
      'query',
    )!;
    expect(terms).toContain('"' + synonym + '"');
    expect(terms).not.toMatch(/RESULTS:|INTRO:|TITLE:peatland/);
    expect(terms).toMatch(
      /Malaysia.*2015.*haze.*mortality.*effectiveness.*adverse/,
    );
    expect(terms).not.toMatch(/QX314|private|client/i);
  },
);

it.each([
  'school protection',
  'fire prevention QX314',
  'health service access OR AUTHOR:secret',
  'occupational exposure',
])(
  'refuses a non-approved intervention selector even with the expected suffix (%s)',
  async (topic) => {
    const task = interventionQuery(
      { category: 'mortality', question: 'Malaysia haze deaths' },
      topic,
    );
    await expect(request(task)).rejects.toThrow(/Europe PMC/);
    expect(transport).not.toHaveBeenCalled();
  },
);

it.each([
  [
    'mortality',
    'Malaysia deaths from ambient PM2.5 in 2019',
    'literature',
    'mortality',
  ],
  [
    'productivity',
    'workdays lost to haze in Kuala Lumpur',
    'discovery',
    'workdays',
  ],
  [
    'financial_losses',
    'financial losses from haze hospital admissions',
    'evidence',
    'hospital',
  ],
  ['social_welfare', 'welfare losses from haze', 'reassessment', 'welfare'],
  [
    'public_health',
    'Child asthma emergency visits in Malaysia in 2015',
    'literature',
    'asthma',
  ],
  [
    'public_health',
    'Haze health losses in Malaysia in 2015',
    'explicit',
    'health',
  ],
] as const)(
  'allows the public scheduler topic for %s (%s)',
  async (category, question, activity, term) => {
    const query = [
      publicResearchQuery(question, category),
      searchFocus(activity, 'missing exposure'),
    ]
      .filter(Boolean)
      .join(' ');
    await request({ query });
    expect(
      new URL(transport.mock.calls[0]![0]).searchParams.get('query'),
    ).toContain(term);
  },
);

it.each([
  { query: 'Find private studies' },
  { query: 'Malaysia' },
  { query: base.query + ' QX-314' },
  {
    query:
      'Malaysia 2015 deaths attributable to haze interventions peer reviewed studies exposure response OR RESULTS:private',
  },
  {
    query:
      'Malaysia Klang account-id deaths attributable to haze interventions',
  },
  {
    query:
      'Malaysia deaths attributable to haze interventions OR AUTHOR:secret',
  },
  {
    query:
      'Malaysia deaths attributable to haze interventions local response reports advisories',
  },
  { topic: 'news' },
  { language: 'ms' },
  { include_domains: ['example.invalid'] },
  { recency_days: 7 },
  { start_date: '2019-01-01' },
  { end_date: '2019-01-01' },
  { time_range: 'month' },
  { filter_by_published_date: true },
  { max_results: 11 },
] satisfies Partial<WebSearchQuery>[])(
  'rejects unsupported requests before network access (%j)',
  async (overrides) => {
    await expect(request(overrides)).rejects.toThrow(/Europe PMC/);
    expect(transport).not.toHaveBeenCalled();
  },
);

it('bounds text and accepts only unique open-access PMC identifiers', () => {
  const rows = europePmcResults(
    bytes(
      { ...article, pmcid: 'PMC12/other' },
      { ...article, pmcid: 'PMC12?query' },
      { ...article, pmcid: 'PMC12#private' },
      { ...article, inEPMC: 'N' },
      { ...article, isOpenAccess: 'N' },
      { ...article, isOpenAccess: undefined },
      {
        ...article,
        firstPublicationDate: '2019-02-30',
        title: 'a'.repeat(600),
        abstractText: 'b'.repeat(5000),
      },
      article,
    ),
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]!.title).toHaveLength(400);
  expect(rows[0]!.content).toHaveLength(4000);
  expect(rows[0]).not.toHaveProperty('published_date');
});

it('keeps an undated open-access abstract without inventing a publication date', () => {
  const records = europePmcResults(
    bytes({
      title: 'Malaysia haze investigation',
      abstractText: 'Evidence about 2015.',
      pmcid: 'PMC123',
      isOpenAccess: 'Y',
    }),
  );
  expect(records).toEqual([
    {
      title: 'Malaysia haze investigation',
      content: 'Evidence about 2015.',
      url: 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC123/fullTextXML',
    },
  ]);
});

it('distinguishes an empty result from an unusable or oversized response', async () => {
  expect(europePmcResults(bytes())).toEqual([]);
  expect(() => europePmcResults(Buffer.from('{}'))).toThrow();
  expect(() => europePmcResults(Buffer.from('not json'))).toThrow();
  const oversized = Buffer.alloc(WEB_SEARCH_RESPONSE_BYTES + 1);
  expect(() => europePmcResults(oversized)).toThrow();
  transport.mockResolvedValueOnce(new Response(oversized));
  await expect(request()).rejects.toThrow(/exceeds/);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('honours cancellation, deadlines and shared provider backoff across topics', async () => {
  vi.useFakeTimers();
  await expect(
    fetchEuropePmcSearch(base, AbortSignal.abort(), Date.now() + 1000),
  ).rejects.toThrow(/cancel/i);
  await expect(
    fetchEuropePmcSearch(base, new AbortController().signal, Date.now()),
  ).rejects.toThrow(/deadline/i);
  transport.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { 'Retry-After': '30' } }),
  );
  await expect(request()).rejects.toThrow(/429/);
  await expect(
    request({
      query: 'Malaysia income losses attributable to haze interventions',
    }),
  ).rejects.toThrow(/until/);
  expect(transport).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(30000);
  await expect(request()).resolves.toHaveProperty('status', 200);
});
