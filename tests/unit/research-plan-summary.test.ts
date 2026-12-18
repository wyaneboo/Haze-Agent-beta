import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import {
  assessResearch,
  referenceEvidence,
  type AssessmentInput,
  type ResearchAssessment,
} from '../../app/capabilities/research/assessment.js';
import {
  ResearchLibrary,
  type LibraryEntry,
} from '../../app/capabilities/research/library.js';
import { planSummaries } from '../../app/capabilities/research/library/plan-summary.js';
import type { Investigation } from '../../app/capabilities/research/repository.js';
import type { TaskRecord } from '../../app/contracts/tasks.js';

const query: AssessmentInput = {
  question:
    'How could Klang have reduced the workdays lost to haze in September 2019?',
  category: 'productivity',
  mode: 'fixture',
  now: 5000,
  deadline: 7205000,
  targetPercent: 10,
  tolerancePercent: 10,
  caseCount: 100,
  maxIterations: 10,
  settingsRevision: 1,
  evidenceFingerprint: 'first',
};

function entries(
  assessment: ResearchAssessment,
  patch: Partial<LibraryEntry> = {},
) {
  const summary: LibraryEntry = {
    objectiveId: 'objective',
    investigationId: 'example',
    status: assessment.status,
    summary: 'Generic investigation',
    synthetic: true,
    createdAt: '2026-12-17T00:00:00.000Z',
    caseCount: assessment.caseCount,
    unit: assessment.unit,
    target: assessment.targetPercent,
    staleReason: null,
    ...patch,
  };
  return planSummaries(
    summary,
    {
      id: 'example',
      current: !summary.staleReason,
      assessment,
    } as Investigation,
    { mode: 'fixture' } as TaskRecord,
  );
}

it('exposes both exact leaders and their reviewed versions in the searchable summaries', () => {
  const rows = entries(assessResearch(query));
  expect(rows.map((r) => r.id)).toEqual(['example/simulation', 'example/plan']);
  for (const { summary } of rows) {
    expect(summary).toContain('Remote shifts');
    expect(summary).toContain('A v2');
    expect(summary).toContain('Filtered workrooms');
    expect(summary).toContain('B v1');
    expect(summary).toContain('72/100');
    expect(summary).toContain('94/100');
    expect(summary).toMatch(/synthetic/i);
    expect(summary).not.toContain('Combined shifts');
  }
  expect(rows[1]?.summary).toContain('250 workdays avoided');
  expect(rows[1]?.summary).toContain('Baseline 1000 workdays');
  expect(rows[0]?.summary).toContain('Shared operational readiness grid v1');
  expect(rows[0]?.summary).toMatch(/stress tests/i);
  expect(rows[0]?.summary).toMatch(/no probability/i);
  expect(rows[0]?.summary).toContain('worst remaining 970 workdays');
  expect(rows[1]?.keywords).toEqual(
    expect.arrayContaining(['example/A@2', 'example/B@1']),
  );
  expect(rows[1]?.summary).toMatch(/1 held/i);
  expect(rows[1]?.summary).toMatch(
    /highest potential.*Remote shifts.*most robust.*Filtered workrooms/i,
  );
});

it('records the best checked shortfall only as a simulation when no option meets the target', () => {
  const rows = entries(assessResearch({ ...query, targetPercent: 30 }));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ kind: 'simulation', status: 'shortfall' });
  expect(rows[0]?.summary).toMatch(/30%.*best shortfall.*Remote shifts/i);
  expect(rows[0]?.summary).not.toMatch(/most robust|highest potential/i);
});

it('does not promote an unchecked or disputed claim even if a stale ranking still names it', () => {
  const result = structuredClone(assessResearch(query));
  result.candidates[0]!.independentlyChecked = false;
  result.objections.push({
    ...result.objections[0]!,
    candidate: 'B',
    claim: result.candidates[1]!.claim,
    state: 'open',
  });
  const rows = entries(result);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.status).toBe('held');
  expect(rows[0]?.summary).toMatch(/3 held/i);
  expect(rows[0]?.summary).not.toMatch(
    /Remote shifts|Filtered workrooms|provisional/i,
  );
  expect(
    entries(assessResearch({ ...query, question: 'insufficient' })),
  ).toHaveLength(0);
  expect(entries(result, { synthetic: false })).toHaveLength(0);
});

it('names tied options once each and flags stale records', () => {
  const evidence = referenceEvidence();
  evidence.studies.push({
    ...evidence.studies[1]!,
    id: 'C',
    name: 'Protected studios',
  });
  const result = assessResearch({ ...query, maxIterations: 1 }, evidence);
  const rows = entries(result, {
    status: 'superseded',
    staleReason: 'Revised evidence',
  });
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row).toMatchObject({
      status: 'superseded',
      staleReason: 'Revised evidence',
    });
    expect(row.summary).toMatch(/historical/i);
    expect(row.summary.match(/Filtered workrooms/g)).toHaveLength(1);
    expect(row.summary).toContain('Protected studios');
    expect(row.summary).toMatch(/tied/i);
    expect(row.keywords).toEqual(
      expect.arrayContaining(['example/B@1', 'example/C@1']),
    );
  }
});

it('keeps 16 long ties bounded and preserves the original search terms, support and expiry', () => {
  const evidence = referenceEvidence();
  const model = evidence.studies[1]!;
  evidence.studies = Array.from({ length: 16 }, (_, i) => ({
    ...model,
    name: '案'.repeat(1024),
    id: String(i).padStart(128, 'a'),
  }));
  const sources = [{ id: 'source', version: 1, sha256: 'a'.repeat(64) }];
  const rows = entries(assessResearch(query, evidence), {
    validUntilMs: 501,
    sources,
  });
  expect(rows).toHaveLength(2);
  const db = new DatabaseSync(':memory:');
  try {
    let now = 500;
    const library = new ResearchLibrary(db, undefined, () => now);
    const scope = { workspace: 'ws', principal: 'a', mode: 'fixture' } as const;
    for (const row of rows) {
      expect(row.summary.length).toBeLessThanOrEqual(450);
      expect(row.summary).toMatch(/16 tied/);
      expect(row.keywords).toContain(
        'example/' + evidence.studies[15]!.id + '@1',
      );
      expect(row.sources).toEqual(sources);
      library.finalise(scope, row);
    }
    expect(library.search(scope, 'Klang').items).toHaveLength(1);
    now = 501;
    expect(library.search(scope, 'Klang').items).toHaveLength(0);
    expect(
      library.search(scope, 'source', { includeStale: true }).items[0]
        ?.staleReason,
    ).toMatch(/expired/i);
  } finally {
    db.close();
  }
});
