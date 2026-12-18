import { afterEach, expect, it, vi } from 'vitest';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import {
  webSearchCaptureSchema,
  type WebSearchCapture,
} from '../../app/contracts/web-search.js';
import { setup } from './helpers/research-reuse.js';

const env = { HAZE_RESEARCH_LITERATURE: 'europepmc' };
const question =
  'How could Malaysia have reduced workdays lost to haze in 2015?';

async function catalogue(
  adjust?: (capture: WebSearchCapture) => WebSearchCapture,
) {
  const session = await setup('live', 0, false, [], env);
  const [tool] = createWebSearchTools({ mode: 'live', env });
  session.registry.tools.set(
    tool!.id,
    adjust
      ? {
          ...tool!,
          async execute(input, context) {
            return adjust(
              webSearchCaptureSchema.parse(await tool!.execute(input, context)),
            );
          },
        }
      : tool!,
  );
  const requests: URL[] = [];
  vi.stubGlobal('fetch', (address: string) => {
    const url = new URL(address);
    requests.push(url);
    return Promise.resolve(
      Response.json({
        version: '6.9',
        hitCount: 0,
        resultList: { result: [] },
        request: {
          queryString: url.searchParams.get('query'),
          pageSize: 5,
          resultType: 'core',
          cursorMark: '*',
          sort: '',
          synonym: false,
        },
      }),
    );
  });
  return { ...session, requests };
}
afterEach(() => vi.unstubAllGlobals());

it('rechecks a recent, identical zero-match catalogue search without a new provider call', async () => {
  const { run, requests, runtime, repo } = await catalogue();
  const first = await run(question);
  const source = first.item.sources.find(
    (r) =>
      runtime.store.artifact(r.id, localTaskIdentity, r).kind ===
      'websearch.capture',
  );
  expect(source).toBeDefined();
  const second = await run(question);
  expect(requests).toHaveLength(1);
  expect(second.task.id).not.toBe(first.task.id);
  expect(second.task.original_request.context_refs).toEqual([source]);
  expect(second.task.original_request.scope).not.toHaveProperty('search');
  expect(second.item.charged.searches).toBe(0);
  expect(second.item.assessment).toMatchObject({
    status: 'gap',
    baseline: null,
    candidates: [],
    scientificallyQualified: false,
  });
  expect(
    second.task.assignments.some(
      (a) => a.definition_id === 'research.review' && a.status === 'completed',
    ),
  ).toBe(true);
  // An intervening reviewed copy cannot stand in for revoked original grants.
  const owner = repo.objective(first.item.objective_id);
  owner.grants = [];
  repo.saveObjective(owner);
  await run(question);
  expect(requests).toHaveLength(2);
}, 60000);

it('checks the original retrieval time against the configured literature interval', async () => {
  const { run, requests, service, repo, runtime } = await catalogue(
    (capture) => ({
      ...capture,
      retrieved_at: new Date(Date.now() - 45 * 60000).toISOString(),
    }),
  );
  const state = repo.state();
  state.settings.cadence.literature.normal = 45;
  runtime.store.transaction(() =>
    service.configure(repo, state.revision, state.settings),
  );
  await run(question);
  await run(question);
  expect(requests).toHaveLength(2);
}, 45000);

it('searches again for a changed population or an explicit refresh even when the public query is identical', async () => {
  const { run, requests } = await catalogue();
  await run(question);
  await run(question + ' Restrict this to outdoor workers.');
  await run(question + ' Search afresh.');
  expect(requests).toHaveLength(3);
  expect(new Set(requests.map((url) => url.href)).size).toBe(1);
}, 60000);
