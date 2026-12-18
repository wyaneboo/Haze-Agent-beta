import { DatabaseSync } from 'node:sqlite';
import { cpus } from 'node:os';
import { ResearchLibrary } from '../app/capabilities/research/library.ts';

// The task runtime and live evidence store are deliberately absent.
const db = new DatabaseSync(':memory:');
const library = new ResearchLibrary(db);
const scope = {
  principal: 'benchmark',
  workspace: 'synthetic',
  mode: 'fixture',
};
const topics = [
  ['Telecommuting', 'working from home'],
  ['Fit test respirators', 'face coverings'],
  ['HEPA installation', 'air purifiers'],
  ['Indoor refuges', 'clean air spaces'],
  ['Stagger shifts', 'flexible hours'],
  ['Alerts for staff', 'worker warnings'],
  ['Uptake survey', 'adherence'],
  ['Respiratory screening', 'breathing'],
  ['Smaller class sizes', 'fewer pupils per group'],
  ['Employer reimbursement', 'compensating managers'],
];
const sites = [
  'Klang',
  'Shah Alam',
  'Kuching',
  'Ipoh',
  'Miri',
  'Sibu',
  'Johor Bahru',
  'George Town',
  'Kuantan',
  'Melaka',
];
const started = performance.now();
const initialRss = process.memoryUsage().rss;
db.exec('BEGIN');
for (let n = 0; n < 10000; n++) {
  const topic = n % 10;
  const site = Math.floor(n / 10) % 10;
  const episode = String(2010 + (Math.floor(n / 100) % 10));
  const population = 'cohort ' + Math.floor(n / 1000);
  library.finalise(scope, {
    objectiveId: 'objective-' + n,
    investigationId: 'run-' + n,
    kind: 'action',
    summary:
      topics[topic][0] +
      ' in ' +
      sites[site] +
      ' during haze, ' +
      episode +
      '.',
    geography: sites[site],
    population,
    episode,
    endpoint: 'workdays',
    status: 'exercise',
    synthetic: true,
    createdAt: '2026-12-17T00:00:00Z',
    sources: [
      {
        id: '682b7536-5af2-4ad6-a66e-e70b252b68cb',
        version: n + 1,
        sha256: (n + 1).toString(16).padStart(64, '0'),
      },
    ],
  });
}
db.exec('COMMIT');
const stored = performance.now();
const indexed = await library.rebuild(scope);
const ready = performance.now();
const ms = (n) => Number(n.toFixed(2));
function measure(kind, filter) {
  const times = [],
    bytes = [];
  let first = 0,
    topFive = 0;
  for (let n = 0; n < 50; n++) {
    const topic = n % 10;
    const site = (n * 7 + 3 + Math.floor(n / 10)) % sites.length;
    const query =
      kind === 'paraphrase'
        ? topics[topic][1]
        : kind === 'text'
          ? topics[topic][0]
          : 'run-' + (site * 10 + topic);
    const start = performance.now();
    const page = library.search(scope, query, {
      geography: sites[site],
      kind: filter,
    });
    times.push(performance.now() - start);
    bytes.push(Buffer.byteLength(JSON.stringify(page)));
    const rank = page.items.findIndex((item) =>
      kind === 'identifier'
        ? item.investigationId === query
        : item.summary.startsWith(topics[topic][0] + ' in '),
    );
    if (rank === 0) first++;
    if (rank >= 0 && rank < 5) topFive++;
  }
  times.sort((a, b) => a - b);
  return {
    queries: times.length,
    first,
    topFive,
    p50: ms(times[24]),
    p95: ms(times[47]),
    meanBytes: Math.round(bytes.reduce((a, b) => a + b, 0) / bytes.length),
    maxBytes: Math.max(...bytes),
  };
}
const results = {
  identifier: measure('identifier'),
  text: measure('text'),
  paraphrase: measure('paraphrase'),
  ...(process.argv.includes('--compare-kind')
    ? {
        filtered: {
          identifier: measure('identifier', 'action'),
          text: measure('text', 'action'),
          paraphrase: measure('paraphrase', 'action'),
        },
      }
    : {}),
};
console.log(
  JSON.stringify(
    {
      node: process.version,
      sqlite: process.versions.sqlite,
      cpu: cpus()[0]?.model,
      indexed,
      writeMs: ms(stored - started),
      indexMs: ms(ready - stored),
      ...results,
      initialRssMiB: ms(initialRss / 2 ** 20),
      peakRssMiB: ms(process.resourceUsage().maxRSS / 1024),
      sqliteMiB: ms(
        db
          .prepare(
            'SELECT page_count*page_size AS size FROM pragma_page_count,pragma_page_size',
          )
          .get().size /
          2 ** 20,
      ),
    },
    null,
    2,
  ),
);
db.close();
