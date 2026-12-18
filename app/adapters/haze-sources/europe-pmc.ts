import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { Artifact } from '../../contracts/artifacts.js';
import { contractHash } from '../../contracts/json.js';
import { boundedFetch, type FetchedBytes } from './http.js';
import {
  WEB_SEARCH_MAX_RESULTS,
  WEB_SEARCH_RESPONSE_BYTES,
  webSearchCaptureSchema,
  webSearchQuerySchema,
  type WebSearchQuery,
} from '../../contracts/web-search.js';

const root = 'https://www.ebi.ac.uk/europepmc/webservices/rest/';

// This boundary accepts complete scheduler phrases. Only provider terms from
// this vocabulary, recognised names and calendar selectors enter the URL.
const places = [
  'Klang',
  'Kuala Lumpur',
  'Ipoh',
  'Penang',
  'Selangor',
  'George Town',
  'Kuching',
  'Johor Bahru',
  'Kota Kinabalu',
  'Shah Alam',
  'Putrajaya',
  'Melaka',
  'Johor',
  'Kedah',
  'Kelantan',
  'Negeri Sembilan',
  'Pahang',
  'Perak',
  'Perlis',
  'Sabah',
  'Sarawak',
  'Terengganu',
  'Labuan',
];
const months =
  'January February March April May June July August September October November December'.split(
    ' ',
  );
const exposures = {
  haze: 'haze OR "wildfire smoke" OR "biomass burning"',
  'ambient PM2.5': '"ambient PM2.5" OR "ambient particulate matter"',
  'PM2.5': '"PM2.5" OR "fine particulate matter"',
  'air pollution': '"air pollution"',
  'wildfire smoke': '"wildfire smoke" OR "forest fire smoke"',
};
const endpoints = {
  'deaths attributable to %': 'mortality OR deaths',
  '%-related hospital admissions':
    '"hospital admissions" OR hospitalisation OR hospitalization',
  'income losses attributable to %': 'income OR earnings OR wages',
  'social welfare losses attributable to %':
    'welfare OR wellbeing OR "quality of life"',
  'workdays lost to %': 'workdays OR productivity OR absenteeism',
  'sick leave days attributable to %': '"sick leave" OR absenteeism',
  'health losses from %': 'health AND (costs OR valuation OR losses)',
  'years lived with disability attributable to %':
    '"years lived with disability" OR YLD',
};
const topics = new Map<string, string>();
for (const [name, exposure] of Object.entries(exposures)) {
  const add = (phrase: string, terms: string) =>
    topics.set(
      phrase.replace('%', name),
      'TITLE_ABS:(' + exposure + ') AND TITLE_ABS:(' + terms + ')',
    );
  for (const [phrase, terms] of Object.entries(endpoints)) add(phrase, terms);
  for (const age of ['', 'adult ', 'child ']) {
    const asthma = age ? age.trim() + ' AND asthma' : 'asthma';
    add(age + 'asthma cases from %', asthma);
    add(age + 'asthma emergency visits from %', asthma + ' AND emergency');
  }
  for (const [view, basis] of [
    ['financial losses', 'costs OR economic'],
    ['social welfare losses', 'welfare OR wellbeing'],
  ] as const) {
    for (const measure of [
      'hospital admission',
      'illness case',
      'asthma case',
      'death',
      'premature death',
      'workday',
      'work day',
      'work-day',
      'lost workday',
      'lost work day',
      'lost work-day',
    ]) {
      for (const suffix of ['', 's']) {
        const outcome = measure + suffix;
        add(
          view + ' from % ' + outcome,
          '(' + basis + ') AND "' + outcome + '"',
        );
      }
    }
    add(view + ' from % mortality', '(' + basis + ') AND mortality');
  }
}

const literature = 'peer reviewed studies exposure response';
const focus = new Map<string, string>();
for (const [activity, terms] of Object.entries({
  '': '',
  [literature]: 'exposure OR response',
  'feasibility field trials alternative interventions':
    'intervention OR prevention OR mitigation OR policy OR trial',
  'policy evaluation effectiveness costs':
    'policy OR evaluation OR effectiveness OR costs',
  'revised estimates original data': 'estimates OR data',
})) {
  focus.set(activity, terms);
  for (const [gap, detail] of Object.entries({
    '': '',
    'participation surveys': 'participation OR survey',
    'ambient PM2.5 exposure measurements': '"PM2.5" OR exposure',
    'historical episode dates': 'episode OR historical',
    'attributable burden baseline estimates': 'burden OR baseline',
    'combined interventions overlap': 'combined OR overlap',
  })) {
    focus.set(
      [activity, 'uncertainty sensitivity analysis', gap]
        .filter(Boolean)
        .join(' '),
      [terms, 'uncertainty OR sensitivity', detail]
        .filter(Boolean)
        .join(' OR '),
    );
  }
}
export const regionalSearchSuffix = ' regional full text';
const interventionFocus =
  ' effectiveness uptake costs adverse effects null results';
// A synonym widens the literature search, never the set of accepted inputs.
const interventions = {
  'air quality education': [],
  'filtration subsidies': [],
  'clean air shelters': [],
  'paid rest breaks': [],
  'remote work': [],
  'indoor air filtration': [],
  'respiratory protection': [],
  'air quality alerts': [],
  'peatland restoration': [],
  'workplace protections': [
    'occupational exposure',
    'outdoor workers',
    'occupational health',
  ],
  'school protections': [
    'school closures',
    'school ventilation',
    'school air quality',
  ],
  'community assistance': [
    'social support',
    'community outreach',
    'community intervention',
  ],
  'transport measures': [
    'traffic restrictions',
    'low emission zones',
    'public transport',
  ],
  'health service access': [
    'access to care',
    'healthcare access',
    'primary care',
  ],
  'building protection': [
    'indoor air quality',
    'building ventilation',
    'air filtration',
  ],
  'fire prevention': ['fire management', 'burning bans', 'peatland management'],
};

export function regionalTopics(): string[] {
  return Object.keys(interventions);
}

for (const [design, synonyms] of Object.entries(interventions)) {
  const terms = [design, ...synonyms]
    .map((name) => '"' + name + '"')
    .join(' OR ');
  focus.set(
    design + interventionFocus,
    (synonyms.length ? '(' + terms + ')' : terms) +
      ' AND (effectiveness OR uptake OR costs OR adverse OR null)',
  );
}

function unsupported(): never {
  throw new Error(
    'Europe PMC requires an approved Malaysian research topic without news or search filters.',
  );
}

// A paper can name the country or year only in the tables or results.
// Limit this broader search to the seven registered comparisons. No search
// result, reviewer rationale or user-provided text can add a new selector.
const ambientReviews = new Map([
  ['deaths attributable to ambient PM2.5', 'mortality OR deaths'],
  [
    'sick leave days attributable to ambient PM2.5',
    '"sick leave" OR absenteeism OR "work days"',
  ],
  [
    'adult asthma emergency visits from ambient PM2.5',
    'adult AND asthma AND emergency',
  ],
  [
    'child asthma emergency visits from ambient PM2.5',
    '(child OR children OR pediatric) AND asthma AND emergency',
  ],
  [
    'years lived with disability attributable to ambient PM2.5',
    '"years lived with disability" OR YLD',
  ],
]);
const uncertainty = ' uncertainty sensitivity analysis';
// Delivery in the fire source regions requires a separate selector.
export const peatlandFeasibilitySelector =
  'Malaysia 2015 peatland restoration feasibility in Sumatra and Kalimantan';
function registeredReview(query: string) {
  if (!query.endsWith(uncertainty)) return;
  const subject = query.slice(0, -uncertainty.length);
  const peat =
    subject ===
    'Malaysia 2015 health losses from haze interventions peatland restoration';
  const phaseout =
    subject ===
    'Malaysia 2019 deaths attributable to ambient PM2.5 global fossil fuel phaseout';
  const ambient = [...ambientReviews].find(
    ([topic]) =>
      subject ===
      'Malaysia 2019 ' + topic + ' interventions air quality guidelines',
  );
  if (!peat && !phaseout && !ambient) return;
  const mentions = (terms: string) =>
    '(TITLE_ABS:(' + terms + ') OR RESULTS:(' + terms + '))';
  return [
    mentions('Malaysia OR Malaysian'),
    mentions(peat ? '2015' : '2019'),
    peat
      ? 'TITLE_ABS:(peat OR peatland OR peatlands) AND (restoration OR rewetting) AND (health OR DALY OR DALYs OR mortality)'
      : 'TITLE_ABS:("PM2.5" OR "fine particulate matter" OR "air pollution") AND ' +
        (phaseout
          ? '("fossil fuel" OR "fossil fuels") AND (phaseout OR "phase out" OR elimination)'
          : '(guidelines OR "air quality standards" OR "air quality targets")') +
        ' AND (' +
        (ambient?.[1] ?? 'mortality OR deaths') +
        ')',
    '(uncertainty OR sensitivity OR implementation OR feasibility OR validation)',
  ].join(' AND ');
}

function literatureQuery(query: string) {
  if (!query.startsWith('Malaysia ')) return unsupported();
  let text = query.slice('Malaysia '.length);
  const access = 'OPEN_ACCESS:Y AND IN_EPMC:Y AND ';
  if (query === peatlandFeasibilitySelector)
    return (
      access +
      'LICENSE:"cc by" AND TITLE_ABS:(Kalimantan OR Sumatra) AND TITLE_ABS:(peatland OR peatlands OR peat) AND TITLE_ABS:(rewetting OR restoration) AND TITLE_ABS:("canal blocks" OR "canal blocking" OR canals OR dams OR smallholder OR smallholders) AND TITLE_ABS:(evaluation OR effects OR impacts OR effectiveness OR counterfactual)'
    );
  const review = registeredReview(query);
  if (review) return access + review;
  const clauses = ['TITLE_ABS:(Malaysia OR Malaysian)'];
  const place = places.find((name) => text.startsWith(name + ' '));
  if (place) {
    clauses.push('"' + place + '"');
    text = text.slice(place.length + 1);
  }
  const month = months.find((name) => text.startsWith(name + ' '));
  if (month) text = text.slice(month.length + 1);
  const year = /^(?:19|20)\d\d /.exec(text);
  if (month && !year) return unsupported();
  if (year) {
    // The occurrence window is a phrase in the paper, never a publication filter.
    clauses.push(
      'TITLE_ABS:"' + [month, Number(year[0])].filter(Boolean).join(' ') + '"',
    );
    text = text.slice(year[0].length);
  }
  const match =
    /^(.+?) (interventions|global fossil fuel phaseout)(?: (.+))?$/.exec(text);
  if (!match) return unsupported();
  const subject = topics.get(match[1]!);
  if (match[3]?.endsWith(regionalSearchSuffix)) {
    const action = match[3].slice(0, -regionalSearchSuffix.length);
    if (
      place ||
      month ||
      !year ||
      Number(year[0]) >= new Date().getUTCFullYear() ||
      match[1] !== 'deaths attributable to haze' ||
      match[2] !== 'interventions' ||
      !regionalTopics().some((topic) => action === topic + interventionFocus)
    )
      return unsupported();
    // Regional papers often name individual countries and historical seasons
    // only in their results. A match still needs an episode-specific review.
    const occurrence = String(Number(year[0]));
    return (
      access +
      '(RESULTS:(Malaysia OR Malaysian) OR TITLE_ABS:(Malaysia OR Malaysian))' +
      ' AND (RESULTS:' +
      occurrence +
      ' OR TITLE_ABS:' +
      occurrence +
      ')' +
      ' AND TITLE_ABS:(' +
      exposures.haze +
      ' OR "peatland fires" OR "forest fires" OR "fire emissions" OR "smoke exposure")' +
      ' AND (TITLE_ABS:(mortality OR deaths OR mortalities) OR RESULTS:(mortality OR deaths OR mortalities))' +
      ' AND (' +
      focus.get(action)! +
      ')'
    );
  }
  const intent = focus.get(match[3] ?? '');
  if (!subject || intent === undefined) return unsupported();
  clauses.push(subject);
  if (match[2] === 'global fossil fuel phaseout')
    clauses.push(
      '("fossil fuel" OR "fossil fuels") AND (phaseout OR "phase out")',
    );
  const primary = clauses.join(' AND ');
  const focused = intent ? ' AND (' + intent + ')' : '';
  // A regional fire study can list Malaysia only in its results, and a
  // local paper may cite a mortality study only in its introduction.
  // Never drop a local, monthly or intervention-specific filter.
  const discovery =
    match[3] === 'feasibility field trials alternative interventions';
  const datedLiterature = year && match[3]?.startsWith(literature);
  if (
    !place &&
    !month &&
    match[1] === 'deaths attributable to haze' &&
    match[2] === 'interventions' &&
    (discovery || datedLiterature)
  ) {
    const occurrence = year ? String(Number(year[0])) : '';
    const cited =
      'TITLE_ABS:(Malaysia OR Malaysian) AND TITLE_ABS:"air pollution" AND INTRO:haze AND INTRO:deaths' +
      (occurrence ? ' AND INTRO:' + occurrence : '');
    if (datedLiterature) {
      const results =
        'RESULTS:(Malaysia OR Malaysian) AND RESULTS:' +
        occurrence +
        ' AND TITLE_ABS:(' +
        exposures.haze +
        ' OR "peatland fires" OR "forest fires" OR "fire emissions")' +
        ' AND TITLE_ABS:(mortality OR deaths OR mortalities)';
      // Keep the scheduler's literature and uncertainty focus on every branch.
      return (
        access +
        '((' +
        [primary, results, cited].join(') OR (') +
        '))' +
        focused
      );
    }
    const regional =
      'TITLE:fires AND TITLE:peatland AND ABSTRACT:restoration AND ABSTRACT:(deaths OR mortality OR mortalities)';
    const location =
      '(Malaysia OR Malaysian)' + (occurrence ? ' AND ' + occurrence : '');
    return (
      access +
      '((' +
      primary +
      focused +
      ') OR (' +
      location +
      ' AND ((' +
      cited +
      ') OR (' +
      regional +
      '))))'
    );
  }
  return access + primary + focused;
}

function searchParameters(request: WebSearchQuery) {
  const parsed = webSearchQuerySchema.safeParse(request);
  if (!parsed.success) return unsupported();
  const { query, max_results, topic, ...other } = parsed.data;
  if (
    topic === 'news' ||
    Object.keys(other).some(
      (key) =>
        key !== 'schema_version' &&
        key !== 'catalog' &&
        key !== 'catalog_after',
    )
  )
    return unsupported();
  return {
    query: literatureQuery(query),
    format: 'json',
    resultType: 'core',
    pageSize: String(max_results),
  };
}

const cursor = z
  .string()
  .max(256)
  .regex(/^[A-Za-z0-9+/_-]+={0,2}$/);
const pageResponse = z.object({
  hitCount: z.int().nonnegative(),
  nextCursorMark: cursor.optional(),
  request: z.object({
    queryString: z.string(),
    resultType: z.literal('core'),
    cursorMark: z.union([z.literal('*'), cursor]),
    pageSize: z.literal(5),
    sort: z.literal(''),
    synonym: z.literal(false),
  }),
  resultList: z.object({ result: z.array(z.unknown()).max(5) }),
  error: z.never().optional(),
});

// Only an authenticated original for the identical public selector can
// supply a cursor. Provider URLs and user/model-supplied strings are ignored.
export function cataloguePage(source: Artifact, query: WebSearchQuery) {
  if (
    source.kind !== 'websearch.capture' ||
    source.producer.kind !== 'assignment' ||
    source.producer.id !== source.assignment_id ||
    source.evidence_origin !== 'external_source' ||
    contractHash(source.content) !== source.sha256 ||
    query.catalog !== 'europepmc' ||
    query.topic !== 'general' ||
    query.max_results !== 5
  )
    return;
  const saved = webSearchCaptureSchema.safeParse(source.content).data;
  if (
    saved?.mode !== 'live' ||
    saved.provider !== 'europepmc' ||
    saved.evidence_origin !== 'external_source' ||
    !saved.raw_response_base64 ||
    saved.attempts?.at(-1)?.outcome !== 'HTTP 200' ||
    saved.query !== query.query ||
    !saved.request ||
    contractHash({ ...saved.request, catalog_after: null }) !==
      contractHash({ ...query, catalog_after: null })
  )
    return;
  const raw = Buffer.from(saved.raw_response_base64, 'base64');
  if (
    raw.length > WEB_SEARCH_RESPONSE_BYTES ||
    createHash('sha256').update(raw).digest('hex') !== saved.response_sha256
  )
    return;
  try {
    const page = pageResponse.parse(JSON.parse(raw.toString('utf8')));
    const rows = europePmcResults(raw);
    if (
      !page.nextCursorMark ||
      page.resultList.result.length !== query.max_results ||
      page.request.queryString !== searchParameters(query).query ||
      page.request.cursorMark === page.nextCursorMark ||
      (page.request.cursorMark !== '*') !== !!saved.request.catalog_after ||
      rows.length !== saved.result_count ||
      rows.length !== saved.results.length ||
      rows.some((row, i) => {
        const result = saved.results[i];
        return (
          result?.url !== row.url ||
          result.reference?.result_index !== i ||
          result.reference.response_sha256 !== saved.response_sha256
        );
      })
    )
      return;
    return {
      next: page.nextCursorMark,
      cursor: page.request.cursorMark,
      total: page.hitCount,
    };
  } catch {
    return;
  }
}

export async function fetchEuropePmcSearch(
  request: WebSearchQuery,
  signal: AbortSignal,
  deadlineMs: number,
  previous?: Artifact,
): Promise<FetchedBytes> {
  const url = new URL(root + 'search');
  url.search = new URLSearchParams(searchParameters(request)).toString();
  const pin = request.catalog_after;
  if (pin) {
    if (
      !previous ||
      previous.id !== pin.id ||
      previous.version !== pin.version ||
      previous.sha256 !== pin.sha256
    )
      return unsupported();
    const page = cataloguePage(previous, request);
    if (!page || page.total <= request.max_results) return unsupported();
    url.searchParams.set('cursorMark', page.next);
  }
  const response = await boundedFetch(url.href, {
    signal,
    deadlineMs,
    label: 'Europe PMC search',
    retryScope: 'europepmc:public',
    maxBytes: WEB_SEARCH_RESPONSE_BYTES,
    headers: { Accept: 'application/json' },
  });
  if (pin) {
    const page = pageResponse.safeParse(
      JSON.parse(response.raw.toString('utf8')),
    ).data;
    if (
      !page ||
      page.request.queryString !== url.searchParams.get('query') ||
      page.request.cursorMark !== url.searchParams.get('cursorMark')
    )
      throw new Error('Europe PMC returned a different catalogue page.');
  }
  return response;
}

// A filtered page, a provider error or a different echoed request is not
// evidence of zero matches. Rebuild the provider selector from public inputs.
const emptyResponse = z.strictObject({
  hitCount: z.literal(0),
  resultList: z.strictObject({ result: z.tuple([]) }),
  version: z.string().optional(),
  request: z
    .strictObject({
      queryString: z.string(),
      resultType: z.literal('core'),
      cursorMark: z.literal('*'),
      pageSize: z.number(),
      sort: z.literal(''),
      synonym: z.literal(false),
    })
    .optional(),
});
export function confirmsEmptyPage(raw: Buffer, request: WebSearchQuery) {
  if (
    raw.length > WEB_SEARCH_RESPONSE_BYTES ||
    request.catalog !== 'europepmc' ||
    request.catalog_after
  )
    return false;
  try {
    const expected = searchParameters(request);
    const { request: echo } = emptyResponse.parse(
      JSON.parse(raw.toString('utf8')),
    );
    return (
      !echo ||
      (echo.queryString === expected.query &&
        echo.pageSize === request.max_results)
    );
  } catch {
    return false;
  }
}

const envelope = z.object({
  resultList: z.object({
    result: z.array(z.unknown()).max(WEB_SEARCH_MAX_RESULTS),
  }),
});
const article = z.object({
  pmcid: z.string().regex(/^PMC[1-9]\d{0,15}$/),
  isOpenAccess: z.literal('Y'),
  inEPMC: z.literal('Y').optional(),
  title: z.string(),
  abstractText: z.string().nullish(),
  firstPublicationDate: z.unknown().optional(),
});
function plain(value: string, limit: number) {
  return value
    .slice(0, limit * 4)
    .replace(/<\/?(?:sub|sup|em|strong|i|b)>/gi, '')
    .replace(/<[^>]{1,200}>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

export function europePmcResults(raw: Buffer): Array<{
  title: string;
  url: string;
  content: string;
  published_date?: string;
}> {
  if (raw.length > WEB_SEARCH_RESPONSE_BYTES)
    throw new Error('Europe PMC response exceeds the search byte limit.');
  let data;
  try {
    data = envelope.parse(JSON.parse(raw.toString('utf8')));
  } catch {
    throw new Error('Europe PMC returned an unusable search response.');
  }
  const seen = new Set<string>();
  return data.resultList.result.flatMap((row) => {
    const parsed = article.safeParse(row);
    if (!parsed.success || seen.has(parsed.data.pmcid)) return [];
    const { pmcid, title, abstractText, firstPublicationDate } = parsed.data;
    const heading = plain(title, 400);
    if (!heading) return [];
    seen.add(pmcid);
    const date = z.iso.date().safeParse(firstPublicationDate);
    return [
      {
        title: heading,
        url: root + pmcid + '/fullTextXML',
        content: plain(abstractText ?? '', 4000) || heading,
        ...(date.success ? { published_date: date.data } : {}),
      },
    ];
  });
}
