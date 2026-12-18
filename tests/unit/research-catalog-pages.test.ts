import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { fixtureDecision } from '../../app/agents/manager/fixture.js';
import {
  cataloguePage,
  confirmsEmptyPage,
  fetchEuropePmcSearch,
} from '../../app/adapters/haze-sources/europe-pmc.js';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import { exactEvidenceRef } from '../../app/capabilities/damage-evidence-review/science.js';
import { artifactSchema } from '../../app/contracts/artifacts.js';
import { contractHash } from '../../app/contracts/json.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import { createExecutionRegistry } from '../../app/composition.js';
import type { ManagerContext } from '../../app/contracts/manager.js';
import {
  webSearchCaptureSchema,
  webSearchQuerySchema,
} from '../../app/contracts/web-search.js';
import {
  TaskRuntime,
  localTaskIdentity as identity,
} from '../../app/tasks/runtime.js';

const env = { HAZE_RESEARCH_LITERATURE: 'europepmc' };
function open(directory: string) {
  const runtime = new TaskRuntime({
    registry: createExecutionRegistry({ mode: 'live', env }),
    mode: 'live',
    stateDirectory: directory,
    env,
    limits: { per_tool: { 'haze-web-search': 1 } },
    model: {
      selection: { provider: 'scripted', model: 'test-manager' },
      complete(input) {
        return Promise.resolve(
          JSON.stringify(fixtureDecision(input.context as ManagerContext)),
        );
      },
    },
  });
  const service = runtime.extension('research')!.service as ResearchCoordinator;
  return { runtime, service, repo: service.repository(identity) };
}
const page2 = 'AoIIQKsQtyg0MjQ5NDc4NA==';
const page3 = 'AoIIQKsQ+yg0MjQ5NDc4Ng==';
function reply(url: URL) {
  const cursor = url.searchParams.get('cursorMark') ?? '*';
  const page = ['*', page2, page3].indexOf(cursor) + 1;
  if (!page) throw new Error('Unknown page');
  const result = Array.from({ length: page === 3 ? 1 : 5 }, (_, i) => ({
    pmcid: 'PMC' + (1000 + page * 10 + i),
    title: 'Mortality research in Malaysia',
    isOpenAccess: 'Y',
    inEPMC: 'Y',
    ...(page === 3 ? { firstPublicationDate: '2022-01-01' } : {}),
  }));
  return {
    version: '6.9',
    hitCount: 11,
    nextCursorMark: page === 1 ? page2 : page3,
    nextPageUrl: 'https://example.invalid/forbidden',
    request: {
      queryString: url.searchParams.get('query'),
      pageSize: 5,
      resultType: 'core',
      cursorMark: cursor,
      sort: '',
      synonym: false,
    },
    resultList: { result },
  };
}
afterEach(() => vi.unstubAllGlobals());

it('uses only the exact provider-issued continuation from a pinned current-workspace capture', async () => {
  const query = webSearchQuerySchema.parse({
    schema_version: 'haze.websearch.query.v1',
    catalog: 'europepmc',
    max_results: 5,
    topic: 'general',
    query:
      'Malaysia deaths attributable to haze interventions feasibility field trials alternative interventions',
  });
  const transport = vi.fn((address: string) => {
    const url = new URL(address);
    const result = reply(url);
    // A provider that ignored the cursor must not masquerade as the next page.
    result.request.cursorMark = '*';
    return Promise.resolve(Response.json(result));
  });
  vi.stubGlobal('fetch', transport);
  const [tool] = createWebSearchTools({ mode: 'live', env });
  const context = {
    taskId: randomUUID(),
    runId: randomUUID(),
    assignmentId: randomUUID(),
    assignmentRevision: 1,
    objectiveRevision: 1,
    generation: 1,
    identity,
    deadline: new Date(Date.now() + 30000).toISOString(),
    signal: new AbortController().signal,
    inputs: [],
    outputs: [],
    peers: [],
  };
  const content = webSearchCaptureSchema.parse(
    await tool!.execute(query, context),
  );
  const source = artifactSchema.parse({
    schema_version: 'haze.artifact.v3',
    id: randomUUID(),
    version: 1,
    identity,
    content,
    kind: 'websearch.capture',
    created_at: new Date().toISOString(),
    sha256: contractHash(content),
    producer: { kind: 'assignment', id: context.assignmentId },
    assignment_id: context.assignmentId,
    evidence_origin: 'external_source',
    dependencies: [],
  });
  expect(cataloguePage(source, query)?.next).toBe(page2);
  const next = { ...query, catalog_after: exactEvidenceRef(source) };
  expect(
    confirmsEmptyPage(
      Buffer.from('{"hitCount":0,"resultList":{"result":[]}}'),
      next,
    ),
  ).toBe(false);
  for (const invalid of [
    { ...next, catalog_after: page2 },
    { ...next, cursorMark: page2 },
    { ...next, catalog: undefined },
    { ...next, max_results: 10 },
  ])
    expect(webSearchQuerySchema.safeParse(invalid).success).toBe(false);
  await expect(tool!.execute(next, context)).rejects.toThrow();
  await expect(
    tool!.execute(next, {
      ...context,
      inputs: [source],
      identity: { ...identity, workspace: 'foreign' },
    }),
  ).rejects.toThrow();
  const invoke = (request = next, previous = source) =>
    fetchEuropePmcSearch(request, context.signal, Date.now() + 30000, previous);
  await expect(
    invoke({ ...next, query: query.query.replace('deaths', 'workdays') }),
  ).rejects.toThrow();
  await expect(invoke(next, { ...source, version: 2 })).rejects.toThrow();
  for (const contents of [
    { ...content, response_sha256: 'f'.repeat(64) },
    {
      ...content,
      attempts: [{ at: content.retrieved_at, outcome: 'HTTP 429' }],
    },
    { ...content, results: content.results.slice(1) },
  ]) {
    const altered = artifactSchema.parse({
      ...source,
      content: contents,
      sha256: contractHash(contents),
    });
    await expect(
      invoke({ ...next, catalog_after: exactEvidenceRef(altered) }, altered),
    ).rejects.toThrow();
  }
  expect(transport).toHaveBeenCalledTimes(1);
  await expect(invoke()).rejects.toThrow(/page|cursor/i);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('cycles through 1/2/1/3 across a restart and opens a late study with one search per investigation', async () => {
  const urls: URL[] = [];
  const documents: string[] = [];
  vi.stubGlobal('fetch', (address: string) => {
    const url = new URL(address);
    if (url.hostname !== 'www.ebi.ac.uk')
      throw new Error('Unexpected provider');
    if (url.pathname.endsWith('/search')) {
      urls.push(url);
      const page = reply(url);
      if (urls.length === 3) {
        // New indexing changes the top page. Preserve the deeper position.
        page.hitCount = 1000;
        page.nextCursorMark = 'AoIIQKsQtyg0MjQ5NDc4Mg==';
        page.resultList.result[0]!.pmcid = 'PMC9999';
      }
      return Promise.resolve(Response.json(page));
    }
    documents.push(url.pathname);
    return Promise.resolve(
      new Response(
        '<article><body><p>In 2015 researchers studied deaths caused by haze in Malaysia.</p></body></article>',
        { headers: { 'content-type': 'application/xml' } },
      ),
    );
  });
  const directory = await mkdtemp(join(tmpdir(), 'haze-catalog-pages-'));
  let app = open(directory);
  try {
    const settings = app.repo.state().settings;
    app.runtime.store.transaction(() => {
      app.service.configure(app.repo, 1, {
        ...settings,
        concurrency: 1,
        investigate_uncertainty: false,
        categories: settings.categories.map((c) => ({
          ...c,
          enabled: c.id === 'mortality',
        })),
        daily: { model_calls: 250, tool_calls: 250, searches: 4 },
      });
      app.service.control(app.repo, 2, 'start');
    });
    const id = app.repo.ongoing()[0]!.id;
    for (const [index, cursor] of ['*', page2, '*', page3].entries()) {
      if (index === 2) {
        await app.runtime.close();
        app = open(directory);
      }
      const { runtime, repo, service } = app;
      if (index) {
        const objective = repo.objective(id);
        objective.trigger_code = 'discovery';
        objective.next_due = new Date(0).toISOString();
        runtime.store.transaction(() => repo.saveObjective(objective));
      }
      service.tick(identity);
      const taskId = repo.objective(id).task_id!;
      await expect
        .poll(
          () => {
            service.tick(identity);
            return repo.byTask(taskId)?.finished_at;
          },
          { timeout: 20000 },
        )
        .toBeTruthy();
      const item = repo.byTask(taskId)!;
      const task = runtime.store.read(taskId, identity);
      expect(item.current, JSON.stringify({ index, error: task.error })).toBe(
        true,
      );
      expect(item.charged.searches).toBe(1);
      expect(item.reserved.searches).toBe(1);
      expect(urls).toHaveLength(index + 1);
      expect(urls[index]!.searchParams.get('cursorMark') ?? '*').toBe(cursor);
      expect(urls[index]!.searchParams.get('query')).toBe(
        urls[0]!.searchParams.get('query'),
      );
      const receipt = item.sources
        .map((ref) => runtime.store.artifact(ref.id, identity, ref))
        .find((a) => a.kind === 'websearch.capture' && a.task_id === taskId)!;
      const saved = webSearchCaptureSchema.parse(receipt.content);
      if (index === 2) {
        expect(saved.results[0]?.url).toMatch(/PMC9999/);
        expect(repo.objective(id).cataloguePages).toMatchObject([
          { depth: 2, total: 11, refresh: false },
        ]);
      }
      expect(saved.result_count).toBe(index === 3 ? 1 : 5);
      expect(item.assessment?.coverage?.discovered).toBe(saved.result_count);
      if (cursor === '*')
        expect(saved.request).not.toHaveProperty('catalog_after');
      else {
        expect(receipt.dependencies).toHaveLength(0);
        expect(task.original_request.context_refs).toHaveLength(1);
        expect(saved.request).toMatchObject({
          catalog_after: task.original_request.context_refs[0],
        });
      }
    }
    expect(documents).toEqual([
      '/europepmc/webservices/rest/PMC1030/fullTextXML',
    ]);
    expect(app.repo.ongoing().find((o) => o.discovery)?.question).toMatch(
      /2015/,
    );
    expect(app.repo.objective(id).cataloguePages).toEqual([]);
    expect(app.service.status(app.repo).budget.searches.available).toBe(0);
  } finally {
    await app.runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
}, 90000);
