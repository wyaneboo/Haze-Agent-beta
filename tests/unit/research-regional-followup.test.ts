import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi, afterEach } from 'vitest';
import {
  TaskRuntime,
  localTaskIdentity as identity,
} from '../../app/tasks/runtime.js';
import { createExecutionRegistry } from '../../app/composition.js';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { webSearchCaptureSchema } from '../../app/contracts/web-search.js';
import { original } from '../../app/capabilities/research/assessment/materials.js';
import {
  emptyTopic,
  regionalRetry,
} from '../../app/capabilities/research/assessment/regional.js';

const env = { HAZE_RESEARCH_LITERATURE: 'europepmc' };
const jats = process.env.HAZE_CHECK_JATS_DIRECTORY;
const question =
  'How could Malaysia have reduced deaths attributable to haze in 2015?';

function open(directory: string) {
  const registry = createExecutionRegistry({ mode: 'live', env });
  const runtime = new TaskRuntime({
    stateDirectory: directory,
    mode: 'live',
    registry,
    env,
    model: {
      selection: { provider: 'scripted', model: 'test-manager' },
      complete: (input) =>
        Promise.resolve(
          JSON.stringify(fixtureDecision(input.context as ManagerContext)),
        ),
    },
  });
  const reader = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: join(directory, 'damage-evidence'),
    resolveArtifact: (r, c) => runtime.store.artifact(r.id, c.identity, r),
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  registry.tools.set(reader.id, reader);
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  const repo = service.repository(identity);
  async function finish(taskId: string) {
    await expect
      .poll(
        () => {
          service.tick(identity);
          return repo.byTask(taskId)?.finished_at;
        },
        { timeout: 32000, interval: 120 },
      )
      .toBeTruthy();
    const task = runtime.store.read(taskId, identity);
    expect(task.status, JSON.stringify(task.error)).toBe('completed');
    const item = repo.byTask(taskId)!;
    expect(item.current).toBe(true);
    const originals = item.sources.map((r) =>
      runtime.store.artifact(r.id, identity, r),
    );
    const receipts = originals.flatMap(
      (a) => webSearchCaptureSchema.safeParse(a.content).data ?? [],
    );
    return { task, item, originals, receipts };
  }
  return { runtime, repo, service, finish };
}
afterEach(() => vi.unstubAllGlobals());
function provider() {
  const queries: string[] = [],
    reads: string[] = [];
  vi.stubGlobal('fetch', (raw: URL | string) => {
    const url = new URL(String(raw));
    if (url.hostname !== 'www.ebi.ac.uk') throw Error('Unexpected endpoint');
    if (url.pathname.endsWith('/search')) {
      const terms = url.searchParams.get('query')!;
      queries.push(terms);
      const ids =
        queries.length === 1
          ? ['9131']
          : queries.length === 3
            ? ['9133', ...(jats ? ['7007093'] : [])]
            : [];
      const result = ids.map((id) => ({
        id,
        source: 'MED',
        pmcid: 'PMC' + id,
        title: 'Fire smoke and mortality in Equatorial Asia',
        isOpenAccess: 'Y',
        inEPMC: 'Y',
        firstPublicationDate: '2021-05-18',
      }));
      return Promise.resolve(
        Response.json({ hitCount: result.length, resultList: { result } }),
      );
    }
    const id = url.pathname.split('/').at(-2)!;
    reads.push(id);
    if (jats && id === 'PMC7007093')
      return Promise.resolve(
        new Response(readFileSync(join(jats, 'my-literature-PMC7007093.xml')), {
          headers: { 'content-type': 'application/xml' },
        }),
      );
    const text =
      id === 'PMC9131'
        ? 'The 2015 fires caused economic losses associated with health impacts, with US$850 million for Malaysia.</p><p>We estimated the impact of peatland restoration on fire losses.'
        : 'Researchers tested peatland restoration to reduce haze mortality in Malaysia in 2015. They found no significant benefit.';
    return Promise.resolve(
      new Response('<article><body><p>' + text + '</p></body></article>', {
        headers: { 'content-type': 'application/xml' },
      }),
    );
  });
  return { queries, reads };
}

it('changes an empty intervention lookup after restart, using only a public topic and fresh evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'regional-followup-'));
  const { queries, reads } = provider();
  let session = open(directory);
  try {
    const prepared = session.service.library.prepareQuery(
      session.repo.scope,
      question,
    );
    const { task_id } = session.service.mutation(
      identity,
      randomUUID(),
      question,
      (repo) =>
        session.service.investigate(repo, question, 'mortality', prepared),
    );
    const first = await session.finish(task_id);
    expect(first.receipts.map((c) => c.result_count)).toEqual([1, 0]);
    expect(first.receipts[1]!.query).toContain('peatland restoration');
    expect(first.item.assessment!.baseline).toBeNull();
    const id = first.item.objective_id;
    const prior = session.repo.objective(id);
    const empty = first.receipts[1]!;
    const now = Date.now();
    const topic = 'peatland restoration';
    expect(prior.regionalRetry).toBeTruthy();
    expect(emptyTopic(prior, topic, empty, now)).toBe(prior.regionalRetry);
    expect(
      emptyTopic(
        prior,
        topic,
        { ...empty, response_sha256: 'a'.repeat(64) },
        now,
      ),
    ).toBeUndefined();
    expect(
      emptyTopic(prior, topic, { ...empty, result_count: 1 }, now),
    ).toBeUndefined();
    expect(emptyTopic(prior, topic, first.receipts[0]!, now)).toBeUndefined();
    expect(emptyTopic(prior, 'private words', empty, now)).toBeUndefined();
    for (const change of [
      { id: randomUUID() },
      { grants: [] },
      { question: question.replace('2015', '2016') },
      { question: question.replace('Malaysia', 'Klang') },
      { inputs: first.item.sources },
      { category: 'productivity' as const },
      { regionalRetry: 'a'.repeat(64) },
    ])
      expect(regionalRetry({ ...prior, ...change }, now)).toBeUndefined();
    expect(regionalRetry(prior, Date.UTC(2015, 11, 30))).toBeUndefined();
    await session.runtime.close();
    session = open(directory);
    const { runtime, repo, service, finish } = session;
    runtime.store.transaction(() => {
      const { settings } = repo.state();
      service.configure(repo, 1, {
        ...settings,
        categories: settings.categories.map((c) => ({ ...c, enabled: false })),
        daily: { model_calls: 230, tool_calls: 230, searches: 230 },
      });
      service.promote(repo, id, first.item.objective_revision);
      service.control(repo, 2, 'start');
    });
    service.tick(identity);
    const newTask = repo.objective(id).task_id!;
    expect(newTask).not.toEqual(task_id);
    const second = await finish(newTask);
    expect(second.receipts.map((s) => s.query)).toEqual([
      first.receipts[1]!.query + ' regional full text',
    ]);
    expect(second.item.charged.searches).toBe(1);
    expect(second.task.original_request.context_refs).toEqual([]);
    expect(
      second.item.assessment?.history.some((h) => /regional/i.test(h.action)),
    ).toBe(true);
    expect(second.item.assessment?.leads?.[0]?.mechanism).toBe(
      'peatland restoration',
    );
    expect(second.item.assessment?.baseline).toBeNull();
    expect(second.item.assessment?.highestPotential).toEqual([]);
    expect(second.item.assessment?.scientificallyQualified).toBe(false);
    expect(
      second.originals.flatMap((a) => original(a)?.source_url ?? []),
    ).toContainEqual(expect.stringContaining('/PMC9133/'));
    expect([...reads].sort()).toEqual(
      ['PMC9131', 'PMC9133', ...(jats ? ['PMC7007093'] : [])].sort(),
    );
    if (jats) {
      expect(second.task.result?.answer).toMatch(/2020.{1,10}29/i);
      const source = second.originals.find((a) =>
        original(a)?.source_url.includes('PMC7007093'),
      )!;
      expect(
        second.item.assessment?.history.some(
          (step) =>
            step.sources.includes(source.id) && /2020/.test(step.result),
        ),
      ).toBe(true);
      expect(second.item.assessment?.coverage?.readings ?? []).toEqual([]);
    }
    expect(queries.join(' ')).not.toMatch(/9131|9133|850|million/);
    const objective = repo.objective(id);
    objective.trigger_code = 'literature';
    objective.next_due = new Date(0).toISOString();
    repo.saveObjective(objective);
    service.tick(identity);
    const last = await finish(repo.objective(id).task_id!);
    expect(last.receipts).toHaveLength(1);
    expect(last.receipts[0]!.query).toContain('peer reviewed studies');
    expect(last.receipts[0]!.query).not.toContain('regional full text');
    runtime.store.transaction(() =>
      service.control(repo, repo.state().revision, 'stop'),
    );
  } finally {
    await session.runtime.close();
    await rm(directory, { force: true, recursive: true });
  }
}, 100000);
