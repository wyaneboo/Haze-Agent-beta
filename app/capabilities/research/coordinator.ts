import { randomUUID } from 'node:crypto';
import type { DamageEvidenceMaintenance } from '../damage-evidence-maintenance/index.js';
import { sampleModeEnabled } from '../../adapters/sample-mode.js';
import {
  TaskError,
  type TaskIdentity,
  type TaskRecord,
  type TaskRequest,
} from '../../contracts/tasks.js';
import type { ArtifactRef } from '../../contracts/artifacts.js';
import type { ControlReceipt } from '../../contracts/controls.js';
import type {
  TaskMutationContext,
  TaskRuntimeExtensionHost,
} from '../../orchestration/ports.js';
import { ResearchLibrary, type PreparedLibraryQuery } from './library.js';
import {
  migrate,
  ResearchRepository,
  type Objective,
  type Investigation,
} from './repository.js';
import {
  allocation,
  categoryFor,
  conflict,
  defaults,
  invalid,
  isResearchQuestion,
  iso,
  type Settings,
  type Category,
} from './policy.js';
import {
  budget,
  createAdmission,
  objectiveFor,
  ordered,
  scheduleNext,
  seed,
} from './scheduler.js';
import { attemptsFor, finalise, refreshActivities } from './finalise.js';

const terminal = (task: TaskRecord) =>
  ['completed', 'failed', 'timed_out', 'cancelled'].includes(task.status);
const identityOf = (repo: ResearchRepository) => ({
  principal: repo.scope.principal,
  workspace: repo.scope.workspace,
});
type Action = 'start' | 'pause' | 'resume' | 'stop';
export class ResearchCoordinator {
  readonly library: ResearchLibrary;
  private timer?: NodeJS.Timeout;
  private local: TaskIdentity | undefined;
  private closed = false;
  private running = false;
  private changing = false;
  private dispatching = false;
  yieldSlot(identity: TaskIdentity) {
    if (this.dispatching || this.closed) return false;
    const repo = this.repository(identity);
    const held = repo
      .open()
      .filter((i) => i.owned && !i.parked)
      .reverse();
    for (const item of held) {
      const task = this.host.readTask(item.task_id, identity);
      if (!['queued', 'running'].includes(task.status)) continue;
      this.changeTask(task, 'pause');
      item.status = 'paused';
      item.parked = true;
      repo.saveAttempt(item);
      this.host.afterCommit(() => this.wake(1000));
      return true;
    }
    return false;
  }
  private rebuilding: Promise<number> | undefined;
  private readonly unsubscribe: () => void;
  private nextWake = Infinity;
  private retryAt = 0;
  private lastError = '';
  private maintenance?: DamageEvidenceMaintenance;
  attach(maintenance: DamageEvidenceMaintenance) {
    this.maintenance = maintenance;
    maintenance.bindResearch(this);
  }
  constructor(
    private readonly host: TaskRuntimeExtensionHost,
    private readonly env: NodeJS.ProcessEnv,
    private readonly clock: () => number = Date.now,
  ) {
    host.atomic(() => migrate(host.store.db));
    this.library = new ResearchLibrary(host.store.db, host.store.world);
    this.unsubscribe = host.store.onTraceCommitted(() => this.wake(75));
  }
  repository(identity: TaskIdentity) {
    return new ResearchRepository(this.host.store.db, {
      principal: identity.principal,
      workspace: identity.workspace,
      mode: this.host.mode,
    });
  }
  private blocked() {
    if (sampleModeEnabled(this.env))
      return 'Sample mode disables unattended research.';
    if (this.host.mode === 'replay')
      return 'Replay cannot dispatch new research.';
    if (
      ['0', 'off', 'false'].includes(
        this.env.HAZE_AUTONOMOUS_RESEARCH?.toLowerCase() ?? '',
      )
    )
      return 'Unattended research is disabled by the local server.';
    return '';
  }
  private wake(delay: number) {
    if (this.closed || !this.local || this.nextWake <= this.clock() + delay)
      return;
    clearTimeout(this.timer);
    this.nextWake = this.clock() + delay;
    this.timer = setTimeout(
      () => {
        this.nextWake = Infinity;
        if (this.closed || !this.local) return;
        try {
          this.tick(this.local);
          this.lastError = '';
        } catch (error) {
          this.lastError =
            error instanceof TaskError
              ? error.message
              : 'Research could not reconcile the latest work. Retrying in one minute.';
          this.wake(60000);
        }
      },
      Math.max(1, delay),
    );
    this.timer.unref();
  }
  start() {
    if (this.running || this.closed) return;
    this.running = true;
    this.wake(0);
  }
  recover(identity: TaskIdentity) {
    this.local = identity;
    const repo = this.repository(identity);
    this.host.atomic(() => {
      const state = repo.state();
      for (const item of repo.open().filter((i) => i.owned)) {
        const task = this.host.readTask(item.task_id, identity);
        if (terminal(task)) continue;
        if (state.state === 'stopped' || state.generation !== item.generation)
          this.changeTask(task, 'cancel');
        else if (
          (this.blocked() || state.state === 'paused') &&
          ['queued', 'running'].includes(task.status)
        ) {
          this.changeTask(task, 'pause');
          item.parked = true;
          repo.saveAttempt(item);
        }
      }
    });
    this.reconcile(repo, true);
    this.reindex(repo);
  }
  private reindex(repo: ResearchRepository) {
    if (this.closed || this.rebuilding) return;
    this.rebuilding = this.library
      .rebuild(repo.scope, { limit: 64 })
      .catch(() => 0)
      .finally(() => {
        this.rebuilding = undefined;
      });
    void this.rebuilding.then((count) => {
      if (count === 64) this.reindex(repo);
    });
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    clearTimeout(this.timer);
    // Only runs parked by the coordinator can be restarted automatically.
    if (this.local) {
      const repo = this.repository(this.local);
      this.host.atomic(() => {
        for (const item of repo.open().filter((i) => i.owned)) {
          const task = this.host.readTask(item.task_id, identityOf(repo));
          if (
            ['queued', 'running'].includes(task.status) &&
            repo.state().state === 'running'
          ) {
            this.changeTask(task, 'pause');
            item.parked = true;
            repo.saveAttempt(item);
          }
        }
      });
    }
    await this.rebuilding;
  }
  private changeTask(task: TaskRecord, action: 'pause' | 'resume' | 'cancel') {
    this.changing = true;
    try {
      return this.host.controlTask(
        task.id,
        {
          schema_version: 'haze.task.control.v3',
          action,
          expected_run_id: task.current_run_id,
          expected_generation: task.generation,
          expected_state_revision: task.state_revision,
          expected_objective_revision: task.objective_revision,
          reason: 'Autonomous research ' + action,
        },
        'research-control-' + randomUUID(),
        task.identity,
      );
    } finally {
      this.changing = false;
    }
  }
  private reconcile(repo: ResearchRepository, resume = false) {
    if (!repo.open().length) return;
    this.host.atomic(() => {
      const state = repo.state();
      const identity = identityOf(repo);
      for (const item of repo.open()) {
        let task = this.host.readTask(item.task_id, identity);
        if (!terminal(task) && item.owned) {
          const expired = Date.parse(task.limits.deadline) <= this.clock();
          if (
            expired ||
            item.generation !== state.generation ||
            state.state === 'stopped'
          ) {
            this.changeTask(task, 'cancel');
            task = this.host.readTask(task.id, identity);
          } else if (
            resume &&
            state.state === 'running' &&
            item.parked &&
            task.status === 'paused' &&
            !this.blocked()
          ) {
            const uncertain = attemptsFor(this.host, task).some(
              (r) => r.status === 'unknown',
            );
            const objective = repo.objective(item.objective_id);
            const permitted = objective.grants.every((t) =>
              task.permissions.tools.includes(t),
            );
            if (
              uncertain ||
              !permitted ||
              objective.revision !== item.objective_revision
            ) {
              item.remote_pending = uncertain;
              state.reason = uncertain
                ? 'A dispatched attempt has an unknown outcome. Resolve it in the task.'
                : 'A permission or scope changed. Review the paused task.';
            } else {
              try {
                this.host.atomic(() => this.changeTask(task, 'resume'));
                item.parked = false;
                task = this.host.readTask(task.id, identity);
              } catch (error) {
                if (!(error instanceof TaskError)) throw error;
                state.reason = error.message;
              }
            }
          }
        }
        if (terminal(task)) {
          finalise(
            this.host,
            this.library,
            repo,
            state,
            item,
            task,
            this.clock(),
          );
          this.host.afterCommit(() => this.reindex(repo));
        } else {
          refreshActivities(item, task);
          repo.saveAttempt(item);
          const objective = repo.objective(item.objective_id);
          if (
            objective.investigation_id === item.id &&
            objective.status !== task.status
          ) {
            objective.status = task.status;
            repo.saveObjective(objective);
          }
        }
      }
      repo.saveState(state);
    });
  }
  status(repo: ResearchRepository) {
    const state = repo.state();
    const now = this.clock();
    const due = ordered(repo, state.settings)
      .map((o) => o.next_due!)
      .sort();
    const active = repo
      .open()
      .filter(
        (i) => i.owned && ['queued', 'running'].includes(i.status),
      ).length;
    const next = due[0];
    return {
      ...state,
      mode: this.host.mode,
      defaults,
      categories: allocation(state.settings),
      active,
      backlog: due.filter((d) => Date.parse(d) <= now).length,
      next_due:
        state.state === 'running' && next
          ? iso(Math.max(this.retryAt, Date.parse(next)))
          : null,
      reason: this.lastError || this.blocked() || state.reason,
      remote_pending: repo.pendingRemote(),
      budget: budget(this.host, repo, state.settings, now),
    };
  }
  tick(identity: TaskIdentity) {
    if (this.closed) return;
    const repo = this.repository(identity);
    this.reconcile(repo, true);
    const now = this.clock();
    if (
      repo.state().state !== 'running' ||
      this.blocked() ||
      now < this.retryAt
    ) {
      if (this.running)
        this.wake(
          Math.max(
            1000,
            Math.min(
              1800000,
              this.retryAt > now ? this.retryAt - now : 1800000,
            ),
          ),
        );
      return;
    }
    const prepared = new Map(
      ordered(repo, repo.state().settings)
        .filter(
          (o) => o.next_due && Date.parse(o.next_due) <= now && o.grants.length,
        )
        .slice(0, 2)
        .map((o) => [o.id, this.library.prepareQuery(repo.scope, o.question)]),
    );
    this.host.atomic(() => {
      const state = repo.state();
      if (state.state !== 'running' || this.blocked()) return;
      seed(repo, state, now);
      let capacity =
        state.settings.concurrency -
        repo
          .open()
          .filter((i) => i.owned && ['queued', 'running'].includes(i.status))
          .length;
      const ready = ordered(repo, state.settings);
      state.reason = ready.length
        ? 'Waiting for scheduled work.'
        : 'No enabled categories or due objectives.';
      for (const objective of ready) {
        if (capacity <= 0) {
          state.reason = 'Research slots in use.';
          break;
        }
        if (!objective.next_due || Date.parse(objective.next_due) > now)
          continue;
        if (repo.open().some((i) => i.objective_id === objective.id)) continue;
        if (!objective.grants.length) {
          state.reason = 'Waiting for evidence permissions.';
          continue;
        }
        const balance = budget(this.host, repo, state.settings, now);
        if (
          balance.model_calls.available < balance.minimum.max_model_calls ||
          balance.tool_calls.available < balance.minimum.max_tool_calls ||
          balance.searches.available < balance.minimum.max_tool_calls
        ) {
          state.reason =
            'Waiting for budget. One investigation requires ' +
            balance.minimum.max_model_calls +
            ' model and ' +
            balance.minimum.max_tool_calls +
            ' tool and search slots.';
          this.retryAt = Date.parse(balance.reset_at);
          break;
        }
        try {
          this.dispatching = true;
          try {
            this.host.atomic(() =>
              createAdmission(
                this.host,
                this.library,
                repo,
                state,
                objective,
                now,
                prepared.get(objective.id),
              ),
            );
          } finally {
            this.dispatching = false;
          }
          capacity--;
          state.reason =
            'Investigating ' + objective.category.replaceAll('_', ' ') + '.';
        } catch (error) {
          if (!(error instanceof TaskError)) throw error;
          state.reason = error.message;
          this.retryAt = now + 60000;
          break;
        }
      }
      repo.saveState(state);
    });
    if (this.running) {
      const status = this.status(repo);
      const due = status.next_due ? Date.parse(status.next_due) - now : 1800000;
      this.wake(status.active ? 5000 : Math.min(1800000, Math.max(1000, due)));
    }
  }
  private refreshAfterCommit(repo: ResearchRepository) {
    this.host.afterCommit(() => {
      this.maintenance?.reconcileActiveRefreshes();
      this.retryAt = 0;
      if (this.host.mode === 'fixture' || this.running)
        this.tick(identityOf(repo));
    });
  }
  mutation<T>(
    identity: TaskIdentity,
    key: string,
    request: unknown,
    apply: (repo: ResearchRepository) => T,
  ) {
    const repo = this.repository(identity);
    return this.host.atomic(() =>
      repo.receipt(key, request, () => apply(repo)),
    );
  }
  control(repo: ResearchRepository, expected: number, action: Action) {
    const state = repo.state();
    if (expected !== state.revision)
      conflict(
        'Research settings or controls have changed. Refresh before retrying.',
      );
    if (
      (action === 'start' && state.state !== 'stopped') ||
      (action === 'resume' && state.state !== 'paused') ||
      (action === 'pause' && state.state !== 'running') ||
      (action === 'stop' && state.state === 'stopped')
    )
      conflict('This research control is unavailable in the current state.');
    const enabled = action === 'start' || action === 'resume';
    if (enabled && this.blocked()) conflict(this.blocked());
    state.revision++;
    state.state = enabled
      ? 'running'
      : action === 'pause'
        ? 'paused'
        : 'stopped';
    if (action === 'stop') state.generation++;
    state.last_activity = iso(this.clock());
    state.reason = enabled
      ? 'Checking due work.'
      : action === 'stop'
        ? 'Stopped by operator.'
        : 'Paused by operator.';
    repo.saveState(state);
    if (!enabled) {
      for (const item of repo.open().filter((i) => i.owned)) {
        const task = this.host.readTask(item.task_id, identityOf(repo));
        if (terminal(task)) continue;
        if (action === 'stop') {
          this.changeTask(task, 'cancel');
          const objective = repo.objective(item.objective_id);
          objective.next_due = null;
          objective.reason = 'Stopped by operator.';
          repo.saveObjective(objective);
        } else if (['queued', 'running'].includes(task.status)) {
          this.changeTask(task, 'pause');
          item.parked = true;
          repo.saveAttempt(item);
        }
      }
    }
    if (action === 'start') {
      seed(repo, state, this.clock());
      for (const objective of repo
        .ongoing()
        .filter((o) => !o.next_due && o.reason === 'Stopped by operator.')) {
        objective.next_due = iso(this.clock());
        objective.reason = 'Restarted by operator.';
        repo.saveObjective(objective);
      }
    }
    this.reconcile(repo, enabled);
    this.refreshAfterCommit(repo);
    return { state: state.state, revision: state.revision };
  }
  configure(repo: ResearchRepository, expected: number, settings: Settings) {
    const state = repo.state();
    if (expected !== state.revision)
      conflict('Settings changed. Refresh to load the current revision.');
    const revised = (['target', 'tolerance', 'cases'] as const).some(
      (k) => settings[k] !== state.settings[k],
    );
    const now = this.clock();
    state.revision++;
    state.settings_revision++;
    state.settings = settings;
    for (const objective of repo.ongoing()) {
      if (revised) {
        objective.revision++;
        objective.reason = 'Assessment settings changed';
        objective.next_due = iso(now);
        this.withdraw(repo, objective);
      } else if (objective.next_due && Object.keys(objective.schedule).length) {
        objective.schedule = {};
        scheduleNext(objective, settings, now, false);
      }
      repo.saveObjective(objective);
    }
    repo.saveState(state);
    this.refreshAfterCommit(repo);
    return {
      revision: state.revision,
      settings_revision: state.settings_revision,
    };
  }
  private withdraw(repo: ResearchRepository, objective: Objective) {
    if (objective.investigation_id) {
      const item = repo.attempt(objective.investigation_id);
      this.library.withdraw(repo.scope, item.id, objective.reason);
      item.current = false;
      repo.saveAttempt(item);
    }
  }
  promote(repo: ResearchRepository, id: string, expected: number) {
    const objective = repo.objective(id);
    if (objective.revision !== expected || objective.ongoing)
      conflict('Refresh the objective before adding it to ongoing research.');
    objective.ongoing = true;
    objective.revision++;
    objective.reason = 'Recheck promoted evidence';
    objective.next_due = iso(this.clock());
    repo.saveObjective(objective);
    this.refreshAfterCommit(repo);
    return objective;
  }
  prepareChat(request: TaskRequest, identity: TaskIdentity) {
    if (
      !isResearchQuestion(request.objective) ||
      sampleModeEnabled(this.env) ||
      this.host.mode === 'replay'
    )
      return undefined;
    const prepared = this.library.prepareQuery(
      this.repository(identity).scope,
      request.objective,
    );
    return (tracked: TaskRequest, key: string) =>
      this.mutation(identity, key, tracked, (repo) =>
        this.investigate(
          repo,
          request.objective,
          categoryFor(request.objective)!,
          prepared,
          tracked,
        ),
      );
  }
  investigate(
    repo: ResearchRepository,
    question: string,
    category: Category,
    prepared: PreparedLibraryQuery | undefined,
    request?: TaskRequest,
  ) {
    if (sampleModeEnabled(this.env) || this.host.mode === 'replay')
      invalid('Research admission requires a historical task environment.');
    const now = this.clock();
    const existing = repo
      .open()
      .find(
        (a) =>
          repo.objective(a.objective_id).question.toLowerCase() ===
          question.toLowerCase(),
      );
    if (existing)
      return {
        task_id: existing.task_id,
        status_url: '/api/tasks/' + existing.task_id,
        events_url: '/api/tasks/' + existing.task_id + '/events',
        reused: true,
      };
    const objective = objectiveFor(question, category, now);
    const state = repo.state();
    const result = createAdmission(
      this.host,
      this.library,
      repo,
      state,
      objective,
      now,
      prepared,
      request ?? {
        schema_version: 'haze.task.request.v3',
        objective: question,
        context_refs: [],
        constraints: [],
        desired_deliverables: [],
      },
    );
    repo.saveState(state);
    return result;
  }
  mutate(context: TaskMutationContext, perform: () => ControlReceipt) {
    if (this.changing) return perform();
    const repo = this.repository(context.identity);
    const item = repo.byTask(context.before.id);
    if (!item) return perform();
    const action = 'action' in context.input ? context.input.action : 'update';
    if (
      item.owned &&
      (action === 'continue' ||
        (action === 'update' &&
          'kind' in context.input &&
          context.input.kind !== 'clarification') ||
        ((action === 'resume' || action === 'update') &&
          (repo.state().state !== 'running' ||
            item.generation !== repo.state().generation ||
            this.blocked())))
    )
      conflict('Use the research controls for this background task.');
    const receipt = perform();
    const objective = repo.objective(item.objective_id);
    if (action === 'revoke') {
      objective.grants = [];
      objective.reason = 'Evidence permissions revoked.';
      objective.revision++;
      for (const source of item.sources)
        this.library.sourceChanged(repo.scope, source, null);
      this.withdraw(repo, objective);
      repo.saveObjective(objective);
    } else if (action === 'update' || action === 'continue') {
      this.withdraw(repo, objective);
      objective.revision++;
      objective.reason = 'Task scope changed. Recheck the evidence.';
      if (objective.ongoing) objective.next_due = iso(this.clock());
      repo.saveObjective(objective);
    }
    this.host.afterCommit(() => {
      this.retryAt = 0;
      this.wake(10);
    });
    return receipt;
  }
  sourceChange(
    identity: TaskIdentity,
    taskId: string,
    previousCapture: string,
    replacement: ArtifactRef,
  ) {
    const repo = this.repository(identity);
    const item = repo.byTask(taskId);
    if (!item) return false;
    const objective = repo.objective(item.objective_id);
    for (const source of item.sources) {
      const body = this.host.readArtifact(source, identity).content;
      if (
        body &&
        typeof body === 'object' &&
        !Array.isArray(body) &&
        JSON.stringify(body).includes(previousCapture)
      )
        this.library.sourceChanged(repo.scope, source, replacement);
    }
    if (!objective.inputs.some((ref) => ref.sha256 === replacement.sha256)) {
      objective.inputs = [...objective.inputs, replacement].slice(-32);
      objective.revision++;
      objective.reason = 'Evidence changed';
      this.withdraw(repo, objective);
      if (objective.ongoing && repo.state().settings.auto_reassess)
        objective.next_due = iso(this.clock());
      repo.saveObjective(objective);
      this.host.afterCommit(() => this.wake(0));
    }
    return true;
  }
  allowRefresh(identity: TaskIdentity, taskId: string) {
    const repo = this.repository(identity);
    const item = repo.byTask(taskId);
    if (!item) return true;
    const objective = repo.objective(item.objective_id);
    return (
      objective.ongoing &&
      repo.state().state === 'running' &&
      !this.blocked() &&
      !!objective.grants.length
    );
  }
  detail(repo: ResearchRepository, id: string) {
    const item = repo.attempt(id);
    if (
      item.current &&
      (!this.library.isCurrent(repo.scope, id) ||
        !this.currentSources(repo, item))
    )
      item.current = false;
    return item;
  }
  private currentSources(repo: ResearchRepository, item: Investigation) {
    try {
      const task = this.host.readTask(item.task_id, identityOf(repo));
      return (
        task.current_run_id === item.run_id &&
        task.objective_revision === item.task_revision &&
        task.result?.currency !== 'stale' &&
        item.sources.every((ref) => {
          const original = this.host.readArtifact(ref, task.identity);
          return (
            original.required_tools.every((tool) =>
              task.permissions.tools.includes(tool),
            ) &&
            task.artifacts.some(
              (a) =>
                a.current &&
                a.artifact.id === ref.id &&
                a.artifact.sha256 === ref.sha256 &&
                a.artifact.version === ref.version,
            )
          );
        })
      );
    } catch {
      return false;
    }
  }
}
