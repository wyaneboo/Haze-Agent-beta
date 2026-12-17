import { useState } from 'react';
import { Link } from 'react-router';
import { BookOpen, FlaskConical, Settings2, RefreshCw } from 'lucide-react';
import { Badge } from '../../shared/ui/Badge.tsx';
import { Button } from '../../shared/ui/Button.tsx';
import { NextTaskPermissions } from './NextTaskPermissions.tsx';
import { ResearchForm } from './ResearchSettings.tsx';
import { InvestigationProgress, PreviewLinks } from './ResearchPreview.tsx';
import {
  ResearchIntent,
  keys,
  problem,
  when,
  resources,
  outcomes,
  useResearch,
  type Status,
  type Settings,
  type Action,
  type Page,
  type Objective,
  type Investigation,
  type InvestigationDetail,
  type Match,
} from './research-api.ts';
import s from './Research.module.css';

export function ResearchStatus({
  status,
  onControl,
  disabled,
}: {
  status: Status;
  onControl: (action: Action) => void;
  disabled: boolean;
}) {
  const { state, budget } = status;
  return (
    <div className={s.stack}>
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
                <Button disabled={disabled} onClick={() => onControl('resume')}>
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
        <span className={s.note}>Next check · {when(status.next_due)}</span>
      </div>
      {status.remote_pending.length > 0 && (
        <div className={s.alert}>
          Awaiting remote cancellation
          {status.remote_pending.map((id) => (
            <p key={id}>
              <Link to={'/task/' + encodeURIComponent(id)}>{id}</Link>
            </p>
          ))}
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
      <p className={s.note}>
        Each investigation requires at least {budget.minimum.max_model_calls}{' '}
        model calls and {budget.minimum.max_tool_calls} tool calls available to
        reserve. Daily budgets reset {when(budget.reset_at)} (midnight in Kuala
        Lumpur). Keep the computer awake and the local backend running. Closing
        this tab leaves research running.
      </p>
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
  const { data, error } = useResearch<Page<Investigation>>(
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
  const { data, error } = useResearch<InvestigationDetail>(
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
  promote,
  disabled,
}: {
  item: Objective;
  tracked: boolean;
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
function Library() {
  const [query, setQuery] = useState('');
  const [pages, setPages] = useState([0]);
  const offset = pages[pages.length - 1];
  const { data, error } = useResearch<{
    items: Match[];
    degraded: boolean;
    nextOffset: number | null;
  }>(`library?q=${encodeURIComponent(query)}&limit=10&offset=${offset}`);
  return (
    <div className={s.stack}>
      <form
        className={s.row}
        onSubmit={(event) => {
          event.preventDefault();
          setQuery(String(new FormData(event.currentTarget).get('q')).trim());
          setPages([0]);
        }}
      >
        <input
          name="q"
          maxLength={512}
          type="search"
          aria-label="Search research library"
          placeholder="Search prior work and objections"
        />
        <Button type="submit">Search</Button>
      </form>
      {error && <p role="alert">{error}</p>}
      {data && <LibraryResults key={query + ':' + offset} data={data} />}
      <div className={s.row}>
        {!!offset && (
          <Button size="small" onClick={() => setPages(pages.slice(0, -1))}>
            Previous
          </Button>
        )}
        {data && data.nextOffset !== null && data.nextOffset > offset && (
          <Button
            size="small"
            onClick={() => setPages([...pages, data.nextOffset!])}
          >
            Next
          </Button>
        )}
      </div>
    </div>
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
      {data && !data.items.length && <p>No matching investigations.</p>}
      {data.items.map((row, index) => {
        const key = row.id ?? row.investigation_id + '-' + index;
        return (
          <section className={s.tile} key={key}>
            <div className={s.row}>
              {row.synthetic && <Badge tone="warn">Synthetic exercise</Badge>}
              {row.kind && <Badge>{row.kind}</Badge>}
              {row.staleReason && <Badge tone="stale">{row.staleReason}</Badge>}
            </div>
            <h3>{row.summary}</h3>
            <p className={s.note}>{row.reasons.join(' · ')}</p>
            <div>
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
  const { data: status, error } = useResearch<Status>('status', refresh, true);
  const [offset, set] = useState(0);
  const [browse, open] = useState(false);
  const [library, search] = useState(false);
  const objectives = useResearch<Page<Objective>>(
    browse ? `objectives?limit=20&offset=${offset}` : null,
    refresh,
    true,
  );
  const linked = useResearch<Page<Objective>>(
    taskId
      ? 'objectives?limit=20&offset=0&task_id=' + encodeURIComponent(taskId)
      : null,
    refresh,
    true,
  );
  const [intent] = useState(() => new ResearchIntent());
  const [draft, edit] = useState<{ revision: number; value: Settings }>();
  const [pending, busy] = useState(false);
  const [failure, fail] = useState('');
  const [message, notify] = useState('');
  const disabled = pending || !!error || !status;
  const update = () => reload((n) => n + 1);
  async function mutate(
    operation: Action | 'settings' | 'promote',
    item?: Objective,
  ) {
    if (disabled) return;
    busy(true);
    fail('');
    notify('');
    try {
      if (operation === 'settings') {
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
      disabled={disabled}
      promote={(o) => void mutate('promote', o)}
    />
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
          disabled={disabled}
        />
      ) : (
        !error && <p role="status">Loading research status…</p>
      )}
      {linked.error && <p role="alert">{linked.error}</p>}
      {linked.data?.items.map((item) => card(item, true))}
      <details onToggle={(e) => open(e.currentTarget.open)}>
        <summary>Research objectives</summary>
        <div className={s.stack}>
          {objectives.error && <p role="alert">{objectives.error}</p>}
          {objectives.data && !objectives.data.items.length && (
            <p>
              Ask the Manager a historical question with{' '}
              <Link to="/dashboard">@task</Link> to investigate once, even while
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
      {failure && (
        <p role="alert" className={s.error}>
          {failure}
        </p>
      )}
      {(message || pending) && (
        <p role="status">{pending ? 'Updating research…' : message}</p>
      )}
    </section>
  );
}
