import { expect, it, vi } from 'vitest';
import { captureFingerprint } from '../../app/capabilities/research/capture.js';
import { localTaskIdentity } from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';

it('reuses unchanged bytes after a fresh discovery and successful recheck of an aged document', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const { run, searches, documents, runtime } = await setup(
      'live',
      0,
      'unchanged',
    );
    await run();
    vi.setSystemTime(Date.now() + 7 * 3600000);
    const checked = await run();
    expect(searches).toHaveLength(2);
    expect(documents).toHaveLength(2);
    const source = checked.item.sources.find(
      (ref) =>
        runtime.store.artifact(ref.id, localTaskIdentity, ref).kind ===
        'damage.evidence.capture',
    );
    expect(source).toBeDefined();
    const repeated = await run();
    expect(repeated.task.original_request.context_refs).toContainEqual(source);
    expect(searches).toHaveLength(2);
    expect(documents).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
}, 60000);

it('counts a capture once across maintenance and tool results and tracks unrecognised versions by hash', () => {
  const kind = 'damage.evidence.capture';
  const direct = { kind, content: { capture_id: 'a' }, sha256: '1' };
  const wrapped = { kind, content: { capture: direct.content }, sha256: '2' };
  const other = { kind, content: null, sha256: '3' };
  const expected = captureFingerprint([direct, other]);
  expect(captureFingerprint([other, wrapped, direct])).toBe(expected);
  expect(captureFingerprint([wrapped, other])).toBe(expected);
  expect(captureFingerprint([direct, { ...other, sha256: '4' }])).not.toBe(
    expected,
  );
});

it('keeps the scheduling fingerprint across retrievals until the underlying source changes', async () => {
  async function reader() {
    const { run, service, repo, runtime } = await setup('live', 0, true);
    async function read() {
      const { item } = await run();
      const source = item.sources.find(
        (ref) =>
          runtime.store.artifact(ref.id, localTaskIdentity, ref).kind ===
          'damage.evidence.capture',
      )!;
      expect(source).toBeDefined();
      const fingerprint = repo.objective(item.objective_id).fingerprint;
      expect(fingerprint).toBeTruthy();
      return { source, fingerprint };
    }
    return { read, service, repo };
  }
  const first = await (await reader()).read();
  const { read, service, repo } = await reader();
  const retry = await read();
  expect(retry.source.sha256).not.toBe(first.source.sha256);
  expect(retry.fingerprint).toBe(first.fingerprint);

  service.library.sourceChanged(repo.scope, retry.source, {
    ...retry.source,
    version: 2,
    sha256: 'e'.repeat(64),
  });
  expect((await read()).fingerprint).not.toBe(first.fingerprint);
}, 60000);
