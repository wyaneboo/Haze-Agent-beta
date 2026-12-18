// Re-open the exact public XML editions used for the reading checks.
// This exercise never writes to an evidence store or creates a decision.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { normalizeEuropePmc } from '../app/capabilities/damage-evidence/europe-pmc.ts';
import { reportedQuantities } from '../dist/capabilities/research/assessment/readings.js';
import {
  koplitzSources,
  koplitzExcerpt,
  koplitzRequest,
} from '../dist/capabilities/research/assessment/koplitz.js';

const records = [
  [
    'PMC6417846',
    '7ad50c7d915919891c3f6225b6041afe24d1efa3dabbc292d15d2be85c35b1b4',
    'mortality',
    [6500],
  ],
  [
    'PMC8639972',
    'a7d21c63bc72830c7d9ca0f4d23b11506845bef81efa88971d3e5993472f248c',
    'financial_losses',
    [1300000000],
  ],
  [
    'PMC7007093',
    '78740340bce5f0d76e2bc816b16f429c851bf2139db1d2a04a52d7a9b7024f88',
    'mortality',
    [],
  ],
  [
    'PMC5111049',
    '1a6a121463429112aa1f5abdff037cbc40253017bf289bfcc26a566abbc608c9',
    'mortality',
    [],
  ],
];
const base = new URL('../tmp/', import.meta.url);
const path = new URL(
  '../output/research/malaysia-catalog-discovery.json',
  import.meta.url,
);
const trace = JSON.parse(await readFile(path, 'utf8'));
assert.equal(trace.baseline, null);
assert.equal(trace.scientificallyQualified, false);
assert.match(trace.answer, /Would peatland restoration reduce deaths/);
assert.ok(trace.next.some((question) => question.includes('2015')));
await mkdir(base, { recursive: true });

async function bytesFor(file, url, hash) {
  let bytes;
  try {
    bytes = await readFile(file);
  } catch (error) {
    if (error.code !== 'ENOENT' || !process.argv.includes('--fetch'))
      throw error;
  }
  const cached = !!bytes;
  if (!cached) {
    const response = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
    });
    assert.equal(response.status, 200);
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      assert.ok(size <= 8 * 1024 * 1024, 'Oversized article');
      chunks.push(chunk);
    }
    bytes = Buffer.concat(chunks);
  }
  assert.equal(
    createHash('sha256').update(bytes).digest('hex'),
    hash,
    'Changed article at ' + url,
  );
  if (!cached) await writeFile(file, bytes, { flag: 'wx' });
  return bytes;
}
async function article(id, hash) {
  const version = id + '.1';
  const origin =
    'https://pmc-oa-opendata.s3.amazonaws.com/' +
    version +
    '/' +
    version +
    '.xml';
  const bytes = await bytesFor(
    new URL('my-literature-' + id + '.xml', base),
    origin,
    hash,
  );
  const { excerpt } = normalizeEuropePmc(id, bytes, version);
  assert.ok(excerpt, 'Missing article or wrong edition for ' + id);
  return { bytes, origin, version, excerpt };
}
for (const [id, hash, category, values] of records) {
  const { origin, version, excerpt } = await article(id, hash);
  const retained = trace.originals.find((source) => source.sha256 === hash);
  if (values.length) {
    assert.equal(retained?.archive.download_url, origin);
    assert.equal(excerpt.locator, retained.locator);
  }
  const readings = reportedQuantities(
    { question: 'Malaysia haze in 2015', category },
    retained?.artifact ?? id,
    { raw_sha256: hash, excerpt },
  );
  assert.deepEqual(
    readings.map((item) => item.value),
    values,
  );
  for (const reading of readings) {
    assert.equal(reading.state, 'needs_review');
    assert.equal(reading.interval, undefined);
    if (reading.measure === 'deaths')
      assert.deepEqual(trace.coverage.readings, [reading]);
  }
  console.log(
    version,
    values.length
      ? 'reproduced a reported figure for review'
      : 'no matching historical figure',
  );
}
if (process.argv.includes('--primary')) {
  const receipt = JSON.parse(
    await readFile(
      new URL(
        '../output/research/malaysia-mortality-primary-check.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const { coverage, sources, baseline, qualified } = receipt.followUp;
  const study = coverage.primaryStudy;
  assert.equal(study.state, 'needs_review');
  assert.equal(baseline, null);
  assert.equal(qualified, false);
  assert.equal(receipt.link.source.id, study.citationSourceId);
  const citation = coverage.readings.find(
    (r) =>
      r.sourceId === study.citationSourceId &&
      r.citation === '[23]' &&
      r.excess,
  );
  assert.equal(citation.value, study.value);
  for (const [i, source] of koplitzSources.entries()) {
    const bytes = await bytesFor(
      new URL(source.file, base),
      source.url,
      source.sha256,
    );
    const actual = koplitzExcerpt(
      source,
      bytes,
      koplitzRequest(source.id).selection,
    );
    assert.ok(actual);
    const capture = sources.find(
      (r) => r.id === (i === 0 ? study.sourceId : study.supplementId),
    );
    assert.equal(capture.source, source.url);
    assert.equal(capture.hash, source.sha256);
    assert.equal(
      actual.locator,
      i === 0 ? study.locator : study.supplementLocator,
    );
    const reading = JSON.parse(actual.text);
    for (const key of i === 0
      ? ['doi', 'year', 'value', 'lower', 'upper']
      : ['doi', 'population', 'exposure']) {
      assert.equal(reading[key], study[key], key);
    }
    console.log(
      source.file,
      'matched retained page, hash and reported details',
    );
  }
}
if (process.argv.includes('--regional')) {
  const { inspectCoverage } =
    await import('../dist/capabilities/research/assessment/coverage.js');
  const { contractHash } = await import('../dist/contracts/json.js');
  const { followUp, regional, regionalAnswer } = JSON.parse(
    await readFile(
      new URL(
        '../output/research/malaysia-regional-chain.json',
        import.meta.url,
      ),
      'utf8',
    ),
  );
  const scope = { question: regional.question, category: 'mortality' };
  assert.equal(scope.question, followUp.question);
  assert.equal(
    scope.question,
    'How could Malaysia have reduced deaths attributable to haze in 2015? Verify the historical episode and assess feasible interventions.',
  );
  const target =
    'Malaysia 2015 deaths attributable to haze interventions peatland restoration effectiveness uptake costs adverse effects null results';
  const first = followUp.sources.find((s) => s.source === target);
  assert.ok(
    first &&
      followUp.checks.some(
        (c) =>
          c.sources.includes(first.id) && /^0 search results\./.test(c.result),
      ),
  );
  const [search, ...papers] = regional.sources;
  assert.equal(search.source, target + ' regional full text');
  assert.equal(papers.length, 3);
  assert.equal(new Set(regional.sources.map((s) => s.id)).size, 4);
  const editions = [
    [
      'PMC9477317',
      '10.1371/journal.pone.0274433',
      'cbbbeffa5643074b4ee0465b2a2f530b9513e17ede37016ec2ef6da546d8e720',
    ],
    ['PMC7007093', '10.1029/2019GH000191'],
    ['PMC8639972', '10.1038/s41467-021-27353-x'],
  ];
  const documents = new Map();
  for (const [id, doi, pinned] of editions) {
    const hash = pinned ?? records.find(([pmc]) => pmc === id)[1];
    const url =
      'https://www.ebi.ac.uk/europepmc/webservices/rest/' + id + '/fullTextXML';
    const paper = papers.find((s) => s.source === url);
    assert.equal(paper?.hash, hash, id + ' retained article hash');
    const { bytes, origin, version, excerpt } = await article(id, hash);
    assert.equal(paper.archive.download_url, origin);
    assert.equal(paper.archive.pmcid_version, version);
    assert.ok(
      bytes.includes('<article-id pub-id-type="doi">' + doi + '</article-id>'),
    );
    if (id === 'PMC7007093')
      assert.match(
        bytes.toString('utf8'),
        /<label>Table 1<\/label><caption>.{1,250}future mortality for Indonesia, Malaysia, and Singapore, from January 2020 to December 2029/,
      );
    const check = regional.checks.find(
      (c) => c.action === 'Check the original publication for ' + id,
    );
    assert.deepEqual(check?.sources, [search.id, paper.id]);

    // Reparse only the XMLs. The receipt lacks full task envelopes, so
    // these local hashes describe this replay, never the original task.
    const content = {
      schema_version: 'haze.damage.evidence.capture.v1',
      source_id:
        'discovered-' +
        createHash('sha256').update(url).digest('hex').slice(0, 24),
      source_url: url,
      source_version: { pmc_archive: paper.archive },
      parser_version: 'europe-pmc-jats.v2',
      raw_sha256: hash,
      evidence_origin: 'external_source',
      retrieved_at: new Date().toISOString(),
      document_published_at: null,
      stage: 'acquired',
      normalized_values: [],
      excerpt,
    };
    assert.deepEqual(reportedQuantities(scope, paper.id, content), []);
    documents.set(id, {
      id: paper.id,
      version: paper.version,
      kind: 'damage.evidence.capture',
      producer: { kind: 'assignment' },
      evidence_origin: 'external_source',
      sha256: contractHash(content),
      content,
    });
  }
  const replay = [...documents.values()];
  const evidence = replay.map(({ id, version, sha256 }) => ({
    id,
    version,
    sha256,
  }));
  const { coverage, gaps, leads } = inspectCoverage(
    { ...scope, evidence },
    replay,
  );
  assert.equal(regional.baseline, null);
  assert.equal(regional.qualified, false);
  assert.equal(coverage.endpointDocuments, 0);
  assert.equal(coverage.readings, undefined);
  assert.equal(coverage.documents, papers.length);
  assert.deepEqual(regional.coverage, {
    ...coverage,
    discovered: papers.length,
  });
  assert.deepEqual(regional.gaps, gaps);
  assert.equal(coverage.excluded.length, 1);
  const [excluded] = coverage.excluded;
  assert.equal(excluded.sourceId, documents.get('PMC7007093').id);
  assert.match(excluded.reason, /Marlier.*Table 1.*2020–2029.*weather.*2015/);
  assert.ok(
    regional.checks.some(
      (c) =>
        c.sources.includes(excluded.sourceId) && c.result === excluded.reason,
    ),
  );
  assert.ok(regionalAnswer.includes(excluded.reason));
  assert.match(regionalAnswer, /Effects remain unverified/);
  assert.deepEqual(
    leads.map((l) => [l.sourceId, l.stage, l.mechanism]),
    [[documents.get('PMC8639972').id, 'exploratory', 'peatland restoration']],
  );
  assert.deepEqual(
    regional.questions,
    leads.map((l) => l.question),
  );
  console.log(
    'Regional replay passed. Three papers checked, 2020–2029 projection excluded, no matched 2015 mortality effect.',
  );
}
console.log('Public article replay passed. Scientific review remains open.');
