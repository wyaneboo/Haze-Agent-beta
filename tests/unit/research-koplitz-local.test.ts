import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createExecutionRegistry } from '../../app/composition.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';
import { DAMAGE_DOCUMENT_ACQUIRE_TOOL } from '../../app/capabilities/damage-evidence/tools.js';
import {
  koplitzRequest,
  koplitzSources,
} from '../../app/capabilities/research/assessment/koplitz.js';

async function isolated(
  directory: string | undefined,
  check: (
    read: (sourceId: string) => Promise<unknown>,
    root: string,
    requests: string[],
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'koplitz-local-'));
  const env: NodeJS.ProcessEnv =
    directory === undefined
      ? {}
      : { HAZE_KOPLITZ_2016_DIRECTORY: directory || root };
  const requests: string[] = [];
  const transport = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input) => {
      requests.push(input instanceof Request ? input.url : String(input));
      return Promise.resolve(new Response(null, { status: 404 }));
    });
  const registry = createExecutionRegistry({ mode: 'live', env });
  const runtime = new TaskRuntime({
    stateDirectory: root,
    mode: 'live',
    env,
    registry,
    dispatchTask: () => undefined,
  });
  try {
    const tool = registry.tools.get(DAMAGE_DOCUMENT_ACQUIRE_TOOL)!;
    const read = (id: string) =>
      tool.execute(
        { ...koplitzRequest(koplitzSources[0].id), source_id: id },
        {
          taskId: randomUUID(),
          runId: randomUUID(),
          assignmentId: randomUUID(),
          assignmentRevision: 1,
          objectiveRevision: 1,
          generation: 1,
          identity: localTaskIdentity,
          deadline: new Date(Date.now() + 10000).toISOString(),
          signal: new AbortController().signal,
          inputs: [],
          outputs: [],
          peers: [],
        },
      );
    await check(read, root, requests);
  } finally {
    transport.mockRestore();
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
}

it('uses local originals exclusively for the registered pair and preserves other downloads', async () => {
  await isolated('', async (read, root, requests) => {
    const [article, notes] = koplitzSources;
    await writeFile(join(root, article.file), Buffer.alloc(article.size));
    await expect(read(article.id)).rejects.toThrow(/Koplitz.*integrity/i);
    await expect(read(notes.id)).rejects.toThrow(/Koplitz/i);
    expect(requests).toEqual([]);
    await expect(read('crea-malaysia-2019')).rejects.toThrow('Source HTTP 404');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain('energyandcleanair.org');
  });
});

it('uses the institutional HTTPS endpoint when the local directory is unset', async () => {
  await isolated(undefined, async (read, _, requests) => {
    const source = koplitzSources[0];
    await expect(read(source.id)).rejects.toThrow('Source HTTP 404');
    expect(requests).toEqual([source.url]);
  });
});

const originals = process.env.HAZE_KOPLITZ_2016_DIRECTORY;
if (originals)
  it('opens the two real PDFs in an isolated live runtime without network access', async () => {
    await isolated(originals, async (read, _, requests) => {
      for (const source of koplitzSources) {
        await expect(read(source.id)).resolves.toMatchObject({
          capture: {
            raw_sha256: source.sha256,
            source_url: source.url,
            gaps: [],
          },
          attempt: { http_status: null, status: 'succeeded' },
        });
      }
      expect(requests).toEqual([]);
    });
  });
