import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { Artifact } from '../../app/contracts/artifacts.js';
import { contractHash, parseContractJson } from '../../app/contracts/json.js';
import type { DamageEvidenceMaintenance } from '../../app/capabilities/damage-evidence-maintenance/index.js';
import {
  pairedLosses,
  peatlandReview,
} from '../../app/capabilities/research/assessment/peatland.js';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DATA_ACQUIRE_TOOL,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import {
  assessResearch,
  verifyResearch,
} from '../../app/capabilities/research/assessment.js';
import { researchInvestigationSchema } from '../../app/contracts/research-preview.js';
import { setup } from './helpers/research-reuse.js';
import { revisionComparison } from '../../app/capabilities/research/changes.js';
import { registeredCheck } from '../../app/capabilities/research/assessment/registered-check.js';

const question =
  'How could Malaysia have reduced health losses from haze in 2015 by at least 10%?';
// Synthetic decision for plumbing tests. No endorsement of the actual case.
const decision = {
  schema_version: 'haze.research.peatland-review.v1',
  case: 'MY-2015-haze-peat-restoration',
  method: 'my-2015.v1',
  intended_use: 'malaysia-national-and-per-resident-2015-usd-historical-only',
  edition: 2017,
  sha256: {
    manifest:
      '6a63dbedca35057c1920335f56c4e9a7ffdb100213544dd0f2ba9415c292dde8',
    study: '7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86',
    supplement:
      'de149dc1293cace945bd02cc91caf76000e1539e705405f855a662a7c106f48e',
    review: '1950776743f63b6c0e5cafe8c3a76160c36128424844a96c0749dfae133f3c36',
    thesis: '0b4d45780fab4f9f566c9228e8164e9bef2361ee7771f5d34fc4266fa1286b2f',
    population:
      'bc3ab272cb44bd51c58ee91c0b7e6b2528e7a592408d082cd28d5cebc0346f77',
    population_record:
      'f482e49073581549a5f369fc88a2298e6671053a577d0e2456e9aae1c8350740',
  },
  expert: {
    name: 'Test reviewer',
    qualification: 'Test qualification',
    independent: true,
    disclosure: 'Test independence disclosure',
  },
  national: {
    verdict: 'applicable',
    basis: 'Test national rationale',
    unresolved_questions: [],
  },
  per_resident: {
    verdict: 'rejected',
    basis: 'Test denominator objection',
    unresolved_questions: [],
  },
  limitations: ['Test limitation'],
  decided_at: '2025-01-01T00:00:00Z',
  expires_at: '2035-01-01T00:00:00Z',
};

const now = Date.parse('2026-01-01T00:00:00Z');
function uploaded(content: Artifact['content']): Artifact {
  return {
    schema_version: 'haze.artifact.v3',
    id: randomUUID(),
    version: 1,
    identity,
    producer: { kind: 'user', id: identity.principal },
    kind: 'source.import',
    media_type: 'application/json',
    evidence_origin: 'user_supplied',
    created_at: '2025-12-01T00:00:00Z',
    dependencies: [],
    required_tools: [],
    content,
    sha256: contractHash(content),
    original_byte_sha256: contractHash(content),
  };
}
// Synthetic joint draws. The best and worst outcomes require preserving
// within-run pairs, including a draw in which the losses increased.
const paired = {
  schema_version: 'haze.research.peatland-pairs.v1',
  case: decision.case,
  study_sha256: decision.sha256.study,
  unit: '2015 USD',
  source_locator: 'Fictional table for automated testing',
  issued_at: '2025-01-01T00:00:00Z',
  pairing_basis: 'same-model-draw',
  draws: [
    { id: 'a', baseline: 1000, remaining: 800 },
    { id: 'b', baseline: 500, remaining: 550 },
    { id: 'c', baseline: 2000, remaining: 1700 },
  ],
};
it('keeps national losses paired by draw and rejects incomplete, mismatched or unverifiable submissions', () => {
  const data = uploaded(paired);
  expect(pairedLosses([data], now)).toMatchObject({
    state: 'reported',
    sourceIds: [data.id],
    draws: 3,
    minAvoidedUSD: -50,
    maxAvoidedUSD: 300,
    minReduction: -10,
    maxReduction: 20,
  });
  for (const change of [
    { study_sha256: '0'.repeat(64) },
    { unit: 'MYR' },
    { pairing_basis: '' },
    { pairing_basis: 'Unknown' },
    { pairing_basis: 'Independent marginal intervals paired by row position' },
    { issued_at: '2025-12-20T00:00:00Z' },
    { draws: paired.draws.slice(0, 1) },
    { draws: [paired.draws[0]!, paired.draws[0]!] },
    { draws: [...paired.draws, { id: 'd', baseline: 0, remaining: 1 }] },
    { draws: [...paired.draws, { id: 'd', baseline: 1000, remaining: null }] },
  ]) {
    expect(pairedLosses([uploaded({ ...paired, ...change })], now)?.state).toBe(
      'invalid',
    );
  }
  expect(pairedLosses([{ ...data, sha256: '0'.repeat(64) }], now)?.state).toBe(
    'invalid',
  );
  expect(pairedLosses([data, uploaded(paired)], now)?.state).toBe('conflict');
});

it('reports decisions only for the matching edition and never treats a blank form as an opinion', () => {
  const form = parseContractJson(
    readFileSync(
      'output/research/Malaysia_Haze_2015/decision-template.json',
      'utf8',
    ),
  );
  expect(peatlandReview([uploaded(form)], 2017, now)?.state).toBe('invalid');
  if (!form || typeof form !== 'object' || Array.isArray(form))
    throw new Error('Expected a decision form');
  const {
    expert,
    national,
    per_resident,
    limitations,
    decided_at,
    expires_at,
  } = decision;
  const completed = uploaded({
    ...form,
    expert,
    national,
    per_resident,
    limitations,
    decided_at,
    expires_at,
  });
  expect(peatlandReview([completed], 2017, now)?.state).toBe('recorded');
  expect(peatlandReview([completed], 2016, now)?.state).toBe('mismatch');
  expect(
    peatlandReview([completed], 2017, Date.parse(decision.expires_at))?.state,
  ).toBe('expired');
});
it('requires all originals, a current date, explicit independence and separate conclusions', () => {
  const check = (...reviews: Artifact[]) => peatlandReview(reviews, 2017, now);
  const record = uploaded(decision);
  for (const key of Object.keys(decision.sha256))
    expect(
      check(
        uploaded({
          ...decision,
          sha256: { ...decision.sha256, [key]: '0'.repeat(64) },
        }),
      ),
    ).toMatchObject({ state: 'mismatch' });
  expect(
    check(record, uploaded({ ...decision, national: decision.per_resident })),
  ).toMatchObject({ state: 'conflict' });
  for (const invalid of [
    { ...decision, decided_at: '2030-01-01T00:00:00Z' },
    { ...decision, expert: { ...decision.expert, independent: false } },
    { ...decision, expert: { ...decision.expert, qualification: '  ' } },
    {
      ...decision,
      national: {
        ...decision.national,
        unresolved_questions: ['Test concern'],
      },
    },
    { ...decision, scientificallyQualified: true },
    { ...decision, method: 'other' },
    { ...decision, intended_use: 'forecast' },
  ])
    expect(check(uploaded(invalid))).toMatchObject({ state: 'invalid' });
  for (const forged of [
    { ...record, producer: { kind: 'assignment' as const, id: 'researcher' } },
    { ...record, evidence_origin: 'derived' as const },
    { ...record, sha256: '0'.repeat(64) },
  ])
    expect(check(forged)?.state).not.toBe('recorded');
});

// Fictional projections for the history view only. These are not revised
// publication data or a test of scientific qualification.
function projection(source: Artifact) {
  const assessment = assessResearch(
    {
      question,
      category: 'public_health',
      mode: 'live',
      now,
      deadline: now + 300000,
      targetPercent: 10,
      tolerancePercent: 10,
      caseCount: 100,
      maxIterations: 10,
      settingsRevision: 1,
      evidenceFingerprint: source.sha256,
      evidence: [exactEvidenceRef(source)],
    },
    undefined,
    [source],
  );
  return {
    id: randomUUID(),
    objective_id: 'test-projection',
    finished_at: '2026-01-02T00:00:00Z',
    assessment: {
      ...assessment,
      peatland: {
        baselineUSD: 1_000_000_000,
        remainingUSD: 800_000_000,
        avoidedUSD: 200_000_000,
        reductionPercent: 20,
        population: 20_000_000,
        edition: 2017 as const,
        perResidentUSD: { baseline: '50', remaining: '40', avoided: '10' },
        paired: pairedLosses([source], now)!,
        sourceIds: {
          study: 's',
          supplement: 'a',
          thesis: 't',
          population: 'p',
          review: 'r',
        },
        scientificallyQualified: false as const,
        limitations: [],
      },
    },
  };
}

it('shows national totals and reduction changes even if avoided loss stays constant', () => {
  const before = projection(uploaded(paired));
  const after = projection(uploaded(paired));
  Object.assign(after.assessment.peatland, {
    baselineUSD: 1_250_000_000,
    remainingUSD: 1_050_000_000,
    reductionPercent: 16,
    perResidentUSD: { baseline: '62.50', remaining: '52.50', avoided: '10' },
  });
  const delta = revisionComparison(before, {
    ...after,
    predecessor: before.id,
  });
  expect(delta?.rows).toEqual([
    {
      label: 'Approximate national baseline loss (2015 USD)',
      before: '1,000,000,000',
      after: '1,250,000,000',
    },
    {
      label: 'Approximate national remaining loss (2015 USD)',
      before: '800,000,000',
      after: '1,050,000,000',
    },
    { label: 'Approximate national reduction', before: '20%', after: '16%' },
  ]);
  expect(delta?.note).toBeUndefined();
});

it('distinguishes changed paired inputs with identical extrema from a new capture of identical content', () => {
  const original = uploaded(paired);
  const before = projection(original);
  const again = projection(uploaded(paired));
  expect(
    revisionComparison(before, { ...again, predecessor: before.id }),
  ).toEqual({ previous_id: before.id, rows: [] });
  const changed = uploaded({
    ...paired,
    draws: [
      { id: 'a', baseline: 950, remaining: 760 },
      ...paired.draws.slice(1),
    ],
  });
  const delta = revisionComparison(before, {
    ...projection(changed),
    predecessor: before.id,
  });
  expect(delta?.rows).toEqual([
    {
      label: 'Supplied paired input (SHA-256)',
      before: original.sha256,
      after: changed.sha256,
    },
  ]);
  expect(delta?.note).toMatch(
    /submitted pairs.*published national.*unchanged/i,
  );
});

it.runIf(process.env.HAZE_MY_2015_DIRECTORY)(
  'retains a separate review through Manager, reconstruction, expiry and memory without ranking the conditional comparison',
  async () => {
    const { runtime, registry, service, repo, searches } = await setup();
    for (const t of createDamageEvidenceTools({
      mode: 'live',
      archiveRoot: (
        runtime.extension('damage-evidence-maintenance')!
          .service as DamageEvidenceMaintenance
      ).archive.root,
      malaysia2015Directory: process.env.HAZE_MY_2015_DIRECTORY!,
      fetch: () => {
        throw new Error('No network access during the replay');
      },
    }))
      if (
        [DAMAGE_DOCUMENT_ACQUIRE_TOOL, DAMAGE_DATA_ACQUIRE_TOOL].includes(t.id)
      )
        registry.tools.set(t.id, t);
    const save = (content: unknown) =>
      runtime.store.importArtifact(
        {
          schema_version: 'haze.artifact.import.v3',
          filename: 'review.json',
          media_type: 'application/json',
          content_base64: Buffer.from(JSON.stringify(content)).toString(
            'base64',
          ),
        },
        identity,
        randomUUID(),
      ).artifact;
    const record = save(decision);
    const reply = (await runtime.managerChat(
      {
        schema_version: 'haze.manager.chat.request.v1',
        turn_id: randomUUID(),
        conversation_id: randomUUID(),
        message: '@task ' + question,
        context_refs: [exactEvidenceRef(record)],
      },
      randomUUID(),
    )) as { kind: string; task?: { task_id: string } };
    expect(reply.kind).toBe('task_admitted');
    async function finished(taskId: string) {
      await expect
        .poll(
          () => {
            service.tick(identity);
            return repo.byTask(taskId)?.finished_at;
          },
          { timeout: 35000 },
        )
        .toBeTruthy();
      return repo.byTask(taskId)!;
    }
    const item = await finished(reply.task!.task_id);
    expect(item.assessment?.peatland?.review).toMatchObject({
      state: 'recorded',
      sourceIds: [record.id],
      national: 'applicable',
      perResident: 'rejected',
      expiresAt: decision.expires_at,
    });
    expect(
      researchInvestigationSchema.parse(item).assessment?.peatland?.review,
    ).toEqual(item.assessment!.peatland!.review);
    expect(item).toMatchObject({
      current: true,
      valid_until: decision.expires_at,
      assessment: {
        status: 'gap',
        highestPotential: [],
        mostRobust: [],
        scientificallyQualified: false,
        operationalAuthority: false,
      },
    });
    const answer = runtime.store.read(item.task_id, identity).result?.answer;
    for (const kind of ['action', 'simulation'] as const) {
      const [row] = service.library.search(repo.scope, item.id, { kind }).items;
      expect(row?.sources?.map((s) => s.id)).toContain(record.id);
      expect(row?.projectedResult).toMatch(
        /national.*applicable.*per.resident.*rejected/i,
      );
      expect(row?.projectedResult).toMatch(/unverified/i);
      expect(row?.status).toBe('gap');
    }
    expect(answer).toMatch(/per-resident.*rejected/i);
    expect(answer).toMatch(/paired uncertainty/i);
    expect(searches).toEqual([]);
    const original = item.assessment!;
    const inputs = original.input
      .evidence!.filter((a) => a.id !== record.id)
      .map((ref) => runtime.store.artifact(ref.id, identity, ref));
    expect(
      verifyResearch(original, original.input.evidenceFingerprint, inputs),
    ).toBe(false);
    const check = (...reviews: Artifact[]) => {
      const artifacts = [...inputs, ...reviews];
      return assessResearch(
        { ...original.input, evidence: artifacts.map(exactEvidenceRef) },
        undefined,
        artifacts,
      ).peatland?.review;
    };
    expect(check(save({ ...decision, edition: 2016 }))).toMatchObject({
      state: 'mismatch',
    });
    expect(
      check(
        save({
          ...decision,
          expires_at: new Date(original.input.now).toISOString(),
        }),
      ),
    ).toMatchObject({ state: 'expired' });
    const prepared = service.library.prepareQuery(repo.scope, question);
    const repeat = service.mutation(identity, randomUUID(), question, (store) =>
      service.investigate(store, question, 'public_health', prepared, {
        context_refs: [exactEvidenceRef(record)],
      }),
    );
    const reused = await finished(repeat.task_id);
    expect(reused.assessment?.peatland?.review).toEqual(
      original.peatland!.review,
    );
    expect(reused.assessment?.peatland?.sourceIds).toEqual(
      original.peatland!.sourceIds,
    );
    expect(reused.valid_until).toBe(decision.expires_at);
    const draws = save(paired);
    const pins = [exactEvidenceRef(record), exactEvidenceRef(draws)];
    const withPairs = () =>
      service.mutation(identity, randomUUID(), question, (store) =>
        service.investigate(store, question, 'public_health', prepared, {
          context_refs: pins,
        }),
      );
    const updated = await finished(withPairs().task_id);
    // The review-only task cannot provide a match for the new input set.
    expect(
      runtime.store.read(updated.task_id, identity).original_request,
    ).toMatchObject({ context_refs: pins });
    expect(
      runtime.store.read(updated.task_id, identity).original_request.scope,
    ).not.toHaveProperty('reuse');
    const repeated = await finished(withPairs().task_id);
    const repeatedRequest = runtime.store.read(
      repeated.task_id,
      identity,
    ).original_request;
    expect(repeatedRequest.scope).toMatchObject({
      reuse: { kind: 'discovery', investigationId: updated.id },
    });
    expect(repeatedRequest.context_refs).toHaveLength(7);
    expect(repeatedRequest.context_refs.slice(0, 2)).toEqual(pins);
    expect(repeated.assessment?.peatland).toEqual(updated.assessment!.peatland);
    expect(repeated.assessment?.screening?.votes).toHaveLength(4);
    expect(repeated.assessment?.screening?.votes).not.toEqual(
      updated.assessment!.screening!.votes,
    );
    expect(repeated.valid_until).toBe(decision.expires_at);
    expect(repeated.charged.tool_calls).toBe(0);
    const assessed = researchInvestigationSchema.parse(updated).assessment;
    expect(assessed).toMatchObject({
      status: 'gap',
      highestPotential: [],
      mostRobust: [],
      peatland: {
        avoidedUSD: 320000000,
        scientificallyQualified: false,
        review: { state: 'recorded' },
        paired: {
          state: 'reported',
          sourceIds: [draws.id],
          minReduction: -10,
          maxReduction: 20,
        },
      },
    });
    expect(
      assessed?.history.some(
        (h) => /statistics/i.test(h.action) && h.sources?.includes(draws.id),
      ),
    ).toBe(true);
    expect(
      runtime.store.read(updated.task_id, identity).result?.answer,
    ).toMatch(/3 paired.*unverified/i);
    const altered = structuredClone(updated.assessment!);
    const summary = altered.peatland!.paired!;
    if (summary.state !== 'reported') throw new Error('Expected paired data');
    summary.maxAvoidedUSD += 1;
    expect(() => registeredCheck('statistics', altered, [draws])).toThrow(
      /paired/i,
    );
    for (const kind of ['action', 'simulation'] as const) {
      const [row] = service.library.search(repo.scope, updated.id, {
        kind,
      }).items;
      expect(row?.sources).toContainEqual(exactEvidenceRef(draws));
      expect(row?.projectedResult).toMatch(/3 paired.*unverified/i);
      expect(row?.status).toBe('gap');
    }
    const screen = updated.assessment!.screening!;
    const all = [
      ...updated.assessment!.input.evidence!,
      screen.calculation,
      screen.proposal,
      ...screen.votes,
    ].map((ref) => runtime.store.artifact(ref.id, identity, ref));
    const fingerprint = updated.assessment!.input.evidenceFingerprint;
    expect(verifyResearch(updated.assessment!, fingerprint, all)).toBe(true);
    const oldVersion = {
      ...updated,
      id: randomUUID(),
      assessment: {
        ...updated.assessment!,
        peatland: {
          ...updated.assessment!.peatland!,
          paired: pairedLosses(
            [
              uploaded({
                ...paired,
                draws: [
                  paired.draws[0]!,
                  paired.draws[1]!,
                  { id: 'c', baseline: 2000, remaining: 1500 },
                ],
              }),
            ],
            now,
          )!,
        },
      },
    };
    const difference = revisionComparison(oldVersion, {
      ...updated,
      predecessor: oldVersion.id,
    });
    expect(difference?.rows).toContainEqual({
      label: 'Supplied paired range of avoided losses (2015 USD)',
      before: '-50 to 500',
      after: '-50 to 300',
    });
    expect(
      verifyResearch(
        updated.assessment!,
        fingerprint,
        all.filter((a) => a.id !== draws.id),
      ),
    ).toBe(false);
    expect(searches).toEqual([]);
  },
  90000,
);
