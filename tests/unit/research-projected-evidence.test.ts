import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { artifactSchema } from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import { evidenceSha256 } from '../../app/capabilities/damage-evidence/archive.js';
import { normalizeEuropePmc } from '../../app/capabilities/damage-evidence/europe-pmc.js';
import { projectionExclusions } from '../../app/capabilities/research/assessment/projected-evidence.js';
import {
  localQuestions,
  reviewQuestion,
} from '../../app/capabilities/research/publications.js';
import {
  inspectOriginals,
  nextCheck,
} from '../../app/capabilities/research/assessment/retrieval.js';
import { inspectCoverage } from '../../app/capabilities/research/assessment/coverage.js';
import { assessResearch } from '../../app/capabilities/research/assessment.js';
import {
  screeningDecision,
  screeningRoles,
} from '../../app/capabilities/research/assessment/screening.js';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';

const question =
  'How could Malaysia have reduced deaths attributable to haze in 2015?';
const scope = { question, category: 'mortality' };
const url =
  'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC7007093/fullTextXML';
const ebi = '480d18bb6b569fcd241bc3adf096a6d22018aac1fdd433d6f442b0bb721ca120';
const archive =
  '78740340bce5f0d76e2bc816b16f429c851bf2139db1d2a04a52d7a9b7024f88';
function paper(overrides: Record<string, unknown> = {}) {
  const content = {
    capture: {
      schema_version: 'haze.damage.evidence.capture.v1',
      source_id: 'discovered-' + evidenceSha256(url).slice(0, 24),
      source_url: url,
      evidence_origin: 'external_source',
      stage: 'acquired',
      normalized_values: [],
      raw_sha256: ebi,
      parser_version: 'europe-pmc-jats.v2',
      retrieved_at: '2026-01-01T00:00:00.000Z',
      document_published_at: null,
      excerpt: {
        text: 'The scenario runs from January 2020 to December 2029.',
        locator: 'Europe PMC PMC7007093 JATS v2',
      },
      ...overrides,
    },
  };
  const assignment = randomUUID();
  return artifactSchema.parse({
    schema_version: 'haze.artifact.v3',
    id: randomUUID(),
    version: 1,
    sha256: contractHash(content),
    identity: { workspace: 'test', principal: 'researcher' },
    producer: { kind: 'assignment', id: assignment },
    assignment_id: assignment,
    kind: 'damage.evidence.capture',
    content,
    evidence_origin: 'external_source',
    created_at: new Date().toISOString(),
    dependencies: [],
  });
}

it.each(localQuestions.filter((r) => r.pmcid))(
  'keeps the primary catalogue hit for provenance without acquiring it twice ($pmcid)',
  (r) => {
    const scope = { question: reviewQuestion(r), category: r.category };
    const content = {
      schema_version: 'haze.websearch.capture.v1',
      mode: 'live',
      provider: 'europepmc',
      evidence_origin: 'external_source',
      query: 'Public discovery',
      retrieved_at: new Date().toISOString(),
      response_sha256: '1'.repeat(64),
      result_count: 1,
      results: [
        {
          title: 'Malaysia',
          snippet: 'Matched study',
          url: url.replace('PMC7007093', r.pmcid!),
        },
      ],
    };
    const input = artifactSchema.parse({
      ...paper(),
      kind: 'websearch.capture',
      content,
      sha256: contractHash(content),
    });
    const coverage = inspectOriginals(scope, [input]);
    expect(coverage.discovered).toBe(1);
    expect(
      nextCheck(scope, [input], coverage, new Set(), () => true),
    ).toBeUndefined();
    expect(
      inspectCoverage({ ...scope, evidence: [exactEvidenceRef(input)] }, [
        input,
      ]).gaps.join(' '),
    ).toContain(r.pmcid);
    const generic = { ...scope, question: r.question };
    expect(
      nextCheck(
        generic,
        [input],
        inspectOriginals(generic, [input]),
        new Set(),
        () => true,
      )?.request,
    ).toMatchObject({ discovered_url: content.results[0]!.url });
  },
);

const localCase = localQuestions.find(
  (r) => r.directory === 'HAZE_MY_2015_DIRECTORY',
)!;
const peatReview = {
  question: reviewQuestion(localCase),
  category: localCase.category,
  catalog: 'europepmc' as const,
};
const primaryReview =
  'Malaysia 2015 health losses from haze interventions peatland restoration uncertainty sensitivity analysis';
const fieldSearch =
  'Malaysia 2015 peatland restoration feasibility in Sumatra and Kalimantan';
function catalogue(query: string, pmcid: string) {
  const raw = Buffer.from(
    JSON.stringify({
      resultList: {
        result: [{ pmcid, isOpenAccess: 'Y', title: 'Restoration' }],
      },
    }),
  );
  const content = {
    schema_version: 'haze.websearch.capture.v1',
    mode: 'live',
    provider: 'europepmc',
    evidence_origin: 'external_source',
    query,
    request: {
      schema_version: 'haze.websearch.query.v1',
      catalog: 'europepmc',
      query,
      topic: 'general',
      max_results: query === fieldSearch ? 2 : 5,
    },
    raw_response_base64: raw.toString('base64'),
    response_sha256: evidenceSha256(raw),
    result_count: 1,
    retrieved_at: new Date().toISOString(),
    attempts: [{ at: new Date().toISOString(), outcome: 'HTTP 200' }],
    results: [
      {
        title: 'Restoration',
        snippet: 'Study of restoration',
        url: url.replace('PMC7007093', pmcid),
      },
    ],
  };
  return artifactSchema.parse({
    ...paper(),
    kind: 'websearch.capture',
    content,
    sha256: contractHash(content),
  });
}
it('looks for implementation evidence only after the authorised primary review and with room to read a study', () => {
  const head = catalogue(primaryReview, 'PMC8639972');
  const check = (
    inputs = [head],
    steps = 2,
    tried = new Set<string>(),
    allowed = () => true,
    scope = peatReview,
  ) =>
    nextCheck(
      scope,
      inputs,
      inspectOriginals(scope, inputs),
      tried,
      allowed,
      steps,
    );
  expect(check()).toMatchObject({
    key: 'intervention-search',
    source: { id: head.id },
    request: { query: fieldSearch, catalog: 'europepmc' },
  });
  const partial = paper({
    excerpt: { text: monetaryPassage, locator: 'JATS' },
  });
  expect(inspectOriginals(peatReview, [partial]).readings?.[0]?.value).toBe(
    750_000_000,
  );
  expect(check([head, partial])?.request).toMatchObject({ query: fieldSearch });
  const intervention = paper({
    excerpt: {
      text: 'In Malaysia in 2015, researchers evaluated peatland restoration to reduce haze.',
      locator: 'JATS',
    },
  });
  const unread = catalogue(primaryReview, 'PMC123456');
  expect(
    inspectOriginals(peatReview, [intervention]).leads[0]?.design,
  ).toBeDefined();
  expect(check([unread, intervention])?.request).toMatchObject({
    discovered_url: url.replace('PMC7007093', 'PMC123456'),
  });
  expect(check([head, intervention])?.request).toMatchObject({
    query: fieldSearch,
  });
  expect(check([head], 1)).toBeUndefined();
  expect(check([head], 2, new Set(['intervention-search']))).toBeUndefined();
  expect(check([head], 2, new Set(), () => false)).toBeUndefined();
  expect(check([{ ...head, sha256: 'b'.repeat(64) }])).toBeUndefined();
  expect(
    check([catalogue(primaryReview + ' internal note', 'PMC8639972')]),
  ).toBeUndefined();
  expect(
    check([head], 2, new Set(), () => true, {
      ...peatReview,
      question: localCase.question,
    })?.request,
  ).not.toMatchObject({ query: fieldSearch });
  expect(check([catalogue(primaryReview, 'PMC123456')])?.request).toMatchObject(
    { discovered_url: url.replace('PMC7007093', 'PMC123456') },
  );
});

const monetaryPassage =
  'The 2015 fires caused economic losses associated with health impacts (US$5 billion), with US$4 billion losses for Indonesia, US$750 million for Malaysia and US$0.25 billion for Singapore.';

it('assigns operations and behaviour only to the new restoration review, preserving replay of earlier records', () => {
  const earlier = ['epidemiology', 'statistics', 'red-team'];
  expect(screeningRoles(peatReview)).toEqual(earlier);
  const scope = {
    ...peatReview,
    fieldReview: 'peatland-implementation.v1' as const,
  };
  expect(screeningRoles(scope)).toEqual([
    'epidemiology',
    'operations',
    'behaviour',
    'statistics',
    'red-team',
  ]);
  expect(screeningRoles({ ...scope, question })).toEqual(earlier);
});

it.each([
  [
    'operations',
    'PMC11087581',
    'In Sumatra, a restoration trial used dams in canals to raise water levels and monitor subsidence.',
    /water levels.*fire risk.*exposure/i,
  ],
  [
    'behaviour',
    'PMC7749744',
    'A household survey asked smallholders about willingness to accept canal blocks in Sumatra. Farmers raised concerns about farm access and yields.',
    /willingness.*uptake.*access.*yields/i,
  ],
] as const)(
  '%s reviews only the exact original reached through the two verified searches',
  (area, code, text, finding) => {
    const context = {
      task_id: randomUUID(),
      run_id: randomUUID(),
      objective_revision: 1,
    };
    const first = { ...catalogue(primaryReview, 'PMC8639972'), ...context };
    const secondary = {
      ...catalogue(fieldSearch, code),
      ...context,
      dependencies: [exactEvidenceRef(first)],
    };
    const articleUrl = url.replace('PMC7007093', code);
    const study = {
      ...paper({
        source_url: articleUrl,
        source_id: 'discovered-' + evidenceSha256(articleUrl).slice(0, 24),
        excerpt: { text, locator: 'JATS' },
      }),
      ...context,
      producer: secondary.producer,
      assignment_id: secondary.assignment_id,
      dependencies: [exactEvidenceRef(secondary)],
    };
    const proposal = {
      ...paper(),
      ...context,
      kind: 'research.proposals' as const,
    };
    const review = (inputs: ReturnType<typeof paper>[]) => {
      const value = assessResearch(
        {
          ...peatReview,
          mode: 'live',
          now: 1,
          deadline: 10001,
          evidence: inputs.map(exactEvidenceRef),
          evidenceFingerprint: 'field',
          caseCount: 100,
          settingsRevision: 1,
          targetPercent: 10,
          tolerancePercent: 10,
          maxIterations: 10,
          fieldReview: 'peatland-implementation.v1',
        },
        undefined,
        inputs,
      );
      expect(value.candidates).toHaveLength(0);
      return screeningDecision(area, value, proposal, inputs);
    };
    const decision = review([first, secondary, study]);
    expect(decision).toMatchObject({
      state: 'needs_review',
      kind: 'deterministic',
      sources: [study.id],
    });
    expect(decision.reason).toMatch(finding);
    for (const set of [
      [first, secondary],
      [first, { ...secondary, dependencies: [] }, study],
      [first, secondary, { ...study, sha256: '2'.repeat(64) }],
      [first, secondary, { ...study, dependencies: [] }],
      [first, secondary, { ...study, run_id: randomUUID() }],
      [
        first,
        secondary,
        {
          ...study,
          producer: { kind: 'assignment' as const, id: randomUUID() },
        },
      ],
      [catalogue(primaryReview, 'PMC8639972'), secondary, study],
    ]) {
      const unverified = review(set);
      expect(unverified.sources).toHaveLength(0);
      expect(unverified.reason).not.toMatch(finding);
    }
  },
);

it('keeps field evidence traceable and separate even if it quotes a Malaysian monetary estimate', () => {
  const head = catalogue(primaryReview, 'PMC8639972');
  const field = catalogue(fieldSearch, 'PMC13233806');
  const articleUrl = url.replace('PMC7007093', 'PMC13233806');
  const study = {
    ...paper({
      source_url: articleUrl,
      source_id: 'discovered-' + evidenceSha256(articleUrl).slice(0, 24),
      excerpt: {
        text:
          'In Kalimantan we evaluated peatland rewetting with canal blocks from 2017 to 2022. ' +
          monetaryPassage,
        locator: 'JATS',
      },
    }),
    dependencies: [exactEvidenceRef(field)],
  };
  const unrelated = catalogue(fieldSearch, 'PMC123456');
  const incomplete = inspectOriginals(peatReview, [
    head,
    unrelated,
    { ...study, dependencies: [exactEvidenceRef(unrelated)] },
  ]);
  expect(incomplete.excluded?.[0]?.reason).toMatch(/could not verify/i);
  expect(incomplete.readings).toBeUndefined();
  const inputs = [head, field, study];
  const { coverage, gaps, leads } = inspectCoverage(
    { ...peatReview, evidence: inputs.map(exactEvidenceRef) },
    inputs,
  );
  expect(coverage.excluded).toHaveLength(1);
  expect(coverage.excluded?.[0]?.sourceId).toBe(study.id);
  expect(coverage.excluded?.[0]?.reason).toMatch(
    /Kalimantan.*canal blocks.*2015/i,
  );
  expect(coverage.endpointDocuments).toBe(0);
  expect(coverage.readings).toBeUndefined();
  expect(leads).toHaveLength(0);
  expect(gaps.join(' ')).toMatch(/feasibility/i);
  expect(
    nextCheck(
      peatReview,
      inputs,
      inspectOriginals(peatReview, inputs),
      new Set(),
      () => true,
      5,
    ),
  ).toBeUndefined();
});

it('excludes projected mortality when checking a monetary estimate of historical health losses', () => {
  const question = reviewQuestion(
    localQuestions.find((r) => r.directory === 'HAZE_MY_2015_DIRECTORY')!,
  );
  const result = projectionExclusions({ question, category: 'public_health' }, [
    paper(),
  ]);
  expect(result[0]?.reason).toMatch(/2020.*2029.*2015/);
});

it.each(localQuestions)('keeps the follow-up scoped to $question', (r) => {
  const question = reviewQuestion(r);
  const category = r.category;
  const year = question.includes('2015') ? 2015 : 2019;
  const unrelated =
    category === 'public_health'
      ? 'hospital admissions'
      : category === 'mortality'
        ? 'deaths'
        : 'lost workdays';
  const article = paper({
    excerpt: {
      locator: 'article',
      text:
        'In Malaysia in ' +
        year +
        ', researchers estimated 500 haze-related ' +
        unrelated +
        ' under usual management.',
    },
  });
  const report = inspectOriginals({ question, category }, [article]);
  expect(report.readings ?? []).toEqual([]);
  expect(report.endpointDocuments).toBe(0);
  const { gaps } = inspectCoverage(
    { question, category, evidence: [exactEvidenceRef(article)] },
    [article],
  );
  expect(gaps.join(' ')).not.toMatch(/illness cases|lost workdays/);
  expect(gaps.join(' ')).toContain(
    year === 2015 ? '2015 USD' : 'ambient PM2.5',
  );
});

it('identifies the pinned projections without reporting a mortality effect', () => {
  const article = paper();
  const result = projectionExclusions(scope, [article, article]);
  expect(result).toHaveLength(1);
  expect(result[0]?.sourceId).toBe(article.id);
  expect(result[0]?.reason).toMatch(
    /Marlier.*Table 1.*2020–2029.*weather.*2015/i,
  );
  expect(Object.keys(result[0]!).sort()).toEqual(['reason', 'sourceId']);
  expect(
    projectionExclusions(
      { ...scope, question: question.replace('2015', '2006') },
      [article],
    )[0]?.reason,
  ).toContain('2006');
});

it('requires a matching edition when the capture was obtained from the public archive', () => {
  const root =
    'https://pmc-oa-opendata.s3.amazonaws.com/PMC7007093.1/PMC7007093.1';
  const info = {
    download_url: root + '.xml',
    metadata_url: root + '.json',
    metadata_sha256: 'a'.repeat(64),
    pmcid_version: 'PMC7007093.1',
    license_code: 'CC BY',
  };
  const record = { raw_sha256: archive, source_version: { pmc_archive: info } };
  expect(projectionExclusions(scope, [paper(record)])).toHaveLength(1);
  expect(
    projectionExclusions(scope, [
      paper({ ...record, raw_sha256: ebi }),
      paper({
        ...record,
        source_version: {
          pmc_archive: { ...info, pmcid_version: 'PMC7007093.2' },
        },
      }),
      paper({
        ...record,
        source_version: {
          pmc_archive: {
            ...info,
            download_url: 'https://example.invalid/file.xml',
          },
        },
      }),
    ]),
  ).toEqual([]);
});

it('does not infer a projection from unverified, mismatched or synthetic documents', () => {
  const article = paper();
  expect(
    projectionExclusions(scope, [
      paper({ source_url: url.replace('7007093', '7007094') }),
      paper({ source_id: 'discovered-other' }),
      paper({ raw_sha256: '0'.repeat(64) }),
      paper({ excerpt: null }),
      paper({ evidence_origin: 'synthetic_fixture' }),
      { ...article, sha256: '0'.repeat(64) },
      { ...article, producer: { kind: 'user', id: 'researcher' } },
      { ...article, evidence_origin: 'synthetic_fixture' },
    ]),
  ).toEqual([]);
});

it.each([
  { ...scope, category: 'financial_losses' },
  { ...scope, question: question.replace('2015', '2023') },
  { ...scope, question: question.replace(' in 2015', '') },
  { ...scope, question: question.replace('Malaysia', 'Klang, Malaysia') },
  { ...scope, question: question.replace('Malaysia', 'Singapore') },
  { ...scope, question: question.replace('haze', 'ambient PM2.5') },
])('leaves unsupported objectives unchanged (%#)', (input) => {
  expect(projectionExclusions(input, [paper()])).toEqual([]);
});

const directory = process.env.HAZE_CHECK_JATS_DIRECTORY;
if (directory)
  it.each([
    ['my-literature-PMC7007093.xml', archive, 'PMC7007093.1'],
    ['my-literature-ebi-PMC7007093.xml', ebi, undefined],
  ] as const)(
    'checks the retained original %s',
    async (file, hash, version) => {
      const bytes = await readFile(join(directory, file));
      expect(evidenceSha256(bytes)).toBe(hash);
      const { excerpt } = normalizeEuropePmc('PMC7007093', bytes, version);
      expect(excerpt?.text).toContain('January 2020 to December 2029');
      expect(
        projectionExclusions(scope, [paper({ raw_sha256: hash, excerpt })]),
      ).toHaveLength(1);
    },
  );
