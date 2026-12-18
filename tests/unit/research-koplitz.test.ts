import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { artifactSchema } from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import {
  acquireDamageEvidence,
  type DamageEvidenceAcquisition,
  normalizeDamageEvidence,
} from '../../app/capabilities/damage-evidence/acquisition.js';
import { DamageEvidenceArchive } from '../../app/capabilities/damage-evidence/archive.js';
import { damageEvidenceSource } from '../../app/capabilities/damage-evidence/registry.js';
import { approvedDocumentUrl } from '../../app/capabilities/damage-evidence/tools.js';
import {
  koplitzOfflineFetch,
  koplitzReading,
  koplitzRequest,
  koplitzStudyId,
  koplitzSupplementId,
} from '../../app/capabilities/research/assessment/koplitz.js';

const documents = [
  [
    koplitzStudyId,
    'D84T6WDZ',
    2093363,
    '0cd22c1b99a635dd5887646217ae18ae6c6dfadc05e3b3941dbbbf0d4d8373aa',
  ],
  [
    koplitzSupplementId,
    'D81264QC',
    902989,
    '65aa447d194da24f0f2e1c09eb4d00fcca42a3dfa453d902d7b2d4c0641391f4',
  ],
] as const;
const repository = 'https://academiccommons.columbia.edu/doi/10.7916/';

it.each(documents)(
  'registers only the exact PDF edition and rejects substitutes for %s',
  (id, doi, size) => {
    const request = koplitzRequest(id);
    expect(request.selection.period).toEqual({
      start: '2015-01-01',
      end: '2015-12-31',
    });
    const source = damageEvidenceSource(id);
    expect(source).toMatchObject({
      kind: 'document',
      maximum_bytes: size,
      endpoint: repository + doi + '/download',
      parser_version: 'koplitz-2016.v1',
    });
    expect(approvedDocumentUrl(repository + 'unrelated/download')).toBe(false);
    for (const fake of [Buffer.from('changed'), Buffer.alloc(size)]) {
      expect(
        normalizeDamageEvidence(source, fake, request.selection),
      ).toMatchObject({
        excerpt: null,
        values: [],
        gaps: [expect.any(String)],
      });
    }
  },
);

it('rejects unknown sources and prohibits unrelated offline requests', async () => {
  expect(() => koplitzRequest('unknown')).toThrow();
  expect(koplitzReading([])).toBeUndefined();
  const offline = koplitzOfflineFetch('tmp');
  await expect(offline(repository + 'other/download')).rejects.toThrow(
    /unregistered/i,
  );
  await expect(
    offline(repository + 'D84T6WDZ/download', { signal: AbortSignal.abort() }),
  ).rejects.toThrow();
});

const originals = process.env.HAZE_KOPLITZ_2016_DIRECTORY;
if (originals)
  it('reads the original Malaysian annual attribution and only its matched supplement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'koplitz-'));
    const archive = new DamageEvidenceArchive(root);
    const assignment_id = randomUUID();
    const save = (content: DamageEvidenceAcquisition) =>
      artifactSchema.parse({
        schema_version: 'haze.artifact.v3',
        id: randomUUID(),
        version: 1,
        sha256: contractHash(content),
        identity: { workspace: 'test', principal: 'researcher' },
        assignment_id,
        producer: { kind: 'assignment', id: assignment_id },
        kind: 'damage.evidence.capture',
        content,
        evidence_origin: 'external_source',
        created_at: new Date().toISOString(),
        dependencies: [],
      });
    try {
      const pair = [];
      for (const [id, , size, sha] of documents) {
        const response = await acquireDamageEvidence(
          archive,
          koplitzRequest(id),
          {
            signal: new AbortController().signal,
            fetch: koplitzOfflineFetch(originals),
            sleep: async () => {},
          },
        );
        expect(response.capture).toMatchObject({
          source_id: id,
          raw_sha256: sha,
          raw_bytes: size,
          stage: 'acquired',
          normalized_values: [],
          gaps: [],
          document_published_at: '2016-09-19',
          observation_period: null,
        });
        expect(archive.readRaw(response.capture.raw_ref)).toHaveLength(size);
        const other = koplitzRequest(id);
        other.selection.period.start = '2015-09-01';
        expect(
          normalizeDamageEvidence(
            damageEvidenceSource(id),
            archive.readRaw(response.capture.raw_ref),
            other.selection,
          ).excerpt,
        ).toBeNull();
        pair.push(response);
      }
      const [study, supplement] = pair;
      const left = save(study!),
        right = save(supplement!);
      const reading = koplitzReading([right, left]);
      expect(reading?.locator).toContain('page 6');
      expect(reading?.supplementLocator).toContain('page 3');
      expect(reading?.population).toMatch(/over 25/i);
      expect(reading?.exposure).toMatch(/July.*October.*annual/i);
      expect(reading).toEqual({
        sourceId: left.id,
        supplementId: right.id,
        doi: '10.1088/1748-9326/11/9/094023',
        year: 2015,
        value: 6500,
        lower: 1700,
        upper: 11300,
        locator: reading!.locator,
        supplementLocator: reading!.supplementLocator,
        population: reading!.population,
        exposure: reading!.exposure,
      });
      for (const set of [
        [left],
        [right],
        [left, right, left],
        [left, { ...right, assignment_id: randomUUID() }],
        [{ ...left, evidence_origin: 'synthetic_fixture' as const }, right],
        [{ ...left, sha256: 'a'.repeat(64) }, right],
        [
          save({
            ...study!,
            capture: { ...study!.capture, document_published_at: '2015-09-01' },
          }),
          right,
        ],
        [
          save({
            ...study!,
            capture: { ...study!.capture, raw_sha256: 'b'.repeat(64) },
          }),
          right,
        ],
        [
          left,
          save({
            ...supplement!,
            capture: {
              ...supplement!.capture,
              excerpt: { ...supplement!.capture.excerpt!, text: 'all ages' },
            },
          }),
        ],
      ]) {
        expect(koplitzReading(set)).toBeUndefined();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
