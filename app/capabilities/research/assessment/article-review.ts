import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import {
  articleReviewSchema,
  articleReviewSubjects,
  articleReviewVersion,
  validateArticleReview,
} from '../../../contracts/research-article-review.js';
import type { ReportedQuantity } from '../../../contracts/research-preview.js';
import type { Investigation } from '../repository.js';
import {
  exactEvidenceRef,
  sameEvidenceRef,
} from '../../damage-evidence-review/science.js';
import { original } from './materials.js';
import { articlePairScope } from './article-scope.js';
import type { AssessmentInput } from './evidence.js';

export function reviewRequest(item: Investigation) {
  const result = item.assessment;
  if (
    !item.current ||
    !item.finished_at ||
    !result?.screening ||
    result.status !== 'gap' ||
    result.synthetic ||
    result.input.articleReviewHash ||
    result.input.mode !== 'live' ||
    !result.coverage?.readings?.length ||
    !articlePairScope(result.input.question, result.input.category)
  )
    return;
  const subjects = articleReviewSubjects(
    {
      investigationId: item.id,
      taskId: item.task_id,
      runId: item.run_id,
      objectiveId: item.objective_id,
      objectiveRevision: item.objective_revision,
      assessmentSha256: result.sha256,
      settingsRevision: item.settings_revision,
    },
    result.coverage.readings,
    result.sources,
  );
  if (subjects.length) return { question: result.input.question, subjects };
}

export function articleResponse(a: Artifact) {
  const c = a.content;
  return (
    a.kind === 'source.import' &&
    !!c &&
    typeof c === 'object' &&
    !Array.isArray(c) &&
    c.schema_version === articleReviewVersion
  );
}

export function submittedReview(form: Artifact, now: number) {
  if (
    !articleResponse(form) ||
    form.producer.kind !== 'user' ||
    form.producer.id !== form.identity.principal ||
    form.evidence_origin !== 'user_supplied' ||
    form.media_type !== 'application/json' ||
    !form.original_byte_sha256 ||
    form.dependencies.length ||
    form.sha256 !== contractHash(form.content)
  )
    return;
  const decision = articleReviewSchema.safeParse(form.content).data;
  if (
    decision &&
    Date.parse(decision.decidedAt) <= Date.parse(form.created_at) &&
    Date.parse(decision.decidedAt) <= now &&
    now < Date.parse(decision.expiresAt)
  )
    return decision;
}

export function reviewHash(question: string, form: Artifact, source: Artifact) {
  return contractHash({
    question,
    review: exactEvidenceRef(form),
    article: exactEvidenceRef(source),
  });
}

// Reconstruct both arms from the reopened paper, even when a response has
// already passed admission. A reviewer supplies scope and an opinion only.
export function compareArticle(
  input: AssessmentInput,
  pinned: readonly Artifact[],
  readings: readonly ReportedQuantity[],
) {
  if (
    !input.articleReviewHash ||
    input.mode !== 'live' ||
    pinned.filter(articleResponse).length !== 1
  )
    return;
  const form = pinned.find(articleResponse);
  const review = form && submittedReview(form, input.now);
  if (
    !form ||
    !review ||
    review.subject.settingsRevision !== input.settingsRevision
  )
    return;
  if (!articlePairScope(input.question, input.category)) return;
  const { source, usual, intervention, ...binding } = review.subject;
  const article = pinned.find((a) => sameEvidenceRef(source, a));
  if (
    !article ||
    article.producer.kind !== 'assignment' ||
    input.articleReviewHash !== reviewHash(input.question, form, article)
  )
    return;
  const retained = original(article);
  if (
    !retained ||
    !validateArticleReview(
      form.content,
      articleReviewSubjects(binding, readings, [
        { ...source, rawHash: retained.raw_sha256 },
      ]),
      input.now,
    )
  )
    return;
  const {
    verdict,
    expiresAt,
    reason,
    limitations,
    unresolved,
    population,
    comparator,
    attribution,
  } = review;
  return {
    verdict,
    expiresAt,
    reason,
    limitations,
    unresolved,
    population,
    comparator,
    attribution,
    reviewId: form.id,
    sourceId: article.id,
    usual: usual.value,
    remaining: intervention.value,
    measure: usual.measure,
    intervention: intervention.intervention,
    ...(verdict === 'applicable'
      ? { avoided: usual.value - intervention.value }
      : {}),
  };
}
