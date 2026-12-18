import { ChevronUp, ChevronDown } from 'lucide-react';
import { Button } from '../../shared/ui/Button.tsx';
import { BudgetNotice } from './ResearchBudget.tsx';
import {
  activities,
  keys,
  outcomes,
  resources,
  type Settings,
  type Status,
} from './research-api.ts';
import s from './Research.module.css';

const options = {
  adaptive: 'Adapt intervals to evidence changes',
  auto_reassess: 'Reassess when evidence changes',
  investigate_uncertainty: 'Investigate uncertainty',
  retain_leaders: 'Retain both leaders',
};
const bounds = {
  concurrency: ['Simultaneous investigations', 1, 2],
  iterations: ['Reasoning iterations', 1, 10],
  objectionMinutes: ['Shared objection deadline (minutes)', 1, 120],
  objectionRounds: ['Objection rounds', 1, 5],
  idleMinutes: ['Idle check (minutes)', 1, 10080],
  target: ['Reduction target (%)', 10, 100],
  tolerance: ['Allowed misses (%)', 0, 10],
  cases: ['Simulation cases', 1, 100],
} as const;

export function ResearchForm({
  status,
  value,
  revision,
  disabled,
  change,
  save,
  reset,
}: {
  status: Status;
  value: Settings;
  revision: number;
  disabled: boolean;
  change: (value: Settings) => void;
  save: () => void;
  reset: () => void;
}) {
  const { categories, cadence } = value;
  const enabled = categories.filter((c) => c.enabled);
  const total = enabled.reduce((sum, c) => sum + c.weight, 0);
  const stale = revision !== status.revision;
  const invalid = keys(activities).find((key) => {
    const { min, normal, max } = cadence[key];
    return min > normal || normal > max;
  });
  const warning = stale
    ? 'Settings changed on the server. Reload the current settings before editing again.'
    : enabled.length && !(total > 0)
      ? 'Enabled categories need a positive total weight.'
      : invalid
        ? `${activities[invalid]} must follow minimum ≤ normal ≤ maximum.`
        : null;
  function move(index: number, delta: number) {
    const next = categories.slice();
    next.splice(index + delta, 0, ...next.splice(index, 1));
    change({ ...value, categories: next });
  }
  return (
    <form
      className={s.stack}
      onSubmit={(e) => {
        e.preventDefault();
        if (!warning && !disabled) save();
      }}
    >
      <div>
        <h3>Autonomous research</h3>
        <p className={s.note}>
          Settings revision {status.settings_revision} · Changes apply at the
          next scheduling decision. Saving leaves the researcher {status.state}.
        </p>
      </div>
      <fieldset disabled={disabled || stale} className={s.stack}>
        <legend>Research priorities</legend>
        <p className={s.note}>
          {enabled.length
            ? 'Explicit requests come first. Weights divide the remaining capacity.'
            : 'All categories disabled. Background discovery will be idle.'}
        </p>
        {categories.map((category, index) => {
          const { id, enabled, weight } = category;
          const label = outcomes[id];
          const update = (patch: Partial<typeof category>) =>
            change({
              ...value,
              categories: categories.map((item) =>
                item.id === id ? { ...item, ...patch } : item,
              ),
            });
          const share = enabled && total > 0 ? (weight * 100) / total : 0;
          return (
            <div key={id} className={s.priority}>
              <label>
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => update({ enabled: e.target.checked })}
                />{' '}
                {label}
              </label>
              <input
                type="number"
                required
                min={0}
                max={10000}
                step="any"
                value={Number.isFinite(weight) ? weight : ''}
                aria-label={label + ' weight'}
                onChange={(e) => update({ weight: e.target.valueAsNumber })}
              />
              <div className={s.share}>
                <meter
                  min={0}
                  max={100}
                  value={share}
                  aria-label={label + ' share'}
                />
                <span>{Number(share.toFixed(1))}%</span>
              </div>
              <div className={s.row}>
                <Button
                  size="small"
                  aria-label={'Move ' + label + ' up'}
                  disabled={!index}
                  onClick={() => move(index, -1)}
                >
                  <ChevronUp size={15} />
                </Button>
                <Button
                  size="small"
                  aria-label={'Move ' + label + ' down'}
                  disabled={index === categories.length - 1}
                  onClick={() => move(index, 1)}
                >
                  <ChevronDown size={15} />
                </Button>
              </div>
            </div>
          );
        })}
      </fieldset>
      <fieldset disabled={disabled || stale} className={s.stack}>
        <legend>Cadence in minutes</legend>
        <div className={s.grid}>
          {keys(activities).map((id) => (
            <div key={id} className={s.stack}>
              <strong>{activities[id]}</strong>
              <div className={s.intervals}>
                {(['min', 'normal', 'max'] as const).map((key) => (
                  <label key={key}>
                    {key}
                    <input
                      type="number"
                      min={1}
                      max={10080}
                      required
                      aria-label={activities[id] + ' ' + key + ' minutes'}
                      value={
                        Number.isFinite(cadence[id][key])
                          ? cadence[id][key]
                          : ''
                      }
                      onChange={(e) =>
                        change({
                          ...value,
                          cadence: {
                            ...cadence,
                            [id]: {
                              ...cadence[id],
                              [key]: e.target.valueAsNumber,
                            },
                          },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      </fieldset>
      <fieldset disabled={disabled || stale} className={s.stack}>
        <legend>Investigation limits</legend>
        <p className={s.note}>
          A task runs for up to five minutes. All reviewers share one deadline
          from the first material objection, including time spent paused.
          Resolution rounds count toward the reasoning limit. Earlier work takes
          priority over the idle check.
        </p>
        <div className={s.grid}>
          {keys(bounds).map((key) => {
            const [label, min, max] = bounds[key];
            return (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min={min}
                  max={max}
                  step={key === 'target' || key === 'tolerance' ? 'any' : 1}
                  required
                  value={Number.isFinite(value[key]) ? value[key] : ''}
                  onChange={(e) =>
                    change({ ...value, [key]: e.target.valueAsNumber })
                  }
                />
              </label>
            );
          })}
        </div>
        {keys(options).map((key) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={value[key]}
              onChange={(e) => change({ ...value, [key]: e.target.checked })}
            />{' '}
            {options[key]}
          </label>
        ))}
      </fieldset>
      <fieldset disabled={disabled || stale} className={s.stack}>
        <legend>Daily budget</legend>
        <p className={s.note}>
          Leave a limit blank to pool the allowance across enabled categories. A
          zero limit stays at zero. Searches also count toward the tool limit.
          Lower provider limits still apply.
        </p>
        <div className={s.grid}>
          {keys(resources).map((key) => (
            <label key={key}>
              {resources[key]}
              <input
                type="number"
                min={0}
                max={1000000}
                placeholder="Pooled"
                value={value.daily[key] ?? ''}
                onChange={(e) =>
                  change({
                    ...value,
                    daily: {
                      ...value.daily,
                      [key]:
                        e.target.value === '' ? null : e.target.valueAsNumber,
                    },
                  })
                }
              />
            </label>
          ))}
        </div>
        {!stale && <BudgetNotice status={status} draft={value} />}
      </fieldset>
      {warning && (
        <p role="alert" className={s.error}>
          {warning}
        </p>
      )}
      <div className={s.row}>
        <Button
          variant="primary"
          type="submit"
          disabled={disabled || !!warning}
        >
          Save settings
        </Button>
        <Button
          disabled={disabled || stale}
          onClick={() => change(status.defaults)}
        >
          Restore defaults
        </Button>
        <Button variant="ghost" disabled={disabled} onClick={reset}>
          Reload settings
        </Button>
      </div>
    </form>
  );
}
