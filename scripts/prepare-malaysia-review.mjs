// Run after the backend build. This creates a new local folder on each run.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  malaysia2015Manifest,
  malaysia2015Sources,
} from '../dist/capabilities/damage-evidence/malaysia-2015.js';

const archive = process.env.HAZE_MY_2015_DIRECTORY;
assert.ok(archive, 'Set HAZE_MY_2015_DIRECTORY to the original case folder.');
const local = new URL(
  '../output/research/Malaysia_Haze_2015/',
  import.meta.url,
);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const files = new Map();
const read = async (name) => readFile(new URL(name, local));
for (const pin of [
  malaysia2015Manifest,
  ...malaysia2015Sources.flatMap((s) => (s.record ? [s, s.record] : [s])),
  {
    file: 'verify.py',
    sha256: 'cb81d13d717fec046b57d5bef8f6b9419af574c4630874ca289ed39d9574356b',
  },
]) {
  const bytes = await readFile(join(archive, pin.file));
  assert.equal(digest(bytes), pin.sha256, pin.file);
  files.set(pin.file, bytes);
}
for (const file of [
  'malaysia-2015-review.json',
  'decision-template.json',
  'emissions-cross-check.json',
  'emissions-source-inventory.json',
  'emissions-2015-replay.json',
  'regional-mortality-check.json',
  'chart-resolution.json',
  'malaysia-2015-agent-replay.json',
  'population-grid-cross-check.json',
])
  files.set(file, await read(file));
for (const name of [
  'verify-peatland-charts.py',
  'verify-regional-mortality.py',
  'verify-finnpeat.py',
  'extract-finnpeat-2015.py',
])
  files.set(name, await readFile(new URL('./' + name, import.meta.url)));
const packet = JSON.parse(files.get('malaysia-2015-review.json'));
assert.equal(packet.independentDecision, null);
assert.deepEqual(packet.sources, JSON.parse(files.get('case.json')).sources);
const inventory = JSON.parse(files.get('emissions-source-inventory.json'));
assert.equal(inventory.metadata_verified, true);
assert.equal(inventory.data_verified, false);
const emissions = JSON.parse(files.get('emissions-2015-replay.json'));
assert.deepEqual(emissions.sources, inventory.sources);
assert.equal(emissions.source_doi, inventory.source_doi);
const pair = inventory.sources
  .filter((s) => s['@id'].startsWith('data/'))
  .map((s) => s['@id']);
assert.equal(pair.length, 2);
assert.deepEqual(emissions.verified_2015_files, pair);
assert.equal(emissions.data_verified, true);
const [usual, restored] = pair.map((name) => emissions.totals[name]);
assert.equal(emissions.totals.same_ordered_observations, true);
assert.equal(
  usual.ordered_observations_sha256,
  restored.ordered_observations_sha256,
);
assert.equal(usual.included_records, restored.included_records);
const bound = emissions.totals.paired_bound;
assert.equal(
  usual.included_records,
  bound.lower_records + bound.higher_records + bound.unchanged_records,
);
const printed = JSON.parse(files.get('emissions-cross-check.json')).sources;
for (const role of ['study', 'thesis']) {
  assert.equal(
    printed[role].sha256,
    digest(files.get('sources/' + role + '.pdf')),
  );
  assert.deepEqual(bound.printed_Tg, [
    printed[role].baseline_Tg,
    printed[role].restoration_Tg,
  ]);
}
assert.equal(bound.below_printed_minimum, true);
assert.ok(Number(bound.maximum_decrease_Tg) < Number(bound.printed_minimum_Tg));
const regional = JSON.parse(files.get('regional-mortality-check.json'));
assert.equal(regional.case, packet.case);
assert.equal(regional.scope, 'regional');
assert.equal(regional.malaysia_input_revision_verified, false);
assert.equal(regional.eligible_for_ranking, false);
assert.equal(regional.approved, false);
for (const role of ['study', 'thesis', 'supplement']) {
  const pin = regional.sources[role];
  assert.equal(pin.file, 'sources/' + role + '.pdf');
  assert.equal(pin.sha256, digest(files.get(pin.file)));
}
for (const key of ['simulation', 'emissions_approximation']) {
  const result = regional.restoration[key];
  assert.equal(
    result.baseline,
    regional.weather_sensitivity.every_15_16_days.fire_attributable,
  );
  assert.equal(result.avoided, result.baseline - result.after);
}
const replay = JSON.parse(files.get('malaysia-2015-agent-replay.json'));
const chart = JSON.parse(files.get('chart-resolution.json'));
assert.equal(chart.case, packet.case);
assert.equal(chart.manifest_sha256, malaysia2015Manifest.sha256);
assert.equal(chart.status, 'review_required');
assert.equal(chart.confirmed_revision, false);
assert.equal(chart.paired_uncertainty, false);
assert.equal(replay.expertDecision, null);
assert.deepEqual(
  replay.results.map((result) => [result.current, result.comparison.edition]),
  [
    [false, 2016],
    [true, 2017],
  ],
);
assert.equal(
  replay.results[1].revisionComparison.previous_id,
  replay.results[0].investigation,
);
for (const { comparison, sources } of replay.results) {
  const reading = comparison.precision;
  assert.equal(reading.method, 'chart-resolution.v1');
  assert.equal(reading.rangeOverlap, chart.overlap_usd_million !== null);
  for (const role of ['study', 'thesis']) {
    const pin = chart.sources[role];
    assert.equal(pin.file, 'sources/' + role + '.pdf');
    assert.equal(pin.sha256, digest(files.get(pin.file)));
    assert.equal(reading[role].segment, chart.measurements[role].segment_px);
    assert.equal(reading[role].scale, chart.measurements[role].axis_span_px);
  }
  assert.equal(
    Number(reading.lowerPercent.toFixed(6)),
    chart.study_reduction_percent.low,
  );
  assert.equal(
    Number(reading.upperPercent.toFixed(6)),
    chart.study_reduction_percent.high,
  );
  for (const role of [
    'study',
    'supplement',
    'review',
    'thesis',
    'population',
  ]) {
    const name = role === 'population' ? 'moh-' + comparison.edition : role;
    const source = sources.find(({ id }) => id === comparison.sourceIds[role]);
    assert.equal(
      source?.rawHash,
      digest(files.get('sources/' + name + '.pdf')),
      name,
    );
  }
}
const grid = JSON.parse(files.get('population-grid-cross-check.json'));
assert.equal(grid.case, packet.case);
assert.equal(grid.status, 'review_required');
for (const source of Object.values(grid.sources))
  assert.equal(digest(files.get(source.file)), source.sha256, source.file);
const template = JSON.parse(files.get('decision-template.json'));
assert.equal(template.expert.name, '');
assert.equal(template.expert.independent, false);
assert.equal(template.national.verdict, '');
assert.equal(template.per_resident.verdict, '');
assert.equal(template.edition, 2017);
assert.equal(template.sha256.manifest, malaysia2015Manifest.sha256);

const link = (file, label) =>
  '<a href="' +
  file +
  '" target="_blank" rel="noopener noreferrer">' +
  label +
  '</a>';
const links = [
  ['sources/study.pdf#page=2', 'Study, p. 2 · Malaysian baseline'],
  [
    'sources/study.pdf#page=6',
    'Study, p. 6 · Figure 5 and the Malaysian segment',
  ],
  [
    'sources/supplement.pdf#page=4',
    'Supplement, pp. 4–5 · assumptions and regional results',
  ],
  ['sources/review.pdf#page=3', 'Journal review, pp. 3–5, 14–18 and 24'],
  [
    'sources/thesis.pdf#page=140',
    'Earlier thesis, PDF pp. 140, 144 and 150–151',
  ],
  ['sources/moh-2016.pdf#page=2', 'Health Facts 2016, p. 2 · estimate'],
  ['records/01-estimate.json', 'Estimated population record'],
  ['sources/moh-2017.pdf#page=2', 'Health Facts 2017, p. 2 · final release'],
  ['records/02-final.json', 'Final population record'],
  [
    'malaysia-2015-agent-replay.json',
    'Scripted case replay and changes between editions',
  ],
  ['emissions-cross-check.json', 'Regional emissions cross-check'],
  [
    'emissions-2015-replay.json',
    '2015 emissions totals and geographic coverage',
  ],
  [
    'sources/thesis.pdf#page=203',
    'Thesis, Table A.2 · sensitivity to weather updates',
  ],
  [
    'regional-mortality-check.json',
    'Regional mortality calculations and limitations',
  ],
  [
    'chart-resolution.json',
    'Figure 5 and the thesis chart, including sensitivity to rounding',
  ],
  ['emissions-source-inventory.json', 'Emissions archive inventory and scope'],
  [
    'sources/study.pdf#page=7',
    'Study, p. 7 · population weighting in equations 1 and 2',
  ],
  ['sources/study.pdf#page=10', 'Study, p. 10 · reference 97'],
  [
    'population-grid-cross-check.json',
    'Population Count and Population Density records',
  ],
  ['case.json', 'Case manifest, sources and credits'],
  ['SHA256SUMS.txt', 'File checksums'],
];
const position = '<details>';
const html = (await read('review-form.html')).toString('utf8');
assert.ok(html.includes(position));
files.set(
  'review-form.html',
  html.replace(
    position,
    '<details open><summary>Originals for this review</summary><p class="note">Use the 2017 release for this decision. The earlier release changes the per-resident calculation only. PDF page numbers count from the cover.</p><ul>' +
      links
        .map(([file, label]) => '<li>' + link(file, label) + '</li>')
        .join('') +
      '</ul></details>' +
      position,
  ),
);
files.set(
  'README.txt',
  [
    'Malaysia · 2015 haze and prior peatland restoration',
    'Open review-form.html locally. No decision has been made. The form works offline.',
    'Review the national estimate and the separate per-resident calculation using the final 2017 population release. The regional emissions discrepancy is documented separately.',
    'The scripted replay compares both releases. The emissions inventory verifies metadata. The separate emissions replay lists the original files checked.',
    'The same geographic filter on both raw files cannot explain the published masses. Please check the input version, dates, gridding and unrounded simulation totals. This affects the regional check only.',
    'For regional mortality, run python verify-regional-mortality.py . with PyMuPDF installed. The optional earlier paper is linked from the calculation record and is separate from the six originals.',
    'Raw emissions are outside this packet. With the linked supporting and data ZIPs, run python verify-finnpeat.py --metadata SUPPORTING.zip --archive DATA.zip to check both 2015 files. The two scenarios belong to a single release.',
    'The form downloads a new decision JSON. Keep it separate from the blank decision template. Only share it with the reviewer’s consent.',
    'The application cannot authenticate identity or independence. No field authority follows from a decision.',
    'To verify the original data with Python and PyMuPDF, run python verify.py --check-pdfs in this directory.',
    'To measure both figures and compare them with chart-resolution.json, run python verify-peatland-charts.py .',
    'Pixel and rounding checks cannot determine whether the underlying national estimate changed or establish paired uncertainty.',
    'SHA256SUMS.txt lists all other files in this folder. See case.json for the original source links and credits.',
  ].join('\n') + '\n',
);
files.set(
  'SHA256SUMS.txt',
  [...files]
    .map(([file, bytes]) => digest(bytes) + '  ' + file + '\n')
    .join(''),
);
const parent = resolve(import.meta.dirname, '../.state/research-review');
await mkdir(parent, { recursive: true });
const target = await mkdtemp(join(parent, 'Malaysia_Haze_2015-'));
for (const [file, bytes] of files) {
  const output = join(target, file);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, bytes, { flag: 'wx' });
}
console.log(target);
