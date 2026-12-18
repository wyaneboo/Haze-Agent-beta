import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { z } from 'zod';
import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import {
  evidenceRequestKey,
  evidenceSha256,
} from '../../damage-evidence/archive.js';
import {
  acquisitionRequestSchema,
  type AcquisitionSelection,
} from '../../damage-evidence/contracts.js';

export const koplitzStudyId = 'koplitz-2016-study';
export const koplitzSupplementId = 'koplitz-2016-supplement';
export const koplitzPeriod = Object.freeze({
  start: '2015-01-01',
  end: '2015-12-31',
});
export const koplitzPublished = '2016-09-19';
export const koplitzParser = 'koplitz-2016.v1';
export const koplitzDoi = '10.1088/1748-9326/11/9/094023';
export const koplitzHost = 'academiccommons.columbia.edu';
const root = 'https://' + koplitzHost + '/doi/10.7916/';
// Columbia record 10.7916/D8SQ90Q7, linked by DataCite to the journal DOI.
// The publication date is printed on page 1 of the article. The supplement
// belongs to the same publication. Its repository deposit date is separate.
export const koplitzSources = Object.freeze([
  Object.freeze({
    id: koplitzStudyId,
    url: root + 'D84T6WDZ/download',
    file: 'koplitz-2016-columbia.pdf',
    size: 2093363,
    sha256: '0cd22c1b99a635dd5887646217ae18ae6c6dfadc05e3b3941dbbbf0d4d8373aa',
    locator:
      'Koplitz et al., Environmental Research Letters 11 (2016) 094023, PDF page 6, section 3.4, Malaysia 2015 and 95% confidence interval. Publication date on page 1.',
  }),
  Object.freeze({
    id: koplitzSupplementId,
    url: root + 'D81264QC/download',
    file: 'koplitz-2016-supplement.pdf',
    size: 902989,
    sha256: '65aa447d194da24f0f2e1c09eb4d00fcca42a3dfa453d902d7b2d4c0641391f4',
    locator:
      'Koplitz et al. (2016), supplement PDF page 3, section 2, lines 43–70. Exposure window and annualization, population and mortality model.',
  }),
] as const);

export function koplitzRequest(sourceId: string) {
  if (!koplitzSources.some((source) => source.id === sourceId))
    throw new Error('Unknown Koplitz source.');
  return acquisitionRequestSchema.parse({
    source_id: sourceId,
    selection: { period: koplitzPeriod },
  });
}

type Source = (typeof koplitzSources)[number];
const estimate = Object.freeze({
  year: 2015,
  value: 6500,
  lower: 1700,
  upper: 11300,
});
const scope = Object.freeze({
  population: 'Malaysia, adults over 25 years of age, all-cause mortality.',
  exposure:
    'July–October 2015 population-weighted fire smoke PM2.5, converted to annual average exposure.',
});

function pinned(source: Source, bytes: Uint8Array) {
  return (
    bytes.byteLength === source.size && evidenceSha256(bytes) === source.sha256
  );
}

/** Offline replay from the two exact institutional downloads, never a network resolver. */
export function koplitzOfflineFetch(directory: string): typeof fetch {
  return async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const signal =
      init?.signal ?? (input instanceof Request ? input.signal : undefined);
    signal?.throwIfAborted();
    const source = koplitzSources.find((s) => s.url === url);
    if (
      !source ||
      (init?.method ?? (input instanceof Request ? input.method : 'GET')) !==
        'GET'
    )
      throw new Error('Unregistered offline Koplitz request.');
    if (!directory.trim()) throw new Error('Missing local Koplitz directory.');
    const handle = await open(join(directory, source.file), 'r').catch(() => {
      throw new Error('Missing or unreadable Koplitz PDF ' + source.file + '.');
    });
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size !== source.size)
        throw new Error('Koplitz PDF size mismatch.');
      const bytes = Buffer.alloc(source.size);
      let offset = 0;
      while (offset < bytes.length) {
        signal?.throwIfAborted();
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (!bytesRead) throw new Error('Incomplete Koplitz PDF.');
        offset += bytesRead;
      }
      signal?.throwIfAborted();
      if (!pinned(source, bytes))
        throw new Error('Koplitz PDF integrity check failed.');
      return new Response(bytes, {
        headers: {
          'content-type': 'application/pdf',
          'content-length': String(source.size),
        },
      });
    } finally {
      await handle.close();
    }
  };
}

// Both editions use FlateDecode. Only read the known text runs in article
// page 6 (object 245) and supplement page 3 (object 20), after SHA-256.
function readPage(source: Source, bytes: Uint8Array) {
  const study = source.id === koplitzStudyId;
  const start = study ? 866568 : 10899;
  const stream = inflateSync(
    bytes.subarray(start, start + (study ? 110637 : 6615)),
    { maxOutputLength: study ? 368083 : 30364 },
  );
  const page = stream.subarray(0, study ? 4500 : 30364).toString('latin1');
  return Array.from(page.matchAll(/\(((?:\\.|[^()\\])*)\)/g), (m) => m[1])
    .join('')
    .replace(/\\([()])/g, '$1')
    .replace(/\s+/g, '');
}

function reading(source: Source) {
  const common = {
    doi: koplitzDoi,
    published: koplitzPublished,
    country: 'Malaysia',
  };
  const fields =
    source.id === koplitzStudyId
      ? {
          ...estimate,
          measure: 'Modeled excess deaths attributable to smoke',
          interval: '95% confidence interval',
        }
      : {
          ...scope,
          baseline:
            '2013 Global Burden of Disease age structure and baseline mortality rates',
        };
  return {
    text: JSON.stringify({ ...common, ...fields }),
    locator: source.locator,
  };
}

export function koplitzExcerpt(
  source: Source,
  bytes: Uint8Array,
  selection: AcquisitionSelection,
) {
  if (
    !pinned(source, bytes) ||
    contractHash(selection) !==
      contractHash(koplitzRequest(source.id).selection)
  )
    return;
  const text = readPage(source, bytes);
  if (source.id === koplitzStudyId) {
    // 0x96 is the en dash in the published confidence intervals.
    const row =
      /For(2015),weestimatetheseexcessdeathstobe:[\d()\x96]+inIndonesia,(\d+)\((\d+)\x96(\d+)\)inMalaysia,/.exec(
        text,
      );
    if (
      !row ||
      !text.includes('with95%') ||
      [estimate.year, estimate.value, estimate.lower, estimate.upper].some(
        (v, i) => Number(row[i + 1]) !== v,
      )
    )
      return;
  } else if (
    !text.includes('annualbaselineall-causemortality') ||
    !text.includes('GlobalBurdenofDiseasefor2013') ||
    !text.includes(
      'July-Octoberaveragepopulation-weightedsmokePM2.5exposurestoannualaveragevalues',
    ) ||
    !text.includes('populationover25yearsofage')
  )
    return;
  return reading(source);
}

const envelope = z.object({ source_id: z.string() }).passthrough();
function matching(source: Source, artifacts: readonly Artifact[]) {
  const candidates = artifacts.flatMap((a) => {
    if (a.kind !== 'damage.evidence.capture') return [];
    const result = z
      .union([
        envelope,
        z.object({ capture: envelope }).transform((v) => v.capture),
      ])
      .safeParse(a.content);
    return result.data?.source_id === source.id
      ? [{ a, record: result.data }]
      : [];
  });
  const match = candidates[0];
  if (!match || candidates.length !== 1) return;
  const { a, record } = match;
  if (
    a.producer.kind !== 'assignment' ||
    !a.assignment_id ||
    a.evidence_origin !== 'external_source' ||
    contractHash(a.content) !== a.sha256
  )
    return;
  const request = koplitzRequest(source.id);
  const request_key = evidenceRequestKey(request);
  const capture_id = evidenceSha256(
    JSON.stringify({
      request_key,
      raw_sha256: source.sha256,
      parser_version: koplitzParser,
    }),
  );
  const expected = reading(source);
  const checked = z
    .object({
      schema_version: z.literal('haze.damage.evidence.capture.v1'),
      evidence_origin: z.literal('external_source'),
      parser_version: z.literal(koplitzParser),
      source_url: z.literal(source.url),
      raw_sha256: z.literal(source.sha256),
      raw_bytes: z.literal(source.size),
      raw_ref: z.literal('sha256:' + source.sha256),
      capture_id: z.literal(capture_id),
      request_key: z.literal(request_key),
      request: acquisitionRequestSchema,
      document_published_at: z.literal(koplitzPublished),
      observation_period: z.null(),
      retrieved_at: z.iso.datetime(),
      stage: z.literal('acquired'),
      gaps: z.tuple([]),
      normalized_values: z.tuple([]),
      redirect_chain: z.tuple([]),
      excerpt: z.strictObject({
        text: z.literal(expected.text),
        locator: z.literal(expected.locator),
      }),
    })
    .safeParse(record);
  if (
    !checked.success ||
    evidenceRequestKey(checked.data.request) !== request_key ||
    Date.parse(checked.data.retrieved_at) < Date.parse(koplitzPublished)
  )
    return;
  return a;
}

/** A reported annual attribution only. No inference of effectiveness or applicability. */
export function koplitzReading(artifacts: readonly Artifact[]) {
  const [study, supplement] = koplitzSources;
  const primary = matching(study, artifacts),
    methods = matching(supplement, artifacts);
  if (
    !primary ||
    !methods ||
    primary.id === methods.id ||
    primary.assignment_id !== methods.assignment_id ||
    primary.identity.workspace !== methods.identity.workspace ||
    primary.identity.principal !== methods.identity.principal ||
    primary.task_id !== methods.task_id ||
    primary.run_id !== methods.run_id
  )
    return;
  return {
    sourceId: primary.id,
    supplementId: methods.id,
    ...estimate,
    locator: study.locator,
    supplementLocator: supplement.locator,
    ...scope,
    doi: koplitzDoi,
  };
}
