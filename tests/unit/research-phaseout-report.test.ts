import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  acquisitionRequestSchema,
  damageEvidenceSource,
  normalizeDamageEvidence,
} from '../../app/capabilities/damage-evidence/index.js';

// Sheet 1, AI177:AK177. Cross-checked against the authors' EDMOND deposit
// (doi:10.17617/3.T7XAXH) independently of the PMC supplementary file order.
const workbooks = [
  ['ref', 6, 73405, 20804.3, 13830.4, 28699],
  ['noFFQ', 5, 73324, 18734.8, 12289.8, 26231.8],
  ['noFFH', 4, 73094, 16592.9, 10660, 23639.3],
  ['noFF', 3, 70744, 12088, 7246.3, 18191.6],
] as const;

function normalize(scenario: string, bytes: Uint8Array) {
  const request = acquisitionRequestSchema.parse({
    source_id: 'bmj-2019-' + scenario,
    selection: { period: { start: '2019-01-01', end: '2019-12-31' } },
  });
  return normalizeDamageEvidence(
    damageEvidenceSource(request.source_id),
    bytes,
    request.selection,
  );
}

const originals = process.env.HAZE_BMJ_2019_DIRECTORY;
for (const [scenario, number, size, value, lower, upper] of workbooks) {
  const filename = 'lelj077784.ww' + number + '.xlsx';
  it(
    'rejects substituted ' +
      scenario +
      ' evidence even at the original byte length',
    () => {
      const source = damageEvidenceSource('bmj-2019-' + scenario);
      expect(source).toMatchObject({
        kind: 'document',
        endpoint:
          'https://pmc-oa-opendata.s3.amazonaws.com/PMC10686100.1/' + filename,
        parser_version: 'bmj-2019.v1',
      });
      for (const bytes of [new Uint8Array(size), Buffer.from('changed')]) {
        const result = normalize(scenario, bytes);
        expect(result.excerpt).toBeNull();
        expect(result.values).toEqual([]);
        expect(result.gaps).toHaveLength(1);
      }
    },
  );

  if (originals) {
    it(
      'extracts the Malaysia PM2.5 interval from the original ' +
        scenario +
        ' workbook',
      async () => {
        const bytes = await readFile(join(originals, filename));
        const result = normalize(scenario, bytes);
        expect(result.gaps).toEqual([]);
        expect(result.values).toEqual([]);
        expect(result.excerpt?.locator).toContain('AI177:AK177');
        expect(JSON.parse(result.excerpt!.text)).toEqual({
          scenario,
          value,
          lower,
          upper,
          locator: result.excerpt!.locator,
        });
        expect(
          normalize(scenario === 'ref' ? 'noFF' : 'ref', bytes).excerpt,
        ).toBeNull();
        bytes[bytes.length - 1] = 1;
        expect(normalize(scenario, bytes).excerpt).toBeNull();
      },
    );
  }
}
