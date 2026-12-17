import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  ResearchLibrary,
  type LibraryEntry,
} from '../../app/capabilities/research/library.js';

const scope = {
  principal: 'analyst',
  workspace: 'local',
  mode: 'live',
} as const;
const others = [
  { ...scope, workspace: 'team' },
  { ...scope, principal: 'reviewer' },
  { ...scope, mode: 'fixture' as const },
];
const ref = {
  id: '53cc3a32-671d-4443-8ab0-ffb5219cf15c',
  version: 1,
  sha256: 'a'.repeat(64),
};
const revised = { ...ref, version: 2, sha256: 'b'.repeat(64) };
const action: LibraryEntry = {
  objectiveId: 'workforce',
  investigationId: 'klang-1',
  kind: 'action',
  geography: 'Klang',
  population: 'adults',
  endpoint: 'workdays',
  status: 'provisional',
  summary: 'Telecommuting to reduce absenteeism',
  synthetic: true,
  createdAt: '2026-12-17T00:00:00Z',
  sources: [ref],
  details: [{ ...ref, id: '53cc3a32-671d-4443-8ab0-ffb5219cf15d' }],
};
let db: DatabaseSync;
let library: ResearchLibrary;
beforeEach(() => {
  db = new DatabaseSync(':memory:');
  library = new ResearchLibrary(db);
});
afterEach(() => db.close());

it('rolls back the summary, source links and pending index with a failed finalisation', async () => {
  db.exec('BEGIN');
  library.finalise(scope, action);
  db.exec('ROLLBACK');
  expect(library.search(scope, 'klang-1').items).toEqual([]);
  expect(await library.rebuild(scope)).toBe(0);
  expect(library.sourceChanged(scope, ref, revised)).toEqual([]);
});

it('isolates identical identifiers, text, embedding, pending work and invalidation by owner and mode', async () => {
  for (const other of others) library.finalise(other, action);
  expect(library.search(scope, 'Klang')).toMatchObject({
    items: [],
    degraded: false,
  });
  expect(await library.rebuild(scope)).toBe(0);
  library.finalise(scope, { ...action, summary: 'Masks' });
  expect(await library.rebuild(scope)).toBe(1);
  for (const other of others) {
    expect(await library.rebuild(other)).toBe(1);
    expect(library.search(other, 'klang-1').items[0]?.summary).toBe(
      action.summary,
    );
  }
  expect(library.search(scope, 'Telecommuting').items).toEqual([]);
  library.sourceChanged(scope, ref, null);
  for (const other of others)
    expect(library.isCurrent(other, 'klang-1')).toBe(true);
});

it('keeps text and exact matches available before indexing, ranks paraphrases and rebuilds stale embeddings', async () => {
  library.finalise(scope, action);
  library.finalise(scope, {
    ...action,
    investigationId: 'klang-2',
    summary: 'Respirators',
  });
  expect(library.search(scope, 'Telecommuting')).toMatchObject({
    degraded: true,
    items: [{ reasons: ['text'] }],
  });
  expect(library.search(scope, 'klang-1').items[0]?.reasons).toContain('exact');
  expect(await library.rebuild(scope, { limit: 1 })).toBe(1);
  expect(library.search(scope, 'Telecommuting').degraded).toBe(true);
  const restarted = new ResearchLibrary(db);
  expect(await restarted.rebuild(scope)).toBe(1);
  const match = restarted.search(scope, 'working from home');
  expect(match).toMatchObject({
    degraded: false,
    items: [
      { investigationId: 'klang-1', synthetic: true, reasons: ['embedding'] },
    ],
  });
  expect(await restarted.rebuild(scope, { force: true })).toBe(2);
  expect(restarted.search(scope, 'working from home')).toEqual(match);
});

it('returns a prior action only after scoped permission, method, freshness, hold and review checks', () => {
  library.finalise(scope, action);
  const checks = {
    permitted: true,
    methodCurrent: true,
    fresh: true,
    onHold: false,
    reviewed: true,
    originals: [ref],
  };
  const request = {
    geography: 'Klang',
    population: 'adults',
    endpoint: 'workdays',
    synthetic: true,
  };
  const reuse = (overrides: Partial<typeof checks>) =>
    library.reuse(scope, 'klang-1', request, () => ({
      ...checks,
      ...overrides,
    }));
  expect(reuse({})).toMatchObject({ summary: action.summary, synthetic: true });
  for (const negative of [
    { permitted: false },
    { methodCurrent: false },
    { fresh: false },
    { onHold: true },
    { reviewed: false },
    { originals: [revised] },
  ])
    expect(reuse(negative)).toBeUndefined();
  for (const change of [
    { geography: 'Johor' },
    { population: 'children' },
    { synthetic: false },
  ])
    expect(
      library.reuse(scope, 'klang-1', { ...request, ...change }, () => checks),
    ).toBeUndefined();
  library.sourceChanged(scope, ref, revised);
  expect(reuse({})).toBeUndefined();
});

it('deduplicates follow-ups, preserves a stale reason and rejects late reuse even after restarting', () => {
  library.finalise(scope, action);
  library.finalise(scope, { ...action, id: 'plan', kind: 'plan' });
  expect(library.sourceChanged(scope, ref, { ...ref, version: 2 })).toEqual([]);
  expect(library.sourceChanged(scope, { ...ref, version: 3 }, null)).toEqual(
    [],
  );
  expect(library.isCurrent(scope, 'klang-1')).toBe(true);
  const triggers = library.sourceChanged(scope, ref, revised);
  expect(triggers).toMatchObject([
    {
      objectiveId: 'workforce',
      investigationId: 'klang-1',
    },
  ]);
  expect(triggers[0]?.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  library = new ResearchLibrary(db);
  expect(library.sourceChanged(scope, ref, revised)).toEqual([]);
  library.finalise(scope, { ...action, investigationId: 'late' });
  expect(library.isCurrent(scope, 'late')).toBe(false);
  expect(library.search(scope, 'Klang').items).toEqual([]);
  expect(
    library.search(scope, 'Klang', { includeStale: true }).items[0]
      ?.staleReason,
  ).toContain(ref.id);
  library.finalise(scope, {
    ...action,
    investigationId: 'updated',
    parentId: 'klang-1',
    sources: [revised],
  });
  expect(library.search(scope, 'Klang').items).toMatchObject([
    { investigationId: 'updated' },
  ]);
});

it('keeps immutable versions and removes superseded dependencies from current results', () => {
  library.finalise(scope, action);
  library.finalise(scope, action);
  expect(() =>
    library.finalise(scope, { ...action, summary: 'rewrite' }),
  ).toThrow();
  library.finalise(scope, {
    ...action,
    version: 2,
    summary: 'Corrected',
    sources: [revised],
  });
  expect(library.sourceChanged(scope, ref, null)).toEqual([]);
  expect(library.search(scope, 'Telecommuting').items).toEqual([]);
  expect(library.detail(scope, 'klang-1', 1)).toMatchObject({
    summary: action.summary,
    details: action.details,
  });
  expect(library.detail(others[0]!, 'klang-1', 1)).toBeUndefined();
  expect(library.isCurrent(scope, 'klang-1')).toBe(true);
});

it('bounds pages by investigations and bytes, omits detail and applies filters before ranking', () => {
  for (let n = 0; n < 40; n++) {
    const entry = {
      ...action,
      investigationId: 'case-' + n,
      synthetic: n !== 0,
    };
    library.finalise(scope, entry);
    library.finalise(scope, { ...entry, id: 'plan-' + n, kind: 'plan' });
  }
  const page = library.search(scope, 'Klang', { limit: 200 });
  expect(page.items).toHaveLength(30);
  const next = library.search(scope, 'Klang', { offset: page.nextOffset! });
  expect(
    new Set([...page.items, ...next.items].map((item) => item.investigationId))
      .size,
  ).toBe(40);
  expect(next.nextOffset).toBeNull();
  expect(page.items[0]).not.toHaveProperty('details');
  expect(
    library.search(scope, 'Klang', { synthetic: false }).items,
  ).toMatchObject([{ investigationId: 'case-0' }]);
  const limited = library.search(scope, 'Klang', { byteBudget: 1500 });
  expect(limited.items.length).toBeGreaterThan(0);
  expect(limited.items.length).toBeLessThan(5);
  expect(Buffer.byteLength(JSON.stringify(limited))).toBeLessThanOrEqual(1500);
});
