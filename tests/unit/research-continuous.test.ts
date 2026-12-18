import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createExecutionRegistry } from '../../app/composition.js';
import type { ResearchCoordinator } from '../../app/capabilities/research/coordinator.js';
import {
  defaults,
  settingsSchema,
} from '../../app/capabilities/research/policy.js';
import { TaskRuntime, localTaskIdentity } from '../../app/tasks/runtime.js';

it.each(['task', 'researcher'])(
  'settles a paused reservation at its deadline during a long idle interval (%s pause)',
  async (pause) => {
    const directory = await mkdtemp(join(tmpdir(), 'research-idle-'));
    vi.useFakeTimers({
      now: Date.parse('2026-01-01T00:00:00Z'),
      toFake: ['Date', 'setTimeout', 'clearTimeout'],
    });
    const dispatched: string[] = [];
    const runtime = new TaskRuntime({
      mode: 'fixture',
      stateDirectory: directory,
      env: {},
      registry: createExecutionRegistry({ mode: 'fixture', env: {} }),
      dispatchTask(id) {
        dispatched.push(id);
      },
    });
    try {
      const service = runtime.extension('research')!
        .service as ResearchCoordinator;
      const repo = service.repository(localTaskIdentity);
      const { store } = runtime;
      service.recover(localTaskIdentity);
      service.start();
      store.transaction(() => {
        service.configure(repo, 1, {
          ...defaults,
          concurrency: 1,
          idleMinutes: 720,
          daily: { model_calls: 40, tool_calls: 40, searches: 40 },
          categories: defaults.categories.map((c) => ({
            ...c,
            enabled: ['mortality', 'public_health'].includes(c.id),
          })),
        });
        service.control(repo, 2, 'start');
      });
      const task = store.read(dispatched[0]!, localTaskIdentity);
      if (pause === 'researcher') {
        store.transaction(() => service.control(repo, 3, 'pause'));
      } else {
        runtime.control(
          task.id,
          {
            schema_version: 'haze.task.control.v3',
            action: 'pause',
            expected_generation: task.generation,
            expected_objective_revision: task.objective_revision,
            expected_run_id: task.current_run_id,
            expected_state_revision: task.state_revision,
          },
          'individual-pause',
        );
      }
      // The clock alone must settle the original five-minute reservation.
      // No polling, new traces or manual ticks can wake the researcher.
      await vi.advanceTimersByTimeAsync(
        Date.parse(task.limits.deadline) - Date.now() - 1,
      );
      expect(dispatched).toEqual([task.id]);
      expect(store.read(task.id, localTaskIdentity).status).toBe('paused');
      expect(service.status(repo).budget.model_calls.reserved).toBe(40);
      await vi.advanceTimersByTimeAsync(1);
      expect(store.read(task.id, localTaskIdentity).status).toBe('cancelled');
      expect(repo.byTask(task.id)?.finished_at).toBe(task.limits.deadline);
      if (pause === 'researcher') {
        expect(dispatched).toEqual([task.id]);
        expect(service.status(repo)).toMatchObject({
          state: 'paused',
          budget: { model_calls: { reserved: 0 } },
        });
      } else {
        expect(dispatched).toHaveLength(2);
        expect(repo.open()).toMatchObject([
          { category: 'public_health', task_id: dispatched[1] },
        ]);
      }
    } finally {
      vi.useRealTimers();
      await runtime.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it('keeps priorities, daily budgets, idle wakeups and Stop across Malaysian midnights', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'research-continuous-'));
  vi.useFakeTimers({
    now: Date.parse('2026-01-01T15:59:00Z'),
    toFake: ['Date', 'setTimeout', 'clearTimeout'],
  });
  const dispatched: string[] = [];
  const runtime = new TaskRuntime({
    mode: 'fixture',
    stateDirectory: directory,
    env: {},
    registry: createExecutionRegistry({ mode: 'fixture', env: {} }),
    dispatchTask(id) {
      dispatched.push(id);
    },
  });
  try {
    const service = runtime.extension('research')!
      .service as ResearchCoordinator;
    const repo = service.repository(localTaskIdentity);
    const { store } = runtime;
    const status = () => service.status(repo);
    const control = (action: 'start' | 'stop') =>
      store.transaction(() =>
        service.control(repo, repo.state().revision, action),
      );
    // A single charged turn leaves too little headroom to reserve another
    // investigation today. Exercise the durable ledger with no provider.
    function settleFailedTurn(id: string) {
      const task = store.read(id, localTaskIdentity);
      const manager = store.ensureManager(id, task.current_run_id, {
        role: 'Manager',
        definition_id: 'core.manager.coordinator',
        definition_version: '4',
        capability: 'core.manager',
        brief: 'Check the next research question.',
        max_model_calls: 1,
      });
      store.acquireAssignment(id, manager.id);
      const attempt = store.chargeAttempt(id, manager.id, 'model');
      store.completeAttempt(id, attempt.id, {
        error: 'Synthetic interruption',
      });
      store.stop(id, 'failed', 'provider_error', 'Synthetic interruption');
      service.tick(localTaskIdentity);
      expect(status().budget.model_calls).toMatchObject({
        charged: 1,
        reserved: 0,
        available: 39,
      });
    }
    service.recover(localTaskIdentity);
    service.start();
    store.transaction(() =>
      service.configure(
        repo,
        repo.state().revision,
        settingsSchema.parse({
          ...defaults,
          concurrency: 1,
          adaptive: false,
          idleMinutes: 720,
          daily: { model_calls: 40, tool_calls: 40, searches: 40 },
          categories: defaults.categories.map((c) => ({
            ...c,
            enabled: ['mortality', 'public_health'].includes(c.id),
          })),
        }),
      ),
    );
    control('start');
    expect(repo.open().map((item) => item.category)).toEqual(['mortality']);
    settleFailedTurn(dispatched[0]!);
    expect(status()).toMatchObject({
      active: 0,
      backlog: 1,
      next_due: '2026-01-01T16:00:00.000Z',
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(dispatched).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(repo.open().map((item) => item.category)).toEqual(['public_health']);
    expect(status().budget.model_calls).toMatchObject({
      charged: 0,
      reserved: 40,
    });
    settleFailedTurn(dispatched[1]!);
    // After both categories have run, no work is due until the news check.
    expect(status()).toMatchObject({
      active: 0,
      backlog: 0,
      next_due: '2026-01-01T16:09:00.000Z',
    });
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    expect(status()).toMatchObject({
      active: 0,
      backlog: 1,
      next_due: '2026-01-02T16:00:00.000Z',
    });
    expect(dispatched).toHaveLength(2);
    await vi.advanceTimersByTimeAsync((24 * 60 - 9) * 60_000);
    expect(repo.open()).toMatchObject([
      { category: 'mortality', trigger_code: 'news' },
    ]);
    expect(status().budget.model_calls).toMatchObject({
      charged: 0,
      reserved: 40,
    });
    service.tick(localTaskIdentity);
    expect(new Set(dispatched).size).toBe(3);
    control('stop');
    await vi.advanceTimersByTimeAsync(48 * 60 * 60_000);
    expect(dispatched).toHaveLength(3);
    expect(status()).toMatchObject({
      state: 'stopped',
      active: 0,
      next_due: null,
      budget: { model_calls: { charged: 0, reserved: 0 } },
    });
    expect(store.read(dispatched[2]!, localTaskIdentity).status).toBe(
      'cancelled',
    );
  } finally {
    vi.useRealTimers();
    await runtime.close();
    await rm(directory, { recursive: true, force: true });
  }
});
