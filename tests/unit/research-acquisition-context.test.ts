import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';

it('retains exact references to multiple originals through review and a later investigation', async () => {
  const { run, documents, registry, runtime } = await setup('live', 0, true);
  let searches = 0;
  const [tool] = createWebSearchTools({
    mode: 'live',
    search() {
      searches++;
      const raw = Buffer.from(
        JSON.stringify({
          results: [1, 2, 3, 4].map((n) => ({
            title: 'Klang haze workdays in September 2019 study ' + n,
            url: 'https://www.nature.com/articles/research-' + n,
            content: 'A lead for original data.',
          })),
        }),
      );
      const retrievedAt = new Date().toISOString();
      return Promise.resolve({
        raw,
        status: 200,
        sha256: createHash('sha256').update(raw).digest('hex'),
        retrievedAt,
        attempts: [{ at: retrievedAt, outcome: 'HTTP 200' }],
      });
    },
  });
  registry.tools.set(tool!.id, tool!);
  const first = await run();
  const originals = first.item.sources.filter(
    (ref) =>
      runtime.store.artifact(ref.id, localTaskIdentity, ref).kind ===
      'damage.evidence.capture',
  );
  expect(originals.length).toBeGreaterThan(1);
  expect(documents).toHaveLength(originals.length);
  const second = await run();
  expect(searches).toBe(1);
  expect(documents).toHaveLength(originals.length);
  expect(second.task.original_request.context_refs).toEqual(
    expect.arrayContaining(originals),
  );
  expect(second.item.assessment?.input.evidence).toEqual(
    expect.arrayContaining(originals),
  );
  expect(second.item.assessment).toMatchObject({
    status: 'gap',
    baseline: null,
    operationalAuthority: false,
    scientificallyQualified: false,
  });
}, 60000);
