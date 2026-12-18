import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import { objectiveFor } from '../../app/capabilities/research/scheduler.js';
import { createExecutionRegistry } from '../../app/composition.js';
import { taskRequestSchema } from '../../app/contracts/tasks.js';
import {
  TaskRuntime,
  localTaskIdentity as identity,
} from '../../app/tasks/runtime.js';
import { setup } from './helpers/research-reuse.js';

it('waits for the next permitted check when a revoked objective is overdue', async () => {
  const { runtime, service, repo } = await setup('live');
  const now = Date.now();
  const revoked = objectiveFor(
    'Research historical haze deaths in Malaysia.',
    'mortality',
    now,
    'autonomous',
  );
  revoked.grants = [];
  const upcoming = objectiveFor(
    'Research lost workdays from haze in Malaysia.',
    'productivity',
    now + 60000,
    'autonomous',
  );
  const { settings } = repo.state();
  runtime.store.transaction(() => {
    service.configure(repo, 1, {
      ...settings,
      categories: settings.categories.map((row) => ({
        ...row,
        enabled: row.id === 'mortality' || row.id === 'productivity',
      })),
    });
    repo.saveObjective(revoked);
    repo.saveObjective(upcoming);
    service.control(repo, 2, 'start');
  });
  service.tick(identity);
  expect(repo.open()).toHaveLength(0);
  const status = service.status(repo);
  expect(status.next_due).toBe(upcoming.next_due);
  expect(status.reason).toMatch(/permission/i);
});

it('isolates a revoked promoted source across ticks, restart and daily reset without admitting it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'research-revoked-source-'));
  vi.useFakeTimers({
    now: Date.parse('2026-01-01T15:59:00Z'),
    toFake: ['Date'],
  });
  const dispatched: string[] = [];
  function open() {
    const runtime = new TaskRuntime({
      mode: 'fixture',
      env: {},
      registry: createExecutionRegistry({ mode: 'fixture', env: {} }),
      stateDirectory: root,
      dispatchTask(id) {
        dispatched.push(id);
      },
    });
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    return {
      runtime,
      service,
      repo: service.repository(identity),
      store: runtime.store,
    };
  }
  let app = open();
  try {
    const { store, service, repo } = app;
    const tool = 'haze-damage-data-acquire';
    const owner = store.admit(
      taskRequestSchema.parse({
        schema_version: 'haze.task.request.v3',
        objective: 'Keep a local historical observation.',
      }),
      identity,
      randomUUID(),
      { mode: 'fixture', tools: [tool] },
    ).task;
    const { id, version, sha256 } = store.retainEvidenceRevision(
      owner.id,
      identity,
      { observation: 1 },
      'synthetic_fixture',
    );
    const pin = { id, version, sha256 };
    const finish = (id: string) =>
      store.stop(
        id,
        'failed',
        'provider_error',
        'Test ended before provider dispatch.',
      );
    finish(owner.id);
    const request = store.transaction(() =>
      service.investigate(
        repo,
        'Research how to reduce lost workdays due to haze in Klang during September 2019.',
        'productivity',
        undefined,
        { context_refs: [pin] },
      ),
    );
    const key = repo.byTask(request.task_id)!.objective_id;
    finish(request.task_id);
    service.tick(identity);
    store.transaction(() => service.promote(repo, key, 1));
    const before = store.read(owner.id, identity);
    store.control(owner.id, identity, randomUUID(), {
      schema_version: 'haze.task.control.v3',
      action: 'revoke',
      expected_run_id: before.current_run_id,
      expected_generation: before.generation,
      expected_objective_revision: before.objective_revision,
      expected_state_revision: before.state_revision,
      revoked_tools: [tool],
    });
    const settings = repo.state().settings;
    store.transaction(() =>
      service.configure(repo, 1, {
        ...settings,
        categories: settings.categories.map((c) => ({
          ...c,
          enabled: c.id === 'mortality',
        })),
      }),
    );
    dispatched.length = 0;
    store.transaction(() => service.control(repo, 2, 'start'));
    function verifyHealthy() {
      expect(app.repo.open().map((i) => i.category)).toEqual(['mortality']);
      expect(app.service.status(app.repo).budget.model_calls).toMatchObject({
        reserved: 40,
        charged: 0,
      });
      const held = app.repo.objective(key);
      expect(held.reason).toMatch(/revoked/i);
      expect(held).toMatchObject({
        inputs: [pin],
        status: 'held',
        next_due: new Date(
          Date.now() + settings.idleMinutes * 60000,
        ).toISOString(),
        task_id: request.task_id,
      });
      expect(() => app.store.artifact(pin.id, identity, pin)).toThrow(
        /revoked/i,
      );
    }
    verifyHealthy();
    const retryAt = repo.objective(key).next_due;
    vi.advanceTimersByTime(1000);
    service.tick(identity);
    expect(repo.objective(key).next_due).toBe(retryAt);
    expect(dispatched).toHaveLength(1);
    finish(dispatched[0]!);
    service.tick(identity);
    await app.runtime.close();
    vi.setSystemTime(Date.now() + 86400000);
    app = open();
    app.service.tick(identity);
    verifyHealthy();
    expect(dispatched).toHaveLength(2);
  } finally {
    await app.runtime.close();
    vi.useRealTimers();
    await rm(root, { recursive: true, force: true });
  }
});
