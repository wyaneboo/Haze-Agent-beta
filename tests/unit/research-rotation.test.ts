import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { contractHash } from '../../app/contracts/json.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import {
  createDamageEvidenceTools,
  DAMAGE_DOCUMENT_ACQUIRE_TOOL,
} from '../../app/capabilities/damage-evidence/tools.js';
import { original } from '../../app/capabilities/research/assessment/materials.js';
import { setup } from './helpers/research-reuse.js';

it('remembers a topic when the evaluation replaces the article that prompted the search', async () => {
  const { runtime, registry, service, repo, directory } = await setup('live');
  const topic = 'peatland restoration';
  const query =
    'How could Malaysia have reduced deaths attributable to haze in 2015?';
  const urls = [
    'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC9102/fullTextXML',
    'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC9105/fullTextXML',
  ];
  const [search] = createWebSearchTools({
    mode: 'live',
    search({ query }) {
      const raw = Buffer.from(
        JSON.stringify({
          results: [
            {
              title: 'Malaysia haze mortality in 2015',
              url: urls[Number(query.includes(topic))],
              content: 'Haze and health research',
            },
          ],
        }),
      );
      const retrievedAt = new Date().toISOString();
      return Promise.resolve({
        raw,
        status: 200,
        retrievedAt,
        sha256: createHash('sha256').update(raw).digest('hex'),
        attempts: [{ at: retrievedAt, outcome: 'HTTP 200' }],
      });
    },
  });
  const reader = createDamageEvidenceTools({
    mode: 'live',
    archiveRoot: directory + '/damage-evidence',
    resolveArtifact: (ref, c) =>
      runtime.store.artifact(ref.id, c.identity, ref),
    fetch: (input) => {
      const text =
        input === urls[0]
          ? 'The 2015 fires caused economic losses associated with health impacts, with US$850 million for Malaysia.</p><p>We estimated the impact of peatland restoration on fire losses.'
          : 'Researchers tested peatland restoration to reduce haze mortality in Malaysia in 2015.';
      return Promise.resolve(
        new Response('<article><body><p>' + text + '</p></body></article>', {
          headers: { 'content-type': 'application/xml' },
        }),
      );
    },
  }).find((t) => t.id === DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
  registry.tools.set(search!.id, search!);
  registry.tools.set(reader.id, reader);
  const prepared = service.library.prepareQuery(repo.scope, query);
  const { task_id } = service.mutation(
    localTaskIdentity,
    randomUUID(),
    query,
    (store) => service.investigate(store, query, 'mortality', prepared),
  );
  await expect
    .poll(
      () => {
        service.tick(localTaskIdentity);
        return repo.byTask(task_id)?.finished_at;
      },
      { timeout: 20000, interval: 100 },
    )
    .toBeTruthy();
  const item = repo.byTask(task_id)!;
  expect(item.current).toBe(true);
  const artifacts = item.sources.map((r) =>
    runtime.store.artifact(r.id, localTaskIdentity, r),
  );
  const [first, second] = urls.map((url) =>
    artifacts.find((a) => original(a)?.source_url === url),
  );
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  expect(
    artifacts.some(
      (a) =>
        a.kind === 'websearch.capture' &&
        a.dependencies.some((d) => d.id === first!.id),
    ),
  ).toBe(true);
  expect(item.assessment?.leads).toMatchObject([
    { sourceId: second!.id, design: { topic } },
  ]);
  expect(repo.objective(item.objective_id).recentTopics).toEqual([
    contractHash(topic),
  ]);
}, 30000);

it('gives the next distinct intervention a turn after promotion and returns to earlier ideas on later literature checks', async () => {
  const { runtime, service, repo, run, searches } = await setup(
    'live',
    0,
    'alternatives',
  );
  const { item } = await run();
  const id = item.objective_id;
  const followups = () => searches.filter((q) => q.includes('adverse effects'));
  expect(followups()).toHaveLength(1);
  expect(followups()[0]).toContain('workplace protections');
  expect(item.assessment?.leads?.[0]?.checks?.[0]?.flags.join(' ')).toMatch(
    /inconclusive/,
  );
  const entries = service.library.search(repo.scope, 'staggered shifts', {
    limit: 10,
    synthetic: false,
    includeStale: false,
  }).items;
  const memory = entries.find((hit) => hit.mechanism === 'staggered shifts');
  expect(memory).toMatchObject({ status: 'gap', caseCount: 0 });
  expect(memory?.sources).toHaveLength(2);
  expect(memory?.nextEvidence?.join(' ')).toMatch(/inconclusive/);
  const { settings } = repo.state();
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((c) => ({ ...c, enabled: false })),
      daily: { model_calls: 250, tool_calls: 250, searches: 250 },
    });
    service.promote(repo, id, item.objective_revision);
    service.control(repo, 2, 'start');
  });
  for (const expected of ['paid rest breaks', 'workplace protections']) {
    const objective = repo.objective(id);
    objective.trigger_code = 'literature';
    objective.next_due = new Date(0).toISOString();
    repo.saveObjective(objective);
    service.tick(localTaskIdentity);
    const task = repo.objective(id).task_id!;
    expect(task).not.toBe(objective.task_id);
    await expect
      .poll(
        () => {
          service.tick(localTaskIdentity);
          return repo.byTask(task)?.finished_at;
        },
        { timeout: 30000, interval: 100 },
      )
      .toBeTruthy();
    const checked = repo.byTask(task)!;
    expect(checked.current).toBe(true);
    expect(checked.assessment?.candidates).toEqual([]);
    expect(checked.charged.searches).toBe(2);
    expect(followups().at(-1)).toContain(expected);
  }
  expect(followups()).toHaveLength(3);
  expect(followups().join(' ')).not.toContain('staggered');
  runtime.store.transaction(() => service.control(repo, 3, 'stop'));
}, 100000);
