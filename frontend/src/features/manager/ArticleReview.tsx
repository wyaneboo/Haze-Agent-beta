import { Link } from 'react-router';
import {
  articleReviewSubjects,
  articleReviewVersion,
  type ArticleReviewSubject,
} from '../../../../app/contracts/research-article-review.ts';
import type { InvestigationDetail } from './research-api.ts';
import s from './Research.module.css';

const amount = new Intl.NumberFormat('en-US');
const percent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 2,
});

function blankResponse(subject: ArticleReviewSubject) {
  const response = {
    schema_version: articleReviewVersion,
    subject,
    reviewer: {
      name: '',
      qualification: '',
      disclosure: '',
      independent: false,
    },
    verdict: '',
    population: '',
    comparator: '',
    attribution: '',
    reason: '',
    limitations: [],
    unresolved: [],
    decidedAt: '',
    expiresAt: '',
  };
  return (
    'data:application/json;charset=utf-8,' +
    encodeURIComponent(JSON.stringify(response, null, 2))
  );
}

export function ArticleResponses({
  detail,
  matched,
}: {
  detail: InvestigationDetail;
  matched: Set<string>;
}) {
  const { assessment, article_review: request } = detail;
  if (
    !request ||
    !detail.current ||
    !detail.finished_at ||
    !assessment ||
    assessment.synthetic ||
    assessment.coverage?.articleComparison
  )
    return null;
  // Offer only the server-selected pairs that still match the displayed
  // investigation, exact article version and two reported values.
  const available = new Set(
    request.subjects.map((subject) => JSON.stringify(subject)),
  );
  const pairs = articleReviewSubjects(
    {
      investigationId: detail.id,
      taskId: detail.task_id,
      runId: detail.run_id,
      objectiveId: detail.objective_id,
      objectiveRevision: detail.objective_revision,
      settingsRevision: detail.settings_revision,
      assessmentSha256: assessment.sha256,
    },
    assessment.coverage?.readings ?? [],
    assessment.sources,
  ).filter(
    (pair) =>
      matched.has(pair.source.id) && available.has(JSON.stringify(pair)),
  );
  if (!pairs.length) return null;
  const command = '@task ' + request.question;
  return (
    <section className={s.stack}>
      <h3>Independent review of reported comparisons</h3>
      <ul className={s.leads}>
        {pairs.map((pair, index) => (
          <li key={index}>
            <a
              download={`article-response-${detail.id}-${index + 1}.json`}
              href={blankResponse(pair)}
            >
              Download blank response {index + 1} (JSON)
            </a>
            {' · '}
            {pair.intervention.intervention} · {pair.usual.geography},{' '}
            {pair.usual.year}
            {' · '}
            <a href={'#source-' + pair.source.id}>{pair.usual.locator}</a>
          </li>
        ))}
      </ul>
      <details>
        <summary>How to complete and return one response</summary>
        <p>
          An independent reviewer checks both figures against the original
          article. Leave <code>subject</code> unchanged. Fill in your
          qualifications, disclosure, population, comparator, attribution and
          reasons. Set <code>independent</code> to true only if you can confirm
          it.
        </p>
        <p>
          Choose <code>applicable</code>, <code>rejected</code> or{' '}
          <code>unresolved</code>. List at least one limitation and any open
          questions. An applicable verdict requires an empty unresolved list.
          Give the decision and expiry times in ISO 8601 with a time zone.
        </p>
        <p>
          With the reviewer’s consent, attach only the completed response to
          this exact request.
        </p>
        <code>{command}</code>
      </details>
      <div>
        <Link
          to="/dashboard"
          state={{
            ask: {
              question: command,
              focusItemId: null,
              articleReviewId: detail.id,
            },
          }}
        >
          Prepare article review in Manager
        </Link>
        {' · '}Opens a draft for one response.
      </div>
    </section>
  );
}

export function ArticleComparison({ detail }: { detail: InvestigationDetail }) {
  const comparison = detail.assessment?.coverage?.articleComparison;
  if (!comparison || detail.assessment?.synthetic) return null;
  const {
    usual,
    remaining,
    measure,
    intervention,
    verdict,
    avoided,
    expiresAt,
  } = comparison;
  const unit = measure.replaceAll('_', ' ');
  const sources = [...detail.sources, ...(detail.assessment?.sources ?? [])];
  const reference = (id: string, label: string) =>
    sources.some((source) => source.id === id) ? (
      <a href={'#source-' + id}>{label}</a>
    ) : (
      label + ' unavailable'
    );
  return (
    <section className={s.tile}>
      <h2>Conditional article comparison</h2>
      <p>
        <strong>Reviewer opinion · {verdict}</strong> ·{' '}
        {detail.current ? 'Current record' : 'Historical record'}
        {' · '}Review expiry <time dateTime={expiresAt}>{expiresAt}</time>
      </p>
      <p>
        Usual conditions · {amount.format(usual)} {unit}
        {' · '}
        {intervention} · {amount.format(remaining)} {unit}
      </p>
      {verdict === 'applicable' && avoided !== undefined && (
        <p>
          <strong>
            {avoided === 0
              ? 'No difference'
              : amount.format(Math.abs(avoided)) +
                (avoided > 0 ? ' fewer ' : ' more ') +
                unit}
          </strong>
          {avoided !== 0 && (
            <>
              {' '}
              ·{' '}
              {Math.abs(avoided) / usual < 0.0001
                ? 'less than 0.01%'
                : percent.format(Math.abs(avoided) / usual)}
              {avoided > 0 ? ' lower' : ' higher'} than usual conditions
            </>
          )}
        </p>
      )}
      <p>{comparison.reason}</p>
      <details>
        <summary>Scope and limits of the opinion</summary>
        <p>Population · {comparison.population}</p>
        <p>Comparator · {comparison.comparator}</p>
        <p>Attribution · {comparison.attribution}</p>
        <ul className={s.leads}>
          {comparison.limitations.map((limit, i) => (
            <li key={i}>{limit}</li>
          ))}
        </ul>
      </details>
      {comparison.unresolved.length > 0 && (
        <p>Open questions · {comparison.unresolved.join(' · ')}</p>
      )}
      <p className={s.note}>
        Reviewer identity remains unverified. This opinion provides no
        operational approval or paired uncertainty estimate.{' '}
        {reference(comparison.sourceId, 'Article')} ·{' '}
        {reference(comparison.reviewId, 'Submitted review')}
      </p>
    </section>
  );
}
