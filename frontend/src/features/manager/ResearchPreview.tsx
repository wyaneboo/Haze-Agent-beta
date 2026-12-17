import { useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../shared/ui/Badge.tsx';
import { Button, buttonClass } from '../../shared/ui/Button.tsx';
import {
  useResearch,
  when,
  type Assessment,
  type InvestigationDetail,
  type Candidate,
} from './research-api.ts';
import s from './Research.module.css';

type View = 'comparison' | 'appraisal';
export function previewLink(
  task: string,
  id: string,
  view: View = 'comparison',
) {
  const prefix =
    view === 'appraisal' ? 'damage-account' : 'damage-reduction/tasks';
  return `/${prefix}/${encodeURIComponent(task)}?investigation=${encodeURIComponent(id)}`;
}
export function PreviewLinks({ task, id }: { task: string; id: string }) {
  return (
    <div className={s.row}>
      <Link
        className={buttonClass('secondary', 'small')}
        to={previewLink(task, id, 'appraisal')}
      >
        Damage Appraisal
      </Link>
      <Link
        className={buttonClass('secondary', 'small')}
        to={previewLink(task, id)}
      >
        Damage reduction
      </Link>
    </div>
  );
}

function Gaps({ items }: { items: string[] }) {
  return items.length ? (
    <div className={s.alert}>
      <strong>Evidence gaps</strong>
      <ul>
        {[...new Set(items)].map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  ) : null;
}
function provenance(detail: InvestigationDetail) {
  return (
    <div className={s.row}>
      {detail.assessment && (
        <Badge tone="warn">
          {detail.assessment.synthetic
            ? 'Synthetic historical exercise'
            : 'Historical estimate'}
        </Badge>
      )}
      {(detail.assessment || detail.finished_at) && (
        <Badge tone={detail.current ? 'neutral' : 'stale'}>
          {detail.current ? 'Current' : 'No longer current'}
        </Badge>
      )}
      <Badge>{detail.assessment?.status ?? detail.status}</Badge>
    </div>
  );
}
function Leaders({ result }: { result: Assessment }) {
  if (result.status !== 'provisional') return null;
  const leaders = [
    ['Highest potential', result.highestPotential],
    ['Most robust', result.mostRobust],
  ] as const;
  return (
    <div className={s.grid}>
      {leaders.map(([title, ids]) => (
        <div className={s.tile} key={title}>
          <span className={s.label}>{title} · provisional</span>
          {!ids.length && <p>No qualifying option</p>}
          {result.candidates
            .filter((item) => ids.includes(item.id))
            .map((item) => (
              <div key={item.id}>
                <strong>{item.name}</strong>
                <p>
                  {percent(item.centralPercent)} central estimate ·{' '}
                  {item.passes}/{result.caseCount} meet target
                </p>
              </div>
            ))}
        </div>
      ))}
    </div>
  );
}

export function InvestigationProgress({
  detail,
}: {
  detail: InvestigationDetail;
}) {
  return (
    <div className={s.stack}>
      {provenance(detail)}
      <p>{detail.summary}</p>
      {detail.activities.length > 0 && (
        <div className={s.row}>
          {detail.activities.map((item, i) => (
            <Badge key={i}>
              {item.role} · {item.status}
            </Badge>
          ))}
        </div>
      )}
      <Gaps items={[...detail.gaps, ...(detail.assessment?.gaps ?? [])]} />
      {detail.assessment && detail.current && (
        <Leaders result={detail.assessment} />
      )}
      <PreviewLinks task={detail.task_id} id={detail.id} />
    </div>
  );
}
function percent(value: number | null) {
  return value === null ? 'Unavailable' : value + '%';
}
function Option({ item, result }: { item: Candidate; result: Assessment }) {
  return (
    <section className={s.tile}>
      <div className={s.row}>
        <h3>
          {item.name} · v{item.version}
        </h3>
        <Badge>
          {item.robust ? 'Robust in simulation' : 'Robustness unconfirmed'}
        </Badge>
      </div>
      <p>{item.action}</p>
      <div className={s.grid}>
        {[
          ['Responsible party', item.owner],
          ['Trigger', item.trigger],
          ['Expected uptake (fraction)', item.uptake ?? 'Unknown'],
          ['Break-even uptake', item.breakEvenUptake ?? '—'],
          ['Cost (MYR)', item.costMYR],
          ['Remaining (' + result.unit + ')', item.remaining ?? '—'],
          ['Avoided (' + result.unit + ')', item.avoided ?? '—'],
          ['Net benefit (MYR)', item.netBenefitMYR ?? '—'],
          ['Central reduction', percent(item.centralPercent)],
          ['Worst reduction', percent(item.worstPercent)],
          ['Meet target', item.passes + '/' + result.caseCount],
          ['Unresolved', item.unresolved],
        ].map(([label, value]) => (
          <div key={label}>
            <span className={s.label}>{label}</span>
            <p>{value}</p>
          </div>
        ))}
      </div>
      <p>Approvals · {item.approvals.join(' · ') || 'Unknown'}</p>
      <p>Prerequisites · {item.dependencies.join(' · ') || 'Unknown'}</p>
      <p>Constraints · {item.constraints.join(' · ') || 'Unknown'}</p>
      <p>
        Possible adverse effects ·{' '}
        {item.adverseEffects.join(' · ') || 'Unknown'}
      </p>
      <p>
        Sources ·{' '}
        {item.sourceIds.map((id) => (
          <a key={id} href={'#source-' + encodeURIComponent(id)}>
            {id}{' '}
          </a>
        ))}
      </p>
      {item.assumptions.length > 0 && (
        <p>
          Assumptions ·{' '}
          {item.assumptions
            .filter(
              (a) => ![...item.constraints, ...item.dependencies].includes(a),
            )
            .join(' · ')}
        </p>
      )}
      <Gaps items={item.gaps} />
      <details>
        <summary>
          Reviews ·{' '}
          {item.independentlyChecked
            ? 'Independently checked'
            : 'Awaiting independent check'}
        </summary>
        {result.reviews
          .filter(
            (review) =>
              review.candidate === item.id &&
              review.version === item.version &&
              review.claim === item.claim,
          )
          .map((review, i) => (
            <p key={i}>
              <strong>
                {review.reviewer} · {review.verdict}
              </strong>{' '}
              {review.reason}
            </p>
          ))}
        <p className={s.note}>Claim {item.claim}</p>
      </details>
      <details>
        <summary>Simulation cases ({item.cases.length})</summary>
        <div className={s.scroll}>
          <table>
            <thead>
              <tr>
                <th>Case</th>
                <th>Remaining ({result.unit})</th>
                <th>Target</th>
              </tr>
            </thead>
            <tbody>
              {item.cases.map((c) => (
                <tr key={c.id}>
                  <th scope="row">{c.id}</th>
                  <td>{c.remaining ?? '—'}</td>
                  <td>
                    {c.met === null ? 'Unresolved' : c.met ? 'Met' : 'Missed'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
function Previous({ id }: { id: string }) {
  const { data, error } = useResearch<InvestigationDetail>(
    'investigations/' + encodeURIComponent(id),
  );
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p>Loading previous conclusion…</p>;
  return (
    <section className={s.tile}>
      <h3>Previous conclusion</h3>
      {provenance(data)}
      <p>{data.summary}</p>
      <PreviewLinks id={data.id} task={data.task_id} />
    </section>
  );
}
export function ResearchResult({
  detail,
  view,
}: {
  detail: InvestigationDetail;
  view: View;
}) {
  const result = detail.assessment;
  return (
    <article className={s.preview}>
      <div className={s.split}>
        <Link to={'/manager/' + encodeURIComponent(detail.task_id)}>
          ← Manager workspace
        </Link>
        <PreviewLinks id={detail.id} task={detail.task_id} />
      </div>
      <div className={s.stack}>
        {provenance(detail)}
        <h1>
          {view === 'comparison' ? 'Damage reduction' : 'Damage Appraisal'}
        </h1>
        <p>{detail.summary}</p>
        <p className={s.note}>
          Historical what-if analysis only. No measured impact, human
          qualification or authority to act is implied.
        </p>
      </div>
      <Gaps items={[...detail.gaps, ...(result?.gaps ?? [])]} />
      {result && (
        <>
          <section className={s.tile}>
            <span className={s.label}>
              Baseline damage under usual management
            </span>
            <h2>
              {result.baseline === null
                ? 'Estimate unavailable'
                : result.baseline + ' ' + result.unit}
            </h2>
            <p className={s.note}>
              Damage relative to the reference exposure. Each intervention is
              compared with this baseline.
            </p>
            {result.account && (
              <>
                <p>
                  {result.account.geography} · {result.account.period} ·{' '}
                  {result.account.population} · {result.account.pollutant}
                </p>
                <div className={s.grid}>
                  <div>
                    <span className={s.label}>Published route</span>
                    <p>
                      {result.account.published ?? 'Unavailable'} {result.unit}
                    </p>
                  </div>
                  <div>
                    <span className={s.label}>Calculated route</span>
                    <p>
                      {result.account.computed ?? 'Unavailable'} {result.unit}
                    </p>
                  </div>
                  <div>
                    <span className={s.label}>Difference</span>
                    <p>
                      {result.account.difference ?? 'Unavailable'} {result.unit}
                    </p>
                  </div>
                </div>
                <p>Method · {result.account.method}</p>
                {result.evidence && (
                  <details open={view === 'appraisal'}>
                    <summary>Reconstruct the estimate</summary>
                    <p>
                      {result.evidence.publication.method} ·{' '}
                      {result.evidence.publication.uncertainty}
                    </p>
                    <p>
                      {result.evidence.exposure.workers} workers · Observed{' '}
                      {result.evidence.exposure.observed ?? '—'} vs reference{' '}
                      {result.evidence.exposure.reference}{' '}
                      {result.evidence.exposure.units}
                    </p>
                    <p>
                      {result.evidence.method.formula} · Rate{' '}
                      {result.evidence.method.rate} · Range{' '}
                      {result.evidence.method.validRange}
                    </p>
                    <p>
                      {result.evidence.method.reconciliation} ·{' '}
                      {result.evidence.method.exclusions}
                    </p>
                    {result.unit.includes('MYR') && (
                      <p>
                        MYR {result.evidence.wage.perDay} per day ·{' '}
                        {result.evidence.wage.basis}
                      </p>
                    )}
                  </details>
                )}
              </>
            )}
          </section>
          {view === 'comparison' && (
            <>
              <p>
                Target ≥ {result.targetPercent}% reduction · {result.caseCount}{' '}
                cases · ≤ {result.tolerancePercent}% misses
              </p>
              <Leaders result={result} />
              {result.manifest && (
                <p>
                  {result.manifest.method} · {result.manifest.assumption}
                </p>
              )}
              {result.candidates.map((item) => (
                <Option key={item.claim} item={item} result={result} />
              ))}
            </>
          )}
        </>
      )}
      <section className={s.tile}>
        <h2>Evidence and method</h2>
        {result?.objections?.map((o, i) => (
          <p key={i}>
            <strong>
              {o.candidate} v{o.version} · {o.reviewer} · {o.state}
            </strong>{' '}
            {o.reason}
          </p>
        ))}
        <p>
          Started {when(detail.started_at)} · {detail.trigger} · Objective
          revision {detail.objective_revision} · Settings revision{' '}
          {detail.settings_revision}
        </p>
        {result?.history.map((step, i) => (
          <p key={i}>
            <strong>{step.action}</strong> · {step.result} · {step.rationale}
          </p>
        ))}
        {result?.sources.map((source, i) => (
          <div key={i} id={'source-' + source.id}>
            <strong>
              {source.id} {source.version && 'v' + source.version}
            </strong>{' '}
            ·{' '}
            {/^https?:\/\//i.test(source.locator) ? (
              <a href={source.locator} target="_blank" rel="noreferrer">
                {source.locator}
              </a>
            ) : (
              source.locator
            )}
            <p className={s.note}>SHA-256 {source.sha256}</p>
          </div>
        ))}
        {detail.sources.map((source, i) => (
          <p key={i}>
            {source.id} · v{source.version} · SHA-256 {source.sha256}
          </p>
        ))}
        {result && <p className={s.note}>Assessment SHA-256 {result.sha256}</p>}
        <p className={s.note}>
          Investigation {detail.id} · Run {detail.run_id}
        </p>
        <Link to={'/task/' + encodeURIComponent(detail.task_id)}>
          Open task report
        </Link>
      </section>
      {detail.predecessor && <Previous id={detail.predecessor} />}
    </article>
  );
}
export function ResearchPreview({
  task,
  id,
  view,
}: {
  task: string;
  id: string;
  view: View;
}) {
  const [refresh, set] = useState(0);
  const { data, error } = useResearch<InvestigationDetail>(
    'investigations/' + encodeURIComponent(id),
    refresh,
    true,
  );
  if (error || (data && (data.id !== id || data.task_id !== task)))
    return (
      <div className={s.preview}>
        <p role="alert">
          {error ?? 'This investigation belongs to a different task.'}
        </p>
        <Button onClick={() => set((n) => n + 1)}>Retry</Button>
      </div>
    );
  return data ? (
    <ResearchResult detail={data} view={view} />
  ) : (
    <p role="status">Opening the saved investigation…</p>
  );
}
