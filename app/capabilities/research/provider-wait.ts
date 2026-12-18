import type { TaskRecord } from '../../contracts/tasks.js';
import type { TaskRuntimeExtensionHost } from '../../orchestration/ports.js';
import type { AttemptRecord } from '../../tasks/store.js';
import type { Investigation, Researcher } from './repository.js';

// Only the pinned scheduled Manager can put future automatic admissions on hold.
// Manual work, independently scheduled source updates and in-flight jobs remain separate.
export function providerWait(
  host: TaskRuntimeExtensionHost,
  state: Researcher,
  now: number,
) {
  const wait = state.provider_wait;
  if (!wait || wait.until <= now) return 0;
  try {
    if (host.scheduledManagerRouteId?.() !== wait.route) return 0;
  } catch {
    // No replacement route can be established. Honour the existing wait.
  }
  return wait.until;
}

function retryable(receipt: AttemptRecord['receipt']) {
  if (
    !receipt ||
    typeof receipt !== 'object' ||
    Array.isArray(receipt) ||
    receipt.synthetic
  )
    return false;
  const status = receipt.http_status;
  return (
    typeof status === 'number' &&
    (status === 408 || status === 429 || (status >= 500 && status < 600))
  );
}

export function observeManager(
  host: TaskRuntimeExtensionHost,
  state: Researcher,
  item: Investigation,
  task: TaskRecord,
  attempts: AttemptRecord[],
  now: number,
) {
  if (
    host.mode !== 'live' ||
    !item.owned ||
    item.generation !== state.generation ||
    task.current_run_id !== item.run_id ||
    task.objective_revision !== item.task_revision ||
    !['completed', 'failed', 'paused', 'timed_out'].includes(task.status)
  )
    return;
  const last = attempts.findLast(
    (a) =>
      a.kind === 'model' &&
      a.run_id === item.run_id &&
      task.assignments.some(
        (s) => s.id === a.assignment_id && s.role === 'Manager',
      ),
  );
  // A paused transport failure can be observed repeatedly until the user
  // chooses recovery. Never lengthen a wait on subsequent polls of that call.
  const unknown =
    task.status === 'paused' &&
    !item.remote_pending &&
    last?.status === 'unknown' &&
    last.error &&
    typeof last.error === 'object' &&
    !Array.isArray(last.error) &&
    last.error.outcome === 'unknown';
  if (task.status === 'paused' && !unknown) return;
  // An error receipt is recorded as failed and is never accepted as a decision.
  const failed =
    unknown ||
    task.error?.code === 'model_route_unavailable' ||
    (task.status === 'failed' &&
      last?.status === 'failed' &&
      retryable(last.receipt));
  if (
    !failed &&
    (!state.provider_wait || !last?.accepted || last.status !== 'completed')
  )
    return;
  const route = host.store.modelRoutes.snapshot(item.run_id)?.routes.Manager
    .route_id;
  if (!route) return;
  const prior =
    state.provider_wait?.route === route ? state.provider_wait : undefined;
  if (!failed) {
    // A success that started before another job failed cannot erase that wait.
    if (prior && last && prior.until <= Date.parse(last.charged_at))
      delete state.provider_wait;
    return;
  }
  const failures = Math.min(6, (prior?.failures ?? 0) + 1);
  const receipt = last?.receipt;
  const retryAt =
    task.error?.code === 'model_route_unavailable'
      ? task.error.retry_at
      : receipt && typeof receipt === 'object' && !Array.isArray(receipt)
        ? receipt.retry_at
        : undefined;
  state.provider_wait = {
    route,
    failures,
    until: Math.max(
      now + Math.min(30, 2 ** (failures - 1)) * 60000,
      prior?.until ?? 0,
      typeof retryAt === 'number' ? retryAt : 0,
    ),
  };
}
