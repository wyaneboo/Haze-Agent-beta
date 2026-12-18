import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { artifactSchema } from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import {
  approvedDocumentUrl,
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
  damageEvidenceArchiveForIdentity,
} from '../../app/capabilities/damage-evidence/tools.js';
import type { DamageEvidenceAcquisition } from '../../app/capabilities/damage-evidence/acquisition.js';

const endpoint = 'https://www.ebi.ac.uk/europepmc/webservices/rest/';
const url = endpoint + 'PMC9614245/fullTextXML';
const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const root of temporary.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function setup(
  response: Response,
  pin = url,
  oa?: {
    serve: (address: string, index: number) => Response;
    open?: boolean;
    mode?: 'fixture' | 'replay';
    controller?: AbortController;
    budgetMs?: number;
  },
) {
  const root = mkdtempSync(join(tmpdir(), 'pmc-original-'));
  temporary.push(root);
  const identity = { principal: 'research', workspace: 'tests' };
  const fetched: string[] = [];
  const tool = createDamageEvidenceTools({
    mode: oa?.mode ?? 'live',
    archiveRoot: root,
    fetch: (value, options) => {
      fetched.push(value instanceof Request ? value.url : String(value));
      expect(options?.redirect).toBe('manual');
      return Promise.resolve(
        oa ? oa.serve(fetched.at(-1)!, fetched.length - 1) : response.clone(),
      );
    },
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  const raw = Buffer.from(
    JSON.stringify({
      resultList: {
        result: [
          {
            pmcid: 'PMC9614245',
            isOpenAccess: oa?.open === false ? 'N' : 'Y',
            inEPMC: 'Y',
            title: 'An untrusted lead',
          },
        ],
      },
    }),
  );
  const response_sha256 = createHash('sha256').update(raw).digest('hex');
  const content = {
    schema_version: 'haze.websearch.capture.v1',
    ...(oa
      ? {
          mode: 'live',
          evidence_origin: 'external_source',
          provider: 'europepmc',
          retrieved_at: new Date().toISOString(),
          result_count: 1,
          query: 'Malaysia haze',
          request: {
            schema_version: 'haze.websearch.query.v1',
            catalog: 'europepmc',
            query: 'Malaysia haze',
            max_results: 5,
          },
          response_sha256,
          raw_response_base64: raw.toString('base64'),
        }
      : {}),
    results: [
      {
        url: pin,
        title: 'An untrusted lead',
        snippet: 'Not an original.',
        ...(oa ? { reference: { response_sha256, result_index: 0 } } : {}),
      },
    ],
  };
  const input = artifactSchema.parse({
    schema_version: 'haze.artifact.v3',
    id: randomUUID(),
    version: 1,
    sha256: contractHash(content),
    identity,
    kind: 'websearch.capture',
    content,
    producer: { kind: 'assignment', id: randomUUID() },
    dependencies: [],
    evidence_origin: 'external_source',
    created_at: new Date().toISOString(),
  });
  const read = (address = url) =>
    tool.execute(
      {
        source_id: 'discovered-document',
        discovered_url: address,
        selection: { period: { start: '2015-09-01', end: '2015-09-30' } },
      },
      {
        taskId: randomUUID(),
        runId: randomUUID(),
        assignmentId: randomUUID(),
        assignmentRevision: 1,
        objectiveRevision: 1,
        generation: 1,
        identity,
        signal: (oa?.controller ?? new AbortController()).signal,
        deadline: new Date(Date.now() + (oa?.budgetMs ?? 45000)).toISOString(),
        inputs: [input],
        outputs: [],
        peers: [],
      },
    ) as Promise<DamageEvidenceAcquisition>;
  return {
    read,
    fetched,
    archive: damageEvidenceArchiveForIdentity(root, identity),
  };
}

const xml = (body: string) =>
  new Response(body, { headers: { 'content-type': 'application/xml' } });

const archiveHost = 'https://pmc-oa-opendata.s3.amazonaws.com/';
const prefix =
  archiveHost + '?list-type=2&prefix=PMC9614245.&delimiter=%2F&max-keys=2';
const key = 'PMC9614245.1/PMC9614245.1';
const sourceXml =
  '<article><front><article-meta><article-id pub-id-type="pmcid">PMC9614245</article-id><article-id pub-id-type="pmcid-ver">PMC9614245.1</article-id></article-meta></front><body><p>Original study.</p></body></article>';
const versionList =
  '<ListBucketResult><Prefix>PMC9614245.</Prefix><KeyCount>1</KeyCount><IsTruncated>false</IsTruncated><CommonPrefixes><Prefix>PMC9614245.1/</Prefix></CommonPrefixes></ListBucketResult>';
function metadata(body: string) {
  return JSON.stringify({
    pmcid: 'PMC9614245',
    version: 1,
    is_pmc_openaccess: true,
    is_retracted: false,
    license_code: 'CC BY',
    xml_url:
      's3://pmc-oa-opendata/' +
      key +
      '.xml?md5=' +
      createHash('md5').update(body).digest('hex'),
  });
}

// Advance both wall time and native abort timers while the simulated network
// responds. A delayed timer callback must not make expired bytes admissible.
function timedArticle(
  delays: readonly number[],
  budgetMs: number,
  fireTimers = true,
  primary: number | Error = 503,
) {
  vi.useFakeTimers({ toFake: ['Date'] });
  const timers: { at: number; controller: AbortController }[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    timers.push({ at: Date.now() + ms, controller });
    return controller.signal;
  });
  return setup(xml(''), url, {
    budgetMs,
    serve: (_, i) => {
      vi.setSystemTime(Date.now() + delays[i]!);
      if (fireTimers)
        for (const timer of timers)
          if (timer.at <= Date.now())
            timer.controller.abort(
              new DOMException(
                'https://invalid.example/?credential=private',
                'TimeoutError',
              ),
            );
      if (!i) {
        if (primary instanceof Error) throw primary;
        return new Response(sourceXml, { status: primary });
      }
      return [
        xml(versionList),
        new Response(metadata(sourceXml)),
        xml(sourceXml),
      ][i - 1]!;
    },
  });
}

it('gives an eligible public archive time to verify the original after a slow primary service', async () => {
  const { read, fetched, archive } = timedArticle(
    [24000, 10000, 10000, 15000],
    90000,
  );
  const { capture } = await read();
  expect(fetched).toEqual([
    url,
    prefix,
    archiveHost + key + '.json',
    archiveHost + key + '.xml',
  ]);
  expect(capture.source_url).toBe(url);
  expect(capture.source_version.pmc_archive).toMatchObject({
    pmcid_version: 'PMC9614245.1',
    original_http_status: 503,
    metadata_sha256: createHash('sha256')
      .update(metadata(sourceXml))
      .digest('hex'),
  });
  expect(archive.readRaw(capture.raw_ref).toString()).toBe(sourceXml);
});

it('uses the verified archive when the primary returns after 27 seconds despite a delayed timer', async () => {
  const { read } = timedArticle([28000, 3000, 3000, 14000], 90000, false, 200);
  const { capture } = await read();
  expect(capture.source_version.pmc_archive?.pmcid_version).toBe(
    'PMC9614245.1',
  );
});

it('accepts an archive retry after the primary timer aborts a stream with AbortError', async () => {
  const { read } = timedArticle(
    [28000, 2000, 2000, 2000],
    90000,
    true,
    new DOMException('Stream closed', 'AbortError'),
  );
  const { capture } = await read();
  expect(capture.source_version.pmc_archive?.pmcid_version).toBe(
    'PMC9614245.1',
  );
});

it('sanitizes socket timeout details and records which archive operation failed', async () => {
  const { read, archive } = setup(xml(''), url, {
    serve: (_, i) => {
      if (!i) return new Response(null, { status: 503 });
      throw Object.assign(
        new Error('request https://invalid.example/?token=private'),
        { code: 'ETIMEDOUT' },
      );
    },
  });
  await expect(read()).rejects.toThrow(/version list/i);
  expect(archive.attempts()[0]?.error).not.toMatch(/token|private|https|[?]/);
});

it.each([
  ['Europe PMC', [91000], 90000],
  ['version list', [5000, 24000], 28000],
  ['metadata', [1000, 5000, 39000], 40000],
  ['XML', [1000, 12000, 14000, 21000], 90000],
] as const)(
  'retains only a bounded timeout stage for %s and rejects late bytes',
  async (stage, delays, budget) => {
    const { read, fetched, archive } = timedArticle(delays, budget);
    await expect(read()).rejects.toThrow(new RegExp(stage, 'i'));
    expect(fetched).toHaveLength(delays.length);
    const [attempt] = archive.attempts();
    expect(attempt?.status).toBe('failed');
    expect(attempt?.error).toMatch(new RegExp(stage, 'i'));
    expect(attempt?.error).not.toMatch(/credential|private|https|[?]/);
    expect(archive.listCaptures()).toEqual([]);
  },
);

it('rejects a response after the assignment deadline even if the timeout callback is delayed', async () => {
  const { read, archive } = timedArticle(
    [2000, 2000, 2000, 6000],
    10000,
    false,
  );
  await expect(read()).rejects.toThrow(/XML/i);
  expect(archive.listCaptures()).toEqual([]);
});

it('retains the verified NCBI version and actual URL separately from the Europe PMC pin', async () => {
  const { read, fetched, archive } = setup(xml(''), url, {
    serve: (_, i) =>
      [
        new Response(null, { status: 503 }),
        xml(versionList),
        new Response(metadata(sourceXml)),
        xml(sourceXml),
        xml(sourceXml),
      ][i]!,
  });
  const { capture } = await read();
  expect(fetched).toEqual([
    url,
    prefix,
    archiveHost + key + '.json',
    archiveHost + key + '.xml',
  ]);
  expect(approvedDocumentUrl(archiveHost + key + '.xml')).toBe(false);
  expect(capture).toMatchObject({
    source_url: url,
    redirect_chain: [],
    stage: 'acquired',
    raw_sha256: createHash('sha256').update(sourceXml).digest('hex'),
    source_version: {
      pmc_archive: {
        download_url: archiveHost + key + '.xml',
        pmcid_version: 'PMC9614245.1',
        license_code: 'CC BY',
        metadata_url: archiveHost + key + '.json',
        metadata_sha256: createHash('sha256')
          .update(metadata(sourceXml))
          .digest('hex'),
      },
    },
  });
  expect(archive.readRaw(capture.raw_ref).toString()).toBe(sourceXml);
  expect(capture.excerpt?.locator).toContain('PMC9614245.1');
  const direct = await read();
  expect(direct.capture.capture_id).not.toBe(capture.capture_id);
  expect(direct.capture.source_version).not.toHaveProperty('pmc_archive');
});

it.each([403, 404, 429])(
  'does not use the archive on HTTP %i',
  async (status) => {
    const { read, fetched } = setup(xml(''), url, {
      serve: () => new Response(null, { status }),
    });
    await expect(read()).rejects.toThrow('Source HTTP');
    expect(fetched).toEqual([url]);
  },
);

it.each([
  { open: false },
  { mode: 'fixture' as const },
  { mode: 'replay' as const },
])('needs an open-access live grant (%#)', async (options) => {
  const { read, fetched } = setup(xml(''), url, {
    ...options,
    serve: () => new Response(null, { status: 503 }),
  });
  await expect(read()).rejects.toThrow('503');
  expect(fetched).toEqual([url]);
});

it('stops at the first cancellation even with a transient response', async () => {
  const controller = new AbortController();
  const { read, fetched } = setup(xml(''), url, {
    controller,
    serve: () => {
      controller.abort();
      return new Response(null, { status: 503 });
    },
  });
  await expect(read()).rejects.toThrow();
  expect(fetched).toEqual([url]);
});

it('cancels before any later archive requests and never accepts a cancelled response', async () => {
  const controller = new AbortController();
  const { read, fetched, archive } = setup(xml(''), url, {
    controller,
    serve: (_, i) => {
      if (!i) throw new DOMException('Delayed server', 'TimeoutError');
      controller.abort();
      return xml(versionList);
    },
  });
  await expect(read()).rejects.toThrow();
  expect(fetched).toEqual([url, prefix]);
  expect(archive.listCaptures()).toEqual([]);
});

it.each([
  Response.redirect(archiveHost + key + '.xml', 302),
  xml(versionList.replace('<KeyCount>1', '<KeyCount>2')),
  xml(versionList.replace('false', 'true')),
  xml(versionList.replace('PMC9614245.1', 'PMC123.1')),
  xml('x'.repeat(4097)),
])(
  'declines redirects, ambiguity or an oversized archive listing (%#)',
  async (response) => {
    const { read, fetched } = setup(xml(''), url, {
      serve: (_, i) => (i ? response : new Response(null, { status: 503 })),
    });
    await expect(read()).rejects.toThrow(/redirect|archive|bound/i);
    expect(fetched).toEqual([url, prefix]);
  },
);

it.each([
  metadata(sourceXml).replace('"is_retracted":false', '"is_retracted":true'),
  metadata(sourceXml).replace(
    '"is_pmc_openaccess":true',
    '"is_pmc_openaccess":false',
  ),
  metadata(sourceXml).replace('CC BY', 'unknown'),
  metadata(sourceXml).replace(
    's3://pmc-oa-opendata',
    'https://example.invalid',
  ),
])(
  'rejects an ineligible archive manifest before fetching the body (%#)',
  async (manifest) => {
    const { read, fetched } = setup(xml(''), url, {
      serve: (_, i) =>
        [
          new Response(null, { status: 503 }),
          xml(versionList),
          new Response(manifest),
        ][i]!,
    });
    await expect(read()).rejects.toThrow(/metadata/i);
    expect(fetched).toEqual([url, prefix, archiveHost + key + '.json']);
  },
);

it('rejects a changed original even if the article ID and version match', async () => {
  const { read, archive } = setup(xml(''), url, {
    serve: (_, i) =>
      [
        new Response(null, { status: 503 }),
        xml(versionList),
        new Response(metadata(sourceXml)),
        xml(sourceXml + ' '),
      ][i]!,
  });
  await expect(read()).rejects.toThrow(/checksum/i);
  expect(archive.listCaptures()).toEqual([]);
});

it.each([
  sourceXml.replace('PMC9614245.1', 'PMC9614245.2'),
  sourceXml.replace('PMC9614245', 'PMC1'),
  sourceXml.replace(/<article-id.+<\/article-id>/, ''),
])(
  'rejects missing or mismatched archive article identity (%#)',
  async (body) => {
    const { read, fetched, archive } = setup(xml(''), url, {
      serve: (_, i) =>
        [
          new Response(null, { status: 502 }),
          xml(versionList),
          new Response(metadata(body)),
          xml(body),
        ][i]!,
    });
    await expect(read()).rejects.toThrow(/archive|article/i);
    expect(fetched).toHaveLength(4);
    expect(archive.listCaptures()).toEqual([]);
  },
);

it('keeps a Malaysian health result even when early intervention paragraphs fill the excerpt', async () => {
  const body =
    '<p>Study of interventions and mitigation. ' +
    'Summary. '.repeat(230) +
    '</p>';
  const passage =
    'In Malaysia in 2015, researchers estimated 310 haze deaths under usual management.';
  const { read } = setup(
    xml(
      '<article><body>' +
        body.repeat(26) +
        '<p>' +
        passage +
        '</p></body></article>',
    ),
  );
  const { capture } = await read();
  expect(capture.excerpt?.text).toContain(passage);
  expect(capture.excerpt?.locator).toMatch(/body paragraph numbers 27/);
  expect(capture.excerpt?.text).toContain('Study of interventions');
  expect(capture.excerpt?.text.length).toBeLessThanOrEqual(12000);
});

it('retains the exact XML and bounded, traceable intervention passages as unreviewed evidence', async () => {
  const source = `<?xml version="1.0"?>
    <!DOCTYPE article PUBLIC "-//NLM//DTD JATS 1.3//EN" "JATS-archivearticle1-3.dtd">
    <article><front><article-meta>
      <article-id pub-id-type="pmc">9614245</article-id>
      <title-group><article-title>Haze &amp; PM<sub>2.5</sub></article-title></title-group>
      <contrib-group>${'Author metadata '.repeat(1000)}</contrib-group>
      <abstract><p>Deaths in Malaysia during September 2015.</p></abstract>
    </article-meta></front>
    <body><sec><p>${'General introduction. '.repeat(800)}</p>
      <p>Researchers tested <bold>indoor filtration</bold> to reduce haze exposure.</p>
      <p>Households were offered N95 respirators during haze.</p>
      <graphic href="https://example.invalid/offsite"/>
    </sec></body>
    <back><ref-list><p>Other article</p></ref-list></back></article>`;
  const { read, fetched, archive } = setup(xml(source));
  const { capture } = await read();
  expect(fetched).toEqual([url]);
  expect(capture).toMatchObject({
    source_url: url,
    stage: 'acquired',
    parser_version: 'europe-pmc-jats.v2',
    normalized_values: [],
    gaps: [],
    raw_sha256: createHash('sha256').update(source).digest('hex'),
  });
  expect(capture.excerpt?.locator).toContain('PMC9614245');
  expect(capture.excerpt?.locator).toMatch(/body.*2/);
  expect(capture.excerpt?.text.length).toBeLessThanOrEqual(12000);
  expect(capture.excerpt?.text).toContain('Haze & PM2.5');
  expect(capture.excerpt?.text).toContain('Deaths in Malaysia');
  expect(capture.excerpt?.text).toContain('tested indoor filtration to reduce');
  expect(capture.excerpt?.text).toContain('offered N95 respirators');
  expect(capture.excerpt?.text).not.toMatch(/metadata|Other article|offsite/);
  expect(archive.capture(capture.capture_id)).toEqual(capture);
  expect(archive.readRaw(capture.raw_ref).toString()).toBe(source);
  expect((await read()).unchanged).toBe(true);
});

it('only allows a canonical fullTextXML URL pinned by the search assignment', async () => {
  expect(approvedDocumentUrl(url)).toBe(true);
  for (const bad of [
    endpoint + 'search?query=haze',
    endpoint + 'PMC9614245/references',
    endpoint + 'PMC12x/fullTextXML',
    endpoint + 'PMC9614245/../PMC9614245/fullTextXML',
    endpoint + 'PMC9614245/%66ullTextXML',
    url + '?foo=1',
    url + '#section',
    url + '/',
    url.replace('https:', 'http:'),
    url.replace('www.', 'evil@www.'),
    url.replace('.uk/', '.uk:444/'),
    url.replace('.uk/', '.uk.invalid/'),
  ])
    expect(approvedDocumentUrl(bad)).toBe(false);
  const { read, fetched } = setup(xml(''), endpoint + 'PMC3/fullTextXML');
  await expect(read()).rejects.toThrow(/exact document URL/i);
  expect(fetched).toEqual([]);
});

it.each([
  endpoint + 'search',
  endpoint + 'PMC2/fullTextXML',
  'https://example.invalid/',
])('rejects redirection from the pinned article to %s', async (location) => {
  const { read, fetched } = setup(Response.redirect(location, 302));
  await expect(read()).rejects.toThrow(/redirect/i);
  expect(fetched).toEqual([url]);
});

it.each([
  '<html><body><p>Access denied.</p></body></html>',
  '<article><front><abstract>Metadata only</abstract></front></article>',
  '<article><body><sec><p>  </p></sec></body></article>',
  '<article><body><p>Truncated text.</p>',
  '<article><front><article-meta><article-id pub-id-type="pmcid">PMC123</article-id></article-meta></front><body><p>Wrong article.</p></body></article>',
  '<!DOCTYPE article [<!ENTITY external SYSTEM "https://example.invalid/">]><article><body><p>&external;</p></body></article>',
  '<article><body><p>&external;</p></body></article>',
])('keeps unusable XML as an evidence gap (%#)', async (body) => {
  const { read, fetched } = setup(xml(body));
  const { capture } = await read();
  expect(capture.excerpt).toBeNull();
  expect(capture.normalized_values).toEqual([]);
  expect(capture.gaps.join(' ')).toMatch(/Europe PMC/);
  expect(fetched).toEqual([url]);
});
