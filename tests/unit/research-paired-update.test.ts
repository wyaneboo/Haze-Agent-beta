import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { localTaskIdentity as identity } from '../../app/tasks/runtime.js';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';
import { researchInvestigationSchema } from '../../app/contracts/research-preview.js';
import { setup } from './helpers/research-reuse.js';

const question =
  'How could Malaysia have reduced health losses from haze in 2015 by over 20%?';
const folder = process.env.HAZE_MY_2015_DIRECTORY;
const pairs = {
  schema_version: 'haze.research.peatland-pairs.v1',
  case: 'MY-2015-haze-peat-restoration',
  study_sha256:
    '7fb5580161a45f9a4759a8876081dc0405d4ed0daa66bb8793b8844a5dc53f86',
  unit: '2015 USD',
  source_locator: 'Fictional release for a sandbox test',
  issued_at: '2025-01-01T00:00:00Z',
  pairing_basis: 'same-model-draw',
  draws: [
    { id: 'a', baseline: 1000, remaining: 800 },
    { id: 'b', baseline: 500, remaining: 550 },
  ],
};

it.runIf(folder)(
  'rechecks an explicitly revised release once under the same objective and keeps the chart and earlier record intact',
  async () => {
    const { runtime, service, repo, searches } = await setup(
      'live',
      0,
      false,
      [],
      {
        HAZE_MY_2015_DIRECTORY: folder!,
      },
    );
    const save = (data: unknown) =>
      exactEvidenceRef(
        runtime.store.importArtifact(
          {
            schema_version: 'haze.artifact.import.v3',
            media_type: 'application/json',
            filename: 'paired.json',
            content_base64: Buffer.from(JSON.stringify(data)).toString(
              'base64',
            ),
          },
          identity,
          randomUUID(),
        ).artifact,
      );
    async function finish(taskId: string) {
      await expect
        .poll(
          () => {
            service.tick(identity);
            return repo.byTask(taskId)?.finished_at;
          },
          { timeout: 40000 },
        )
        .toBeTruthy();
      const task = runtime.store.read(taskId, identity);
      expect(task.status, task.error?.message).toBe('completed');
      return repo.byTask(taskId)!;
    }
    const first = save(pairs);
    const admission = service.mutation(
      identity,
      randomUUID(),
      question,
      (store) =>
        service.investigate(store, question, 'public_health', undefined, {
          context_refs: [first],
        }),
    );
    const initial = await finish(admission.task_id);
    const detail = (id: string) =>
      researchInvestigationSchema.parse(service.detail(repo, id));
    expect(detail(initial.id)).toHaveProperty('paired_update', true);
    const objectiveId = initial.objective_id;
    const revised = {
      ...pairs,
      issued_at: '2025-02-01T00:00:00Z',
      draws: [pairs.draws[0]!, { id: 'b', baseline: 500, remaining: 250 }],
    };
    const next = save(revised);
    const post = (
      source: typeof next,
      key: string = randomUUID(),
      revision = initial.objective_revision,
    ) =>
      runtime.extension('research')!.handleHttp!({
        method: 'POST',
        pathname: '/api/research/objectives/' + objectiveId + '/paired',
        query: new URLSearchParams(),
        body: {
          schema_version: 'haze.research.paired-update.v1',
          expected_revision: revision,
          investigation_id: initial.id,
          source,
        },
        identity,
        key,
      });
    expect(() =>
      post(next, randomUUID(), initial.objective_revision + 1),
    ).toThrow(/refresh/i);
    expect(() =>
      post(save({ ...revised, study_sha256: '0'.repeat(64) })),
    ).toThrow(/paired/i);
    expect(() =>
      post(save({ ...revised, issued_at: pairs.issued_at })),
    ).toThrow(/later/i);
    expect(() =>
      post(save({ ...revised, draws: [...pairs.draws].reverse() })),
    ).toThrow(/unchanged/i);
    expect(() => post({ ...next, sha256: '1'.repeat(64) })).toThrow();
    expect(repo.objective(objectiveId).revision).toBe(
      initial.objective_revision,
    );
    expect(service.library.isCurrent(repo.scope, initial.id)).toBe(true);

    const key = randomUUID();
    const receipt = post(next, key);
    expect(receipt.status).toBe(201);
    expect(post(next, key)).toEqual(receipt);
    expect(() => post(next)).toThrow(/refresh/i);
    expect(detail(initial.id).current).toBe(false);
    expect(detail(initial.id)).not.toHaveProperty('paired_update');
    expect(service.library.isCurrent(repo.scope, initial.id)).toBe(false);
    const updated = await finish((receipt.body as { task_id: string }).task_id);
    expect(updated).toMatchObject({
      objective_id: objectiveId,
      objective_revision: initial.objective_revision + 1,
      predecessor: initial.id,
      current: true,
      owned: false,
      assessment: {
        targetRelation: 'greater_than',
        targetPercent: 20,
        status: 'gap',
        highestPotential: [],
        mostRobust: [],
        scientificallyQualified: false,
        peatland: {
          avoidedUSD: 320000000,
          paired: {
            state: 'reported',
            sourceIds: [next.id],
            minAvoidedUSD: 200,
            maxAvoidedUSD: 250,
          },
        },
      },
    });
    expect(updated.assessment!.screening!.votes).toHaveLength(4);
    const earlierVotes = initial.assessment!.screening!.votes.map((v) => v.id);
    expect(
      updated.assessment!.screening!.votes.every(
        (v) => !earlierVotes.includes(v.id),
      ),
    ).toBe(true);
    expect(detail(updated.id).revision_comparison?.rows).toContainEqual({
      label: 'Supplied paired range of avoided losses (2015 USD)',
      before: '-50 to 200',
      after: '200 to 250',
    });
    expect(repo.objective(objectiveId).inputs).toEqual([next]);
    expect(detail(initial.id).assessment?.peatland?.paired).toMatchObject({
      sourceIds: [first.id],
      minAvoidedUSD: -50,
    });
    expect(repo.history(objectiveId, { limit: 10, offset: 0 }).total).toBe(2);
    expect(repo.state().state).toBe('stopped');
    expect(searches).toEqual([]);
  },
  100000,
);
