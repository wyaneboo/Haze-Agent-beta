import { useEffect, useState } from 'react';
import {
  CircleAlert,
  ChevronDown,
  FileSearch,
  ListChecks,
  MessageSquareText,
  RefreshCw,
  Search,
  Wrench,
} from 'lucide-react';
import type { ManagerChatStep } from '../../../../app/contracts/manager-chat.ts';
import type { TaskRecord } from '../../../../app/contracts/tasks.ts';
import type { AgentEvent } from '../../shared/types/agents.ts';
import { Spinner } from '../../shared/ui/States.tsx';
import type { ChatMessage } from './conversationState.ts';
import styles from './ChatActivity.module.css';

const labels = {
  message: [
    'Reviewing your message',
    'Reviewed your message',
    MessageSquareText,
  ],
  results: ['Reviewing the results', 'Reviewed the results', ListChecks],
  retry: ['Checking the response again', 'Rechecked the response', RefreshCw],
  task_questions: [
    'Checking open task questions',
    'Checked open task questions',
    ListChecks,
  ],
  selected_item: [
    'Reading the selected item',
    'Read the selected item',
    FileSearch,
  ],
  world_lookup: [
    'Searching the World Model',
    'Searched the World Model',
    Search,
  ],
  world_context: [
    'Opening a World Model record',
    'Opened a World Model record',
    FileSearch,
  ],
  haze_cache: ['Checking saved haze data', 'Checked saved haze data', Search],
  haze_latest: ['Checking haze', 'Checked haze', Search],
  start_task: ['Starting a task', 'Started the task', ListChecks],
  answer_task: ['Saving your answer', 'Saved your answer', ListChecks],
} as const;

const sources = {
  'open-meteo': 'Open-Meteo · Modeled PM2.5',
  openaq: 'OpenAQ · Station observations',
  firms: 'NASA FIRMS · Satellite hotspots',
  fixture: 'Synthetic fixture data',
};

function outcome(step: ManagerChatStep) {
  if (step.count === undefined) return;
  // FIRMS returns one summary per location, even if it found no hotspots.
  let noun = 'record';
  if (step.operation === 'world_context') noun = 'supporting item';
  if (step.operation === 'task_questions') noun = 'open question';
  if (step.provider === 'openaq' || step.provider === 'fixture')
    noun = 'reading';
  return `${step.count} ${noun}${step.count === 1 ? '' : 's'}`;
}

function ActivityStep({
  step,
  pending,
}: {
  step: ManagerChatStep;
  pending: boolean;
}) {
  const [current, completed, Icon] = labels[step.operation];
  const running = pending && step.status === 'running';
  const problem =
    step.status === 'failed'
      ? 'Failed'
      : step.status === 'unavailable'
        ? 'Unavailable'
        : !pending && step.status === 'running'
          ? 'Interrupted'
          : undefined;
  const title = step.status === 'completed' ? completed : current;
  const detail = [step.provider && sources[step.provider], outcome(step)]
    .filter(Boolean)
    .join(' · ');
  const row = (
    <>
      {running ? (
        <Spinner />
      ) : problem ? (
        <CircleAlert size={15} />
      ) : (
        <Icon size={15} />
      )}
      <span>
        {title}
        {step.location && ` in ${step.location}`}
        {problem && ` · ${problem}`}
      </span>
    </>
  );
  return (
    <li data-state={problem ? 'problem' : running ? 'active' : 'done'}>
      {detail ? (
        <details open>
          <summary>
            {row}
            <ChevronDown className={styles.chevron} size={15} />
          </summary>
          <p className={styles.detail}>{detail}</p>
        </details>
      ) : (
        <div className={styles.row}>{row}</div>
      )}
    </li>
  );
}

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000);
  if (!seconds) return 'less than 1s';
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function Elapsed({
  at,
  elapsedMs,
  pending,
}: Pick<ChatMessage, 'at' | 'elapsedMs'> & { pending: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pending]);
  const ms = pending ? Math.max(0, now - Date.parse(at)) : elapsedMs;
  return (
    <span aria-live="off" className={styles.elapsed}>
      {ms === undefined
        ? 'Activity'
        : `${pending ? 'Working' : 'Worked'} for ${duration(ms)}`}
    </span>
  );
}

export function ChatActivity({ message }: { message: ChatMessage }) {
  const pending = message.state === 'pending';
  const steps = message.steps ?? [];
  if (!pending && !steps.length) return null;
  const timer = (
    <Elapsed pending={pending} at={message.at} elapsedMs={message.elapsedMs} />
  );
  if (!steps.length)
    return (
      <div className={`${styles.activity} ${styles.row}`}>
        <Spinner />
        {timer}
      </div>
    );
  return (
    <details
      className={styles.activity}
      open={pending || steps.length > 1 || !!message.errorCategory}
    >
      <summary>
        {timer}
        <ChevronDown className={styles.chevron} size={15} />
      </summary>
      <ol className={styles.steps} aria-label="Manager activity">
        {steps.map((step) => (
          <ActivityStep key={step.id} step={step} pending={pending} />
        ))}
      </ol>
    </details>
  );
}

/** An attempt has one row, even when its start and receipt arrive in the same poll. */
export function TaskActivity({
  record,
  events,
}: {
  record: TaskRecord;
  events: AgentEvent[];
}) {
  const rows = new Map<string, { label: string; running: boolean }>();
  for (const event of events) {
    if (event.type !== 'task_event') continue;
    const { task_id, run_id, type, data, actor } = event.receipt;
    if (
      task_id !== record.id ||
      run_id !== record.current_run_id ||
      event.receipt.generation !== record.generation ||
      event.receipt.objective_revision !== record.objective_revision ||
      ![
        'attempt_charged',
        'attempt_completed',
        'late_receipt_recorded',
      ].includes(type) ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data) ||
      data.kind !== 'tool' ||
      typeof data.attempt_id !== 'string'
    )
      continue;
    const tool = typeof data.tool === 'string' ? data.tool : 'tool';
    const running =
      type === 'attempt_charged' &&
      ['queued', 'running'].includes(record.status);
    const state = running
      ? 'Running'
      : data.status === 'failed'
        ? 'Failed'
        : type === 'attempt_completed'
          ? 'Completed'
          : type === 'late_receipt_recorded'
            ? 'Result excluded'
            : 'Interrupted';
    rows.set(data.attempt_id, {
      label: `${actor} · ${tool} · ${state}`,
      running,
    });
  }
  if (!rows.size) return null;
  return (
    <details className={styles.activity} open={record.status === 'running'}>
      <summary>
        Task tools · {rows.size}
        <ChevronDown className={styles.chevron} size={15} />
      </summary>
      <ol className={styles.steps} aria-label="Task tool calls">
        {[...rows].map(([id, { label, running }]) => (
          <li className={styles.row} key={id}>
            {running ? <Spinner /> : <Wrench size={15} />}
            <span>{label}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
