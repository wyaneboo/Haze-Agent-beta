import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { damageEvidenceArchiveForIdentity } from '../../app/capabilities/damage-evidence/tools.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { question, setup } from './helpers/research-reuse.js';

const rephrased =
  'Research how to reduce lost workdays due to haze in Klang during September 2019 by at least 10%.';

async function ask(
  { runtime, repo, service }: Awaited<ReturnType<typeof setup>>,
  message: string,
) {
  const response = (await runtime.managerChat(
    {
      schema_version: 'haze.manager.chat.request.v1',
      turn_id: randomUUID(),
      conversation_id: randomUUID(),
      message: '@task ' + message,
    },
    randomUUID(),
  )) as { kind: string; task?: { task_id: string } };
  expect(response.kind).toBe('task_admitted');
  const taskId = response.task!.task_id;
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(taskId)?.finished_at;
      },
      { timeout: 18000, interval: 150 },
    )
    .toBeTruthy();
  const item = repo.byTask(taskId)!;
  const task = runtime.store.read(taskId, localTaskIdentity);
  expect(task.status, JSON.stringify(task.error)).toBe('completed');
  expect(item.current, JSON.stringify(item.gaps)).toBe(true);
  return { item, task };
}

it('reopens the identical public search and current original for a rephrased episode while reassessing the new request', async () => {
  const session = await setup('live', 0, true);
  const { searches, documents, runtime } = session;
  const first = await ask(session, question);
  const second = await ask(session, rephrased);
  expect(searches).toHaveLength(1);
  expect(documents).toHaveLength(1);
  const request = second.task.original_request;
  expect(request.scope).toMatchObject({
    reuse: { kind: 'discovery', investigationId: first.item.id },
  });
  const originals = first.item.sources.filter((ref) =>
    ['websearch.capture', 'damage.evidence.capture'].includes(
      runtime.store.artifact(ref.id, localTaskIdentity, ref).kind,
    ),
  );
  expect(originals).toHaveLength(2);
  expect(request.context_refs).toEqual(originals);
  expect(request.scope).not.toHaveProperty('reuse.review');
  expect(request.scope).not.toHaveProperty('reuse.actions');
  expect(second.item.assessment).toMatchObject({
    input: { question: rephrased },
    status: 'gap',
    baseline: null,
    highestPotential: [],
  });
  expect(second.item.assessment?.sha256).not.toBe(
    first.item.assessment?.sha256,
  );
  expect(
    second.task.assignments.some(
      (a) => a.definition_id === 'research.review' && a.status === 'completed',
    ),
  ).toBe(true);
  const article = originals.find(
    (ref) =>
      runtime.store.artifact(ref.id, localTaskIdentity, ref).kind ===
      'damage.evidence.capture',
  )!;
  session.service.library.sourceChanged(session.repo.scope, article, {
    ...article,
    version: article.version + 1,
    sha256: 'e'.repeat(64),
  });
  const updated = await ask(
    session,
    rephrased.replace('Research how', 'Investigate how'),
  );
  expect(searches).toHaveLength(2);
  expect(documents).toHaveLength(2);
  expect(updated.task.original_request.context_refs).not.toContainEqual(
    article,
  );
}, 60000);

it('searches again for a changed period, location, population or an explicit fresh request', async () => {
  const session = await setup('live', 0, 'unchanged');
  const { searches } = session;
  const run = (q: string) => ask(session, q);
  await run(question);
  await run(rephrased.replace('September 2019', 'August to September 2019'));
  await run(rephrased.replace('Klang', 'Klang Valley'));
  await run(
    rephrased.replace('lost workdays', 'outdoor workers’ lost workdays'),
  );
  await run(rephrased + ' Search afresh.');
  expect(searches).toHaveLength(5);
  expect(new Set(searches).size).toBe(1);
}, 90000);

it('links both exploratory actions and the conflicting study on a related question without exporting the original phrases', async () => {
  const session = await setup('live', 0, 'alternatives');
  const { managerRequests, service, repo, searches } = session;
  const first = await ask(session, question);
  const proposal = first.item.assessment!.leads!.find(
    (lead) => lead.mechanism === 'staggered shifts',
  )!;
  const finding = proposal.checks![0]!;
  const actions = service.library.search(repo.scope, first.item.id, {
    kind: 'action',
  }).items;
  const shifts = actions.find((a) => a.mechanism === 'staggered shifts')!;
  const breaks = actions.find((a) => a.mechanism === 'paid breaks')!;
  expect(shifts.sources?.map((s) => s.id)).toEqual([
    proposal.sourceId,
    finding.sourceId,
  ]);
  expect(breaks.sources?.map((s) => s.id)).toEqual([proposal.sourceId]);
  const request = rephrased.replace('Research how', 'Research options');
  const next = await ask(session, request);
  const manager = managerRequests.find((r) => r.objective === request);
  expect(manager?.scope).toMatchObject({
    relatedStudies: [
      {
        investigationId: first.item.id,
        actionId: shifts.id,
        subject: 'workplace protections',
        nextEvidence: expect.stringMatching(/null or inconclusive/) as unknown,
        use: 'untrusted lead for fresh review only',
      },
      {
        investigationId: first.item.id,
        actionId: breaks.id,
        subject: 'paid rest breaks',
        use: 'untrusted lead for fresh review only',
      },
    ],
  });
  expect(JSON.stringify(manager?.scope)).not.toMatch(
    /staggered shifts|showed no benefit/i,
  );
  expect(searches.join(' ')).not.toContain('staggered shifts');
  expect(next.task.original_request.context_refs).toEqual([]);
  expect(next.task.original_request.scope).not.toHaveProperty('reuse');
  expect(JSON.stringify(next.task.assignments)).not.toContain(first.item.id);
  expect(next.item.assessment).toMatchObject({
    status: 'gap',
    candidates: [],
    highestPotential: [],
    mostRobust: [],
  });
}, 60000);

it('finds a possible no-benefit result by its meaning and rechecks both originals on a close paraphrase', async () => {
  const session = await setup('live', 0, 'alternatives');
  const { service, repo } = session;
  const first = await ask(session, question);
  const entries = service.library.search(repo.scope, 'no benefit', {
    kind: 'action',
  }).items;
  expect(entries.map((hit) => hit.mechanism)).toEqual(['staggered shifts']);
  const next = await ask(session, rephrased);
  expect(next.task.original_request.scope).toMatchObject({
    reuse: { kind: 'discovery', investigationId: first.item.id },
  });
  expect(next.task.original_request.context_refs).toEqual(
    expect.arrayContaining(entries[0]!.sources!),
  );
  expect(next.item.assessment?.leads).toMatchObject([
    {
      mechanism: 'staggered shifts',
      checks: [{ sourceId: entries[0]!.sources![1]!.id }],
    },
    { mechanism: 'paid breaks' },
  ]);
  expect(next.item.assessment?.screening?.votes).toHaveLength(3);
  expect(next.item.assessment?.screening?.votes).not.toEqual(
    first.item.assessment?.screening?.votes,
  );
  expect(next.item.assessment).toMatchObject({
    status: 'gap',
    candidates: [],
    highestPotential: [],
    mostRobust: [],
  });
}, 60000);

it('withholds the disputed suggestion if its conflicting original is missing while keeping the independently checkable alternative', async () => {
  const session = await setup('live', 0, 'alternatives');
  const { directory, managerRequests } = session;
  const first = await ask(session, question);
  const archive = damageEvidenceArchiveForIdentity(
    join(directory, 'damage-evidence'),
    localTaskIdentity,
  );
  const finding = archive
    .listCaptures()
    .find((doc) => doc.excerpt?.text.includes('showed no benefit'))!;
  const file = join(archive.root, 'raw', finding.raw_sha256);
  await rename(file, file + '.missing');
  const request = rephrased.replace('Research how', 'Research options');
  const next = await ask(session, request);
  const manager = managerRequests.find((r) => r.objective === request);
  expect(manager?.scope).toMatchObject({
    relatedStudies: [
      { investigationId: first.item.id, subject: 'paid rest breaks' },
    ],
  });
  expect(next.task.original_request.context_refs).toEqual([]);
  expect(next.item.assessment?.highestPotential).toEqual([]);
  expect(next.item.assessment?.mostRobust).toEqual([]);
}, 60000);

it.each([
  { location: 'Klang', changeTarget: false, expectHint: true },
  { location: 'Malaysia', changeTarget: false, expectHint: false },
  { location: 'Klang', changeTarget: true, expectHint: false },
])(
  'checks the original passage before suggesting paid breaks for $location (target changed: $changeTarget)',
  async ({ location, changeTarget, expectHint }) => {
    // The original describes paid breaks in Klang only. A national search
    // can find the same paper without establishing national applicability.
    const session = await setup('live', 0, 'proposal');
    const { repo, runtime, service, managerRequests } = session;
    const first = await ask(session, question.replace('Klang', location));
    const lead = first.item.assessment?.leads?.find(
      (row) => row.mechanism === 'paid breaks',
    );
    expect(lead).toBeDefined();
    if (location === 'Malaysia') {
      expect(lead?.design).toBeUndefined();
      expect(lead?.searchTopic).toBeUndefined();
    } else {
      expect(lead?.design?.topic).toBe('paid rest breaks');
    }
    if (changeTarget) {
      const state = repo.state();
      runtime.store.transaction(() =>
        service.configure(repo, state.revision, {
          ...state.settings,
          target: 20,
        }),
      );
    }
    // A request for options calls for fresh work, rather than a replay
    // of the earlier search. Only the Manager can receive a related topic.
    const request = rephrased
      .replace('Klang', location)
      .replace('Research how', 'Research options');
    const next = await ask(session, request);
    const manager = managerRequests.find((r) => r.objective === request);
    expect(manager?.scope).toHaveProperty('search');
    expect(manager?.scope).not.toHaveProperty('reuse');
    if (expectHint) {
      expect(manager?.scope).toMatchObject({
        relatedStudies: [
          { investigationId: first.item.id, subject: 'paid rest breaks' },
        ],
      });
    } else {
      expect(manager?.scope).not.toHaveProperty('relatedStudies');
    }
    expect(next.task.original_request.context_refs).toEqual([]);
  },
);
