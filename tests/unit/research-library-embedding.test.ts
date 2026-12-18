import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ResearchLibrary } from '../../app/capabilities/research/library.js';
import {
  embed,
  model,
} from '../../app/capabilities/research/library/embedding.js';

const scope = {
  principal: 'analyst',
  workspace: 'memory',
  mode: 'live',
} as const;
let db: DatabaseSync;
let library: ResearchLibrary;

beforeEach(() => {
  db = new DatabaseSync(':memory:');
  library = new ResearchLibrary(db);
});
afterEach(() => db.close());

function save(id: string, summary: string) {
  library.finalise(scope, {
    objectiveId: 'review',
    investigationId: id,
    kind: 'action',
    status: 'gap',
    synthetic: false,
    createdAt: '2026-12-01T00:00:00Z',
    summary,
  });
}

it.each([
  [
    'Reduce classroom occupancy',
    'Increase classroom occupancy',
    'Kurangkan bilangan murid setiap kelas',
  ],
  [
    'Mengecilkan saiz kelas',
    'Menambah saiz kelas',
    'Limit students per classroom',
  ],
  [
    'Repayments to business owners',
    'Wage compensation for employees',
    'Pampasan kepada majikan',
  ],
  ['Bayaran balik kepada majikan', 'Pampasan pekerja', 'Refunds for employers'],
  [
    'Medical screening for respiratory illness',
    'School attendance monitoring',
    'Saringan penyakit pernafasan',
  ],
  [
    'Public health prevention programme',
    'Household spending',
    'Kesihatan awam',
  ],
  [
    'Asthma hospitalisations',
    'Asthma outpatient care',
    'Kemasukan ke hospital akibat asma',
  ],
  [
    'Lawatan ke jabatan kecemasan',
    'Kemasukan pesakit dalam',
    'Emergency department visits',
  ],
  ['Premature fatalities', 'Morbidity rates', 'Kematian pramatang'],
  ['Absence on sick leave', 'Flexible scheduling', 'Cuti sakit'],
  [
    'Remote shifts for outdoor staff',
    'Changes to employee hours',
    'Pekerja bekerja dari rumah',
  ],
  [
    'Penjadualan semula syif pekerja',
    'Rehat bergaji untuk pekerja',
    'Adjust employee shift times',
  ],
  [
    'Wage-protected rest periods',
    'Compensation for sick leave',
    'Waktu rehat berbayar',
  ],
  ['Pemasangan penapis udara', 'Pelitup muka', 'Indoor air cleaners'],
  ['Haze advisory for residents', 'Wildfire control', 'Amaran jerebu'],
  ['Particulate matter PM₂.₅', 'Smoke exposure', 'Zarah halus'],
] as const)(
  'retrieves %s ahead of %s for a cross-language query',
  async (summary, distractor, query) => {
    save('relevant', summary);
    save('alternative', distractor);
    await library.rebuild(scope);
    const hit = library.search(scope, query).items[0];
    expect(hit?.investigationId).toBe('relevant');
    expect(hit?.reasons).toContain('embedding');
  },
);

it.each([
  ['Classified cargo', 'Saiz kelas'],
  ['Respiratory screening', 'Screen brightness'],
  ['Outdoor worker shifts', 'Share prices'],
  ['Kemasukan ke universiti', 'Hospital admissions'],
  ['University admissions', 'Kemasukan ke hospital'],
  ['Penapis air minuman', 'Air purifiers'],
  ['Managers meeting', 'Bayaran balik'],
  ['A smaller household group', 'Classroom occupancy'],
])('keeps unrelated meanings separate for %s and %s', async (entry, query) => {
  save('distractor', entry);
  await library.rebuild(scope);
  // A shared spelling (for example Malay "air" and English "air") can
  // legitimately match full-text search. It must not add semantic support.
  expect(
    library
      .search(scope, query)
      .items.some((hit) => hit.reasons.includes('embedding')),
  ).toBe(false);
});

it('replaces an earlier model without hiding exact text or reviving withdrawn findings', async () => {
  save('schedule', 'Changing shift times');
  save('withdrawn', 'Adjusting work hours');
  await library.rebuild(scope);
  library.withdraw(scope, 'withdrawn', 'Evidence replaced.');
  // A v1 posting has a different meaning at the same numeric dimension.
  // Relabelling it alone must not yield a match after the upgrade.
  db.exec(`
    UPDATE research_library_v1 SET model='haze-concepts-v1';
    UPDATE library_vectors_v1 SET dimension=0;
  `);
  const reopened = new ResearchLibrary(db);
  expect(reopened.search(scope, 'shift')).toMatchObject({
    degraded: true,
    items: [{ investigationId: 'schedule', reasons: ['text'] }],
  });
  expect(reopened.search(scope, 'waktu kerja anjal').items).toEqual([]);
  expect(await reopened.rebuild(scope, { limit: 1 })).toBe(1);
  expect(reopened.search(scope, 'waktu kerja anjal').degraded).toBe(true);
  expect(await reopened.rebuild(scope)).toBe(1);
  expect(reopened.search(scope, 'waktu kerja anjal')).toMatchObject({
    degraded: false,
    items: [{ investigationId: 'schedule', reasons: ['embedding'] }],
  });
  expect(
    reopened.search(scope, 'waktu kerja anjal', { includeStale: true }).items,
  ).toHaveLength(2);
  expect(await reopened.rebuild(scope)).toBe(0);
  expect(model).not.toBe('haze-concepts-v1');
});

it('keeps sparse vectors normalised, bounded and insensitive to repeated mentions', () => {
  const text = 'Kesihatan awam, asma dan kematian';
  const vector = embed(text);
  expect(vector.length).toBeGreaterThan(1);
  expect(vector.reduce((sum, v) => sum + v.weight ** 2, 0)).toBeCloseTo(1);
  expect(embed((text + ' ').repeat(20))).toEqual(vector);
  expect(embed('x'.repeat(16384) + ' workdays')).toEqual([]);
});
