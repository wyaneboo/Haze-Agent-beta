import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  acquireDamageEvidence,
  acquisitionRequestSchema,
  createDamageEvidenceTools,
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
  DamageEvidenceArchive,
  type DamageEvidenceAcquisition,
  damageEvidenceSource,
  damageEvidenceRequestUrl,
} from '../../app/capabilities/damage-evidence/index.js';
import type { ToolContext } from '../../app/orchestration/ports.js';

const directory = process.env.HAZE_MY_2015_DIRECTORY;
const period = { start: '2015-01-01', end: '2015-12-31' };
const population = 'my-2015-population';
const documents = [
  'my-2015-study',
  'my-2015-supplement',
  'my-2015-review',
  'my-2015-thesis',
];
const request = (source_id: string) =>
  acquisitionRequestSchema.parse({ source_id, selection: { period } });
const signal = new AbortController().signal;
const roots: string[] = [];
function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'my-2015-'));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it('uses the original Health Facts URL without appending numerical API filters', () => {
  const source = damageEvidenceSource(population);
  expect(source.kind).toBe('numerical');
  expect(damageEvidenceRequestUrl(source, request(population).selection)).toBe(
    'https://myhdw.moh.gov.my/public/documents/20186/150084/HEALTH+FACTS+2017/98041185-ce34-4877-9ea1-4d5341e43187?version=1.1&download=true',
  );
});

it('rejects changed publisher bytes instead of storing a valid-looking passage or row', async () => {
  const archive = new DamageEvidenceArchive(temporary());
  const fetch = vi.fn(() => Promise.resolve(new Response('%PDF-changed')));
  for (const id of [population, ...documents]) {
    await expect(
      acquireDamageEvidence(archive, request(id), {
        signal,
        fetch,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/integrity|SHA-256/i);
  }
  expect(fetch).toHaveBeenCalledTimes(5);
  expect(archive.listCaptures()).toEqual([]);
});

it('never falls back to the publisher when a configured directory is missing files', async () => {
  const archive = new DamageEvidenceArchive(temporary());
  const fetch = vi.fn(() => Promise.resolve(new Response('%PDF-changed')));
  await expect(
    acquireDamageEvidence(archive, request(population), {
      signal,
      fetch,
      malaysia2015Directory: temporary(),
    }),
  ).rejects.toThrow(/case.json|missing/i);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps fixed releases bound to the registry even if passed a generic document override', async () => {
  const archive = new DamageEvidenceArchive(temporary());
  const fetch = vi.fn(() => Promise.resolve(new Response('Wrong document')));
  const id = 'my-2015-study';
  await expect(
    acquireDamageEvidence(archive, request(id), {
      signal,
      fetch,
      malaysia2015Directory: temporary(),
      source: {
        ...damageEvidenceSource(id),
        parser_version: 'public-document-text.v2',
      },
    }),
  ).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  expect(archive.listCaptures()).toEqual([]);
});

// The original PDFs and local transcriptions are kept outside the source tree.
it.skipIf(!directory)(
  'retains four local passages and replays the two national releases under one request',
  async () => {
    const archiveRoot = temporary();
    const context = {
      identity: { workspace: 'test', principal: 'reader' },
      signal,
    } as ToolContext;
    const fetch = vi.fn(() =>
      Promise.reject(new Error('Unexpected network request')),
    );
    const tools = createDamageEvidenceTools({
      archiveRoot,
      fetch,
      malaysia2015Directory: directory!,
    });
    const document = tools.find(
      (tool) => tool.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL,
    )!;
    for (const id of documents) {
      const result = (await document.execute(
        request(id),
        context,
      )) as DamageEvidenceAcquisition;
      expect(result).toMatchObject({
        attempt: { http_status: null },
        capture: {
          source_id: id,
          parser_version: 'my-2015.v1',
          stage: 'acquired',
          gaps: [],
        },
      });
      expect(result.capture.excerpt?.text).toContain('Malaysia');
      expect(result.capture.excerpt?.locator).toMatch(/PDF pp?\. \d/);
    }
    const archive = new DamageEvidenceArchive(temporary());
    const options = { signal, fetch, malaysia2015Directory: directory! };
    const initial = await acquireDamageEvidence(archive, request(population), {
      ...options,
      malaysia2015Edition: 2016,
    });
    const final = await acquireDamageEvidence(
      archive,
      request(population),
      options,
    );
    expect(initial.capture.source_url).toContain('2016.pdf');
    expect(final.capture.source_url).toContain('2017/');
    expect(final.capture.request_key).toBe(initial.capture.request_key);
    expect(final.capture.raw_sha256).not.toBe(initial.capture.raw_sha256);
    expect(initial.capture.normalized_values[0]?.value).toBe(30485200);
    expect(final.capture).toMatchObject({
      stage: 'validated',
      observation_period: period,
      normalized_values: [
        {
          input: 'population',
          value: 31186100,
          unit: 'people',
          period,
          geography: { level: 'country', name: 'Malaysia' },
          transformation: { factor: 1000, original_value: 31186.1 },
        },
      ],
    });
    const numerical = tools.find(
      (tool) => tool.id === DAMAGE_DATA_ACQUIRE_TOOL,
    )!;
    expect(await numerical.execute(request(population), context)).toMatchObject(
      { capture: { capture_id: final.capture.capture_id } },
    );
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.skipIf(!directory)(
  'does not substitute the national annual count for a district or a different period',
  async () => {
    const archive = new DamageEvidenceArchive(temporary());
    for (const selection of [
      { period, state: 'Selangor', district: 'Klang' },
      { period: { start: '2015-09-01', end: '2015-09-30' } },
      { period, sex: 'female' },
    ]) {
      const input = acquisitionRequestSchema.parse({
        source_id: population,
        selection,
      });
      await expect(
        acquireDamageEvidence(archive, input, {
          signal,
          malaysia2015Directory: directory!,
        }),
      ).rejects.toThrow(/national population/);
    }
    expect(archive.listCaptures()).toEqual([]);
  },
);

it.skipIf(!directory)(
  'rejects changes to the local record even when the associated PDF still matches',
  async () => {
    const copy = temporary();
    for (const file of [
      'case.json',
      'records/02-final.json',
      'sources/moh-2017.pdf',
    ]) {
      cpSync(join(directory!, file), join(copy, file));
    }
    const file = join(copy, 'records/02-final.json');
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace('31186100', '31000000'),
    );
    await expect(
      acquireDamageEvidence(
        new DamageEvidenceArchive(temporary()),
        request(population),
        {
          signal,
          malaysia2015Directory: copy,
        },
      ),
    ).rejects.toThrow(/integrity|SHA-256/i);
  },
);
