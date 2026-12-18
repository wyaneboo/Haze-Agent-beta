import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  taskRequestSchema,
  type TaskRecord,
} from '../../app/contracts/tasks.js';
import { TaskStore } from '../../app/tasks/store.js';

it('polls only active current runs without reopening the history of stopped tasks', () => {
  const root = resolve(tmpdir());
  const dir = mkdtempSync(join(root, 'haze-capacity-check-'));
  if (dirname(dir) !== root) throw Error('Unexpected temporary directory.');
  const store = new TaskStore(dir);
  const admit = (principal: string) =>
    store.admit(
      taskRequestSchema.parse({
        schema_version: 'haze.task.request.v3',
        objective: 'Check a source.',
      }),
      { principal, workspace: 'capacity-check' },
      randomUUID(),
      { mode: 'fixture', tools: [] },
    ).task;
  const control = (task: TaskRecord, action: 'pause' | 'continue') =>
    store.control(task.id, task.identity, randomUUID(), {
      schema_version: 'haze.task.control.v3',
      expected_objective_revision: task.objective_revision,
      expected_run_id: task.current_run_id,
      expected_generation: task.generation,
      expected_state_revision: task.state_revision,
      action,
    });
  try {
    const paused = admit('second');
    control(paused, 'pause');
    for (const status of ['failed', 'timed_out'] as const) {
      store.stop(admit('past').id, status, 'test', 'Closed historical task');
    }
    const active = admit('first');
    const [job] = store.createAssignments(
      active.id,
      active.current_run_id,
      active.objective_revision,
      [
        {
          role: 'HazeOps',
          definition_id: 'test.source',
          capability: 'test',
          definition_version: '3',
          brief: 'Read the source.',
        },
      ],
    );
    store.acquireAssignment(active.id, job!.id);
    const reads = vi.spyOn(store, 'read');
    expect(store.listCapacityTasks().map((t) => [t.id, t.status])).toEqual([
      [active.id, 'running'],
    ]);
    expect(reads.mock.calls.map(([id]) => id)).toEqual([active.id]);

    store.askQuestion(active.id, job!.id, 'Which source?');
    control(store.read(paused.id, paused.identity), 'continue');
    const continued = store.read(paused.id, paused.identity);
    expect(continued.current_run_id).not.toBe(paused.current_run_id);
    reads.mockClear();
    expect(
      store.listCapacityTasks().map((t) => [t.id, t.status, t.current_run_id]),
    ).toEqual([
      [paused.id, 'queued', continued.current_run_id],
      [active.id, 'waiting', active.current_run_id],
    ]);
    expect(reads.mock.calls.map(([id]) => id)).toEqual([paused.id, active.id]);

    store.stop(active.id, 'timed_out', 'test', 'Closed human wait');
    control(continued, 'pause');
    reads.mockClear();
    expect(store.listCapacityTasks()).toEqual([]);
    expect(reads).not.toHaveBeenCalled();
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
