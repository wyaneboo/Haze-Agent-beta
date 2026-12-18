import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fetchTavilySearch } from '../../app/adapters/haze-sources/tavily.js';
import { createWebSearchTools } from '../../app/capabilities/evidence-collection/web-search.js';
import type { ToolContext } from '../../app/orchestration/ports.js';

const now = Date.parse('2026-12-17T12:00:00Z');
const request = { query: 'Malaysia haze', max_results: 1 };
const transport = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers({ now });
  transport
    .mockReset()
    .mockImplementation(() => Promise.resolve(Response.json({ results: [] })));
  vi.stubGlobal('fetch', transport);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function refused(status: number, retryAfter?: string) {
  return new Response('Private upstream error body', {
    status,
    headers: retryAfter === undefined ? {} : { 'Retry-After': retryAfter },
  });
}
function search(key: string, signal = new AbortController().signal) {
  return fetchTavilySearch(key, request, signal);
}
function assignment(key: string, deadline = now + 60000) {
  const [tool] = createWebSearchTools({ env: { TAVILY_API_KEY: key } });
  const context: ToolContext = {
    taskId: 'task',
    runId: 'run',
    assignmentId: 'search',
    assignmentRevision: 1,
    objectiveRevision: 1,
    generation: 1,
    identity: { workspace: 'local', principal: 'operator' },
    deadline: new Date(deadline).toISOString(),
    signal: new AbortController().signal,
    inputs: [],
    outputs: [],
    peers: [],
  };
  return tool!.execute(
    { schema_version: 'haze.websearch.query.v1', ...request },
    context,
  );
}

it('shares a provider delay across the news client and live research assignments, isolated by credential', async () => {
  transport.mockResolvedValueOnce(refused(429, '30'));
  const first = search('shared-secret').catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(3100);
  expect(await first).toMatchObject({
    name: 'SourceError',
    attempts: [{ outcome: 'HTTP 429' }],
    retryable: true,
  });
  expect(String(await first)).not.toMatch(/shared-secret|Private upstream/);
  await expect(assignment('shared-secret')).rejects.toThrow(/12:00:30/);
  await expect(search('another-key')).resolves.toMatchObject({ status: 200 });
  await vi.advanceTimersByTimeAsync(26899);
  await expect(search('shared-secret')).rejects.toMatchObject({ attempts: [] });
  expect(transport).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(assignment('shared-secret')).resolves.toMatchObject({
    provider: 'tavily',
  });
  expect(transport).toHaveBeenCalledTimes(3);
});

it('keeps the later HTTP-date when concurrent responses disagree', async () => {
  transport
    .mockResolvedValueOnce(refused(503, 'Thu, 17 Dec 2026 12:01:00 GMT'))
    .mockResolvedValueOnce(refused(429, '2'));
  const requests = Promise.allSettled([search('overlap'), search('overlap')]);
  await vi.advanceTimersByTimeAsync(59999);
  expect((await requests).map((r) => r.status)).toEqual([
    'rejected',
    'rejected',
  ]);
  await expect(search('overlap')).rejects.toMatchObject({ attempts: [] });
  expect(transport).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(search('overlap')).resolves.toMatchObject({ status: 200 });
});

it('rechecks a shared delay before retrying another job after a network error', async () => {
  transport
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(refused(429, '30'));
  const requests = Promise.allSettled([search('pending'), search('pending')]);
  await vi.advanceTimersByTimeAsync(3100);
  expect((await requests).map((r) => r.status)).toEqual([
    'rejected',
    'rejected',
  ]);
  expect(transport).toHaveBeenCalledTimes(2);
});

it('cancels a transient retry wait immediately when research stops', async () => {
  const controller = new AbortController();
  transport.mockResolvedValueOnce(refused(502));
  let failure: unknown;
  const pending = search('cancel', controller.signal).catch(
    (error: unknown) => {
      failure = error;
    },
  );
  await vi.advanceTimersByTimeAsync(1);
  controller.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(failure).toMatchObject({ name: 'SourceError', retryable: false });
  await pending;
  expect(transport).toHaveBeenCalledTimes(1);
});

it('does not start an expired assignment or retry beyond its deadline', async () => {
  await expect(assignment('expired-key', now)).rejects.toThrow(/deadline/);
  expect(transport).not.toHaveBeenCalled();
  transport.mockResolvedValueOnce(refused(502));
  const failure = assignment('expired-key', now + 400).catch(
    (error: unknown) => error,
  );
  await vi.advanceTimersByTimeAsync(3100);
  expect(String(await failure)).toMatch(/deadline/);
  expect(transport).toHaveBeenCalledTimes(1);
});

it('preserves the existing 1s and 2s retries on transient errors without provider guidance', async () => {
  transport
    .mockResolvedValueOnce(refused(502))
    .mockResolvedValueOnce(refused(503));
  const response = search('transient');
  await vi.advanceTimersByTimeAsync(999);
  expect(transport).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(transport).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1999);
  expect(transport).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect((await response).attempts.map((a) => a.outcome)).toEqual([
    'HTTP 502',
    'HTTP 503',
    'HTTP 200',
  ]);
});

it.each([undefined, 'invalid', '-10', '0', 'Wed, 16 Dec 2026 12:00:00 GMT'])(
  'applies a short cooldown to a 429 without a usable future delay (%s)',
  async (value) => {
    const key = 'fallback-' + String(value);
    transport.mockResolvedValueOnce(refused(429, value));
    const requests = [search(key).catch((error: unknown) => error)];
    await vi.advanceTimersByTimeAsync(100);
    requests.push(search(key).catch((error: unknown) => error));
    await vi.advanceTimersByTimeAsync(3100);
    expect(await Promise.all(requests)).toMatchObject([
      { attempts: [{ outcome: 'HTTP 429' }] },
      { attempts: [] },
    ]);
    expect(transport).toHaveBeenCalledTimes(1);
  },
);

it('bounds oversized provider delays without creating a long-running wait', async () => {
  transport.mockResolvedValueOnce(refused(429, '9'.repeat(100)));
  const first = search('huge').catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(3000);
  expect(String(await first)).toContain('2026-12-18T12:00:00');
  await expect(search('huge')).rejects.toMatchObject({ attempts: [] });
  vi.setSystemTime(now + 86400000);
  await expect(search('huge')).resolves.toMatchObject({ status: 200 });
});
