import { isDeepStrictEqual } from 'node:util';
import type { TaskRequest } from '../../contracts/tasks.js';
import type { TaskRuntimeExtensionHost } from '../../orchestration/ports.js';
import type {
  Objective,
  Researcher,
  ResearchRepository,
} from './repository.js';

/** Compare the exact query or retained originals, scope, settings, evidence
 * fingerprint and requested tools. Only the proposed start/deadline can differ. */
function comparable(request: TaskRequest) {
  const { scope } = request;
  if (
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope) ||
    !scope.research ||
    typeof scope.research !== 'object' ||
    Array.isArray(scope.research)
  )
    return;
  return {
    ...request,
    scope: {
      ...scope,
      research: { ...scope.research, now: 0, deadline: 0 },
    },
  };
}

export function reuseOpenTask(
  host: TaskRuntimeExtensionHost,
  repo: ResearchRepository,
  state: Researcher,
  objective: Objective,
  request: TaskRequest,
  now: number,
  routeId?: string,
) {
  const candidate = comparable(request);
  if (!candidate) return;
  const { principal, workspace, mode } = repo.scope;
  for (const item of repo.open()) {
    if (
      item.owned ||
      item.parked ||
      item.remote_pending ||
      item.trigger_code !== 'explicit' ||
      item.generation !== state.generation ||
      item.settings_revision !== state.settings_revision ||
      item.objective_revision !== objective.revision ||
      item.category !== objective.category
    )
      continue;
    const owner = repo.objective(item.objective_id);
    if (
      owner.ongoing ||
      owner.origin !== 'user' ||
      owner.investigation_id !== item.id ||
      owner.task_id !== item.task_id ||
      owner.revision !== item.objective_revision ||
      owner.category !== objective.category ||
      owner.question !== objective.question ||
      owner.fingerprint !== objective.fingerprint ||
      !isDeepStrictEqual(owner.inputs, objective.inputs) ||
      !isDeepStrictEqual(owner.grants, objective.grants)
    )
      continue;
    const task = host.readTask(item.task_id, { principal, workspace });
    if (
      task.mode !== mode ||
      !['queued', 'running'].includes(task.status) ||
      task.current_run_id !== item.run_id ||
      (routeId &&
        host.store.modelRoutes.snapshot(item.run_id)?.routes.Manager
          .route_id !== routeId) ||
      task.objective_revision !== item.task_revision ||
      Date.parse(task.limits.deadline) <= now ||
      !owner.grants.every((tool) => task.permissions.tools.includes(tool)) ||
      !isDeepStrictEqual(comparable(task.original_request), candidate) ||
      request.nightshift_tools?.some(
        (tool) => !task.permissions.tools.includes(tool),
      )
    )
      continue;
    return {
      task_id: task.id,
      status_url: '/api/tasks/' + task.id,
      events_url: '/api/tasks/' + task.id + '/events',
      reused: true,
    };
  }
}
