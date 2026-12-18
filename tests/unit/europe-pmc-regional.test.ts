import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { originalResults } from '../../app/capabilities/research/assessment/regional.js';
import {
  europePmcResults,
  fetchEuropePmcSearch,
  regionalTopics,
  regionalSearchSuffix,
} from '../../app/adapters/haze-sources/europe-pmc.js';
import type { WebSearchQuery } from '../../app/contracts/web-search.js';

const canonical =
  'Malaysia 2015 deaths attributable to haze interventions peatland restoration effectiveness uptake costs adverse effects null results';
const regional = canonical + ' regional full text';

const search = (query: string, options: Partial<WebSearchQuery> = {}) =>
  fetchEuropePmcSearch(
    {
      schema_version: 'haze.websearch.query.v1',
      query,
      catalog: 'europepmc',
      topic: 'general',
      max_results: 5,
      ...options,
    },
    new AbortController().signal,
    Date.now() + 30000,
  );

function intercept() {
  const requests: URL[] = [];
  vi.stubGlobal('fetch', (url: string) => {
    requests.push(new URL(url));
    return Promise.resolve(Response.json({ resultList: { result: [] } }));
  });
  return requests;
}
afterEach(() => vi.unstubAllGlobals());

it('uses only a fixed source-region selector for peat rewetting feasibility', async () => {
  const requests = intercept();
  const selector =
    'Malaysia 2015 peatland restoration feasibility in Sumatra and Kalimantan';
  await search(selector);
  const compiled = requests[0]!.searchParams.get('query');
  expect(compiled).toContain('Kalimantan OR Sumatra');
  expect(compiled).toContain('canal blocks');
  expect(compiled).toContain('smallholder');
  expect(compiled).toContain('LICENSE:"cc by"');
  expect(compiled).toContain('rewetting');
  expect(compiled).not.toMatch(/Malaysia|2015/);
  for (const variant of [
    selector + ' private comment',
    selector.replace('2015', '2016'),
    selector.replace('Kalimantan', 'Malaysia'),
  ])
    await expect(search(variant)).rejects.toThrow(/approved/);
  expect(requests).toHaveLength(1);
});

it('limits independent follow-ups to the approved local population, intervention and year', async () => {
  const requests = intercept();
  const query =
    'Malaysia 2015 health losses from haze interventions peatland restoration uncertainty sensitivity analysis';
  await search(query);
  const compiled = requests[0]!.searchParams.get('query');
  expect(compiled).toMatch(/RESULTS:.*Malaysia/);
  expect(compiled).toMatch(/2015/);
  expect(compiled).toMatch(/peatland/i);
  expect(compiled).toMatch(/uncertainty/);
  for (const changed of [
    query.replace('2015', '2019'),
    query.replace('Malaysia ', 'Malaysia Klang '),
    query + ' private label',
    query.replace('health losses', 'deaths'),
  ]) {
    await expect(search(changed)).rejects.toThrow(/approved/);
  }
  expect(requests).toHaveLength(1);
});

it('requires any echoed empty result to describe the exact original catalogue request', async () => {
  const requests = intercept();
  await search(canonical);
  const query: WebSearchQuery = {
    schema_version: 'haze.websearch.query.v1',
    catalog: 'europepmc',
    query: canonical,
    max_results: 5,
    topic: 'general',
  };
  const echo = {
    queryString: requests[0]!.searchParams.get('query')!,
    resultType: 'core',
    cursorMark: '*',
    pageSize: 5,
    sort: '',
    synonym: false,
  };
  function replay(
    change: Record<string, unknown>,
    envelope: Record<string, unknown> = {},
    status = 'HTTP 200',
  ) {
    const raw = Buffer.from(
      JSON.stringify({
        version: '6.9',
        request: { ...echo, ...change },
        hitCount: 0,
        resultList: { result: [] },
        ...envelope,
      }),
    );
    const now = new Date().toISOString();
    return originalResults(
      {
        schema_version: 'haze.websearch.capture.v1',
        mode: 'live',
        provider: 'europepmc',
        evidence_origin: 'external_source',
        query: canonical,
        request: query,
        retrieved_at: now,
        attempts: [{ at: now, outcome: status }],
        result_count: 0,
        results: [],
        raw_response_base64: raw.toString('base64'),
        response_sha256: createHash('sha256').update(raw).digest('hex'),
      },
      query,
    );
  }
  expect(replay({})).toEqual([]);
  for (const change of [
    { queryString: echo.queryString.replace('2015', '2014') },
    { queryString: undefined },
    { resultType: 'lite' },
    { cursorMark: 'next' },
    { pageSize: 3 },
    { sort: 'CITED desc' },
    { synonym: true },
    { error: 'unavailable' },
  ])
    expect(replay(change)).toBeUndefined();
  for (const envelope of [
    { error: 'temporarily unavailable' },
    { nextCursorMark: 'more' },
    { hitCount: undefined },
    { hitCount: 1, resultList: { result: [{ title: 'no usable record' }] } },
  ])
    expect(replay({}, envelope)).toBeUndefined();
  expect(replay({}, {}, 'HTTP 429')).toBeUndefined();
});

it('searches regional findings for the same occurrence year, Malaysian mortality, exposure and intervention after a miss', async () => {
  const requests = intercept();
  await search(canonical);
  await search(regional);
  const [initial, retry] = requests.map((url) =>
    url.searchParams.get('query')!,
  );
  expect(initial).toContain('TITLE_ABS:"2015"');
  expect(initial).not.toContain('RESULTS:');
  expect(retry).toContain('RESULTS:(Malaysia OR Malaysian)');
  expect(retry).toContain('RESULTS:2015');
  expect(retry).toContain('RESULTS:(mortality OR deaths OR mortalities)');
  expect(retry).not.toMatch(/PUB_YEAR|FIRST_PDATE|regional full text/);
  for (const terms of [initial, retry]) {
    for (const term of [
      'OPEN_ACCESS:Y',
      'IN_EPMC:Y',
      'haze',
      '"peatland restoration"',
      'effectiveness',
      'adverse',
      'null',
    ])
      expect(terms).toContain(term);
  }
});

it('supports canonical interventions in other historical years without accepting arbitrary synonyms', async () => {
  const requests = intercept();
  const topics = regionalTopics();
  expect(new Set(topics).size).toBe(16);
  for (const topic of topics) {
    await search(
      canonical.replace('2015', '2006').replace('peatland restoration', topic) +
        regionalSearchSuffix,
    );
    const query = requests.at(-1)!.searchParams.get('query')!;
    expect(query).toContain('RESULTS:2006');
    expect(query).toContain('"' + topic + '"');
  }
  topics.push('private project');
  expect(regionalTopics()).not.toContain('private project');
});

it.each([
  regional.replace('2015 ', ''),
  regional.replace('2015', 'Klang 2015'),
  regional.replace('2015', 'September 2015'),
  regional.replace('2015', '2015 2018'),
  regional.replace('2015', String(new Date().getUTCFullYear())),
  regional.replace('2015', '2099'),
  regional.replace('Malaysia', 'Indonesia'),
  regional.replace('haze', 'ambient PM2.5'),
  regional.replace('deaths attributable to haze', 'workdays lost to haze'),
  regional.replace('interventions', 'global fossil fuel phaseout'),
  regional.replace('peatland restoration', 'peatland management'),
  regional.replace('peatland restoration', 'paid rest breaks OR client-name'),
  regional.replace('adverse effects ', ''),
  regional.replace(
    'peatland restoration effectiveness uptake costs adverse effects null results',
    'peer reviewed studies exposure response',
  ),
  regional + ' use private notes',
  regional + regionalSearchSuffix,
])(
  'rejects unsupported regional input before network access (%s)',
  async (query) => {
    const requests = intercept();
    await expect(search(query)).rejects.toThrow(/approved/);
    expect(requests).toHaveLength(0);
  },
);

it('rejects news and publication filters for the regional search', async () => {
  const requests = intercept();
  await expect(search(regional, { topic: 'news' })).rejects.toThrow(/approved/);
  await expect(search(regional, { start_date: '2015-01-01' })).rejects.toThrow(
    /approved/,
  );
  expect(requests).toHaveLength(0);
});

it.runIf(process.env.HAZE_CHECK_REGIONAL_EUROPEPMC === 'true')(
  'reads the live public provider response to the regional mortality query',
  async () => {
    const response = await search(regional);
    const links = europePmcResults(response.raw).map((row) => row.url);
    console.log('Europe PMC regional mortality lookup', response.sha256, links);
    expect(response.status).toBe(200);
    expect(links.length).toBeLessThanOrEqual(5);
  },
  35000,
);
