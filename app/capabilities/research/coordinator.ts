import { randomUUID } from 'node:crypto';
import { projectFailure } from '../../contracts/research-failure.js';
import type {
  ResearchAdvance,
  ResearchPairedUpdate,
  ResearchReplacement,
  ResearchRunNext,
} from '../../contracts/research.js';
import { revisionComparison } from './changes.js';
import { observeManager, providerWait } from './provider-wait.js';
import { publicationFor } from './publications.js';
import { historicalScopeGap } from './assessment/calendar.js';
import { currentReviewRequest, reopenSources } from './library/reuse.js';
import {
  pairedLosses,
  peatlandQuestion,
  regionalMortalityCheck,
  samePairedDraws,
} from './assessment/peatland.js';
import { captureId } from './capture.js';
import { isDeepStrictEqual } from 'node:util';
import { expireResolution, resolutionExpired } from './resolution.js';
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
  type Researcher,
  type Page,
} from './repository.js';
import {
  allocation,
  authorisesResearch,
  categoriesFor,
  clarifyOutcome,
  conflict,
  defaults,
  hasResearchPermission,
  invalid,
  isResearchQuestion,
  isSourceRestricted,
  iso,
  type Activity,
  type Settings,
  type Category,
} from './policy.js';
import {
  budget,
  minimumSearches,
  configuredQuestions,
  searchLimit,
  createAdmission,
  currentSources,
  hasPublicationSupport,
  objectiveFor,
  ordered,
  researchEnabled,
  scheduleNext,
  seed,
  triggerCode,
} from './scheduler.js';
import {
  attemptsFor,
  finalise,
  refreshRemote,
  refreshActivities,
  spent,
  withdrawCurrent,
} from './finalise.js';

const terminal = (task: TaskRecord) =>
  ['completed', 'failed', 'timed_out', 'cancelled'].includes(task.status);
const identityOf = (repo: ResearchRepository) => ({
  principal: repo.scope.principal,
  workspace: repo.scope.workspace,
});
function allowance(
  balance: ReturnType<typeof budget>,
  required: number,
  server: number,
) {
  const min = balance.minimum;
  const needs = [
    ['model_calls', min.max_model_calls, 'model calls'],
    ['tool_calls', min.max_tool_calls, 'tool calls'],
    ['searches', required, 'searches'],
  ] as const;
  if (server < required)
    return {
      permanent: true,
      reason:
        'The server limits web searches to zero. Local comparisons can still run.',
    };
  const tooSmall = needs.filter(([key, count]) => balance[key].limit < count);
  const short = tooSmall.length
    ? tooSmall
    : needs.filter(([key, count]) => balance[key].available < count);
  if (!short.length) return;
  const resources = short
    .map(
      ([, count, name]) =>
        count + ' ' + (count === 1 && name === 'searches' ? 'search' : name),
    )
    .join(', ');
  return {
    permanent: !!tooSmall.length,
    reason: tooSmall.length
      ? 'Daily budget too small. Raise the limit or restore defaults. This investigation needs ' +
        resources +
        '.'
      : 'Waiting for budget. This investigation needs ' + resources + '.',
  };
}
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
    this.library = new ResearchLibrary(
      host.store.db,
      host.store.world,
      this.clock,
    );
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
  private get literatureOnly() {
    return (
      this.host.mode === 'live' &&
      this.env.HAZE_RESEARCH_LITERATURE === 'europepmc'
    );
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
  private changeTask(
    task: TaskRecord,
    action: 'pause' | 'resume' | 'cancel',
    reason = 'Autonomous research ' + action,
  ) {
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
          reason,
        },
        'research-control-' + randomUUID(),
        task.identity,
      );
    } finally {
      this.changing = false;
    }
  }
  // Reallocate the existing reservations, giving running tasks first claim.
  // A parked task already owns a reservation. Counting it against available
  // funds again would prevent recovery when the budget is fully reserved.
  private authorised(repo: ResearchRepository, requested?: string) {
    const state = repo.state();
    const allowed = new Set<string>();
    if (state.state !== 'running' || this.blocked()) return allowed;
    const balance = budget(this.host, repo, state.settings, this.clock());
    const pools = ['model_calls', 'tool_calls', 'searches'] as const;
    const candidates = repo
      .open()
      .filter((i) => i.owned)
      .map((item) => {
        const task = this.host.readTask(item.task_id, identityOf(repo));
        const used = spent(item, task, attemptsFor(this.host, task));
        const remaining = { ...item.reserved };
        for (const k of pools) {
          balance[k].charged += used[k];
          remaining[k] = Math.max(0, remaining[k] - used[k]);
        }
        return { item, task, remaining };
      });
    const running = (t: TaskRecord) =>
      Number(['running', 'queued'].includes(t.status));
    candidates.sort(
      (a, b) =>
        running(b.task) - running(a.task) ||
        Number(b.item.id === requested) - Number(a.item.id === requested),
    );
    for (const { item, task, remaining } of candidates) {
      if (allowed.size >= state.settings.concurrency) break;
      const objective = repo.objective(item.objective_id);
      if (
        terminal(task) ||
        item.generation !== state.generation ||
        task.current_run_id !== item.run_id ||
        task.objective_revision !== item.task_revision ||
        Date.parse(task.limits.deadline) <= this.clock() ||
        resolutionExpired(item.resolution, this.clock()) ||
        objective.revision !== item.objective_revision ||
        objective.investigation_id !== item.id ||
        historicalScopeGap(objective.question, this.clock()) ||
        !hasResearchPermission(objective) ||
        !objective.grants.every((t) => task.permissions.tools.includes(t)) ||
        !researchEnabled(objective, state.settings, this.env) ||
        !hasPublicationSupport(repo, objective, this.clock()) ||
        pools.some((k) => balance[k].charged + remaining[k] > balance[k].limit)
      )
        continue;
      allowed.add(item.id);
      for (const k of pools) balance[k].charged += remaining[k];
    }
    return allowed;
  }
  private reconcile(repo: ResearchRepository, resume = false) {
    const now = this.clock();
    const expired = repo
      .ongoing()
      .filter(
        (o) =>
          (o.next_due || o.interrupted) && resolutionExpired(o.resolution, now),
      );
    if (!expired.length && !repo.open().length && !repo.pendingRemote().length)
      return Infinity;
    return this.host.atomic(() => {
      let nextTaskDeadline = Infinity;
      const state = repo.state();
      const identity = identityOf(repo);
      for (const objective of expired) {
        if (objective.investigation_id && objective.resolution) {
          const prior = repo.attempt(objective.investigation_id);
          prior.resolution = expireResolution(objective.resolution);
          prior.gaps.push(
            'The objection deadline elapsed before the next task could run.',
          );
          repo.saveAttempt(prior);
        }
        delete objective.resolution;
        objective.interrupted = false;
        scheduleNext(
          objective,
          state.settings,
          now,
          false,
          null,
          this.literatureOnly,
        );
        repo.saveObjective(objective);
      }
      for (const id of repo.pendingRemote()) {
        const pending = repo.byTask(id)!;
        if (!pending.finished_at) continue;
        const blocked = pending.remote_recovery?.blocked;
        const attempts = this.host.store
          .attempts(id, identity)
          .filter((a) => a.run_id === pending.run_id);
        refreshRemote(pending, attempts, true);
        if (
          !pending.remote_pending ||
          pending.remote_recovery?.blocked !== blocked
        )
          repo.saveAttempt(pending);
      }
      const allowed = this.authorised(repo);
      for (const item of repo.open()) {
        let task = this.host.readTask(item.task_id, identity);
        if (!terminal(task) && item.owned) {
          const objective = repo.objective(item.objective_id);
          const expired =
            Date.parse(task.limits.deadline) <= this.clock() ||
            resolutionExpired(item.resolution, this.clock());
          if (
            expired ||
            item.generation !== state.generation ||
            objective.revision !== item.objective_revision ||
            !hasPublicationSupport(repo, objective, now) ||
            state.state === 'stopped'
          ) {
            this.changeTask(task, 'cancel');
            task = this.host.readTask(task.id, identity);
          } else if (
            !allowed.has(item.id) &&
            ['queued', 'running'].includes(task.status)
          ) {
            this.changeTask(task, 'pause');
            item.parked = true;
            task = this.host.readTask(task.id, identity);
          } else if (
            resume &&
            allowed.has(item.id) &&
            item.parked &&
            task.status === 'paused' &&
            !providerWait(this.host, state, now)
          ) {
            const attempts = attemptsFor(this.host, task);
            if (
              attempts.some(
                (r) =>
                  r.status === 'unknown' &&
                  r.generation >= (item.remote_recovery?.generation ?? 0),
              )
            ) {
              state.reason =
                'A remote outcome is unknown. Review the paused task before resuming it.';
            } else if (attempts.some((r) => r.status === 'started')) {
              state.reason =
                'Waiting for a remote receipt before resuming the task.';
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
        const attempts = attemptsFor(this.host, task);
        observeManager(this.host, state, item, task, attempts, now);
        if (terminal(task)) {
          finalise(
            this.host,
            this.library,
            repo,
            state,
            item,
            task,
            this.clock(),
            this.literatureOnly,
          );
          this.host.afterCommit(() => {
            if (item.owned) this.retryAt = 0;
            this.reindex(repo);
          });
        } else {
          // A paused task still holds its reservation. No worker event is
          // guaranteed to wake the researcher when that reservation expires.
          if (item.owned)
            nextTaskDeadline = Math.min(
              nextTaskDeadline,
              Date.parse(task.limits.deadline),
            );
          refreshActivities(item, task);
          refreshRemote(item, attempts, task.status === 'paused');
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
      return nextTaskDeadline;
    });
  }
  private advanceTarget(
    repo: ResearchRepository,
    state: Researcher,
    item: Investigation,
  ) {
    if (
      state.state !== 'running' ||
      !item.owned ||
      item.status !== 'waiting' ||
      item.parked ||
      item.finished_at ||
      item.remote_pending ||
      item.generation !== state.generation ||
      this.blocked()
    )
      return;
    const now = this.clock();
    const objective = repo.objective(item.objective_id);
    if (
      !objective.ongoing ||
      objective.investigation_id !== item.id ||
      objective.revision !== item.objective_revision ||
      resolutionExpired(item.resolution, now)
    )
      return;
    const task = this.host.readTask(item.task_id, identityOf(repo));
    if (
      task.current_run_id !== item.run_id ||
      task.objective_revision !== item.task_revision ||
      Date.parse(task.limits.deadline) <= now
    )
      return;
    const wait = this.host.store.idleManagerWait(task);
    if (!wait) return;
    return {
      task,
      target: {
        investigation_id: item.id,
        run_id: item.run_id,
        expected_state_revision: task.state_revision,
        ...wait,
      },
    };
  }
  advance(repo: ResearchRepository, input: ResearchAdvance) {
    // Recheck the exact wait inside the mutation transaction. A specialist or
    // external result may have arrived since the operator saw the button.
    const state = repo.state();
    const item = repo.byTask(input.task_id);
    const current = item && this.advanceTarget(repo, state, item);
    if (
      !item ||
      !current ||
      input.expected_revision !== state.revision ||
      input.investigation_id !== current.target.investigation_id ||
      input.run_id !== current.target.run_id ||
      input.expected_state_revision !==
        current.target.expected_state_revision ||
      input.decision_id !== current.target.decision_id
    )
      conflict(
        'This wait has changed or work is pending. Refresh the research workspace.',
      );
    this.changeTask(
      current.task,
      'cancel',
      'Operator skipped an idle Manager wait to check the next scheduled task.',
    );
    item.skipped_by_operator = true;
    repo.saveAttempt(item);
    state.revision++;
    repo.saveState(state);
    this.reconcile(repo);
    // Keep normal due times, provider backoff, permissions and daily limits.
    this.host.afterCommit(() => this.tick(identityOf(repo)));
    return { revision: state.revision, state: state.state, skipped: item.id };
  }
  runNext(repo: ResearchRepository, input: ResearchRunNext) {
    // Timer ticks can change the next check without changing the control
    // revision. Recompute the offer inside the receipt transaction.
    const { revision, run_next: target } = this.status(repo);
    if (
      !target ||
      revision !== input.expected_revision ||
      target.objective_id !== input.objective_id ||
      target.objective_revision !== input.objective_revision ||
      target.next_due !== input.next_due
    )
      conflict(
        'The next check changed or cannot run now. Refresh the research workspace.',
      );

    const state = repo.state();
    const objective = repo.objective(target.objective_id);
    const now = iso(this.clock());
    const activity = triggerCode(objective) as Activity;
    objective.trigger_code = activity;
    objective.schedule[activity] = now;
    objective.next_due = now;
    objective.updated_at = now;
    objective.reason = 'Operator brought forward scheduled ' + activity + '.';
    repo.saveObjective(objective);
    state.revision++;
    state.last_activity = now;
    state.reason = 'Checking due work.';
    repo.saveState(state);
    // Use normal admission, including reservations and any new provider wait.
    this.host.afterCommit(() => this.tick(identityOf(repo)));
    return {
      revision: state.revision,
      state: state.state,
      objective_id: objective.id,
    };
  }
  private replacementTarget(
    repo: ResearchRepository,
    item: Investigation,
    attempts: ReturnType<typeof attemptsFor>,
  ) {
    if (
      !item.owned ||
      !item.finished_at ||
      !item.remote_pending ||
      item.remote_recovery?.blocked === false ||
      item.remote_recovery?.replacement ||
      !['cancelled', 'failed', 'timed_out'].includes(item.status) ||
      attempts.some((a) => a.status === 'started')
    )
      return;
    const unknown = attempts.filter((a) => a.status === 'unknown');
    if (
      !unknown.length ||
      unknown.some(
        (a) =>
          a.kind !== 'model' ||
          a.accepted ||
          a.task_id !== item.task_id ||
          a.run_id !== item.run_id ||
          a.objective_revision !== item.task_revision,
      )
    )
      return;
    const objective = repo.objective(item.objective_id);
    if (
      !objective.ongoing ||
      objective.investigation_id !== item.id ||
      objective.task_id !== item.task_id ||
      !hasResearchPermission(objective) ||
      !hasPublicationSupport(repo, objective, this.clock()) ||
      historicalScopeGap(objective.question, this.clock())
    )
      return;
    const task = this.host.readTask(item.task_id, identityOf(repo));
    if (
      task.status !== item.status ||
      task.current_run_id !== item.run_id ||
      task.objective_revision !== item.task_revision ||
      task.mode !== repo.scope.mode ||
      task.original_request.objective !== objective.question
    )
      return;
    return {
      investigation_id: item.id,
      run_id: item.run_id,
      objective_id: objective.id,
      objective_revision: objective.revision,
      attempt_ids: unknown.map((a) => a.id).sort(),
      question: objective.question,
    };
  }
  replace(repo: ResearchRepository, input: ResearchReplacement) {
    const state = repo.state();
    const item = repo.byTask(input.task_id);
    const stale =
      'This replacement is no longer available. Refresh the research workspace.';
    if (
      !item ||
      state.revision !== input.expected_revision ||
      input.confirm !== true
    )
      conflict(stale);
    const attempts = this.host.store
      .attempts(item.task_id, identityOf(repo))
      .filter((a) => a.run_id === item.run_id);
    const target = this.replacementTarget(repo, item, attempts);
    if (
      !target ||
      input.investigation_id !== target.investigation_id ||
      input.run_id !== target.run_id ||
      input.objective_id !== target.objective_id ||
      input.objective_revision !== target.objective_revision ||
      !isDeepStrictEqual(input.attempt_ids, target.attempt_ids)
    )
      conflict(stale);
    const now = iso(this.clock());
    const objective = repo.objective(item.objective_id);
    // This releases the scheduler hold for the exact unknown model calls.
    // Do not alter their receipts, the task, the charges or the researcher state.
    item.remote_recovery = {
      generation:
        Math.max(
          ...attempts
            .filter((a) => a.status === 'unknown')
            .map((a) => a.generation),
        ) + 1,
      blocked: false,
      replacement: {
        attempt_ids: target.attempt_ids,
        approved_at: now,
        objective_revision: objective.revision,
      },
    };
    repo.saveAttempt(item);
    objective.interrupted = false;
    // A timed-out run may have advanced the calendar to another activity.
    // Use its original lookup unless superseded. Never reopen a closed dispute.
    if (
      objective.revision === item.objective_revision &&
      !objective.resolution &&
      item.trigger_code &&
      item.trigger_code !== 'resolution' &&
      triggerCode(objective) in state.settings.cadence
    )
      objective.trigger_code = item.trigger_code;
    const trigger = triggerCode(objective);
    if (trigger in state.settings.cadence)
      objective.schedule[trigger as Activity] = now;
    objective.next_due = now;
    objective.updated_at = now;
    objective.reason =
      'A new investigation was authorised. The earlier model outcome is still unknown.';
    repo.saveObjective(objective);
    state.last_activity = now;
    state.revision++;
    repo.saveState(state);
    this.refreshAfterCommit(repo);
    return {
      revision: state.revision,
      state: state.state,
      predecessor: item.id,
      objective_id: objective.id,
    };
  }
  status(repo: ResearchRepository) {
    const state = repo.state();
    const now = this.clock();
    const retry = providerWait(this.host, state, now);
    // The route fingerprint and failure history stay private to the scheduler.
    delete state.provider_wait;
    // An overdue item without grants must not keep the timer waking every
    // second. The idle check and permission changes still trigger a tick.
    const due = ordered(repo, state.settings, this.env, now).filter(
      hasResearchPermission,
    );
    const localCases =
      this.host.mode === 'live'
        ? configuredQuestions(state.settings, this.env)
        : [];
    const queued = due.filter((o) => Date.parse(o.next_due!) <= now);
    // Priority determines the next queued job. For future work, use the
    // earliest clock time and retain that same priority for ties.
    const candidate =
      queued[0] ??
      due.toSorted(
        (a, b) => Date.parse(a.next_due!) - Date.parse(b.next_due!),
      )[0];
    const balance = budget(this.host, repo, state.settings, now, candidate);
    // Start has not seeded a fresh workspace yet. Mirror its first eligible
    // local question without creating work or reserving anything on a GET.
    if (
      state.state === 'stopped' &&
      !due.length &&
      localCases.length &&
      !repo.ongoing().length &&
      (localCases[0]!.category ===
        state.settings.categories.find((c) => c.enabled && c.weight > 0)?.id ||
        !balance.searches.available ||
        !searchLimit(this.host))
    ) {
      balance.minimum.max_searches = 0;
    }
    const open = repo.open();
    const owned = open.filter((i) => i.owned);
    const active = owned.filter((i) =>
      ['queued', 'running'].includes(i.status),
    ).length;
    // Recheck future work at its own deadline until a due item actually
    // runs into a shared limit. A search-only hold leaves local checks free.
    const poolHold = queued.length
      ? allowance(balance, 0, searchLimit(this.host))
      : undefined;
    const next = poolHold
      ? poolHold.permanent
        ? Infinity
        : Date.parse(balance.reset_at)
      : due.reduce((earliest, objective) => {
          const scheduled = Date.parse(objective.next_due!);
          if (scheduled > now) return Math.min(earliest, scheduled);
          const hold = allowance(
            balance,
            minimumSearches(this.host, repo, objective),
            searchLimit(this.host),
          );
          if (hold?.permanent) return earliest;
          return Math.min(
            earliest,
            hold ? Date.parse(balance.reset_at) : scheduled,
          );
        }, Infinity);
    const waiting = owned.find(
      (i) => !['queued', 'running'].includes(i.status),
    );
    const waitingReason =
      state.state === 'running' && active && !due.length
        ? 'Research in progress.'
        : state.state === 'running' &&
            !active &&
            waiting &&
            !waiting.remote_pending &&
            !due.length
          ? waiting.status === 'paused'
            ? waiting.parked
              ? 'A task is paused by the scheduler pending capacity, permissions or budget.'
              : 'A task was paused manually. Open the task to resume it.'
            : 'A task is waiting. Open the task to check what it needs.'
          : undefined;
    let remoteBlocked = false;
    const remote_attempts = repo.pendingRemote().flatMap((task_id) => {
      const item = repo.byTask(task_id)!;
      const attempts = this.host.store
        .attempts(task_id, identityOf(repo))
        .filter((a) => a.run_id === item.run_id);
      const unknown = attempts.some((a) => a.status === 'unknown');
      if (!unknown && !attempts.some((a) => a.status === 'started')) return [];
      const replacement = this.replacementTarget(repo, item, attempts);
      // A replacement can release the hold while the old receipt is still
      // unconfirmed. Keep the warning visible in either case.
      if (item.owned && item.remote_recovery?.blocked !== false)
        remoteBlocked = true;
      return [
        {
          task_id,
          state: unknown ? ('unknown' as const) : ('pending' as const),
          paused: item.status === 'paused',
          ...(replacement ? { replacement } : {}),
          ...(item.remote_recovery?.replacement && !item.remote_recovery.blocked
            ? { replacement_authorised: true as const }
            : {}),
        },
      ];
    });
    const idle =
      state.state === 'running' &&
      !this.closed &&
      !this.blocked() &&
      !this.lastError &&
      now >= Math.max(this.retryAt, retry) &&
      !owned.length &&
      !queued.length &&
      !remoteBlocked;
    // A retry deadline or midnight budget reset is never a scheduled activity.
    const run_next =
      idle &&
      candidate?.next_due &&
      candidate.schedule[triggerCode(candidate) as Activity] ===
        candidate.next_due &&
      !open.some((item) => item.objective_id === candidate.id) &&
      !historicalScopeGap(candidate.question, now) &&
      !resolutionExpired(candidate.resolution, now) &&
      !allowance(balance, balance.minimum.max_searches, searchLimit(this.host))
        ? {
            objective_id: candidate.id,
            objective_revision: candidate.revision,
            category: candidate.category,
            next_due: candidate.next_due,
          }
        : undefined;
    return {
      ...state,
      mode: this.host.mode,
      ...(this.host.managerModel
        ? {
            manager_models: {
              scheduled: this.host.managerModel(true),
              one_off: this.host.managerModel(false),
              ...(this.host.ordinaryManagerModel
                ? { ordinary: this.host.ordinaryManagerModel() }
                : {}),
            },
          }
        : {}),
      ...(this.host.mode === 'live'
        ? {
            local_cases: localCases,
            discovery_provider: this.literatureOnly
              ? 'europepmc'
              : this.env.TAVILY_API_KEY?.trim()
                ? 'tavily'
                : 'unconfigured',
          }
        : {}),
      defaults,
      categories: allocation(state.settings),
      active,
      owned_work: owned.slice(0, 20).map((item) => {
        const { task_id, category, status, parked } = item;
        const advance = this.advanceTarget(repo, state, item)?.target;
        return {
          task_id,
          category,
          status,
          parked,
          ...(advance ? { advance } : {}),
        };
      }),
      backlog: queued.length,
      ...(run_next ? { run_next } : {}),
      next_due:
        state.state === 'running' && Number.isFinite(next)
          ? iso(Math.max(this.retryAt, retry, next))
          : null,
      reason:
        this.lastError ||
        this.blocked() ||
        (state.state === 'running' && retry && next <= retry
          ? 'The scheduled model is unavailable. New investigations will wait until the next check.'
          : '') ||
        waitingReason ||
        (remoteBlocked && state.state === 'running' && !active && !due.length
          ? 'A remote call is unresolved. Automatic work on the affected objective is on hold.'
          : '') ||
        state.reason,
      remote_pending: remote_attempts.map((a) => a.task_id),
      remote_attempts,
      budget: balance,
    };
  }
  tick(identity: TaskIdentity) {
    if (this.closed) return;
    const repo = this.repository(identity);
    const nextTaskDeadline = this.reconcile(repo, true);
    const now = this.clock();
    const current = repo.state();
    const retryAt = Math.max(
      this.retryAt,
      providerWait(this.host, current, now),
    );
    const idle = repo
      .ongoing()
      .reduce(
        (delay, o) =>
          o.resolution?.dispute.deadline
            ? Math.min(delay, Math.max(1, o.resolution.dispute.deadline - now))
            : delay,
        Math.min(
          repo.state().settings.idleMinutes * 60000,
          Math.max(1, nextTaskDeadline - now),
        ),
      );
    if (current.state !== 'running' || this.blocked() || now < retryAt) {
      if (this.running)
        this.wake(
          retryAt > now && current.state === 'running'
            ? Math.min(idle, Math.max(1, retryAt - now))
            : idle,
        );
      return;
    }
    const prepared = new Map(
      ordered(repo, repo.state().settings, this.env, now)
        .filter(
          (o) =>
            o.next_due &&
            Date.parse(o.next_due) <= now &&
            hasResearchPermission(o),
        )
        .slice(0, 2)
        .map((o) => [o.id, this.library.prepareQuery(repo.scope, o.question)]),
    );
    this.host.atomic(() => {
      const state = repo.state();
      if (state.state !== 'running' || this.blocked()) return;
      seed(repo, state, now, this.env);
      let capacity =
        state.settings.concurrency -
        repo
          .open()
          .filter((i) => i.owned && ['queued', 'running'].includes(i.status))
          .length;
      const ready = ordered(repo, state.settings, this.env, now);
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
        // A saved objective can predate the historical period check. Retain
        // its history without spending reservations or repeatedly waking it.
        const gap = historicalScopeGap(objective.question, now);
        if (gap) {
          this.withdraw(repo, objective, gap);
          objective.ongoing = false;
          objective.status = 'held';
          objective.next_due = null;
          objective.reason = gap;
          objective.updated_at = iso(now);
          repo.saveObjective(objective);
          continue;
        }
        if (!hasResearchPermission(objective)) {
          state.reason = 'Waiting for evidence permissions.';
          continue;
        }
        const balance = budget(this.host, repo, state.settings, now);
        const hold = allowance(
          balance,
          minimumSearches(this.host, repo, objective),
          searchLimit(this.host),
        );
        if (hold) {
          state.reason = hold.reason;
          // A depleted search pool must not stall a registered comparison.
          if (allowance(balance, 0, searchLimit(this.host))) break;
          continue;
        }
        try {
          this.dispatching = true;
          try {
            this.host.atomic(() => {
              createAdmission(
                this.host,
                this.library,
                repo,
                state,
                objective,
                now,
                prepared.get(objective.id),
                undefined,
                this.literatureOnly,
              );
            });
          } finally {
            this.dispatching = false;
          }
          capacity--;
          state.reason =
            'Investigating ' + objective.category.replaceAll('_', ' ') + '.';
        } catch (error) {
          if (!(error instanceof TaskError)) throw error;
          state.reason = error.message;
          // An exact input can lose its producer's grant after promotion.
          // Keep the pins and objection deadline, and retry only this
          // objective at the idle check. Other work can use the free slot.
          if (
            objective.inputs.length &&
            [
              'permission_denied',
              'artifact_not_found',
              'artifact_integrity',
            ].includes(error.code)
          ) {
            withdrawCurrent(this.library, repo, objective.id, error.message);
            objective.trigger_code = triggerCode(objective);
            objective.status = 'held';
            objective.reason = error.message;
            objective.updated_at = iso(now);
            objective.next_due = iso(now + state.settings.idleMinutes * 60000);
            repo.saveObjective(objective);
            continue;
          }
          this.retryAt = now + 60000;
          break;
        }
      }
      repo.saveState(state);
    });
    if (this.running) {
      const status = this.status(repo);
      const due = status.next_due ? Date.parse(status.next_due) - now : idle;
      this.wake(
        Math.min(idle, status.active ? 5000 : Infinity, Math.max(1000, due)),
      );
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
        if (action === 'stop') {
          if (!terminal(task)) this.changeTask(task, 'cancel');
          const objective = repo.objective(item.objective_id);
          objective.trigger_code = triggerCode(objective);
          objective.interrupted = true;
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
      seed(repo, state, this.clock(), this.env);
      for (const objective of repo
        .ongoing()
        .filter(
          (o) =>
            !o.next_due &&
            (o.interrupted ??
              (!o.trigger_code && o.reason === 'Stopped by operator.')),
        )) {
        objective.interrupted = false;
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
    const previous = state.settings;
    state.revision++;
    state.settings_revision++;
    state.settings = settings;
    for (const objective of repo.ongoing()) {
      if (revised) {
        objective.revision++;
        objective.trigger_code = 'settings';
        objective.reason = 'Assessment settings changed';
        objective.next_due = iso(now);
        this.withdraw(repo, objective);
      } else if (objective.next_due && Object.keys(objective.schedule).length) {
        let reschedule = false;
        for (const activity of Object.keys(objective.schedule) as Activity[]) {
          if (
            Date.parse(objective.schedule[activity]!) > now &&
            (previous.adaptive !== settings.adaptive ||
              !isDeepStrictEqual(
                previous.cadence[activity],
                settings.cadence[activity],
              ))
          ) {
            delete objective.schedule[activity];
            reschedule = true;
          }
        }
        if (reschedule && triggerCode(objective) in settings.cadence)
          scheduleNext(
            objective,
            settings,
            now,
            false,
            null,
            this.literatureOnly,
          );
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
  private withdraw(
    repo: ResearchRepository,
    objective: Objective,
    reason = objective.reason,
  ) {
    withdrawCurrent(this.library, repo, objective.id, reason);
    delete objective.resolution;
    if (['provisional', 'shortfall', 'held', 'gap'].includes(objective.status))
      objective.status = 'superseded';
  }
  // A revision targets one exact user investigation. Matching question text
  // alone cannot supersede another user's comparison or a scheduled study.
  private canUpdatePairs(item: Investigation, objective: Objective) {
    return (
      this.host.mode === 'live' &&
      !sampleModeEnabled(this.env) &&
      item.current &&
      !!item.finished_at &&
      !item.owned &&
      !item.assessment?.synthetic &&
      !!item.assessment?.peatland &&
      !objective.ongoing &&
      objective.origin === 'user' &&
      objective.id === item.objective_id &&
      objective.investigation_id === item.id &&
      objective.task_id === item.task_id &&
      objective.revision === item.objective_revision &&
      hasResearchPermission(objective) &&
      peatlandQuestion(objective.question, objective.category)
    );
  }
  updatePairedEvidence(
    repo: ResearchRepository,
    id: string,
    input: ResearchPairedUpdate,
  ) {
    const objective = repo.objective(id);
    const item = this.revalidate(repo, repo.attempt(input.investigation_id));
    if (
      objective.revision !== input.expected_revision ||
      !this.canUpdatePairs(item, objective)
    )
      conflict(
        'Refresh the current one-off investigation before changing its paired evidence.',
      );
    const now = this.clock();
    const source = this.host.readArtifact(input.source, identityOf(repo));
    const next = pairedLosses([source], now);
    if (source.task_id || next?.state !== 'reported')
      invalid(
        'Supply one original paired loss file for the registered Malaysian study.',
      );
    const prior = item.assessment!.peatland!.paired;
    if (prior?.state === 'reported') {
      const pin = objective.inputs.find((r) => r.id === prior.sourceIds[0]);
      if (!pin)
        conflict('Refresh the original paired evidence before revising it.');
      if (Date.parse(next.issuedAt) <= Date.parse(prior.issuedAt))
        conflict('The new paired release must have a later issue date.');
      if (
        samePairedDraws(this.host.readArtifact(pin, identityOf(repo)), source)
      )
        conflict('The paired outcomes are unchanged.');
    }
    objective.inputs = [
      ...objective.inputs.filter((ref) => !prior?.sourceIds.includes(ref.id)),
      input.source,
    ];
    objective.revision++;
    objective.trigger_code = 'evidence';
    objective.reason = 'Updated paired model outcomes';
    // The HTTP receipt encloses withdrawal and admission in one transaction.
    // Keep the published study and the exact review pins independently scoped.
    this.withdraw(repo, objective);
    const state = repo.state();
    const result = createAdmission(
      this.host,
      this.library,
      repo,
      state,
      objective,
      now,
      undefined,
      {
        schema_version: 'haze.task.request.v3',
        objective: objective.question,
        context_refs: objective.inputs,
        constraints: [],
        desired_deliverables: [],
      },
      this.literatureOnly,
    );
    repo.saveState(state);
    return result;
  }
  promote(repo: ResearchRepository, id: string, expected: number) {
    const objective = repo.objective(id);
    if (objective.revision !== expected || objective.ongoing)
      conflict('Refresh the objective before adding it to ongoing research.');
    const gap = historicalScopeGap(objective.question, this.clock());
    if (gap) invalid(gap);
    objective.ongoing = true;
    // A response is specific to the original assessment. Keep it in its
    // immutable history and reopen the question without carrying its verdict
    // into future studies.
    if (objective.investigation_id && objective.inputs.length === 1) {
      const reviewed = repo.attempt(objective.investigation_id).assessment
        ?.coverage?.articleComparison;
      if (reviewed && reviewed.reviewId === objective.inputs[0]!.id)
        objective.inputs = [];
    }
    objective.revision++;
    objective.trigger_code = 'promotion';
    objective.reason = 'Recheck promoted evidence';
    this.withdraw(repo, objective);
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
    const outcomes = categoriesFor(request.objective);
    if (outcomes.length > 1) return { clarification: clarifyOutcome(outcomes) };
    const gap = historicalScopeGap(request.objective, this.clock());
    if (gap) return { clarification: gap };
    if (!authorisesResearch(request.objective)) return undefined;
    const prepared = this.library.prepareQuery(
      this.repository(identity).scope,
      request.objective,
    );
    return (tracked: TaskRequest, key: string) =>
      this.mutation(identity, key, tracked, (repo) =>
        this.investigate(repo, request.objective, outcomes[0]!, prepared, {
          request: tracked,
          context_refs: tracked.context_refs,
        }),
      );
  }
  investigate(
    repo: ResearchRepository,
    question: string,
    category: Category,
    prepared: PreparedLibraryQuery | undefined,
    {
      request,
      context_refs,
    }: { request?: TaskRequest; context_refs: ArtifactRef[] } = {
      context_refs: [],
    },
  ) {
    if (sampleModeEnabled(this.env) || this.host.mode === 'replay')
      invalid('Research admission requires a historical task environment.');
    const outcomes = categoriesFor(question);
    if (outcomes.length > 1) invalid(clarifyOutcome(outcomes));
    if (
      isSourceRestricted(question) ||
      (request && !authorisesResearch(question)) ||
      request?.constraints.some(isSourceRestricted)
    )
      invalid(
        'This question restricts external sources. Use a local task instead.',
      );
    const now = this.clock();
    const gap = historicalScopeGap(question, now);
    if (gap) invalid(gap);
    const objective = objectiveFor(question, category, now);
    for (const ref of context_refs) {
      const source = this.host.readArtifact(ref, identityOf(repo));
      if (
        source.task_id &&
        this.host.readTask(source.task_id, identityOf(repo)).mode !==
          repo.scope.mode
      )
        invalid('Evidence must come from the same execution mode.');
    }
    objective.inputs = context_refs;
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
        context_refs,
        constraints: [],
        desired_deliverables: [],
      },
      this.literatureOnly,
    );
    repo.saveState(state);
    return result;
  }
  mutate(context: TaskMutationContext, perform: () => ControlReceipt) {
    if (this.changing) return perform();
    const repo = this.repository(context.identity);
    const item = repo.byTask(context.before.id);
    if (!item) return perform();
    // Keep research side effects in the same receipt boundary as the task.
    // The prefix cannot be supplied as a public idempotency key.
    return repo.receipt(
      JSON.stringify(['task', item.task_id, context.kind, context.key]) + '\n',
      context.input,
      () => this.mutateBound(repo, item, context, perform),
    );
  }
  private mutateBound(
    repo: ResearchRepository,
    item: Investigation,
    context: TaskMutationContext,
    perform: () => ControlReceipt,
  ) {
    const action = 'action' in context.input ? context.input.action : 'update';
    const input = context.input;
    const clarification =
      'kind' in input &&
      input.kind === 'clarification' &&
      input.scope === undefined &&
      !input.context_refs?.length &&
      !input.affected_assignment_ids?.length &&
      context.before.questions.some(
        (q) =>
          q.id === input.question_id &&
          q.status === 'open' &&
          q.run_id === item.run_id &&
          q.objective_revision === item.task_revision,
      );
    if (
      item.owned &&
      (action === 'continue' ||
        (action === 'update' && !clarification) ||
        ((action === 'resume' || action === 'update') &&
          (item.finished_at ||
            !this.authorised(repo, item.id).has(item.id) ||
            (action === 'update' &&
              attemptsFor(this.host, context.before).some(
                (r) => r.status === 'unknown',
              )))))
    )
      conflict('Use the research controls for this background task.');
    const receipt = perform();
    const objective = repo.objective(item.objective_id);
    if (objective.investigation_id !== item.id && !item.current) return receipt;
    if (action === 'resume' && item.owned) {
      item.parked = false;
      // Only an explicit per-task Resume reaches this branch. Automatic
      // scheduler controls use changeTask and cannot grant recovery.
      item.remote_recovery = { generation: receipt.generation, blocked: false };
      refreshRemote(item, attemptsFor(this.host, context.before), true);
      repo.saveAttempt(item);
    } else if (action === 'revoke') {
      objective.grants = [];
      objective.reason = 'Evidence permissions revoked.';
      objective.revision++;
      for (const source of item.sources)
        this.library.sourceChanged(repo.scope, source, null);
      this.withdraw(repo, objective);
      repo.saveObjective(objective);
      // Close the dispatch window before returning the revocation receipt.
      // Already completed work settles through the normal publication check.
      for (const child of repo.open()) {
        if (
          !child.owned ||
          repo.objective(child.objective_id).literatureFor !== objective.id
        )
          continue;
        const task = this.host.readTask(child.task_id, identityOf(repo));
        if (!terminal(task)) this.changeTask(task, 'cancel');
      }
    } else if (item.owned && clarification) {
      item.task_revision = receipt.objective_revision;
      repo.saveAttempt(item);
    } else if (action === 'update' || action === 'continue') {
      objective.revision++;
      objective.trigger_code = 'scope';
      objective.reason = 'Task scope changed. Recheck the evidence.';
      this.withdraw(repo, objective);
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
    const owner = repo.objective(item.objective_id);
    const impacted = new Set<string>();
    const superseded = new Set<string>();
    const supports = new Map<string, ArtifactRef>();
    const activeSources = item.finished_at
      ? []
      : this.host
          .readTask(taskId, identity)
          .artifacts.filter((entry) => entry.current)
          .map((entry) => entry.artifact);
    for (const source of [...item.sources, ...owner.inputs, ...activeSources]) {
      if (source.sha256 === replacement.sha256) continue;
      const evidence = this.host.readArtifact(source, identity);
      if (
        evidence.kind === 'damage.evidence.capture' &&
        captureId(evidence) === previousCapture
      ) {
        supports.set(source.id, source);
        if (
          owner.investigation_id === item.id ||
          item.current ||
          owner.inputs.some((ref) => ref.sha256 === source.sha256)
        )
          impacted.add(owner.id);
      }
    }
    if (supports.size)
      for (const source of repo.currentSupport(previousCapture))
        supports.set(source.id, source);
    for (const source of supports.values()) {
      superseded.add(source.sha256);
      for (const link of this.library.sourceChanged(
        repo.scope,
        source,
        replacement,
      )) {
        if (
          repo.objective(link.objectiveId).investigation_id ===
            link.investigationId ||
          repo
            .currentForObjective(link.objectiveId)
            .some((review) => review.id === link.investigationId)
        )
          impacted.add(link.objectiveId);
      }
    }
    const { settings } = repo.state();
    for (const id of impacted) {
      const objective = repo.objective(id);
      if (objective.inputs.some((ref) => ref.sha256 === replacement.sha256))
        continue;
      // The 32-reference submission limit reserves room for source refreshes
      // within the 64-reference task limit. Never evict an unrelated operator
      // input. If every slot is occupied, reacquire the unpinned source.
      objective.inputs = objective.inputs.filter(
        (ref) => !superseded.has(ref.sha256),
      );
      if (objective.inputs.length < 64) objective.inputs.push(replacement);
      objective.revision++;
      const prior = triggerCode(objective);
      objective.reason = 'Evidence changed';
      objective.trigger_code = 'evidence';
      this.withdraw(repo, objective);
      if (objective.ongoing) {
        if (settings.auto_reassess) objective.next_due = iso(this.clock());
        else if (objective.next_due) objective.trigger_code = prior;
        else
          scheduleNext(
            objective,
            settings,
            this.clock(),
            false,
            null,
            this.literatureOnly,
          );
      }
      repo.saveObjective(objective);
    }
    this.host.afterCommit(() => this.wake(0));
    return true;
  }
  allowRefresh(identity: TaskIdentity, taskId: string) {
    const repo = this.repository(identity);
    const item = repo.byTask(taskId);
    if (!item) return true;
    const objective = repo.objective(item.objective_id);
    const state = repo.state();
    return (
      objective.ongoing &&
      state.state === 'running' &&
      !repo.pendingObjectives().has(objective.id) &&
      researchEnabled(objective, state.settings, this.env) &&
      hasPublicationSupport(repo, objective, this.clock()) &&
      !this.blocked() &&
      !historicalScopeGap(objective.question, this.clock()) &&
      hasResearchPermission(objective)
    );
  }
  history(repo: ResearchRepository, id: string, page: Page) {
    const result = repo.history(id, page);
    for (const item of result.items) this.revalidate(repo, item);
    return result;
  }
  detail(repo: ResearchRepository, id: string) {
    const item = this.revalidate(repo, repo.attempt(id));
    const health = item.assessment?.peatland;
    const pinned =
      health &&
      item.current &&
      !item.assessment?.synthetic &&
      repo.scope.mode === 'live'
        ? reopenSources(this.host, repo, item)
        : undefined;
    const regional =
      pinned && health
        ? regionalMortalityCheck(pinned.artifacts, health.sourceIds)
        : undefined;
    const related = this.relatedInvestigation(repo, item);
    const revision_comparison =
      item.predecessor && item.finished_at && item.assessment
        ? revisionComparison(repo.attempt(item.predecessor), item)
        : undefined;
    const article_review = currentReviewRequest(
      this.host,
      repo,
      item,
      this.clock(),
    );
    return {
      ...item,
      ...(health &&
      item.current &&
      this.canUpdatePairs(item, repo.objective(item.objective_id))
        ? { paired_update: true as const }
        : {}),
      ...(regional ? { regional_model_check: regional } : {}),
      ...(related ? { related_investigation: related } : {}),
      ...(revision_comparison ? { revision_comparison } : {}),
      ...(article_review ? { article_review } : {}),
    };
  }
  // Resolve the latest related investigation inside the same workspace.
  // A navigation link does not add evidentiary support to either review.
  private relatedInvestigation(repo: ResearchRepository, item: Investigation) {
    if (!item.owned || repo.scope.mode !== 'live') return;
    const objective = repo.objective(item.objective_id);
    const registered = publicationFor(objective);
    if (!registered || objective.origin !== 'autonomous') return;
    const related = repo
      .ongoing()
      .find(
        (o) =>
          o.origin === 'autonomous' &&
          (objective.literatureFor
            ? o.id === objective.literatureFor && !o.literatureFor
            : o.literatureFor === objective.id) &&
          publicationFor(o) === registered,
      );
    if (!related?.investigation_id) return;
    const peer = repo.attempt(related.investigation_id);
    if (
      !peer.owned ||
      peer.objective_id !== related.id ||
      peer.category !== item.category
    )
      return;
    return {
      id: peer.id,
      task_id: peer.task_id,
      kind: related.literatureFor
        ? ('literature' as const)
        : ('comparison' as const),
      status: peer.status,
      current: this.revalidate(repo, peer).current,
    };
  }
  private revalidate<T extends Omit<Investigation, 'assessment'>>(
    repo: ResearchRepository,
    item: T,
  ) {
    if (
      !item.failure &&
      (item.status === 'failed' || item.status === 'timed_out')
    ) {
      const task = this.host.readTask(item.task_id, identityOf(repo));
      projectFailure(
        item,
        task.current_run_id === item.run_id ? task.error : undefined,
      );
    }
    if (!item.current) return item;
    const objective = repo.objective(item.objective_id);
    if (
      objective.revision !== item.objective_revision ||
      !this.library.isCurrent(repo.scope, item.id) ||
      !currentSources(this.host, repo, item, this.clock())
    )
      item.current = false;
    return item;
  }
}
