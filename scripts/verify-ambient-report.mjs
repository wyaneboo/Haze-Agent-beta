import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import {
  ambientReport,
  ambientReportUrl,
  ambientReportSize,
} from '../app/capabilities/research/assessment/ambient-report.ts';

// Explicit network verification, separate from the offline unit suite.
const cache = new URL('../tmp/pdfs/CREAMY.pdf', import.meta.url);
const retained = existsSync(cache);
async function acquire() {
  if (retained) {
    assert.equal((await stat(cache)).size, ambientReportSize);
    return readFile(cache);
  }
  const response = await fetch(ambientReportUrl, {
    signal: AbortSignal.timeout(30000),
    redirect: 'error',
  });
  assert.equal(response.status, 200);
  const bytes = new Uint8Array(ambientReportSize);
  let offset = 0;
  for await (const chunk of response.body) {
    assert(offset + chunk.length <= bytes.length, 'Unrecognised document size');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes.subarray(0, offset);
}
const bytes = await acquire();
const report = ambientReport(bytes);
assert(report, 'Public PDF changed or could not be decoded');
// Read independently from the rendered tables. Differences are hand checked.
const reference = [
  [
    'mortality',
    28707,
    [
      [2005, 16471, 12236],
      [2021, 8280, 20427],
    ],
  ],
  [
    'sick_leave',
    14000330,
    [
      [2005, 6756786, 7243544],
      [2021, 3452897, 10547433],
    ],
  ],
  ['asthma_adults', 9017, [[2005, 2367, 6650]]],
  ['asthma_children', 6655, [[2005, 1749, 4906]]],
  [
    'disability',
    92498,
    [
      [2005, 59737, 32761],
      [2021, 19932, 72566],
    ],
  ],
];
assert.equal(report.rows.length, reference.length);
for (const [endpoint, baseline, pairs] of reference) {
  const row = report.rows.find((r) => r.endpoint === endpoint);
  assert.equal(row.baseline.value, baseline);
  assert.equal(row.scenarios.length, pairs.length);
  for (const [year, residual, avoided] of pairs) {
    const scenario = row.scenarios.find((s) => s.year === year);
    assert.equal(scenario.residual.value, residual);
    assert.equal(scenario.avoided, avoided);
    assert.equal(scenario.residual.value + scenario.avoided, baseline);
    assert(
      Math.abs(scenario.reductionPercent - (1 - residual / baseline) * 100) <
        1e-8,
    );
  }
}
if (!retained) {
  await mkdir(new URL('.', cache), { recursive: true });
  await writeFile(cache, bytes, { flag: 'wx' });
}
bytes[0] ^= 1;
assert.equal(ambientReport(bytes), undefined);
console.log(JSON.stringify(report, null, 2));
