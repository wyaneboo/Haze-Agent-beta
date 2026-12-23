import { useId, useState } from 'react';
import { Link } from 'react-router';
import { Badge } from '../../shared/ui/Badge.tsx';
import { Button, buttonClass } from '../../shared/ui/Button.tsx';
import { reviewDraft } from '../chat/peatland-review.ts';
import { ArticleComparison, ArticleResponses } from './ArticleReview.tsx';
import { PairedEvidence } from './PairedEvidence.tsx';
import {
  useResearch,
  researchRecordUrl,
  researchInvestigationSchema,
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

function RelatedInvestigation({
  related,
  view = 'comparison',
}: {
  related: InvestigationDetail['related_investigation'];
  view?: View;
}) {
  const description = useId();
  if (!related) return null;
  return (
    <div className={s.row}>
      <Link
        className={buttonClass('secondary', 'small')}
        to={previewLink(related.task_id, related.id, view)}
        aria-describedby={description}
      >
        {related.kind === 'literature'
          ? 'Open uncertainty review'
          : 'Open conditional preview'}
      </Link>
      <p className={s.note} id={description}>
        {related.current ? 'Current' : 'Not current'} · {related.status}. The
        literature review examines uncertainty separately. The preview remains
        conditional.
      </p>
    </div>
  );
}

// Only the two standalone task diagnostics belong in the disclosure.
const taskReviewMessage =
  /^(?:Independent review unresolved for|Work product was not included in the final selection:) [\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\.$/i;

function Gaps({ items }: { items: string[] }) {
  if (!items.length) return null;
  const evidence: string[] = [];
  const diagnostics: string[] = [];
  for (const item of new Set(items)) {
    if (taskReviewMessage.test(item)) diagnostics.push(item);
    else evidence.push(item);
  }
  return (
    <div className={s.alert}>
      {evidence.length > 0 && (
        <>
          <strong>Evidence gaps</strong>
          <ul>
            {evidence.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </>
      )}
      {diagnostics.length > 0 && (
        <details>
          <summary>Task review details</summary>
          <ul>
            {diagnostics.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
function ObjectionReview({ detail }: { detail: InvestigationDetail }) {
  const review = detail.resolution;
  const objections =
    review?.dispute.objections ?? detail.assessment?.objections;
  if (!objections?.length) return null;
  const labels = {
    pending: 'Review pending',
    expired: 'Deadline expired',
    resolved: 'Objections resolved',
    exhausted: 'Review limit reached',
    no_progress: 'Review closed with unresolved objections',
  };
  return (
    <section className={s.tile}>
      <strong>{review ? labels[review.status] : 'Objections'}</strong>
      {review && (
        <p className={s.note}>
          Shared deadline{' '}
          {review.dispute.deadline === null
            ? 'Unavailable'
            : when(new Date(review.dispute.deadline).toISOString())}
          {' · '}
          {review.dispute.rounds}/{review.objectionRounds} rounds
          {' · '}
          {review.iterationsUsed}/{review.maxIterations} iterations
        </p>
      )}
      {objections.map((o, i) => (
        <p key={i}>
          <strong>
            {o.candidate} v{o.version} · {o.reviewer} · {o.state}
          </strong>{' '}
          {o.reason}
        </p>
      ))}
    </section>
  );
}
function InvestigationSummary({ detail }: { detail: InvestigationDetail }) {
  const { summary, failure } = detail;
  return (
    <>
      <p>{summary}</p>
      {failure && !summary.includes(failure.message) && (
        <p className={s.note}>{failure.message}</p>
      )}
    </>
  );
}

function provenance(detail: InvestigationDetail) {
  return (
    <div className={s.row}>
      {detail.assessment && (
        <Badge tone="warn">
          {detail.assessment.synthetic
            ? 'Synthetic historical exercise'
            : detail.assessment.peatland
              ? 'Conditional peatland scenario'
              : detail.assessment.ambient
                ? 'Published national scenarios'
                : detail.assessment.baseline === null
                  ? 'Historical evidence'
                  : 'Historical estimate'}
        </Badge>
      )}
      {(detail.assessment || detail.finished_at) && (
        <Badge tone={detail.current ? 'neutral' : 'stale'}>
          {detail.current ? 'Current' : 'No longer current'}
        </Badge>
      )}
      {detail.failure ? (
        <Badge tone="warn">Technical failure</Badge>
      ) : (
        <Badge>{detail.assessment?.status ?? detail.status}</Badge>
      )}
    </div>
  );
}
function Leaders({ detail }: { detail: InvestigationDetail }) {
  const result = detail.assessment;
  if (!detail.current || result?.status !== 'provisional' || result.peatland)
    return null;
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

type Discipline = NonNullable<
  InvestigationDetail['activities'][number]['discipline']
>;
const disciplineNames = {
  epidemiology: 'Epidemiology',
  economics: 'Economics',
  statistics: 'Statistics',
  environment: 'Environment',
  operations: 'Operations',
  behaviour: 'Behaviour',
  'red-team': 'Red team',
} satisfies Record<Discipline, string>;

function specialistChecks(detail: InvestigationDetail) {
  const result = detail.assessment;
  if (!result?.screening || result.synthetic) return [];
  const { calculation, proposal, votes } = result.screening;
  // The backend reconstructs the specialist votes at finalisation. Only
  // associate history with this exact saved assessment and its retained refs.
  function retained(ref: InvestigationDetail['sources'][number]) {
    const matches = detail.sources.filter((r) => r.id === ref.id);
    return (
      matches.length === 1 &&
      matches[0]!.sha256 === ref.sha256 &&
      matches[0]!.version === ref.version
    );
  }
  if (!retained(calculation) || !retained(proposal)) return [];
  const checks = votes.flatMap((vote) => {
    if (!retained(vote) || votes.filter((v) => v.id === vote.id).length !== 1)
      return [];
    const steps = result.history.filter((s) => s.sources?.[0] === vote.id);
    const step = steps[0];
    if (steps.length !== 1 || !step?.sources) return [];
    const discipline = (Object.keys(disciplineNames) as Discipline[]).find(
      (d) => step.action === 'Screen evidence · ' + d,
    );
    if (!discipline) return [];
    const evidence = step.sources.slice(1).map((id) => {
      const matches = result.sources.filter((s) => s.id === id);
      const source = matches[0];
      if (
        !source?.version ||
        matches.length !== 1 ||
        !retained({ id, version: source.version, sha256: source.sha256 })
      )
        return null;
      const p = result.peatland?.sourceIds;
      const label =
        p?.study === id
          ? 'Study'
          : p?.supplement === id
            ? 'Supplement'
            : p?.population === id
              ? 'Population release'
              : p?.thesis === id
                ? 'Thesis'
                : p?.review === id
                  ? 'Journal review'
                  : 'Source ' + (result.sources.indexOf(source) + 1);
      return { id, label };
    });
    return [{ discipline, step, vote, evidence }];
  });
  return checks.filter(
    (check) =>
      checks.filter((other) => other.discipline === check.discipline).length ===
      1,
  );
}

function SpecialistChecks({
  checks,
  preview = '',
}: {
  checks: ReturnType<typeof specialistChecks>;
  preview?: string;
}) {
  if (!checks.length) return null;
  return (
    <section className={s.tile} aria-label="Automated specialist checks">
      <h2>Automated specialist checks</h2>
      <p className={s.note}>
        The research team used software to check the evidence. Human review
        remains separate.
      </p>
      <div className={s.grid}>
        {checks.map(({ discipline, step, vote, evidence }) => (
          <div key={vote.id} className={s.meter}>
            <h3>{disciplineNames[discipline]}</h3>
            <p>{step.result}</p>
            <div className={s.row}>
              {evidence.map((source, i) =>
                source ? (
                  <a
                    key={i}
                    href={preview + '#source-' + encodeURIComponent(source.id)}
                  >
                    {source.label}
                  </a>
                ) : (
                  <span key={i} className={s.note}>
                    Source unavailable
                  </span>
                ),
              )}
              <a href={preview + '#source-' + vote.id}>
                Check record v{vote.version}
              </a>
            </div>
          </div>
        ))}
      </div>
    </section>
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
      <InvestigationSummary detail={detail} />
      <RelatedInvestigation related={detail.related_investigation} />
      {detail.activities.length > 0 && (
        <div className={s.row}>
          {detail.activities.map((item, i) => (
            <Badge key={i}>
              {item.role} ·{' '}
              {item.discipline && disciplineNames[item.discipline] + ' · '}
              {item.status}
            </Badge>
          ))}
        </div>
      )}
      <Gaps items={[...detail.gaps, ...(detail.assessment?.gaps ?? [])]} />
      <SpecialistChecks
        checks={specialistChecks(detail)}
        preview={previewLink(detail.task_id, detail.id)}
      />
      <ObjectionReview detail={detail} />
      <Leaders detail={detail} />
      <PreviewLinks task={detail.task_id} id={detail.id} />
    </div>
  );
}
function percent(value: number | null) {
  return value === null ? 'Unavailable' : value + '%';
}

function publicLink(locator: string) {
  try {
    const url = new URL(locator);
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    // A page, section or artifact locator is plain text.
  }
}

function ReviewDates({
  review,
}: {
  review: NonNullable<Assessment['historical']>;
}) {
  return (
    <div className={s.stack}>
      <h3>Historical review</h3>
      <p>
        {review.reviewedAt ? (
          <>
            Reviewed{' '}
            <time dateTime={review.reviewedAt}>{when(review.reviewedAt)}</time>
          </>
        ) : (
          'Review date unavailable'
        )}
        {' · '}Review expiry{' '}
        <time dateTime={review.expiresAt}>{when(review.expiresAt)}</time>
      </p>
      <p>
        <strong>Uncertainty</strong> · {review.uncertainty}
      </p>
      <p>
        <a href={'#source-' + encodeURIComponent(review.methodOutput)}>
          Method output
        </a>
        {' · '}
        {review.locator}
      </p>
    </div>
  );
}

function Valuation({ value }: { value: NonNullable<Assessment['valuation']> }) {
  return (
    <div className={s.stack}>
      <h3>
        {value.view === 'financial_loss'
          ? 'Financial loss'
          : 'Social welfare loss'}
      </h3>
      <div className={s.grid}>
        <div>
          <span className={s.label}>Physical outcome</span>
          <p>
            {value.physical} {value.unit} ·{' '}
            {value.endpoint.replaceAll('_', ' ')}
          </p>
        </div>
        <div>
          <span className={s.label}>Unit value</span>
          <p>
            {value.currency} {value.unitValue} at {value.priceYear} prices
          </p>
        </div>
        <div>
          <span className={s.label}>Valuation date</span>
          <p>
            <time dateTime={value.valuationDate}>{value.valuationDate}</time>
          </p>
        </div>
      </div>
      <p>
        {value.period.start} to {value.period.end} · {value.basis}
      </p>
      <p>Included costs · {value.components.join(' · ')}</p>
      <p>
        {value.proportional
          ? 'Proportional valuation supported for the reviewed scope.'
          : 'Proportional valuation unavailable. The baseline alone cannot establish savings.'}
      </p>
      {value.assumptions.length > 0 && (
        <p>Assumptions · {value.assumptions.join(' · ')}</p>
      )}
      <p>{value.sourceLocator}</p>
      <div className={s.row}>
        {value.sourceIds.map((id, i) => (
          <a key={id} href={'#source-' + encodeURIComponent(id)}>
            Valuation source {i + 1}
          </a>
        ))}
      </div>
    </div>
  );
}

const contextLabels: Record<string, string> = {
  ambient_pm25: 'Ambient PM2.5',
  population: 'Population',
  mortality_baseline: 'Baseline mortality',
};
function contextLabel(input: string) {
  return Object.hasOwn(contextLabels, input)
    ? contextLabels[input]
    : input.replaceAll('_', ' ');
}
function ReviewPrompts({
  checks,
  retained,
}: {
  checks: NonNullable<Assessment['leads']>[number]['checks'];
  retained: ReadonlySet<string>;
}) {
  if (!checks?.length) return null;
  return (
    <details open>
      <summary>
        Review prompts · {checks.length} other{' '}
        {checks.length === 1 ? 'document' : 'documents'}
      </summary>
      <p className={s.note}>
        A mention of this approach does not establish a benefit, a disagreement
        between studies or independent evidence.
      </p>
      <ol>
        {checks.map(({ sourceId, locator, flags }) => (
          <li key={sourceId}>
            {retained.has(sourceId) ? (
              <a href={'#source-' + encodeURIComponent(sourceId)}>
                {locator || 'Retained source'}
              </a>
            ) : (
              <span>{locator || 'Document'} · Source unavailable</span>
            )}
            {flags.length > 0 && (
              <ul>
                {flags.map((flag, index) => (
                  <li key={index}>{flag}</li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

type ArticleReadings = NonNullable<
  NonNullable<Assessment['coverage']>['readings']
>;
const articleWarnings = {
  missing: 'Source unavailable',
  hash_unavailable: 'Original file hash unavailable',
  hash_invalid: 'Original file hash invalid',
  hash_mismatch: 'Article version mismatch',
  conflict: 'Conflicting article versions',
  hash_match: '',
  retained: '',
};

function checkArticle(
  sourceId: string,
  readings: ArticleReadings,
  papers: Assessment['sources'],
  artifacts: InvestigationDetail['sources'],
) {
  const articles = papers.filter((item) => item.id === sourceId);
  const records = [
    ...articles,
    ...artifacts.filter((item) => item.id === sourceId),
  ];
  const hashes = readings
    .filter((item) => item.sourceId === sourceId)
    .map((item) => item.rawSha256);
  const original = articles.find((item) => item.rawHash);
  const reference = original ?? records[0];
  // One deep link identifies one source. Do not choose a version by array order.
  if (
    new Set(hashes).size > 1 ||
    new Set(
      records
        .map((item) => item.version)
        .filter((version) => version !== undefined),
    ).size > 1 ||
    new Set(records.map((item) => item.sha256)).size > 1 ||
    new Set(articles.map((item) => item.rawHash).filter(Boolean)).size > 1
  )
    return { status: 'conflict' } as const;
  if (!reference) return { status: 'missing' } as const;
  if (!original?.rawHash)
    return { status: 'hash_unavailable', reference } as const;
  if (!/^[a-f0-9]{64}$/.test(original.rawHash))
    return { status: 'hash_invalid', reference } as const;
  // Study and supplement IDs are retained references. Only a reading
  // provides a second hash against which to compare the original file.
  if (!hashes.length)
    return { status: 'retained', reference: original } as const;
  if (original.rawHash !== hashes[0])
    return { status: 'hash_mismatch' } as const;
  return { status: 'hash_match', reference: original } as const;
}

function ReportedFigures({ detail }: { detail: InvestigationDetail }) {
  const result = detail.assessment;
  const readings = result?.coverage?.readings;
  if (!result || !readings?.length) return null;
  const checkSource = (sourceId: string) => ({
    sourceId,
    ...checkArticle(sourceId, readings, result.sources, detail.sources),
  });
  const ids = new Set(readings.map((item) => item.sourceId));
  const checks = [...ids].map(checkSource);
  const study = result.coverage?.primaryStudy;
  const citation =
    study &&
    checks.some(
      (check) =>
        check.sourceId === study.citationSourceId &&
        check.status === 'hash_match',
    ) &&
    readings.find(
      (item) =>
        item.sourceId === study.citationSourceId &&
        item.year === study.year &&
        item.value === study.value &&
        item.measure === 'deaths' &&
        item.excess &&
        item.geography === 'Malaysia' &&
        item.citation,
    );
  if (study && citation) {
    for (const id of [study.sourceId, study.supplementId]) {
      if (!ids.has(id)) checks.push(checkSource(id));
    }
  }
  const packet = {
    state: 'needs_review',
    note: 'A matching file hash identifies the article only. Verify each figure against the original. Dates mentioned may differ from the study period.',
    investigationId: detail.id,
    taskId: detail.task_id,
    runId: detail.run_id,
    objectiveId: detail.objective_id,
    objectiveRevision: detail.objective_revision,
    current: detail.current,
    synthetic: result.synthetic,
    assessmentSha256: result.sha256,
    readings,
    ...(study && citation ? { primaryStudy: study } : {}),
    sourceChecks: checks.map(({ sourceId, status }) => ({ sourceId, status })),
    sources: checks.flatMap((check) =>
      check.status === 'hash_match' || check.status === 'retained'
        ? [check.reference]
        : [],
    ),
    unverifiedReferences: checks.flatMap((check) =>
      check.status === 'hash_unavailable' || check.status === 'hash_invalid'
        ? [check.reference]
        : [],
    ),
  };
  const scenarios = {
    usual: 'Usual conditions',
    intervention: 'Intervention',
    unspecified: 'Unspecified',
  };
  function sourceLink(item: { sourceId: string; locator: string }) {
    const check = checks.find((row) => row.sourceId === item.sourceId)!;
    const warning = articleWarnings[check.status];
    if (!check.reference)
      return (
        <span>
          {item.locator} · {warning}
        </span>
      );
    return (
      <>
        <a href={'#source-' + encodeURIComponent(item.sourceId)}>
          {item.locator}
        </a>
        {warning && <div className={s.note}>{warning}</div>}
      </>
    );
  }
  return (
    <>
      <div className={s.split}>
        <h3>
          {result.coverage?.articleComparison
            ? 'Reported article figures'
            : 'Reported figures awaiting review'}
        </h3>
        <a
          className={buttonClass('secondary', 'small')}
          download={'review-' + detail.id + '.json'}
          href={
            'data:application/json;charset=utf-8,' +
            encodeURIComponent(JSON.stringify(packet, null, 2))
          }
        >
          Download review packet (JSON)
        </a>
      </div>
      <p className={s.note}>
        {result.coverage?.articleComparison
          ? 'Each interval describes a single reported figure. The comparison has no paired interval.'
          : 'Excluded from estimates and rankings. Check each figure against the article. Dates mentioned may differ from the study period.'}
      </p>
      <div
        className={s.scroll}
        role="region"
        aria-label="Unverified article figures"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Reported figure</th>
              <th scope="col">Scenario</th>
              <th scope="col">Location</th>
              <th scope="col">
                {readings.some((item) => item.mentionedMonth)
                  ? 'Date mentioned'
                  : 'Year mentioned'}
              </th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            {readings.map((item, index) => (
              <tr key={index}>
                <th scope="row">
                  {item.measure === 'valued_health_loss_usd'
                    ? 'USD ' +
                      amount.format(item.value) +
                      (item.excess
                        ? ' in excess health losses'
                        : ' in health losses')
                    : amount.format(item.value) +
                      (item.excess ? ' excess ' : ' ') +
                      item.measure.replaceAll('_', ' ')}
                  {item.interval && (
                    <div className={s.note}>
                      {item.interval.level}% interval{' '}
                      {amount.format(item.interval.lower)}–
                      {amount.format(item.interval.upper)}
                    </div>
                  )}
                </th>
                <td>
                  {scenarios[item.scenario]}
                  {item.intervention && ' · ' + item.intervention}
                </td>
                <td>{item.geography}</td>
                <td>
                  {item.mentionedMonth && item.mentionedMonth + ' '}
                  {item.year}
                </td>
                <td>
                  {item.citation && (
                    <div>
                      {item === citation && 'Secondary citation '}
                      {item.citation}
                    </div>
                  )}
                  {sourceLink(item)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ArticleResponses
        detail={detail}
        matched={
          new Set(
            checks
              .filter((row) => row.status === 'hash_match')
              .map((row) => row.sourceId),
          )
        }
      />
      {study && citation && (
        <section>
          <h4>
            Primary study for {citation.citation} · {citation.geography}{' '}
            {study.year}
          </h4>
          <p>
            Reported 95% confidence interval {amount.format(study.lower)}–
            {amount.format(study.upper)} excess deaths. This interval describes
            the estimate cited above.
          </p>
          <p>Population · {study.population}</p>
          <p>Exposure · {study.exposure}</p>
          <p>
            Study · {sourceLink(study)} · DOI {study.doi}
          </p>
          <p>
            Supplement ·{' '}
            {sourceLink({
              sourceId: study.supplementId,
              locator: study.supplementLocator,
            })}
          </p>
          <p className={s.note}>
            Applicability needs review. No intervention effect can be inferred
            from this estimate.
          </p>
        </section>
      )}
    </>
  );
}

function Coverage({ detail }: { detail: InvestigationDetail }) {
  const { assessment: result, sources } = detail;
  if (!result) return null;
  const { coverage, leads } = result;
  if (!coverage && !leads?.length) return null;
  const retained = new Set(
    [...result.sources, ...sources].map((source) => source.id),
  );
  return (
    <section className={s.tile}>
      <h2>Evidence coverage</h2>
      {coverage && (
        <>
          <p>
            {coverage.discovered} discovery{' '}
            {coverage.discovered === 1 ? 'link' : 'links'} ·{' '}
            {coverage.documents} retained{' '}
            {coverage.documents === 1 ? 'document' : 'documents'}
          </p>
          <p>
            Matched local inputs ·{' '}
            {coverage.context.map(contextLabel).join(' · ') || 'None yet'}
          </p>
          {!!coverage.observations?.length && (
            <>
              <h3>Measured local context</h3>
              <p className={s.note}>
                These measurements alone do not establish how much damage is
                attributable to haze.
              </p>
              <div
                className={s.scroll}
                role="region"
                aria-label="Local measurements"
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Input</th>
                      <th scope="col">Observed value</th>
                      <th scope="col">Location</th>
                      <th scope="col">Period</th>
                      <th scope="col">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coverage.observations.map((item, index) => (
                      <tr key={index}>
                        <th scope="row">{contextLabel(item.input)}</th>
                        <td>
                          {item.value} {item.unit}
                        </td>
                        <td>
                          {item.geography.name} ({item.geography.level})
                        </td>
                        <td>
                          {item.period.start} to {item.period.end}
                        </td>
                        <td>
                          <a
                            href={
                              '#source-' + encodeURIComponent(item.sourceId)
                            }
                          >
                            {item.locator}
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <ReportedFigures detail={detail} />
        </>
      )}
      {!!leads?.length && (
        <>
          <h3>Exploratory interventions</h3>
          <p className={s.note}>
            The source mentions these approaches. Their effects and local
            applicability still need review.
          </p>
          <ul className={s.leads}>
            {leads.map((lead, index) => {
              const source = result.sources.find((s) => s.id === lead.sourceId);
              const url = source && publicLink(source.locator);
              return (
                <li key={index}>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer">
                      {lead.mechanism}
                    </a>
                  ) : (
                    lead.mechanism
                  )}
                  {' · '}
                  {source ? (
                    <a href={'#source-' + encodeURIComponent(source.id)}>
                      {lead.locator}
                    </a>
                  ) : (
                    lead.locator
                  )}
                  {lead.question && <p>{lead.question}</p>}
                  {lead.design && (
                    <>
                      <p>
                        <strong>Proposed test</strong> ·{' '}
                        {lead.design.implementer} · {lead.design.scope} ·{' '}
                        {lead.design.start} to {lead.design.end}
                      </p>
                      <p>{lead.design.action}</p>
                      <p className={s.note}>
                        The research team suggests this design. The
                        organisation’s participation and the effect remain
                        unverified.
                      </p>
                    </>
                  )}
                  <ReviewPrompts checks={lead.checks} retained={retained} />
                  {!!lead.needed?.length && (
                    <details>
                      <summary>Evidence needed to compare</summary>
                      <ul>
                        {lead.needed.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

const amount = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });
type Ambient = NonNullable<Assessment['ambient']>;
function interval({ lower, upper }: Ambient['row']['baseline']) {
  return amount.format(lower) + '–' + amount.format(upper);
}
function reductionLabel(value: number, target: number) {
  const rounded = amount.format(value);
  if (rounded !== amount.format(target)) return rounded + '%';
  if (value === target) return percent(target);
  return (value < target ? '<' : '>') + percent(target);
}
function PublishedScenarios({
  report,
  targetPercent,
  strict,
}: {
  report: Ambient;
  targetPercent: number;
  strict: boolean;
}) {
  const { row, scope, sourceId, sourceUrl, locator, limitations } = report;
  const url = publicLink(sourceUrl);
  const hasGuidelines = row.scenarios.some((scenario) => 'year' in scenario);
  const hasPhaseout = row.scenarios.some(
    (scenario) => 'phaseoutExposureBenefitPercent' in scenario,
  );
  return (
    <section className={s.tile}>
      <h2>Published national exposure scenarios</h2>
      <p>
        {scope} · {row.population}
      </p>
      <h3>{row.label}</h3>
      <div className={s.grid}>
        <div className={s.meter}>
          <span className={s.label}>Published baseline</span>
          <strong>
            {amount.format(row.baseline.value)} {row.unit}
          </strong>
          <span className={s.note}>
            Reported range {interval(row.baseline)}
          </span>
        </div>
      </div>
      {hasGuidelines && (
        <p>
          The guideline scenarios assume annual PM2.5 at each WHO guideline
          level. The year identifies the guideline used for the comparison.
        </p>
      )}
      {hasPhaseout && (
        <p>
          Each phaseout scenario assumes a share of the modelled PM2.5 exposure
          improvement from a full worldwide fossil fuel phaseout. These shares
          do not measure cuts in emissions volume.
        </p>
      )}
      <div
        className={s.scroll}
        role="region"
        aria-label="National exposure comparison"
        tabIndex={0}
      >
        <table>
          <caption>Conditional changes in {row.unit}</caption>
          <thead>
            <tr>
              <th scope="col">Exposure scenario</th>
              <th scope="col">Remaining</th>
              <th scope="col">Reported range</th>
              <th scope="col">Avoided</th>
              <th scope="col">Reduction</th>
              <th scope="col">
                Numeric target {strict ? '>' : '≥'} {targetPercent}%
              </th>
            </tr>
          </thead>
          <tbody>
            {row.scenarios.map((scenario) => {
              const phaseout = 'phaseoutExposureBenefitPercent' in scenario;
              const label = phaseout
                ? scenario.phaseoutExposureBenefitPercent +
                  '% of phaseout exposure improvement'
                : 'WHO guideline ' +
                  scenario.year +
                  ' · ' +
                  amount.format(scenario.limit) +
                  ' µg/m³';
              const source = phaseout ? scenario.sourceId : sourceId;
              return (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>
                    <a
                      aria-label={
                        'Source for ' +
                        amount.format(scenario.residual.value) +
                        ' remaining ' +
                        row.unit
                      }
                      href={'#source-' + encodeURIComponent(source)}
                    >
                      {amount.format(scenario.residual.value)}
                    </a>
                  </td>
                  <td>{interval(scenario.residual)}</td>
                  <td>{amount.format(scenario.avoided)}</td>
                  <td>
                    {reductionLabel(scenario.reductionPercent, targetPercent)}
                  </td>
                  <td>
                    {strict && scenario.reductionPercent === targetPercent
                      ? 'Not reached'
                      : scenario.reductionPercent >= targetPercent
                        ? 'Reached'
                        : 'Below'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={s.note}>
        The target applies to the estimated reduction from the published
        baseline. Reaching it does not qualify an intervention.
      </p>
      <p>
        {url ? (
          <a href={url} target="_blank" rel="noreferrer">
            Open original report
          </a>
        ) : (
          'Published report'
        )}
        {' · '}
        <a href={'#source-' + encodeURIComponent(sourceId)}>{locator}</a>
      </p>
      <div className={s.alert}>
        <strong>Limits of the comparison</strong>
        <ul>
          {limitations.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function RegionalMortalityCheck({
  check,
  source,
}: {
  check: NonNullable<InvestigationDetail['regional_model_check']>;
  source: (key: 'thesis' | 'study' | 'supplement') => string;
}) {
  const { monthly, fortnightly, restoration, approximation } = check;
  const reduction = (100 * restoration.avoided) / fortnightly.attributable;
  return (
    <details>
      <summary>Regional mortality check · {check.geography}</summary>
      <div className={s.stack}>
        <p>
          These regional estimates use different weather refresh intervals for
          the same fire season. Malaysia’s source records and health valuation
          remain unchanged. The regional figures are excluded from action
          rankings.
        </p>
        <div
          className={s.scroll + ' ' + s.mortality}
          role="region"
          aria-label="Regional mortality estimates"
          tabIndex={0}
        >
          <table>
            <caption>
              {check.geography} · {check.year} · {check.unit}
            </caption>
            <thead>
              <tr>
                <th scope="col">Weather refresh</th>
                <th scope="col">With fires</th>
                <th scope="col">Without fires</th>
                <th scope="col">Attributable to fires</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ['Monthly', monthly],
                  ['Every 15–16 days', fortnightly],
                ] as const
              ).map(([label, row]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{amount.format(row.with_fires)}</td>
                  <td>{amount.format(row.no_fires)}</td>
                  <td>{amount.format(row.attributable)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          The <a href={source('thesis')}>thesis, PDF pp. 202–204, Table A.2</a>{' '}
          compares the two methods. The{' '}
          <a href={source('study')}>study, pp. 5 and 7</a>, uses the model that
          refreshes weather data every 15–16 days. It estimates{' '}
          {amount.format(fortnightly.attributable)} deaths attributable to fires
          without restoration and {amount.format(restoration.remaining)} with
          restoration. That implies {amount.format(restoration.avoided)} deaths
          avoided ({reduction.toFixed(1)}%).
        </p>
        <p>
          The alternative emissions approximation in the{' '}
          <a href={source('supplement')}>supplement, pp. 4–5, Table S5</a> gives{' '}
          {amount.format(approximation.remaining)} remaining and{' '}
          {amount.format(approximation.avoided)} avoided.
        </p>
      </div>
    </details>
  );
}

function PeatlandScenario({
  report,
  targetPercent,
  strict,
  regionalCheck,
}: {
  report: NonNullable<Assessment['peatland']>;
  targetPercent: number;
  strict: boolean;
  regionalCheck?: InvestigationDetail['regional_model_check'];
}) {
  const {
    sourceIds,
    perResidentUSD,
    reductionPercent,
    edition,
    review,
    precision,
  } = report;
  const source = (key: keyof typeof sourceIds) =>
    '#source-' + encodeURIComponent(sourceIds[key]);
  return (
    <section className={s.tile}>
      <h2>Malaysia · 2015 peatland restoration scenario</h2>
      <p>
        The hypothetical intervention assumes that 2.49 million hectares in
        Sumatra and Kalimantan had been restored before the August–October 2015
        fires. The study models long-term health losses in Malaysia from
        annualised exposure to fire-related PM2.5.
      </p>
      <p>
        These figures value disability-adjusted life years (DALYs) in 2015 USD.
        They do not measure cash savings or death counts.
      </p>
      <div
        className={s.scroll}
        role="region"
        aria-label="Malaysian health valuation"
        tabIndex={0}
      >
        <table>
          <caption>Approximate health losses in 2015 USD</caption>
          <thead>
            <tr>
              <th scope="col">Scope</th>
              <th scope="col">Without additional restoration</th>
              <th scope="col">With restoration</th>
              <th scope="col">Avoided loss</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Malaysia</th>
              <td>{amount.format(report.baselineUSD)}</td>
              <td>{amount.format(report.remainingUSD)}</td>
              <td>{amount.format(report.avoidedUSD)}</td>
            </tr>
            <tr>
              <th scope="row">Per resident</th>
              <td>{perResidentUSD.baseline}</td>
              <td>{perResidentUSD.remaining}</td>
              <td>{perResidentUSD.avoided}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        <strong>
          Estimated reduction {reductionLabel(reductionPercent, targetPercent)}
        </strong>
        {' · '}
        {strict && reductionPercent === targetPercent
          ? 'Did not reach'
          : reductionPercent >= targetPercent
            ? 'Reached'
            : 'Below'}{' '}
        the {strict ? '>' : ''}
        {targetPercent}% numeric target using the unrounded ratio.
      </p>
      {precision && (
        <p>
          <strong>
            {precision.outcome === 'sensitive'
              ? (strict
                  ? 'Whether the estimate exceeds '
                  : 'Whether the estimate reaches ') +
                targetPercent +
                '% depends on chart precision.'
              : precision.outcome === 'above'
                ? 'Both ends of the chart reading range meet the target.'
                : 'Both ends of the chart reading range fall below the target.'}
          </strong>{' '}
          Varying the printed inputs gives about{' '}
          {precision.lowerPercent.toFixed(1)}% to{' '}
          {precision.upperPercent.toFixed(1)}%. This checks reading precision
          only. Paired uncertainty in the health estimates remains unknown.
        </p>
      )}
      <p>
        The <a href={source('study')}>study</a> reports a rounded baseline on
        page 2. The approximate avoided loss comes from digitising the Malaysia
        segment of Figure 5 on page 6. Subtracting it from the baseline gives
        the remaining loss.
      </p>
      <details>
        <summary>How the target was checked</summary>
        <p>
          {amount.format(report.avoidedUSD)} ÷{' '}
          {amount.format(report.baselineUSD)} × 100 = {reductionPercent}%
        </p>
        <p className={s.note}>
          These extra digits explain the comparison. The chart and rounded
          baseline limit the precision of the estimate.
        </p>
        {precision && (
          <>
            <p>
              We tested a half-pixel shift at each edge of the Malaysian segment
              and of the chart scale. This lets each measured length vary by one
              pixel. We also allowed the printed US$1.3 billion baseline to
              range from US$1.25 billion to US$1.35 billion.
            </p>
            <p>
              <a href={source('study')}>Figure 5</a> measures{' '}
              {precision.study.segment} pixels over a {precision.study.scale}
              -pixel scale. The earlier{' '}
              <a href={source('thesis')}>thesis, Figure 4.5</a>, measures{' '}
              {precision.thesis.segment} over {precision.thesis.scale} pixels.
              Both scales span US$4 billion.{' '}
              {precision.rangeOverlap
                ? 'The readings overlap after allowing for pixel resolution. They cannot establish a revision to the national estimate.'
                : 'The readings differ beyond the tested range. Check both originals before interpreting this difference.'}
            </p>
          </>
        )}
      </details>
      <details>
        <summary>Regional emissions need a separate check</summary>
        <p>
          The <a href={source('study')}>study</a> gives regional PM2.5 emissions
          of 9.45 and 7.27 teragrams for August–October 2015. These figures
          imply a 23.07% reduction. Page 4 reports 24% and page 5 reports 23%
          under the National Parks assumptions. Check the underlying totals and
          scope before choosing a percentage.
        </p>
        <p className={s.note}>
          Keep these regional figures separate from the Malaysian health
          valuation. The calculation above uses the Malaysia segment of Figure
          5.
        </p>
      </details>
      {regionalCheck && (
        <RegionalMortalityCheck check={regionalCheck} source={source} />
      )}
      {report.paired?.state === 'reported' && (
        <>
          <h3>Supplied national model results</h3>
          <p>
            {report.paired.draws} paired draws issued{' '}
            {report.paired.issuedAt.slice(0, 10)}. The reduction ranged from{' '}
            {report.paired.minReduction.toFixed(2)}% to{' '}
            {report.paired.maxReduction.toFixed(2)}%. Avoided losses ranged from{' '}
            {amount.format(report.paired.minAvoidedUSD)} to{' '}
            {amount.format(report.paired.maxAvoidedUSD)} in 2015 USD.
          </p>
          <p className={s.note}>
            The source and pairing remain unverified. These ranges describe the
            submitted draws only. They provide no confidence level and
            contribute no cases to ranking. The published chart estimate remains
            separate.
          </p>
        </>
      )}
      {report.paired?.sourceIds.map((id, index) => (
        <p key={id}>
          <a href={'#source-' + encodeURIComponent(id)}>
            Submitted draws {index + 1}
          </a>
        </p>
      ))}
      <h3>Population used for the per-resident calculation</h3>
      <p>
        {amount.format(report.population)} residents in 2015 ·{' '}
        <a href={source('population')}>Health Facts {edition}</a> (
        {edition === 2016 ? 'estimate' : 'final figure'})
      </p>
      <p className={s.note}>
        This auxiliary calculation divides each amount by the population before
        rounding to cents. A population revision leaves the national totals and
        the study’s original population model unchanged.
      </p>
      <div className={s.alert}>
        {review?.state === 'recorded' ? (
          <>
            <strong>Submitted review for this edition</strong>
            <ul>
              <li>National estimate · {review.national}</li>
              <li>Per resident · {review.perResident}</li>
            </ul>
            <p>
              Decision dated {review.decidedAt.slice(0, 10)} · Expires{' '}
              {review.expiresAt.slice(0, 10)} (UTC)
            </p>
            <p>
              Reviewer identity remains unverified. This comparison is
              conditional and carries no operational approval.
            </p>
          </>
        ) : review ? (
          <>
            <strong>Review unavailable · {review.state}</strong>
            <p>
              {
                {
                  mismatch:
                    'The decision refers to different evidence or another population edition.',
                  invalid:
                    'The decision failed validation. Check the required fields, dates and source record.',
                  expired: 'The submitted decision has expired.',
                  conflict:
                    'The submission includes multiple decision records. Resolve the conflict before applying a decision.',
                }[review.state]
              }
            </p>
          </>
        ) : (
          <strong>No independent expert approval for this use</strong>
        )}
        <p>
          The <a href={source('review')}>journal reviewers</a> evaluated the
          article. The Malaysian chart extraction and per-resident calculation
          {review?.state === 'recorded'
            ? ' require their own assessment.'
            : ' still need separate review.'}
        </p>
        {review?.sourceIds.map((id, index) => (
          <p key={id}>
            <a href={'#source-' + encodeURIComponent(id)}>
              Submitted decision {index + 1}
            </a>
          </p>
        ))}
        <p>
          <Link
            to="/dashboard"
            state={{ ask: reviewDraft(edition, targetPercent, strict) }}
          >
            Prepare review in Manager
          </Link>
          {' · '}Opens a draft for one completed decision JSON. Send starts a
          new comparison using the current source release.
        </p>
        {!!report.limitations.length && (
          <ul>
            {report.limitations.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        )}
      </div>
      <p className={s.note}>
        <a href={source('supplement')}>Supplementary methods</a>
        {' · '}
        <a href={source('thesis')}>Earlier thesis</a>
      </p>
    </section>
  );
}

function Option({ item, result }: { item: Candidate; result: Assessment }) {
  const simulated = item.cases.length > 0;
  const { feasibility } = item;
  return (
    <section className={s.tile}>
      <div className={s.row}>
        <h3>
          {item.name} · v{item.version}
        </h3>
        <Badge>
          {!simulated
            ? 'No cases simulated'
            : item.robust
              ? 'Robust in simulation'
              : 'Robustness unconfirmed'}
        </Badge>
      </div>
      <p>{item.action}</p>
      <div className={s.grid}>
        {[
          ['Responsible party', item.owner],
          ['Trigger', item.trigger],
          ['Expected uptake (fraction)', item.uptake ?? 'Unknown'],
          [
            'Break-even uptake',
            item.breakEvenUptake && result.targetRelation
              ? '> ' + item.breakEvenUptake
              : (item.breakEvenUptake ?? '—'),
          ],
          ['Cost (MYR)', item.costMYR],
          ['Remaining (' + result.unit + ')', item.remaining ?? '—'],
          ['Avoided (' + result.unit + ')', item.avoided ?? '—'],
          ['Net benefit (MYR)', item.netBenefitMYR ?? '—'],
          ['Central reduction', percent(item.centralPercent)],
          ['Worst reduction', percent(item.worstPercent)],
          [
            'Meet target',
            simulated ? item.passes + '/' + result.caseCount : '—',
          ],
          ['Unresolved', simulated ? item.unresolved : '—'],
        ].map(([label, value]) => (
          <div key={label}>
            <span className={s.label}>{label}</span>
            <p>{value}</p>
          </div>
        ))}
      </div>
      {feasibility && (
        <div>
          <h4>Operational feasibility</h4>
          <p>
            {feasibility.availableCapacity} {feasibility.capacityUnit} available
            {' · '}
            {feasibility.requiredCapacity} {feasibility.capacityUnit} required
          </p>
          <p>
            Available from {feasibility.availableFrom} · Approval{' '}
            {feasibility.approval.replace('-', ' ')} · Dependencies{' '}
            {feasibility.dependencies}
          </p>
        </div>
      )}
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
      {simulated && (
        <details>
          <summary>Simulation cases ({item.cases.length})</summary>
          <div
            className={s.scroll}
            role="region"
            aria-label={item.name + ' simulation cases'}
            tabIndex={0}
          >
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
      )}
    </section>
  );
}
function Changes({ detail }: { detail: InvestigationDetail }) {
  const comparison = detail.revision_comparison;
  if (
    !comparison ||
    comparison.previous_id !== detail.predecessor ||
    !detail.finished_at
  )
    return null;
  return (
    <section className={s.tile}>
      <h2>What changed</h2>
      <p>Reason for reassessment · {detail.trigger}</p>
      {comparison.rows.length ? (
        <div className={s.scroll}>
          <table>
            <caption>Recorded results for the same objective</caption>
            <thead>
              <tr>
                <th scope="col">Measure</th>
                <th scope="col">Previous</th>
                <th scope="col">This investigation</th>
              </tr>
            </thead>
            <tbody>
              {comparison.rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row">{row.label}</th>
                  <td>{row.before}</td>
                  <td>{row.after}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>No changes in the compared measures.</p>
      )}
      {comparison.note && <p>{comparison.note}</p>}
      <p className={s.note}>
        These are historical results. Only current, eligible options can lead
        the comparison.
      </p>
    </section>
  );
}
function Previous({ id, objective }: { id: string; objective: string }) {
  const { data, error } = useResearch(
    researchInvestigationSchema,
    'investigations/' + encodeURIComponent(id),
  );
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p>Loading previous conclusion…</p>;
  return (
    <section className={s.tile}>
      <h3>
        {data.objective_id === objective
          ? 'Previous conclusion'
          : 'Related investigation'}
      </h3>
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
  const checks = specialistChecks(detail);
  const article = result?.coverage?.articleComparison;
  const showBaseline =
    (!result?.ambient && !result?.peatland && !article) || result?.historical;
  const physicalUnit =
    result?.account?.unit ?? result?.valuation?.unit ?? result?.unit;
  const simulated = Math.max(
    0,
    ...(result?.candidates.map((c) => c.cases.length) ?? []),
  );
  const anchors = new Set<string>();
  function evidenceAnchor(id: string) {
    if (anchors.has(id)) return undefined;
    anchors.add(id);
    return 'source-' + id;
  }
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
        <InvestigationSummary detail={detail} />
        <p className={s.note}>
          Historical comparisons are conditional. They do not establish a
          measured impact, scientific qualification or authority to act.
        </p>
        <RelatedInvestigation
          related={detail.related_investigation}
          view={view}
        />
      </div>
      <Gaps items={[...detail.gaps, ...(result?.gaps ?? [])]} />
      <Changes detail={detail} />
      {result && (
        <>
          {result.peatland && (
            <PeatlandScenario
              report={result.peatland}
              targetPercent={result.targetPercent}
              strict={result.targetRelation === 'greater_than'}
              regionalCheck={
                detail.current ? detail.regional_model_check : undefined
              }
            />
          )}
          {view === 'comparison' && result.peatland && (
            <PairedEvidence key={detail.id} detail={detail} />
          )}
          {result.ambient && (
            <PublishedScenarios
              report={result.ambient}
              targetPercent={result.targetPercent}
              strict={result.targetRelation === 'greater_than'}
            />
          )}
          <ArticleComparison detail={detail} />
          <SpecialistChecks checks={checks} />
          {showBaseline && (
            <section className={s.tile}>
              <span className={s.label}>
                Baseline damage under usual management
              </span>
              <h2>
                {result.baseline === null
                  ? 'Estimate unavailable'
                  : result.baseline +
                    ' ' +
                    result.unit +
                    (result.valuation
                      ? ' (' + result.valuation.priceYear + ')'
                      : '')}
              </h2>
              <p className={s.note}>
                Damage relative to the reference exposure. Each intervention is
                compared with this baseline.
              </p>
              {result.valuation && <Valuation value={result.valuation} />}
              {result.account && (
                <>
                  <p>
                    {result.account.geography} · {result.account.period} ·{' '}
                    {result.account.population} · {result.account.pollutant}
                    {result.account.comparator &&
                      ' · Reference ' + result.account.comparator}
                  </p>
                  <div className={s.grid}>
                    <div>
                      <span className={s.label}>Published route</span>
                      <p>
                        {result.account.published ?? 'Unavailable'}{' '}
                        {physicalUnit}
                      </p>
                    </div>
                    <div>
                      <span className={s.label}>Calculated route</span>
                      <p>
                        {result.account.computed ?? 'Unavailable'}{' '}
                        {physicalUnit}
                      </p>
                    </div>
                    <div>
                      <span className={s.label}>Difference</span>
                      <p>
                        {result.account.difference ?? 'Unavailable'}{' '}
                        {physicalUnit}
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
              {result.historical && <ReviewDates review={result.historical} />}
            </section>
          )}
          <Coverage detail={detail} />
          {view === 'comparison' && !result.peatland && !article && (
            <>
              <p>
                Target {result.targetRelation ? '>' : '≥'}{' '}
                {result.targetPercent}% reduction ·{' '}
                {result.input?.budgetMYR !== undefined &&
                  'Budget ≤ MYR ' +
                    amount.format(result.input.budgetMYR) +
                    ' · '}
                {simulated ? (
                  <>
                    {simulated} simulated {simulated === 1 ? 'case' : 'cases'} ·
                    ≤ {result.tolerancePercent}% misses
                  </>
                ) : (
                  'No intervention cases were simulated.'
                )}
              </p>
              <Leaders detail={detail} />
              {simulated > 0 && result.manifest && (
                <p>
                  {result.manifest.method} · {result.manifest.assumption}
                </p>
              )}
              {result.candidates.map((item) => (
                <Option key={item.claim} item={item} result={result} />
              ))}
              {!!result.previousProposals?.length && (
                <details className={s.tile}>
                  <summary>
                    Earlier proposals ({result.previousProposals.length})
                  </summary>
                  <p className={s.note}>
                    These versions were replaced. Only the current versions can
                    lead the comparison.
                  </p>
                  {result.previousProposals.map((item) => (
                    <Option key={item.claim} item={item} result={result} />
                  ))}
                </details>
              )}
            </>
          )}
        </>
      )}
      <ObjectionReview detail={detail} />
      <section className={s.tile}>
        <div className={s.split}>
          <h2>Evidence and method</h2>
          <a
            className={buttonClass('secondary', 'small')}
            download={'research-' + detail.id + '.json'}
            href={researchRecordUrl(detail.id)}
          >
            Download research JSON
          </a>
        </div>
        <p>
          Started {when(detail.started_at)} · {detail.trigger} · Objective
          revision {detail.objective_revision} · Settings revision{' '}
          {detail.settings_revision}
        </p>
        {result?.history
          .filter((step) => !checks.some((c) => c.step === step))
          .map((step, i) => (
            <p key={i}>
              <strong>{step.action}</strong> · {step.result} · {step.rationale}
            </p>
          ))}
        {result?.sources.map((source, i) => (
          <div key={i} id={evidenceAnchor(source.id)}>
            <strong>
              {source.id} {source.version && 'v' + source.version}
            </strong>{' '}
            ·{' '}
            {publicLink(source.locator) ? (
              <a
                href={publicLink(source.locator)}
                target="_blank"
                rel="noreferrer"
              >
                {source.locator}
              </a>
            ) : (
              source.locator
            )}
            {(source.parser || source.published || source.retrieved) && (
              <p className={s.note}>
                {[
                  source.published && 'Published ' + source.published,
                  source.retrieved && 'Retrieved ' + source.retrieved,
                  source.parser && 'Parser ' + source.parser,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
            {source.archive && (
              <p className={s.note}>
                Downloaded from{' '}
                <a
                  href={publicLink(source.archive.download_url)}
                  target="_blank"
                  rel="noreferrer"
                >
                  NCBI archive {source.archive.pmcid_version}
                </a>{' '}
                · {source.archive.license_code} ·{' '}
                <a
                  href={publicLink(source.archive.metadata_url)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Version record
                </a>
              </p>
            )}
            {source.rawHash && (
              <p className={s.note}>Original SHA-256 {source.rawHash}</p>
            )}
            <p className={s.note}>SHA-256 {source.sha256}</p>
          </div>
        ))}
        {detail.sources.map((source, i) => {
          const check = checks.find((c) => c.vote.id === source.id);
          return (
            <p key={i} id={evidenceAnchor(source.id)}>
              {check && (
                <>
                  <strong>
                    {disciplineNames[check.discipline]} · {check.step.rationale}
                  </strong>
                  <br />
                </>
              )}
              {source.id} · v{source.version} · SHA-256 {source.sha256}
            </p>
          );
        })}
        {result && <p className={s.note}>Assessment SHA-256 {result.sha256}</p>}
        <p className={s.note}>
          Investigation {detail.id} · Run {detail.run_id}
        </p>
        <Link to={'/task/' + encodeURIComponent(detail.task_id)}>
          Open task report
        </Link>
      </section>
      {detail.predecessor && (
        <Previous id={detail.predecessor} objective={detail.objective_id} />
      )}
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
  const { data, error } = useResearch(
    researchInvestigationSchema,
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
