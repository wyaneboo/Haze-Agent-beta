import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TaskStore } from '../../app/tasks/store.js';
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

it('keeps negation in a search for null findings before the embedding index is ready', () => {
  library.finalise(scope, {
    ...action,
    investigationId: 'unresolved',
    nextEvidence: ['Check for a null or inconclusive result.'],
  });
  library.finalise(scope, {
    ...action,
    investigationId: 'other',
    summary: 'A measurable benefit with no implementation issues.',
  });
  for (const query of ['no benefit', 'no significant effect', 'ineffective']) {
    expect(
      library.search(scope, query).items.map((item) => item.investigationId),
    ).toEqual(['unresolved']);
  }
});

it('retains the evidence and a pointer to the original task when large constraints overflow the summary budget', () => {
  const sources = Array.from({ length: 24 }, (_, i) => ({
    ...ref,
    id: ref.id.slice(0, -2) + String(i).padStart(2, '0'),
  }));
  const entry = {
    ...action,
    sources,
    constraints: ['甲'.repeat(4096), 'b'.repeat(4096), 'c'.repeat(4096)],
  };
  library.finalise(scope, entry);
  library.finalise(scope, entry);
  const found = library.detail(scope, entry.investigationId)!;
  expect(found.sources).toEqual(sources);
  expect(found.constraints?.[0]).toMatch(/original task/i);
  expect(Buffer.byteLength(JSON.stringify(found))).toBeLessThanOrEqual(16384);
  expect(() =>
    library.finalise(scope, {
      ...entry,
      constraints: [...entry.constraints, 'changed'],
    }),
  ).toThrow(/conflict/i);
  expect(() =>
    library.finalise(scope, { ...action, summary: 'a'.repeat(16400) }),
  ).toThrow(/invalid library entry/i);
});

it('expires reviewed summaries before ranking and preserves them with a reason in history', () => {
  let now = 500;
  const index = new ResearchLibrary(db, undefined, () => now);
  index.finalise(scope, { ...action, validUntilMs: 501 });
  expect(index.search(scope, 'Telecommuting').items).toHaveLength(1);
  expect(index.isCurrent(scope, action.investigationId)).toBe(true);
  now = 501;
  expect(index.isCurrent(scope, action.investigationId)).toBe(false);
  expect(index.search(scope, 'Telecommuting').items).toEqual([]);
  expect(
    index.search(scope, 'Telecommuting', { includeStale: true }).items[0]
      ?.staleReason,
  ).toMatch(/expired/i);
});

it('admits a paraphrased lead in a transaction using only a precomputed vector and current evidence', async () => {
  const query = 'working from home';
  const prepared = library.prepareQuery(scope, query);
  library.finalise(scope, action);
  await library.rebuild(scope);
  db.exec('BEGIN');
  expect(() => library.prepareQuery(scope, query)).toThrow(/transaction/i);
  expect(library.search(scope, query)).toMatchObject({
    degraded: true,
    items: [],
  });
  expect(
    library.search(scope, query, { prepared, synthetic: false }).items,
  ).toEqual([]);
  expect(library.search(scope, query, { prepared })).toMatchObject({
    degraded: false,
    items: [{ investigationId: 'klang-1', reasons: ['embedding'] }],
  });
  library.sourceChanged(scope, ref, null);
  expect(library.search(scope, query, { prepared }).items).toEqual([]);
  db.exec('ROLLBACK');
  expect(library.search(scope, query, { prepared }).items).toHaveLength(1);
});

it('does not apply a prepared vector to a different question, principal, workspace or mode', async () => {
  const query = 'working from home';
  const prepared = library.prepareQuery(scope, query);
  for (const owner of [scope, ...others]) {
    library.finalise(owner, action);
    await library.rebuild(owner);
  }
  db.exec('BEGIN');
  for (const owner of others) {
    expect(library.search(owner, query, { prepared })).toMatchObject({
      degraded: true,
      items: [],
    });
  }
  expect(library.search(scope, 'respirators', { prepared })).toMatchObject({
    degraded: true,
    items: [],
  });
  expect(
    library.search(scope, 'klang-1', { prepared }).items[0]?.reasons,
  ).toContain('exact');
  db.exec('COMMIT');
});

it('returns every action when filtering by kind and groups general searches by investigation', () => {
  for (const owner of [scope, others[0]!]) {
    for (const [i, kind] of (
      ['investigation', 'action', 'action', 'simulation', 'plan'] as const
    ).entries()) {
      library.finalise(owner, { ...action, id: kind + i, kind });
    }
  }
  expect(library.search(scope, 'Klang').items).toHaveLength(1);
  const first = library.search(scope, 'Klang', { kind: 'action', limit: 1 });
  expect(first.items.map((row) => row.kind)).toEqual(['action']);
  expect(first.nextOffset).toBe(1);
  const second = library.search(scope, 'Klang', { kind: 'action', offset: 1 });
  expect(second.items.map((row) => row.kind)).toEqual(['action']);
  expect(second.items[0]!.id).not.toBe(first.items[0]!.id);
  expect(second.nextOffset).toBeNull();
  library.withdraw(scope, action.investigationId, 'Changed');
  expect(library.search(scope, '', { kind: 'simulation' }).items).toEqual([]);
  expect(
    library
      .search(scope, '', { kind: 'simulation', includeStale: true })
      .items.map((item) => item.staleReason),
  ).toEqual(['Changed']);
});

it('withdraws an investigation across its actions and plans without changing the other workspaces', () => {
  library.finalise(scope, action);
  library.finalise(scope, { ...action, id: 'plan', kind: 'plan' });
  library.finalise(others[0]!, action);
  library.withdraw(scope, action.investigationId, 'Objective edited');
  expect(library.isCurrent(scope, action.investigationId)).toBe(false);
  expect(library.search(scope, 'Klang').items).toEqual([]);
  expect(library.isCurrent(others[0]!, action.investigationId)).toBe(true);
});

it('withdraws derived artifacts reachable only via reverse World Model support links', async () => {
  const state = await mkdtemp(join(tmpdir(), 'library-world-'));
  const store = new TaskStore(state);
  try {
    const linked = new ResearchLibrary(store.db, store.world);
    const record = (id: string, artifact: typeof ref) =>
      store.world.putRecord({
        scope,
        operation_key: id,
        kind: 'artifact_reference',
        external_id: id,
        payload: { artifact },
        producer: { kind: 'service', id: 'library-test' },
      }).value.ref;
    const source = record('original', ref);
    const derived = record('comparison', revised);
    store.world.relate({
      scope,
      operation_key: 'relation',
      kind: 'supported_by',
      from: derived,
      to: source,
    });
    linked.finalise(scope, { ...action, sources: [revised] });
    expect(linked.sourceChanged(scope, ref, null)).toMatchObject([
      { objectiveId: 'workforce' },
    ]);
    expect(linked.isCurrent(scope, 'klang-1')).toBe(false);
    expect(linked.sourceChanged(scope, ref, null)).toEqual([]);
  } finally {
    store.close();
    await rm(state, { recursive: true, force: true });
  }
});

it('indexes every pinned dependency even when compact summaries omit it', () => {
  library.finalise(scope, action, [revised]);
  library.finalise(scope, action, [revised]);
  expect(() => library.finalise(scope, action, [])).toThrow();
  expect(library.search(scope, 'Klang').items[0]?.sources).toEqual([ref]);
  expect(library.sourceChanged(scope, revised, null)).toHaveLength(1);
  expect(library.isCurrent(scope, 'klang-1')).toBe(false);
});
it('keeps superseded completions out of leads without erasing their explanation', () => {
  library.finalise(scope, { ...action, staleReason: 'Research was stopped.' });
  expect(library.search(scope, 'Klang').items).toHaveLength(0);
  expect(
    library.search(scope, 'Klang', { includeStale: true }).items[0]
      ?.staleReason,
  ).toBe('Research was stopped.');
});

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
  for (const state of ['exploratory', 'conditional']) {
    library.finalise(scope, { ...action, id: state, verification: [state] });
    expect(library.reuse(scope, state, request, () => checks)).toBeUndefined();
  }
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
