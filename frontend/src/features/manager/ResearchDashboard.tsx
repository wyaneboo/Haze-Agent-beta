import { useId, useReducer, useState } from 'react';
import { Link } from 'react-router';
import { BookOpen, FlaskConical, Settings2, RefreshCw } from 'lucide-react';
import { Badge } from '../../shared/ui/Badge.tsx';
import { Button } from '../../shared/ui/Button.tsx';
import { NextTaskPermissions } from './NextTaskPermissions.tsx';
import { ResearchForm } from './ResearchSettings.tsx';
import { BudgetNotice, NextReservation } from './ResearchBudget.tsx';
import { InvestigationProgress, PreviewLinks } from './ResearchPreview.tsx';
import {
  ResearchIntent,
  advanceFor,
  replacementFor,
  runNextFor,
  keys,
  problem,
  when,
  resources,
  outcomes,
  useResearch,
  researchHistorySchema,
  researchInvestigationSchema,
  researchLibrarySchema,
  researchObjectivesSchema,
  researchStatusSchema,
  type Status,
  type Advance,
  type Replacement,
  type RunNext,
  type Settings,
  type Action,
  type Objective,
  type Match,
} from './research-api.ts';
import s from './Research.module.css';

type ManagerSelection = NonNullable<Status['manager_models']>['scheduled'];
const managerNames = {
  ollama: 'Ollama on this computer',
  nvidia: 'NVIDIA',
  openai: 'OpenAI',
  'openai-compatible': 'OpenAI-compatible provider',
  nightshift: 'Nightshift',
  offline: 'No model configured',
  injected: 'Injected test model',
  fixture: 'Fixture decisions',
  replay: 'Replay only',
  unavailable: 'Model unavailable',
} satisfies Record<ManagerSelection['provider'], string>;

function managerLabel({ provider, model, connection }: ManagerSelection) {
  const location =
    provider === 'ollama' || !connection
      ? ''
      : connection === 'network'
        ? ' over the network'
        : ' via a local endpoint';
  return managerNames[provider] + location + (model ? ' · ' + model : '');
}

function remoteMessage(
  attempt?: NonNullable<Status['remote_attempts']>[number],
) {
  if (!attempt) return 'Unresolved remote call. Check the task for details.';
  if (attempt.replacement_authorised)
    return 'Replacement already authorised. The earlier outcome is still unconfirmed. Earlier charges remain on record.';
  if (attempt.state === 'pending')
    return 'Awaiting a remote receipt. Check back before retrying.';
  if (attempt.paused)
    return 'Remote outcome unknown. Review the charged call and resume the task to request a replacement.';
  return 'Remote outcome unknown. Check the task history before requesting more work.';
}

export function ResearchStatus({
  status,
  onControl,
  onRunNext,
  onAdvance,
  onReplace,
  disabled,
}: {
  status: Status;
  onControl: (action: Action) => void;
  onRunNext?: (target: RunNext) => void;
  onAdvance?: (advance: Advance) => void;
  onReplace?: (replacement: Replacement) => void;
  disabled: boolean;
}) {
  const { state, budget } = status;
  const provider =
    status.mode === 'live' ? status.discovery_provider : undefined;
  const providerNote = useId();
  const modelNote = useId();
  const nextNote = useId();
  const next = runNextFor(status);
  const scheduled = status.manager_models?.scheduled;
  const oneOff = status.manager_models?.one_off;
  const ordinary = status.manager_models?.ordinary;
  const description =
    [scheduled && modelNote, provider && providerNote]
      .filter(Boolean)
      .join(' ') || undefined;
  const cases = status.mode === 'live' ? status.local_cases : undefined;
  return (
    <div className={s.stack}>
      {scheduled && oneOff && (
        <div className={s.meter} id={modelNote}>
          <p>
            <strong>Scheduled Manager</strong> for new investigations ·{' '}
            {managerLabel(scheduled)}
          </p>
          <p className={s.note}>
            <strong>One-off haze research</strong> via <code>@task</code> ·{' '}
            {managerLabel(oneOff)}
          </p>
          {ordinary && (
            <p className={s.note}>
              <strong>Ordinary chat</strong> and other <code>@task</code>{' '}
              requests · {managerLabel(ordinary)}
            </p>
          )}
          {oneOff.provider === 'ollama' &&
            ordinary?.connection === 'network' && (
              <p className={s.note}>
                Ordinary chat may send conversation history to its provider,
                including earlier research questions.
              </p>
            )}
        </div>
      )}
      {provider && (
        <p
          id={providerNote}
          className={provider === 'unconfigured' ? s.alert : s.note}
        >
          {provider !== 'unconfigured' && (
            <>
              <strong>Online search</strong> ·{' '}
            </>
          )}
          {provider === 'tavily' && 'Tavily searches the web and news.'}
          {provider === 'europepmc' &&
            'Europe PMC searches academic literature only. General news is unavailable.'}
          {provider === 'unconfigured' && (
            <>
              <strong>Online search is not configured.</strong> On the local
              server, set <code>HAZE_RESEARCH_LITERATURE=europepmc</code> for
              academic literature or <code>TAVILY_API_KEY</code> for web and
              news. Restart the server to enable search.
            </>
          )}
          {provider !== 'tavily' &&
            !cases &&
            ' The local Malaysia 2015 case remains available if configured.'}
        </p>
      )}
      {!!cases?.length && (
        <details>
          <summary>
            Local evidence · {cases.length}{' '}
            {cases.length === 1 ? 'question' : 'questions'}
          </summary>
          <p className={s.note}>
            These questions follow your enabled research priorities. The
            researcher checks each file before using it. Other investigations
            can still search online.
          </p>
          <ul>
            {cases.map(({ category, question }) => (
              <li key={question}>
                <strong>{outcomes[category]}</strong> · {question}
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className={s.split}>
        <div className={s.row}>
          <Badge
            tone={
              state === 'running'
                ? 'ok'
                : state === 'paused'
                  ? 'warn'
                  : 'neutral'
            }
          >
            {state}
          </Badge>
          <span className={s.note}>
            {status.mode} · {status.active} active · {status.backlog} queued
          </span>
        </div>
        <div className={s.row}>
          {state === 'stopped' ? (
            <Button
              disabled={disabled}
              aria-describedby={description}
              variant="primary"
              onClick={() => onControl('start')}
            >
              Start Research
            </Button>
          ) : (
            <>
              {state === 'running' ? (
                <Button disabled={disabled} onClick={() => onControl('pause')}>
                  Pause
                </Button>
              ) : (
                <Button
                  disabled={disabled}
                  aria-describedby={description}
                  onClick={() => onControl('resume')}
                >
                  Resume
                </Button>
              )}
              <Button
                variant="danger"
                disabled={disabled}
                onClick={() => onControl('stop')}
              >
                Stop Research
              </Button>
            </>
          )}
        </div>
      </div>
      <p>{status.reason}</p>
      <div className={s.split}>
        <span className={s.note}>
          Last activity · {when(status.last_activity)}
        </span>
        <div className={s.row}>
          <span className={s.note} id={nextNote}>
            Next check · {next && <strong>{outcomes[next.category]} · </strong>}
            {when(next?.payload.next_due ?? status.next_due)}
          </span>
          {next && onRunNext && (
            <Button
              key={next.payload.objective_id}
              size="small"
              disabled={disabled}
              aria-describedby={[nextNote, description]
                .filter(Boolean)
                .join(' ')}
              onClick={() => onRunNext(next.payload)}
            >
              Run next investigation now
            </Button>
          )}
        </div>
      </div>
      {status.remote_pending.length > 0 && (
        <div className={s.alert}>
          {status.remote_pending.map((id) => {
            const attempt = status.remote_attempts?.find(
              (a) => a.task_id === id,
            );
            const review = replacementFor(status, id);
            return (
              <div key={id} className={s.stack}>
                <p>
                  {remoteMessage(attempt)}{' '}
                  <Link to={'/task/' + encodeURIComponent(id)}>
                    Task history · {id}
                  </Link>
                </p>
                {review && onReplace && (
                  <>
                    <p>{review.question}</p>
                    <details key={review.key + String(disabled)}>
                      <summary>Review replacement</summary>
                      <div className={s.stack}>
                        <p>
                          The previous investigation ended with{' '}
                          {review.payload.attempt_ids.length} unconfirmed model{' '}
                          {review.payload.attempt_ids.length === 1
                            ? 'call'
                            : 'calls'}
                          . Earlier charges remain on record. A new linked
                          investigation may be charged again.
                        </p>
                        {state !== 'running' && (
                          <p>
                            To run the replacement, choose{' '}
                            {state === 'stopped' ? 'Start Research' : 'Resume'}{' '}
                            after confirming.
                          </p>
                        )}
                        <div className={s.row}>
                          <Button
                            variant="danger"
                            size="small"
                            disabled={disabled}
                            onClick={() => onReplace(review.payload)}
                          >
                            Confirm replacement
                          </Button>
                        </div>
                      </div>
                    </details>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div className={s.grid}>
        {keys(resources).map((key) => {
          const { limit, charged, reserved, available } = budget[key];
          return (
            <div className={s.meter} key={key}>
              <div className={s.split}>
                <strong>{resources[key]}</strong>
                <span>
                  {available} of {limit} left
                </span>
              </div>
              <progress
                aria-label={resources[key] + ' committed'}
                value={charged + reserved}
                max={Math.max(limit, 1)}
              />
              <p className={s.note}>
                {charged} charged · {reserved} reserved
              </p>
            </div>
          );
        })}
      </div>
      <BudgetNotice status={status} />
      <p className={s.note}>
        <NextReservation minimum={budget.minimum} /> Daily budgets reset{' '}
        {when(budget.reset_at)} (midnight in Kuala Lumpur). Keep the computer
        awake and the local backend running. Closing this tab leaves research
        running.
      </p>
      {!!status.owned_work?.length && (
        <ul className={s.leads} aria-label="Background investigations">
          {status.owned_work.map((work) => {
            const wait = advanceFor(status, work.task_id);
            return (
              <li key={work.task_id}>
                <Link to={'/manager/' + encodeURIComponent(work.task_id)}>
                  {outcomes[work.category]} task
                </Link>
                {' · '}
                {wait ? (
                  <>
                    Waiting · No pending operations
                    <div
                      className={s.meter + ' ' + s.wait}
                      id={wait.id}
                      tabIndex={-1}
                    >
                      <p id={wait.id + '-reason'}>{wait.reason}</p>
                      {onAdvance && (
                        <>
                          <p className={s.note} id={wait.id + '-effect'}>
                            Skipping cancels only this attempt and keeps its
                            history. The next eligible task runs when due,
                            subject to your budget and permissions.
                          </p>
                          <div className={s.row}>
                            <Button
                              key={wait.payload.decision_id}
                              size="small"
                              disabled={disabled}
                              aria-describedby={
                                wait.id + '-reason ' + wait.id + '-effect'
                              }
                              onClick={() => onAdvance(wait.payload)}
                            >
                              Skip to next scheduled task
                            </Button>
                          </div>
                        </>
                      )}
                    </div>
                  </>
                ) : work.status === 'paused' ? (
                  work.parked ? (
                    'Paused by the researcher'
                  ) : (
                    'Task paused · Review or resume in Manager'
                  )
                ) : work.status === 'waiting' ? (
                  'Waiting · check the task for questions'
                ) : (
                  work.status
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Pager({
  offset,
  total,
  step,
  move,
}: {
  offset: number;
  total: number;
  step: number;
  move: (offset: number) => void;
}) {
  if (total <= step && !offset) return null;
  return (
    <div className={s.row}>
      <Button
        size="small"
        disabled={!offset}
        onClick={() => move(offset - step)}
      >
        Previous
      </Button>
      <span>
        {offset + 1}–{Math.min(offset + step, total)} of {total}
      </span>
      <Button
        size="small"
        disabled={offset + step >= total}
        onClick={() => move(offset + step)}
      >
        Next
      </Button>
    </div>
  );
}
function History({ id }: { id: string }) {
  const [offset, set] = useState(0);
  const { data, error } = useResearch(
    researchHistorySchema,
    `objectives/${encodeURIComponent(id)}/history?limit=10&offset=${offset}`,
    0,
    true,
  );
  return (
    <div className={s.stack}>
      {error && <p role="alert">{error}</p>}
      {data?.items.map((row) => (
        <section key={row.id} className={s.tile}>
          <p>
            <strong>{when(row.started_at)}</strong> ·{' '}
            {row.current ? 'Current' : 'Earlier version'} · {row.status}
          </p>
          <p>
            {row.trigger} · {row.summary}
          </p>
          <PreviewLinks task={row.task_id} id={row.id} />
        </section>
      ))}
      {data && !data.items.length && <p>No investigations yet.</p>}
      {data && (
        <Pager offset={offset} total={data.total} step={10} move={set} />
      )}
    </div>
  );
}
function Detail({ id }: { id: string }) {
  const { data, error } = useResearch(
    researchInvestigationSchema,
    'investigations/' + encodeURIComponent(id),
    0,
    true,
  );
  return error ? (
    <p role="alert">{error}</p>
  ) : data ? (
    <InvestigationProgress detail={data} />
  ) : (
    <p>Loading investigation…</p>
  );
}
function ObjectiveCard({
  item,
  tracked,
  waitId,
  promote,
  disabled,
}: {
  item: Objective;
  tracked: boolean;
  waitId?: string;
  promote: (item: Objective) => void;
  disabled: boolean;
}) {
  const [expanded, set] = useState(false);
  const [history, show] = useState(false);
  return (
    <section className={s.tile}>
      <div className={s.split}>
        <span className={s.label}>
          {outcomes[item.category]} · {item.ongoing ? 'Ongoing' : 'One-off'} ·{' '}
          {item.origin === 'user' ? 'Requested' : 'Discovery'}
        </span>
        <Badge>{item.status}</Badge>
      </div>
      <h3>{item.question}</h3>
      <p className={s.note}>
        {item.reason} · Next check {when(item.next_due)}
      </p>
      {waitId && (tracked || expanded) && (
        <a href={'#' + waitId}>Review wait reason and skip option</a>
      )}
      {item.investigation_id && (tracked || expanded) && (
        <Detail id={item.investigation_id} />
      )}
      <div className={s.row}>
        {!tracked && item.investigation_id && (
          <Button
            size="small"
            onClick={() => set(!expanded)}
            aria-expanded={expanded}
          >
            {expanded ? 'Hide progress' : 'Show progress'}
          </Button>
        )}
        {item.task_id && (
          <Link
            to={`/${tracked ? 'task' : 'manager'}/${encodeURIComponent(item.task_id)}`}
          >
            {tracked ? 'Task report' : 'Open task'}
          </Link>
        )}
        {!item.ongoing && item.origin === 'user' && (
          <Button
            size="small"
            disabled={disabled}
            onClick={() => promote(item)}
          >
            Add to ongoing research
          </Button>
        )}
      </div>
      <details onToggle={(event) => show(event.currentTarget.open)}>
        <summary>Investigation history</summary>
        {history && <History id={item.id} />}
      </details>
    </section>
  );
}
type LibrarySearch = { query: string; kind: string; pages: number[] };
export function librarySearch(
  search: LibrarySearch,
  change: { query: string } | { kind: string } | { next: number } | 'previous',
): LibrarySearch {
  if (change === 'previous')
    return search.pages.length > 1
      ? { ...search, pages: search.pages.slice(0, -1) }
      : search;
  if ('next' in change)
    return { ...search, pages: [...search.pages, change.next] };
  return { ...search, ...change, pages: [0] };
}
export function libraryPath({ query, kind, pages }: LibrarySearch) {
  const filter = kind ? '&kind=' + encodeURIComponent(kind) : '';
  return `library?q=${encodeURIComponent(query)}&limit=10&offset=${pages.at(-1)}${filter}`;
}
export function Library() {
  const [search, change] = useReducer(librarySearch, {
    query: '',
    kind: '',
    pages: [0],
  });
  const path = libraryPath(search);
  const { data, error } = useResearch(researchLibrarySchema, path);
  const next = data?.nextOffset;
  return (
    <div className={s.stack}>
      <form
        className={s.row}
        onSubmit={(event) => {
          event.preventDefault();
          change({
            query: String(new FormData(event.currentTarget).get('q')).trim(),
          });
        }}
      >
        <input
          name="q"
          maxLength={512}
          type="search"
          aria-label="Search research library"
          placeholder="Search prior work and objections"
        />
        <label className={s.row}>
          Record type
          <select
            value={search.kind}
            onChange={(event) => change({ kind: event.currentTarget.value })}
          >
            <option value="">All records</option>
            <option value="investigation">Investigations</option>
            <option value="action">Actions</option>
            <option value="plan">Plans</option>
            <option value="simulation">Simulations</option>
          </select>
        </label>
        <Button type="submit">Search</Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {data && <LibraryResults key={path} data={data} />}
      <div className={s.row}>
        {search.pages.length > 1 && (
          <Button size="small" onClick={() => change('previous')}>
            Previous
          </Button>
        )}
        {next != null && next > search.pages.at(-1)! && (
          <Button size="small" onClick={() => change({ next })}>
            Next
          </Button>
        )}
      </div>
    </div>
  );
}
function SavedResult({ row }: { row: Match }) {
  const conditional = row.verification?.includes('conditional');
  const status =
    conditional && !/\bconditional\b/i.test(row.summary)
      ? 'Conditional · evidence gap'
      : row.status === 'gap'
        ? 'Evidence gap'
        : row.status;
  // A plan or simulation may be held even when its parent is provisional.
  const model =
    (row.kind === 'simulation' || row.kind === 'plan') &&
    row.summary.includes(' model only · ');
  let summary = row.summary;
  if (model && row.staleReason) summary = summary.replace(/^Historical · /, '');
  if (row.synthetic)
    summary = summary.replace(/(^| · )Synthetic( exercise)? · /, '$1');
  if (
    row.kind === 'action' &&
    row.status &&
    summary.startsWith(row.status + ' · ')
  )
    summary = summary.slice(row.status.length + 3);
  const evidence = [...new Set(row.nextEvidence)].filter(
    (note) => !summary.includes(note) && note !== row.staleReason,
  );
  const counts =
    row.caseCount && row.passCount !== undefined
      ? `${row.passCount}/${row.caseCount} cases met the target`
      : undefined;
  const result = [
    row.projectedResult && !summary.includes(row.projectedResult)
      ? 'Projected · ' + row.projectedResult
      : undefined,
    counts,
  ].filter(Boolean);
  return (
    <>
      <div className={s.row}>
        {row.synthetic && <Badge tone="warn">Synthetic exercise</Badge>}
        {row.kind && <Badge>{row.kind}</Badge>}
        {!model && status && <span>{status}</span>}
        {row.staleReason && <Badge tone="stale">Historical</Badge>}
        {row.staleReason === null && (
          <span className={s.note}>Current record</span>
        )}
      </div>
      <h3>{summary}</h3>
      {result.length > 0 && <p>{result.join(' · ')}</p>}
      {row.staleReason && <p>{row.staleReason}</p>}
      {evidence.length === 1 && <p>Next check · {evidence[0]}</p>}
      {evidence.length > 1 && (
        <details>
          <summary>Evidence needed ({evidence.length})</summary>
          <ul className={s.leads}>
            {evidence.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}
export function LibraryResults({
  data,
}: {
  data: { items: Match[]; degraded: boolean };
}) {
  const [selected, select] = useState<string>();
  return (
    <>
      {data.degraded && (
        <p className={s.alert}>
          Library search is degraded. Some related results may be missing while
          the local index rebuilds.
        </p>
      )}
      {!data.items.length && <p>No matching records.</p>}
      {data.items.map((row, index) => {
        const key = row.id ?? row.investigation_id + '-' + index;
        return (
          <section className={s.tile} key={key}>
            <SavedResult row={row} />
            <div className={s.split}>
              <span className={s.note}>{row.reasons.join(' · ')}</span>
              <Button size="small" onClick={() => select(key)}>
                Open investigation
              </Button>
            </div>
            {selected === key && <Detail id={row.investigation_id} />}
          </section>
        );
      })}
    </>
  );
}
export function ResearchDashboard({ taskId }: { taskId?: string }) {
  const [refresh, reload] = useState(0);
  const { data: status, error } = useResearch(
    researchStatusSchema,
    'status',
    refresh,
    true,
  );
  const [offset, set] = useState(0);
  const [browse, open] = useState(false);
  const [library, search] = useState(false);
  const objectives = useResearch(
    researchObjectivesSchema,
    browse ? `objectives?limit=20&offset=${offset}` : null,
    refresh,
    true,
  );
  const linked = useResearch(
    researchObjectivesSchema,
    taskId
      ? 'objectives?limit=20&offset=0&task_id=' + encodeURIComponent(taskId)
      : null,
    refresh,
    true,
  );
  const [intent] = useState(() => new ResearchIntent());
  const [draft, edit] = useState<{ revision: number; value: Settings }>();
  const [pending, busy] = useState(false);
  const [scheduleFrom, setScheduleFrom] = useState<Status>();
  const [failure, fail] = useState('');
  const [message, notify] = useState('');
  const disabled = pending || !!error || !status;
  const update = () => reload((n) => n + 1);
  async function mutate(
    operation:
      | Action
      | 'settings'
      | 'promote'
      | { replace: Replacement }
      | { runNext: RunNext }
      | { advance: Advance },
    item?: Objective,
  ) {
    if (disabled) return;
    setScheduleFrom(
      typeof operation === 'object' &&
        ('advance' in operation || 'runNext' in operation)
        ? status
        : undefined,
    );
    busy(true);
    fail('');
    notify('');
    try {
      if (typeof operation === 'object' && 'runNext' in operation) {
        await intent.send('run-next', operation.runNext);
        notify('Next check moved to now.');
      } else if (typeof operation === 'object' && 'advance' in operation) {
        await intent.send('advance', operation.advance);
        notify(
          'Attempt skipped. Its history is saved. The scheduler checks for eligible work.',
        );
      } else if (typeof operation === 'object') {
        await intent.send('replace', operation.replace);
        notify('Replacement authorised. The earlier call remains unconfirmed.');
      } else if (operation === 'settings') {
        await intent.send('settings', {
          expected_revision: draft?.revision ?? status.revision,
          settings: draft?.value ?? status.settings,
        });
        edit(undefined);
        notify('Settings saved.');
      } else if (operation === 'promote' && item) {
        await intent.send('promote', {
          objectiveId: item.id,
          expected_revision: item.revision,
        });
        notify(
          'Added to ongoing research. Only Start Research enables unattended work.',
        );
      } else if (operation !== 'promote') {
        await intent.send('control', {
          expected_revision: status.revision,
          action: operation,
        });
      }
    } catch (reason) {
      fail(problem(reason));
    } finally {
      busy(false);
      update();
    }
  }
  const card = (item: Objective, tracked: boolean) => (
    <ObjectiveCard
      key={item.id}
      item={item}
      tracked={tracked}
      waitId={
        status && item.task_id && (!tracked || item.task_id === taskId)
          ? advanceFor(status, item.task_id, item.investigation_id)?.id
          : undefined
      }
      disabled={disabled}
      promote={(o) => void mutate('promote', o)}
    />
  );
  const feedback = (
    <>
      {failure && (
        <p role="alert" className={s.error}>
          {failure}
        </p>
      )}
      {(message || pending) && (
        <p role="status">{pending ? 'Updating research…' : message}</p>
      )}
    </>
  );
  return (
    <section className={s.panel} aria-label="Research workspace">
      <div className={s.split}>
        <h2 className={s.row}>
          <FlaskConical size={20} />
          Autonomous research
        </h2>
        <Button size="small" variant="ghost" onClick={update}>
          <RefreshCw size={15} />
          Refresh
        </Button>
      </div>
      {error && (
        <p role="alert" className={s.error}>
          Status unavailable. {error}
        </p>
      )}
      {status ? (
        <ResearchStatus
          status={status}
          onControl={(action) => void mutate(action)}
          onRunNext={(runNext) => void mutate({ runNext })}
          onAdvance={(advance) => void mutate({ advance })}
          onReplace={(replace) => void mutate({ replace })}
          disabled={disabled || status === scheduleFrom}
        />
      ) : (
        !error && <p role="status">Loading research status…</p>
      )}
      {scheduleFrom && feedback}
      {linked.error && <p role="alert">{linked.error}</p>}
      {linked.data?.items.map((item) => card(item, true))}
      <details onToggle={(e) => open(e.currentTarget.open)}>
        <summary>Research objectives</summary>
        <div className={s.stack}>
          {objectives.error && <p role="alert">{objectives.error}</p>}
          {objectives.data && !objectives.data.items.length && (
            <p>
              For a one-off investigation, use{' '}
              <Link to="/dashboard">@task</Link> to ask about past haze damage.
              Include the place, period and outcome. You can do this while
              discovery is stopped.
            </p>
          )}
          {objectives.data?.items.map((item) => card(item, false))}
          {objectives.data && (
            <Pager
              offset={offset}
              step={20}
              total={objectives.data.total}
              move={set}
            />
          )}
        </div>
      </details>
      <details onToggle={(e) => search(e.currentTarget.open)}>
        <summary>
          <BookOpen size={16} /> Research library
        </summary>
        {library && <Library />}
      </details>
      <details>
        <summary>
          <Settings2 size={16} /> Advanced settings
        </summary>
        <div className={s.stack}>
          {status && (
            <ResearchForm
              status={status}
              revision={draft?.revision ?? status.revision}
              value={draft?.value ?? status.settings}
              disabled={disabled}
              change={(value) =>
                edit({ revision: draft?.revision ?? status.revision, value })
              }
              reset={() => {
                edit(undefined);
                fail('');
                notify('');
                update();
              }}
              save={() => void mutate('settings')}
            />
          )}
          <NextTaskPermissions />
        </div>
      </details>
      {!scheduleFrom && feedback}
    </section>
  );
}
