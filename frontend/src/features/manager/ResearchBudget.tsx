import { keys, resources, type Settings, type Status } from './research-api.ts';
import s from './Research.module.css';

export function BudgetNotice({
  status,
  draft,
}: {
  status: Status;
  draft?: Settings;
}) {
  const { budget } = status;
  const { max_model_calls, max_tool_calls, max_searches } = budget.minimum;
  const needed = {
    model_calls: max_model_calls,
    tool_calls: max_tool_calls,
    searches: max_searches ?? max_tool_calls,
  };
  const pool = (draft ?? status.settings).categories.filter(
    (c) => c.enabled,
  ).length;
  const tools = draft?.daily.tool_calls ?? pool * max_tool_calls;
  const limits = {
    model_calls: draft?.daily.model_calls ?? pool * max_model_calls,
    tool_calls: tools,
    searches: Math.min(tools, draft?.daily.searches ?? tools),
  };
  const shortfalls = keys(resources).flatMap((key) => {
    const cap = draft ? limits[key] : budget[key].limit;
    return cap < needed[key]
      ? [`${resources[key]} (limit ${cap}, need ${needed[key]})`]
      : [];
  });
  if (!pool && !status.backlog) return null;
  if (shortfalls.length)
    return (
      <p className={s.alert} role="status">
        <strong>Daily limits too low for the next investigation.</strong>{' '}
        {shortfalls.join(' · ')}.{' '}
        {pool
          ? 'Raise these limits or clear them to use pooled allowances'
          : 'Set explicit limits or enable a category for pooled allowances'}
        {draft ? '.' : ' in Advanced settings.'}
      </p>
    );
  if (draft || status.state !== 'running' || !status.backlog) return null;
  const committed = keys(resources).filter(
    (key) => budget[key].available < needed[key],
  );
  return committed.length ? (
    <p className={s.note} role="status">
      {committed.map((key) => resources[key]).join(' · ')} — part of today's
      allowance is already charged or reserved. Capacity can return when work
      finishes or the daily budget resets.
    </p>
  ) : null;
}

export function NextReservation({
  minimum,
}: {
  minimum: Status['budget']['minimum'];
}) {
  const searches = minimum.max_searches ?? minimum.max_tool_calls;
  return (
    <>
      The next investigation needs room for {minimum.max_model_calls} model
      calls, {minimum.max_tool_calls} tool calls and {searches}{' '}
      {searches === 1 ? 'search' : 'searches'}.
    </>
  );
}
