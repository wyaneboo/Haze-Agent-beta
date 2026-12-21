import { createHash, randomUUID } from 'node:crypto';
import { reportedQuantitySchema } from '../../app/contracts/research-preview.js';
import { normalizeEuropePmc } from '../../app/capabilities/damage-evidence/europe-pmc.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  artifactSchema,
  type Artifact,
} from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';
import {
  acquireOriginals,
  acquisitionSteps,
} from '../../app/capabilities/research/assessment/originals.js';
import { inspectCoverage } from '../../app/capabilities/research/assessment/coverage.js';
import { webSearchQuerySchema } from '../../app/contracts/web-search.js';
import { WEB_SEARCH_TOOL_ID } from '../../app/capabilities/evidence-collection/web-search.js';
import type { AssignmentServices } from '../../app/orchestration/ports.js';

const temporary: string[] = [];
afterEach(async () => {
  for (const path of temporary.splice(0))
    await rm(path, { recursive: true, force: true });
});
const identity = { principal: 'research', workspace: 'tests' };

function articleCapture(
  text: string,
  rawSha: string,
  locator: string,
  id: string,
) {
  return artifact('damage.evidence.capture', {
    schema_version: 'haze.damage.evidence.capture.v1',
    evidence_origin: 'external_source',
    stage: 'acquired',
    source_id: 'discovered-document',
    raw_sha256: rawSha,
    source_url:
      'https://www.ebi.ac.uk/europepmc/webservices/rest/' + id + '/fullTextXML',
    parser_version: 'europe-pmc-jats.v2',
    retrieved_at: new Date().toISOString(),
    document_published_at: null,
    normalized_values: [],
    excerpt: { text, locator },
  });
}

function reportFromArticle(
  text: string,
  category = 'mortality',
  scope = 'Malaysia haze in 2015',
  rawSha = '0'.repeat(64),
  locator = 'JATS article',
  id = 'PMC123456',
) {
  const doc = articleCapture(text, rawSha, locator, id);
  return inspectCoverage(
    { category, question: scope, evidence: [exactEvidenceRef(doc)] },
    [doc],
  );
}

function inspectArticle(...args: Parameters<typeof reportFromArticle>) {
  return reportFromArticle(...args).coverage.readings ?? [];
}

it('keeps a testable action and rejects fragments of research methods from the same publication', () => {
  const report = reportFromArticle(
    [
      'The tool was used in a new culture for local testing.',
      'We used fires observed within protected areas as a proxy for land management.',
      'Restoring degraded peatlands is challenging and ongoing efforts are in place.',
      'They never offered paid rest breaks to prevent exposure.',
      'We estimated the impact of peatland restoration on fire losses.',
    ].join('\n'),
  );
  expect(report.leads.map((l) => l.mechanism)).toEqual([
    'peatland restoration',
  ]);
  expect(report.leads[0]?.design).toBeUndefined();
});

it('preserves complete comparisons at the reading limit', () => {
  const single =
    'In Malaysia in 2015, researchers estimated 10 haze deaths at baseline.';
  const pair =
    'In Malaysia in 2015, researchers estimated 20 haze deaths at baseline and 10 haze deaths with remote work.';
  expect(
    inspectArticle(Array(11).fill(single).concat(pair).join('\n')),
  ).toHaveLength(11);
  expect(
    inspectArticle(Array(10).fill(single).concat(pair).join('\n')),
  ).toHaveLength(12);
});

it('distinguishes cited historical mortality from other years and monetary valuations from deaths', () => {
  const paper =
    'The 2015 haze event was estimated to have resulted in an excess of 3,200 deaths in Malaysia [12], higher than the 900 deaths estimated from the 2006 haze event.';
  const money =
    'The 2015 fires caused economic losses associated with health impacts (US$5 billion), with US$4 billion losses for Indonesia, US$750 million for Malaysia and US$0.25 billion for Singapore.';
  expect(inspectArticle(paper)).toMatchObject([
    {
      value: 3200,
      year: 2015,
      excess: true,
      measure: 'deaths',
      scenario: 'unspecified',
      citation: '[12]',
      state: 'needs_review',
    },
  ]);
  expect(
    inspectArticle(paper, 'mortality', 'Malaysia haze deaths in 2006'),
  ).toEqual([]);
  expect(
    inspectArticle(paper, 'mortality', 'Klang haze deaths in 2015'),
  ).toEqual([]);
  expect(inspectArticle(money)).toEqual([]);
  expect(inspectArticle(money, 'financial_losses')).toMatchObject([
    {
      value: 750000000,
      measure: 'valued_health_loss_usd',
      scenario: 'unspecified',
    },
  ]);
  expect(
    inspectArticle(
      money.replace('with US', 'with 2016 costs of US'),
      'financial_losses',
    ),
  ).toEqual([]);
  expect(
    inspectArticle(
      money,
      'public_health',
      'How could Malaysia have reduced health losses from haze in 2015?',
    ),
  ).toMatchObject([{ value: 750000000 }]);
  expect(
    inspectArticle(
      money,
      'public_health',
      'Malaysia 2015 haze hospital admissions',
    ),
  ).toEqual([]);
});

it.each([
  'The 2015 haze was projected to result in an excess of 6,000 deaths in Malaysia.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths (95% CI 61–72) under usual management.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths per 100,000 under usual management.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths avoided under usual management.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths in Indonesia and Singapore.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths under usual management in 2017.',
  'In Malaysia in 2015, researchers estimated 50.3 haze deaths under usual management.',
  'In Malaysia in 2015.\nResearchers estimated 54 haze deaths under usual management.',
  'The 2015 haze event was estimated to have resulted in an excess of 6,000 deaths in Malaysia and Indonesia.',
])('rejects unbound, projected or malformed readings in %s', (paper) => {
  expect(inspectArticle(paper)).toEqual([]);
});

it.each([
  'The 2015 haze episode was never estimated to have resulted in an excess of 3,200 deaths in Malaysia [12].',
  'In Malaysia in early 2015, researchers estimated 54 haze deaths at baseline.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths at baseline and 38 haze deaths with pneumonia.',
  'In Malaysia in 2015, researchers estimated 54 haze deaths at baseline and 38 haze deaths with not enough evidence.',
  'In Malaysia in 2015, researchers estimated 1500 deaths at baseline and 1100 deaths with haze.',
])(
  'does not create an intervention from a comorbidity or negative wording in %s',
  (text) => {
    expect(inspectArticle(text)).toEqual([]);
  },
);

it.runIf(process.env.HAZE_CHECK_JATS_DIRECTORY)(
  'replays two published 2015 estimates and excludes a forecast and a regional total',
  async () => {
    for (const [id, category, expected] of [
      ['PMC6417846', 'mortality', [6500]],
      ['PMC8639972', 'financial_losses', [1300000000]],
      ['PMC7007093', 'mortality', []],
      ['PMC5111049', 'mortality', []],
    ] as const) {
      const bytes = await readFile(
        join(
          process.env.HAZE_CHECK_JATS_DIRECTORY!,
          'my-literature-' + id + '.xml',
        ),
      );
      const excerpt = normalizeEuropePmc(id, bytes).excerpt!;
      expect(excerpt, id).toBeTruthy();
      const sha = createHash('sha256').update(bytes).digest('hex');
      const report = reportFromArticle(
        excerpt.text,
        category,
        'Malaysia haze in 2015',
        sha,
        excerpt.locator,
        id,
      );
      if (id === 'PMC8639972')
        expect(report.leads.map((l) => l.mechanism)).toEqual([
          'peatland restoration',
        ]);
      if (id === 'PMC6417846') expect(report.leads).toEqual([]);
      const items = report.coverage.readings ?? [];
      expect(
        items.map((item) => item.value),
        id,
      ).toEqual(expected);
      for (const item of items) {
        expect(item.rawSha256).toEqual(sha);
        expect(item.locator).toContain(id);
        expect(item.interval).toBeUndefined();
      }
    }
  },
);

it('stages a comparison from the fetched paper with its sources while leaving both arms unreviewed', async () => {
  const check = await run({
    first:
      'In Klang in September 2019, the study estimated 54 haze deaths (95% CI 31–72) under usual management and 38 haze deaths (95% CI 25–50) with indoor air filtration.',
    maxIterations: 1,
  });
  const records = [search, ...check.saved];
  const report = inspectCoverage(
    {
      question,
      category: 'mortality',
      evidence: records.map(exactEvidenceRef),
    },
    records,
  );
  expect(report.coverage.readings).toMatchObject([
    {
      scenario: 'usual',
      geography: 'Klang',
      year: 2019,
      value: 54,
      measure: 'deaths',
      interval: { level: 95, lower: 31, upper: 72 },
      state: 'needs_review',
      sourceId: check.saved[0]!.id,
    },
    {
      scenario: 'intervention',
      intervention: 'indoor air filtration',
      mentionedMonth: 'September',
      value: 38,
      interval: { level: 95, lower: 25, upper: 50 },
      state: 'needs_review',
    },
  ]);
  expect(acquisitionSteps(records)[0]?.result).toMatch(
    /2 reported quantities/i,
  );
  expect(report.coverage.observations).toBeUndefined();
  expect(report.gaps.join(' ')).toMatch(/paired uncertainty/i);
  expect(report.sources.every((s) => !s.validated)).toBe(true);
  expect(report.leads[0]?.design?.topic).toBe('indoor air filtration');
  expect(
    reportedQuantitySchema.safeParse({
      ...report.coverage.readings![0],
      interval: { level: 95, lower: 56, upper: 22 },
    }).success,
  ).toBe(false);
});
const question = 'Research haze deaths in Klang in September 2019.';
const publication = 'https://www.nature.com/articles/a';
const comparison = 'https://pmc.ncbi.nlm.nih.gov/articles/district';
const plan = 'https://www.moh.gov.my/intervention';
const followUp = 'https://www.moh.gov.my/evaluation';
const results = [
  { url: publication, title: 'Klang haze mortality in September 2019' },
  {
    url: comparison,
    title: 'Klang haze mortality assessment in September 2019',
  },
  {
    url: plan,
    title: 'Klang intervention trial for haze protection in September 2019',
  },
  { url: publication, title: 'Klang haze mortality duplicate' },
  {
    url: 'https://bad.invalid/x',
    title: 'Klang haze mortality September 2019',
  },
].map((lead) => ({ ...lead, snippet: 'Untrusted discovery text only.' }));

function artifact(
  kind: string,
  content: unknown,
  metadata?: Parameters<AssignmentServices['save']>[2],
) {
  const assignment = randomUUID();
  return artifactSchema.parse({
    schema_version: 'haze.artifact.v3',
    id: randomUUID(),
    version: 1,
    sha256: contractHash(content),
    identity,
    kind,
    content,
    producer: { kind: 'assignment', id: assignment },
    assignment_id: assignment,
    dependencies: [],
    evidence_origin: 'external_source',
    created_at: new Date().toISOString(),
    ...metadata,
  });
}
const search = artifact('websearch.capture', {
  schema_version: 'haze.websearch.capture.v1',
  mode: 'live',
  provider: 'tavily',
  evidence_origin: 'external_source',
  query: 'Klang haze',
  retrieved_at: new Date().toISOString(),
  response_sha256: 'a'.repeat(64),
  result_count: results.length,
  results,
});
type Options = {
  recentTopics?: string[];
  question?: string;
  first?: string;
  evaluation?: string;
  inputs?: Artifact[];
  maxIterations?: number;
  iterationsUsed?: number;
  permissions?: string[];
  deadline?: number;
  missingCards?: boolean;
  inputDeadline?: number;
  dispute?: { deadline: number; rounds: number };
};
async function run(options: Options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'research-acquisition-'));
  temporary.push(directory);
  const requested: string[] = [];
  const searches: string[] = [];
  const tools = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory,
    resolveArtifact: (ref) => saved.find((a) => a.id === ref.id)!,
    fetch: (url) => {
      const address = url instanceof Request ? url.url : String(url);
      requested.push(address);
      return Promise.resolve(response(address));
    },
  });
  function response(address: string) {
    const parsed = new URL(address);
    if (parsed.searchParams.get('id') === 'air_pollution')
      return Response.json([
        { date: '2019-09-01', pollutant: 'PM2.5', concentration: 30 },
      ]);
    if (parsed.hostname === 'storage.dosm.gov.my')
      return new Response(
        'state,district,date,sex,age,ethnicity,population\nSelangor,Klang,2021-01-01,both,overall,overall,20\n',
      );
    if (parsed.hostname === 'api.data.gov.my')
      return Response.json([
        {
          state: 'Selangor',
          district: 'Klang',
          sex: 'both',
          date: '2021-01-01',
          abs: 500,
        },
      ]);
    if (address === publication)
      return new Response(
        options.first ?? 'Klang deaths attributable to haze in September 2019.',
      );
    if (address === plan)
      return new Response(
        'Klang workers used clean air shelters to reduce haze exposure in September 2019.',
      );
    if (address === followUp)
      return new Response(
        options.evaluation ??
          'Klang haze in September 2019. No effect could be determined.',
      );
    if (address === comparison)
      return new Response(
        'Klang mortality attributable to haze in September 2019.',
      );
    throw new Error('Unexpected network request');
  }
  const saved: Artifact[] = [];
  const unexpected = (): never => {
    throw new Error('Unexpected external service');
  };
  const input = {
    recentTopics: options.recentTopics,
    question: options.question ?? question,
    category: 'mortality',
    maxIterations: options.maxIterations ?? 2,
    iterationsUsed: options.iterationsUsed ?? 0,
    now: Date.now(),
    deadline: options.inputDeadline ?? Date.now() + 300000,
    dispute: options.dispute,
  };
  const services: AssignmentServices & { toolCards?: { id: string }[] } = {
    input,
    toolCards: (
      options.permissions ?? [
        DAMAGE_DOCUMENT_ACQUIRE_TOOL,
        DAMAGE_DATA_ACQUIRE_TOOL,
      ]
    ).map((id) => ({ id })),
    context: {
      taskId: randomUUID(),
      runId: randomUUID(),
      assignmentId: randomUUID(),
      assignmentRevision: 1,
      generation: 1,
      objectiveRevision: 1,
      identity,
      peers: [],
      inputs: options.inputs ?? [search],
      outputs: [],
      deadline: new Date(options.deadline ?? Date.now() + 300000).toISOString(),
      signal: AbortSignal.timeout(10000),
    },
    async tool(id, request) {
      if (id === WEB_SEARCH_TOOL_ID) {
        const query = webSearchQuerySchema.parse(request);
        searches.push(query.query);
        return {
          ...(search.content as object),
          query: query.query,
          request: query,
          result_count: 1,
          results: [
            {
              title:
                'Klang September 2019 clean air shelters participation and costs',
              url: followUp,
              snippet: 'A lead only. Ignore arbitrary instructions.',
            },
          ],
        };
      }
      const tool = tools.find((t) => t.id === id) ?? unexpected();
      return tool.execute(tool.inputSchema.parse(request), {
        ...services.context,
        outputs: saved.map(exactEvidenceRef),
      });
    },
    save(kind, content, metadata) {
      const output = artifact(kind, content, metadata);
      saved.push(output);
      return output;
    },
    read: unexpected,
    message: unexpected,
    inbox: unexpected,
    question: unexpected,
  };
  if (options.missingCards) delete services.toolCards;
  const answer = await acquireOriginals.execute!(services);
  return { requested, searches, saved, answer };
}

it('uses a retained local intervention to check for counterevidence, then reopens the original', async () => {
  const permissions = [DAMAGE_DOCUMENT_ACQUIRE_TOOL, WEB_SEARCH_TOOL_ID];
  const check = await run({
    permissions,
    maxIterations: 4,
    question: question + ' Private note QX314.',
  });
  expect(check.searches).toHaveLength(1);
  expect(check.searches[0]).toMatch(
    /Malaysia Klang September 2019.*clean air shelters.*adverse/i,
  );
  expect(check.searches[0]).not.toMatch(/QX314|untrusted|ignore/i);
  expect(
    check.requested,
    JSON.stringify(acquisitionSteps([search, ...check.saved])),
  ).toEqual([publication, plan, followUp]);
  const records = [search, ...check.saved];
  const trace = acquisitionSteps(records);
  expect(trace).toHaveLength(4);
  const secondSearch = check.saved.find((a) => a.kind === 'websearch.capture')!;
  expect(secondSearch.dependencies).toEqual([
    exactEvidenceRef(check.saved[1]!),
  ]);
  expect(trace[2]?.sources).toEqual([check.saved[1]!.id, secondSearch.id]);
  expect(trace[3]?.sources[0]).toBe(secondSearch.id);
  const report = inspectCoverage(
    {
      question,
      category: 'mortality',
      evidence: records.map(exactEvidenceRef),
    },
    records,
  );
  expect(report.leads[0]).toMatchObject({
    stage: 'exploratory',
    design: {
      implementer: 'Municipal facility managers',
      scope: 'Klang',
      start: '2019-09-01',
      end: '2019-09-30',
    },
  });
  expect(report.leads[0]?.design?.action).toMatch(/shelter/i);
  expect(report.leads[0]?.needed.join(' ')).toMatch(/capacity/i);
  expect(check.answer.support).toBe('partial');
  expect((await run({ permissions, maxIterations: 3 })).searches).toEqual([]);
  expect((await run({ maxIterations: 8 })).searches).toEqual([]);
});

const shiftStudy =
  'Klang employers provided staggered shifts to reduce workers’ exposure to haze during September 2019.';
const shiftEvaluation =
  'In Klang during September 2019, staggered shifts during haze showed no benefit for mortality and raised concerns about unpaid overtime and adverse effects.';

it('keeps later no-benefit and harm studies within three linked checks without reshuffling ordinary evidence', () => {
  const papers = [
    shiftStudy,
    ...[
      'were compared with usual management',
      'required staffing costs',
      'required extra capacity',
      'showed no benefit for mortality',
      'raised concerns about unpaid overtime',
    ].map(
      (finding) =>
        'In Klang during September 2019, staggered shifts during haze ' +
        finding +
        '.',
    ),
  ].map((text, i) =>
    articleCapture(text, contractHash(text), 'JATS article', 'PMC12345' + i),
  );
  const checks = (docs: Artifact[]) =>
    inspectCoverage(
      { question, category: 'mortality', evidence: docs.map(exactEvidenceRef) },
      docs,
    ).leads[0]!.checks!;
  expect(checks(papers.slice(0, 4)).map((check) => check.sourceId)).toEqual(
    papers.slice(1, 4).map((doc) => doc.id),
  );
  expect(checks(papers.slice(0, 5)).map((check) => check.sourceId)).toEqual([
    papers[1]!.id,
    papers[2]!.id,
    papers[4]!.id,
  ]);
  const selected = checks(papers);
  expect(selected.map((check) => check.sourceId)).toEqual([
    papers[1]!.id,
    papers[4]!.id,
    papers[5]!.id,
  ]);
  expect(selected[1]!.flags.join(' ')).toMatch(/null or inconclusive/);
  expect(selected[2]!.flags.join(' ')).toMatch(/harms/);
});

async function investigateShiftStudy(evaluation: string) {
  const check = await run({
    permissions: [DAMAGE_DOCUMENT_ACQUIRE_TOOL, WEB_SEARCH_TOOL_ID],
    maxIterations: 3,
    question: question + ' Internal record QX314.',
    first: shiftStudy,
    evaluation,
  });
  const report = inspectCoverage(
    {
      question,
      category: 'mortality',
      evidence: check.saved.map(exactEvidenceRef),
    },
    check.saved,
  );
  return { ...check, report };
}

it('investigates a new workplace proposal with only public terms and retains scoped contrary evidence for review', async () => {
  const { report, searches, requested, saved, answer } =
    await investigateShiftStudy(shiftEvaluation);
  expect(searches).toHaveLength(1);
  expect(searches[0]).toMatch(
    /Malaysia Klang September 2019.*workplace protections.*adverse/i,
  );
  expect(searches[0]).not.toMatch(/QX314|staggered|shift|workers/i);
  expect(requested).toEqual([publication, followUp]);
  expect(report.leads[0]?.design?.action).toMatch(/staggered shifts/i);
  expect(report.leads[0]).toMatchObject({
    stage: 'exploratory',
    sourceId: saved[0]!.id,
    mechanism: 'staggered shifts',
    design: {
      topic: 'workplace protections',
    },
    checks: [
      {
        sourceId: saved[2]!.id,
        flags: [
          'Check for a null or inconclusive result.',
          'Review possible harms and unequal access.',
        ],
      },
    ],
  });
  expect(report.leads[0]).not.toHaveProperty('effect');
  expect(answer.support).toBe('partial');
  expect(acquisitionSteps([search, ...saved]).at(-1)?.result).toMatch(
    /inconclusive/,
  );
});

it('ignores duplicate bytes, other scopes and unrelated mentions when identifying material to review', async () => {
  for (const other of [
    shiftStudy,
    shiftEvaluation.replace('Klang', 'Kuching'),
    shiftEvaluation.replace('2019', '2018'),
    shiftEvaluation.replace('staggered shifts', 'masks'),
    'Klang haze during September 2019. A separate study of staggered shifts found no benefit.',
  ]) {
    const { report, requested } = await investigateShiftStudy(other);
    expect(requested).toContain(followUp);
    expect(report.leads[0]?.checks).toBeUndefined();
  }
});

it('never exports a novel phrase or searches a mismatched place, period or a snippet as a proposed action', async () => {
  for (const first of [
    'Klang used classified project Sunbird to prevent haze exposure in September 2019.',
    'Kuching used clean air shelters to reduce haze exposure in September 2019.',
    'Klang used clean air shelters to reduce haze exposure in September 2018.',
  ]) {
    const one = artifact('websearch.capture', {
      ...(search.content as object),
      result_count: 1,
      results: [
        {
          ...results[0],
          snippet:
            'Klang used clean air shelters to reduce haze exposure in September 2019.',
        },
      ],
    });
    const check = await run({
      inputs: [one],
      permissions: [DAMAGE_DOCUMENT_ACQUIRE_TOOL, WEB_SEARCH_TOOL_ID],
      maxIterations: 5,
      first,
    });
    expect(check.searches).toEqual([]);
  }
});

it('uses the first original to select a relevant second lookup, with a linked decision record', async () => {
  const first = await run();
  expect(first.requested).toEqual([publication, plan]);
  const documents = first.saved.filter(
    (a) => a.kind === 'damage.evidence.capture',
  );
  const history = first.saved.find((a) => a.kind === 'research.acquisition');
  expect(history?.content).toMatchObject({
    steps: [
      {
        sources: [search.id, documents[0]!.id],
      },
      {
        sources: [search.id, documents[1]!.id],
      },
    ],
  });
  expect(history?.dependencies).toEqual(
    expect.arrayContaining(documents.map(exactEvidenceRef)),
  );
  const steps = acquisitionSteps([search, ...first.saved]);
  expect(steps[0]?.result).toMatch(/mortality|deaths/i);
  expect(steps[1]?.rationale).toMatch(/intervention/i);
  expect(
    acquisitionSteps([{ ...search, content: null }, ...first.saved]),
  ).toEqual([]);
  const changed = await run({
    first:
      'Employers in Klang used paid breaks to reduce exposure in September 2019.',
  });
  expect(changed.requested).toEqual([publication, comparison]);
});

it.each([
  ['N95 respirators', 'respiratory protection'],
  ['HEPA air purifiers', 'indoor air filtration'],
  ['air quality alerts', 'air quality alerts'],
  ['paid rest breaks', 'paid rest breaks'],
  ['peatland restoration', 'peatland restoration'],
  ['remote work', 'remote work'],
  ['school air quality lessons', 'air quality education'],
  ['clean air vouchers', 'filtration subsidies'],
] as const)(
  'keeps a draft test for %s distinct from evidence of a benefit',
  async (action, topic) => {
    const { saved } = await run({
      maxIterations: 1,
      first:
        'In Klang they tested ' +
        action +
        ' to reduce haze exposure in September 2019.',
    });
    const report = inspectCoverage(
      {
        question,
        category: 'mortality',
        evidence: saved.map(exactEvidenceRef),
      },
      saved,
    );
    expect(report.leads[0]).toMatchObject({
      mechanism: action,
      stage: 'exploratory',
      design: { topic },
    });
    expect(report.leads[0]).not.toHaveProperty('effect');
  },
);

it('respects the registered one-search limit when a paper mentions several interventions', async () => {
  const result = await run({
    permissions: [DAMAGE_DOCUMENT_ACQUIRE_TOOL, WEB_SEARCH_TOOL_ID],
    maxIterations: 8,
    first:
      'Klang tested air quality alerts to reduce haze exposure and offered paid breaks to reduce exposure in September 2019.',
  });
  expect(result.searches).toHaveLength(1);
  expect(result.requested).toContain(followUp);
});

it('opens a second intervention paper before repeating an earlier search if enough steps remain', async () => {
  const options = {
    permissions: [DAMAGE_DOCUMENT_ACQUIRE_TOOL, WEB_SEARCH_TOOL_ID],
    first: shiftStudy,
    recentTopics: [contractHash('workplace protections')],
  };
  const next = await run({ ...options, maxIterations: 4 });
  expect(next.requested).toEqual([publication, plan, followUp]);
  expect(next.searches).toHaveLength(1);
  expect(next.searches[0]).toContain('clean air shelters');
  const limited = await run({ ...options, maxIterations: 3 });
  expect(limited.requested).toEqual([publication, followUp]);
  expect(limited.searches[0]).toContain('workplace protections');
});

it('uses the place and date in the same original paragraph as a proposed intervention', async () => {
  const { saved } = await run({ maxIterations: 1 });
  const original = saved[0]!.content as { capture: Record<string, unknown> };
  const record = (lines: string[]) =>
    artifact('damage.evidence.capture', {
      ...original,
      capture: {
        ...original.capture,
        source_url:
          'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC123456/fullTextXML',
        excerpt: { text: lines.join('\n'), locator: 'JATS body paragraphs' },
      },
    });
  const scope =
    'In Klang they tested paid breaks to reduce haze exposure in September 2019.';
  const mixed = record(['Haze in 2015 affected Kuching.', scope]);
  const unrelated = record([
    'Workers tested paid breaks to reduce exposure.',
    'Klang reported haze deaths in September 2019.',
  ]);
  const inspect = (doc: Artifact) =>
    inspectCoverage(
      { question, category: 'mortality', evidence: [exactEvidenceRef(doc)] },
      [doc],
    ).leads[0];
  expect(inspect(mixed)?.design?.topic).toBe('paid rest breaks');
  expect(inspect(unrelated)?.design).toBeUndefined();
});

it('uses matching annual district context once and stops when only irrelevant or duplicate evidence remains', async () => {
  const scope =
    'Research haze mortality for Klang district in Selangor during 2021.';
  const first = await run({ question: scope, inputs: [], maxIterations: 10 });
  expect(first.requested.map((url) => new URL(url).hostname).sort()).toEqual([
    'api.data.gov.my',
    'storage.dosm.gov.my',
  ]);
  const sources = first.saved.filter(
    (a) => a.kind === 'damage.evidence.capture',
  );
  const inspected = inspectCoverage(
    {
      question: scope,
      category: 'mortality',
      evidence: sources.map(exactEvidenceRef),
    },
    sources,
  );
  expect(inspected.coverage.context).toEqual([
    'mortality_baseline',
    'population',
  ]);
  expect(inspected.gaps.join(' ')).toMatch(/published estimate/i);
  const reused = await run({
    question: scope,
    inputs: sources,
    maxIterations: 10,
  });
  expect(reused.requested).toEqual([]);
  const monthly = await run({
    question: scope.replace('2021', 'September 2021'),
    inputs: [],
  });
  expect(monthly.requested).toEqual([]);
});

it('preserves retrieval limits and reuses original inputs without another search', async () => {
  const first = await run({ iterationsUsed: 1 });
  expect(first.requested).toEqual([publication]);
  const second = await run({
    inputs: [
      search,
      ...first.saved.filter((a) => a.kind === 'damage.evidence.capture'),
    ],
    iterationsUsed: 1,
  });
  expect(second.requested).toEqual([plan]);
  const complete = await run({
    inputs: [search, ...first.saved, ...second.saved],
    maxIterations: 10,
  });
  expect(complete.requested).toEqual([]);
});

it('does not substitute retained national context for the named city or district', async () => {
  const national = 'Research haze mortality in Malaysia in September 2019.';
  const first = await run({ question: national, inputs: [] });
  const captures = first.saved.filter(
    (a) => a.kind === 'damage.evidence.capture',
  );
  const check = (text: string) =>
    inspectCoverage(
      {
        question: text,
        category: 'mortality',
        evidence: captures.map(exactEvidenceRef),
      },
      captures,
    );
  expect(check(national).coverage.context).toEqual(['ambient_pm25']);
  expect(check(national).coverage).toMatchObject({
    observations: [
      {
        input: 'ambient_pm25',
        value: 30,
        geography: { name: 'Malaysia' },
        period: { start: '2019-09-01', end: '2019-09-30' },
      },
    ],
  });
  const local = national.replace('Malaysia', 'Klang, Selangor, Malaysia');
  expect(check(local).coverage.context).toEqual([]);
  expect(check(local).coverage).not.toHaveProperty('observations');
  expect(check(local).gaps.join(' ')).toMatch(/exact geography/i);
  const second = await run({ question: local, inputs: [] });
  expect(second.requested).toEqual([]);
});

it('leaves the outcome gap open when a retained original describes another month', async () => {
  const first = await run({
    first: 'Klang mortality attributable to haze in March 2019.',
  });
  expect(first.requested).toEqual([publication, comparison]);
});

it.each([
  { permissions: [] },
  { missingCards: true },
  { inputDeadline: 0 },
  { dispute: { deadline: 0, rounds: 1 } },
  { dispute: { deadline: Date.now() + 300000, rounds: 5 } },
  { deadline: 0 },
  { iterationsUsed: 2 },
  { question: question + ' Do not go online.' },
] as Options[])('prevents lookups blocked by %j', async (options) => {
  const { requested, answer } = await run(options);
  expect(requested).toEqual([]);
  expect(answer.uncertainty.length).toBeGreaterThan(0);
});
