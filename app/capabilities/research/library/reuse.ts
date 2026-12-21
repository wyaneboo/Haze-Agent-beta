import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { replayScreening } from '../assessment/screening.js';
import {
  articleResponse,
  reviewHash,
  reviewRequest,
  submittedReview,
} from '../assessment/article-review.js';
import { validateArticleReview } from '../../../contracts/research-article-review.js';
import { invalid } from '../policy.js';
import { originalResults } from '../assessment/regional.js';
import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import type { TaskRequest } from '../../../contracts/tasks.js';
import {
  webSearchCaptureSchema,
  webSearchQuerySchema,
} from '../../../contracts/web-search.js';
import type { TaskRuntimeExtensionHost } from '../../../orchestration/ports.js';
import {
  approvedDocumentUrl,
  damageEvidenceArchiveForIdentity,
  discoveredDocumentParser,
} from '../../damage-evidence/tools.js';
import { original, withoutHistoricalPeriod } from '../assessment/materials.js';
import {
  ambientEndpoint,
  phaseoutQuestion,
} from '../assessment/ambient-report.js';
import { invalidComparisonConstraints } from '../assessment/constraints.js';
import { peatlandQuestion } from '../assessment/peatland.js';
import { emissionsFollowUp, publicationFor } from '../publications.js';
import { supportsEpisode, episodeQuestion } from '../discovery.js';
import { inspectCoverage } from '../assessment/coverage.js';
import {
  hasResearchPermission,
  publicEpisode,
  publicResearchQuery,
  publicTopic,
} from '../policy.js';
import { interventionQuery } from '../assessment/retrieval.js';
import { knownIntervention } from '../assessment/hypotheses.js';
import { captureFingerprint } from '../capture.js';
import { damageEvidenceSource } from '../../damage-evidence/registry.js';
import type { LibraryHit, ResearchLibrary } from '../library.js';
import { exploratoryEvidence } from './exploratory.js';
import type {
  Researcher,
  ResearchRepository,
  Objective,
  Investigation,
} from '../repository.js';
import {
  type AssessmentInput,
  assessResearch,
  referenceEvidence,
  researchConstraints,
  verifyResearch,
} from '../assessment.js';
import { matchesResearchInput } from '../specialists.js';

type Request = {
  host: TaskRuntimeExtensionHost;
  library: ResearchLibrary;
  repo: ResearchRepository;
  objective: Objective;
  original: TaskRequest;
  state: Researcher;
  now: number;
  search: { query: string; catalog?: 'europepmc' | undefined };
};
const ref = ({ id, version, sha256 }: Artifact) => ({ id, version, sha256 });

export function reopenSources(
  host: TaskRuntimeExtensionHost,
  repo: ResearchRepository,
  item: Omit<Investigation, 'assessment'>,
) {
  const { principal, workspace } = repo.scope;
  const task = host.readTask(item.task_id, { principal, workspace });
  if (
    task.mode !== repo.scope.mode ||
    task.current_run_id !== item.run_id ||
    task.objective_revision !== item.task_revision ||
    task.result?.currency === 'stale'
  )
    return;
  // Exact reads recheck the bytes, owning principal, workspace and original grants.
  const artifacts = item.sources.map((source) =>
    host.readArtifact(source, task.identity),
  );
  if (
    artifacts.every(
      (artifact) =>
        artifact.required_tools.every((tool) =>
          task.permissions.tools.includes(tool),
        ) &&
        task.artifacts.some(
          (entry) =>
            entry.current &&
            entry.objective_revision === item.task_revision &&
            isDeepStrictEqual(entry.artifact, ref(artifact)),
        ),
    )
  )
    return { task, artifacts };
}

// The query builder intentionally omits private qualifiers. Equal public
// queries alone cannot show two requests describe the same investigation.
function discoveryEpisode(objective: Objective, now: number) {
  const { question, category } = objective;
  if (
    !hasResearchPermission(objective) ||
    objective.inputs.length ||
    invalidComparisonConstraints(question) ||
    peatlandQuestion(question, category) ||
    ambientEndpoint(question, category) ||
    phaseoutQuestion(question, category)
  )
    return;
  const episode = episodeQuestion(question, category, now);
  if (!episode) return;
  // Keep only ordinary phrasing variations of the public outcome itself.
  // Any extra population, locality, intervention or cost term fails closed.
  const terms = (text: string) =>
    text
      .toLowerCase()
      .replace(
        /\b(?:a|an|the|how|what|which|could|can|would|have|been|please|research|investigate|compare|find|ways?|interventions?|actions?|measures?|reduce|reduced|reduction|cut|lower|by|to|at|in|during|due|from|of|related|attributable)\b/g,
        ' ',
      )
      .split(/[\s.,?!-]+/)
      .filter(Boolean)
      .sort()
      .join(' ');
  const { place } = publicEpisode(question);
  const remainder = withoutHistoricalPeriod(
    question.toLowerCase().replace(/\s+/g, ' '),
  )
    .replace(new RegExp('\\b' + (place ?? 'Malaysia') + '\\b', 'i'), ' ')
    .replace(/\b(?:at least )?\d+(?:\.\d+)?\s*(?:%|per\s*cent\b)/, ' ');
  if (terms(remainder) !== terms(publicTopic(question, category))) return;
  return episode;
}

// A budget or scheduling edit need not erase a topic for fresh investigation.
// Direct reuse of evidence or a decision still requires the original revision.
function compatibleHint(input: AssessmentInput, { settings }: Researcher) {
  const constraints = researchConstraints(input.question, settings.target);
  return (
    input.targetPercent === constraints.targetPercent &&
    input.targetRelation === constraints.targetRelation &&
    input.budgetMYR === constraints.budgetMYR &&
    input.tolerancePercent === settings.tolerance &&
    input.caseCount === settings.cases &&
    input.maxIterations === settings.iterations &&
    input.objectionMinutes === settings.objectionMinutes &&
    input.objectionRounds === settings.objectionRounds
  );
}

function samePeatlandView(a: Objective, b: Objective) {
  const perResident = /\bper\s+residents?\b/i;
  return (
    [a, b].every(
      (o) =>
        !o.inputs.length &&
        hasResearchPermission(o) &&
        !invalidComparisonConstraints(o.question) &&
        peatlandQuestion(o.question, o.category),
    ) && perResident.test(a.question) === perResident.test(b.question)
  );
}

function reviewedOriginals(
  hit: Pick<LibraryHit, 'investigationId' | 'objectiveId' | 'synthetic'>,
  request: Request,
  purpose: 'reuse' | 'hint' = 'reuse',
) {
  const { host, library, repo, objective, original, state } = request;
  const previous = repo.attempt(hit.investigationId);
  const owner = repo.objective(previous.objective_id);
  const result = previous.assessment;
  if (
    [result?.historical?.expiresAt, previous.valid_until].some(
      (expiry) => expiry !== undefined && !(Date.parse(expiry) > request.now),
    ) ||
    !previous.current ||
    !previous.finished_at ||
    previous.remote_pending ||
    (previous.settings_revision !== state.settings_revision &&
      !(
        purpose === 'hint' &&
        result &&
        result.input.settingsRevision === previous.settings_revision &&
        compatibleHint(result.input, state)
      )) ||
    previous.objective_revision !== owner.revision ||
    owner.id !== hit.objectiveId ||
    owner.category !== objective.category ||
    !isDeepStrictEqual(owner.inputs, objective.inputs) ||
    !isDeepStrictEqual(owner.grants, objective.grants) ||
    !result ||
    result.status === 'held' ||
    result.input.question !== owner.question ||
    result.input.category !== owner.category ||
    result.synthetic !== hit.synthetic ||
    !library.isCurrent(repo.scope, previous.id)
  )
    return;
  const rephrased = owner.question !== objective.question;
  if (rephrased) {
    const limits = researchConstraints(
      objective.question,
      state.settings.target,
    );
    if (
      repo.scope.mode !== 'live' ||
      result.synthetic ||
      result.status !== 'gap' ||
      original.context_refs.length ||
      original.constraints.length ||
      result.baseline !== null ||
      result.historical ||
      result.ambient ||
      result.candidates.length ||
      result.objections.length ||
      result.input.dispute ||
      result.targetPercent !== limits.targetPercent ||
      result.targetRelation !== limits.targetRelation ||
      result.input.budgetMYR !== limits.budgetMYR
    )
      return;
    if (result.peatland) {
      if (result.peatland.review || !samePeatlandView(owner, objective)) return;
    } else {
      const episode = discoveryEpisode(objective, request.now);
      if (!episode || episode !== discoveryEpisode(owner, request.now)) return;
    }
  }
  const reopened = reopenSources(host, repo, previous);
  if (!reopened) return;
  const { task, artifacts } = reopened;
  if (
    task.status !== 'completed' ||
    (rephrased && artifacts.some((a) => a.producer.kind === 'user')) ||
    !isDeepStrictEqual(
      task.original_request.nightshift_tools,
      original.nightshift_tools,
    ) ||
    !objective.grants.every((id) => task.permissions.tools.includes(id)) ||
    ((result.historical || result.ambient || result.peatland) &&
      !verifyResearch(result, result.input.evidenceFingerprint, artifacts)) ||
    (result.historical &&
      owner.fingerprint !== captureFingerprint(artifacts)) ||
    !matchesResearchInput(task, result)
  )
    return;
  const review = artifacts.find(
    (a) => a.kind === 'research.assessment' && a.run_id === previous.run_id,
  );
  const body = review?.content;
  if (
    !review ||
    (result.screening && !replayScreening(result, artifacts, task, review)) ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !isDeepStrictEqual(body.assessment, result)
  )
    return;
  const checks = host.artifactReviews(task.id, task.identity);
  if (
    !['research.calculation', 'research.proposals'].every((kind) =>
      artifacts.some(
        (artifact) =>
          artifact.kind === kind &&
          checks.some(
            (check) =>
              isDeepStrictEqual(check.artifact, ref(artifact)) &&
              isDeepStrictEqual(check.review_artifact, ref(review)) &&
              check.verdict ===
                ((result.baseline || result.ambient || result.peatland) &&
                (kind === 'research.calculation' ||
                  result.status === 'provisional' ||
                  result.status === 'shortfall')
                  ? 'supported'
                  : 'needs_review'),
          ),
      ),
    )
  )
    return;
  return { previous, result, task, artifacts, review: ref(review), rephrased };
}

type Reviewed = NonNullable<ReturnType<typeof reviewedOriginals>>;

type ReviewAccess = Pick<Request, 'host' | 'state' | 'now'>;
function reviewedChain(
  request: ReviewAccess,
  { artifacts, result }: Pick<Reviewed, 'artifacts' | 'result'>,
  source: ReturnType<typeof ref>,
) {
  const article = artifacts.find((a) => isDeepStrictEqual(source, ref(a)));
  if (!article || article.kind !== 'damage.evidence.capture') return;
  // The exact catalogue search and any earlier papers that led to this
  // document remain dependencies of the retained capture. Never import
  // retyped values, sibling papers, or a previous conclusion.
  const chain = new Set([article]);
  for (const a of chain) {
    if (
      chain.size > 31 ||
      a.producer.kind !== 'assignment' ||
      !a.task_id ||
      !result.input.evidence?.some((r) => isDeepStrictEqual(ref(a), r))
    )
      return;
    const owner = request.host.readTask(a.task_id, a.identity);
    if (
      owner.mode !== 'live' ||
      owner.current_run_id !== a.run_id ||
      owner.objective_revision !== a.objective_revision ||
      !owner.artifacts.some(
        (entry) => entry.current && isDeepStrictEqual(entry.artifact, ref(a)),
      )
    )
      return;
    if (a.kind === 'damage.evidence.capture') {
      if (!currentDocument(a, request)) return;
    } else {
      const query = webSearchCaptureSchema.safeParse(a.content).data?.request;
      if (!query || !retainedQuery(a, query, request)) return;
    }
    for (const dependency of a.dependencies) {
      const input = artifacts.find((other) =>
        isDeepStrictEqual(dependency, ref(other)),
      );
      if (!input) return;
      chain.add(input);
    }
  }
  return { article, sources: [...chain].map(ref) };
}

export function currentReviewRequest(
  host: TaskRuntimeExtensionHost,
  repo: ResearchRepository,
  item: Investigation,
  now: number,
) {
  const packet = reviewRequest(item);
  if (!packet || !item.assessment) return;
  try {
    const state = repo.state();
    const parent = repo.objective(item.objective_id);
    if (
      state.settings_revision !== item.settings_revision ||
      parent.inputs.length ||
      !hasResearchPermission(parent) ||
      parent.question !== packet.question
    )
      return;
    const opened = reopenSources(host, repo, item);
    if (!opened) return;
    const material = { result: item.assessment, artifacts: opened.artifacts };
    const subjects = packet.subjects.filter((subject) =>
      reviewedChain({ host, state, now }, material, subject.source),
    );
    if (subjects.length) return { ...packet, subjects };
  } catch {
    // Do not offer a form when its exact originals cannot be reopened.
    return;
  }
}

// A reviewer can select a previously screened passage. The server, never the
// form, supplies the matching immutable article and validates the prior task.
export function articleOriginal(request: Request) {
  const { host, repo, objective, original, now } = request;
  if (!objective.inputs.length) return;
  const forms = objective.inputs
    .map((r) => host.readArtifact(r, repo.scope))
    .filter(articleResponse);
  const form = forms[0];
  if (!form) return;
  const reject = () =>
    invalid(
      'Article review unavailable. Use the exact original question with one completed, current review JSON. Check source permissions, the retained study and its settings.',
    );
  if (
    objective.inputs.length !== 1 ||
    repo.scope.mode !== 'live' ||
    !isDeepStrictEqual(original.context_refs, objective.inputs) ||
    original.constraints.length
  )
    return reject();
  try {
    const decision = submittedReview(form, now);
    if (!decision) return reject();
    const { investigationId, objectiveId, source } = decision.subject;
    const parent = repo.objective(objectiveId);
    if (
      parent.inputs.length ||
      parent.question !== objective.question ||
      parent.category !== objective.category ||
      !hasResearchPermission(parent) ||
      !isDeepStrictEqual(parent.grants, objective.grants)
    )
      return reject();
    const saved = reviewedOriginals(
      { investigationId, objectiveId, synthetic: false },
      {
        ...request,
        objective: parent,
        original: { ...original, context_refs: [] },
      },
    );
    const packet = saved && reviewRequest(saved.previous);
    if (
      !saved ||
      !packet ||
      !saved.previous.finished_at ||
      Date.parse(decision.decidedAt) < Date.parse(saved.previous.finished_at) ||
      !validateArticleReview(form.content, packet.subjects, now)
    )
      return reject();
    const chain = reviewedChain(request, saved, source);
    if (!chain) return reject();
    return {
      investigationId,
      sources: chain.sources,
      hash: reviewHash(objective.question, form, chain.article),
    };
  } catch {
    // Don't reveal whether a foreign investigation or source exists.
    return reject();
  }
}

function liveReplay({ result, artifacts }: Reviewed, request: Request) {
  const {
    state: { settings, settings_revision },
    objective,
    now,
  } = request;
  const { input, account, historical, panel } = result;
  const pins = objective.inputs;
  const constraints = researchConstraints(input.question, settings.target);
  if (
    request.repo.scope.mode !== 'live' ||
    result.synthetic ||
    result.evidence ||
    !account ||
    !result.baseline ||
    !historical ||
    !panel ||
    !['provisional', 'shortfall'].includes(result.status) ||
    !pins.length ||
    !isDeepStrictEqual(pins, request.original.context_refs) ||
    input.evidenceFingerprint !==
      contractHash({ inputs: pins, previous: objective.fingerprint }) ||
    result.objections.some((o) => o.state !== 'resolved') ||
    input.dispute ||
    input.settingsRevision !== settings_revision ||
    input.caseCount !== settings.cases ||
    input.tolerancePercent !== settings.tolerance ||
    input.targetPercent !== constraints.targetPercent ||
    input.targetRelation !== constraints.targetRelation ||
    input.budgetMYR !== constraints.budgetMYR ||
    input.maxIterations !== settings.iterations ||
    input.objectionMinutes !== settings.objectionMinutes ||
    input.objectionRounds !== settings.objectionRounds
  )
    return;
  const originals = pins.map((pin) =>
    artifacts.find((a) => isDeepStrictEqual(ref(a), pin)),
  );
  const grants = new Set([
    ...objective.grants,
    ...(request.original.nightshift_tools ?? []),
  ]);
  if (
    !originals.every(
      (a): a is Artifact =>
        !!a &&
        a.evidence_origin !== 'synthetic_fixture' &&
        a.required_tools.every((t) => grants.has(t)) &&
        (a.kind !== 'damage.evidence.capture' || currentDocument(a, request)),
    )
  )
    return;
  // Rebuild now from only the request's original pins. No previous proposal,
  // saved score or review result enters this fresh calculation.
  const replay = assessResearch(
    { ...input, now, deadline: now + 300000, evidence: pins },
    undefined,
    originals,
  );
  if (
    !isDeepStrictEqual(replay.account, account) ||
    replay.baseline !== result.baseline ||
    !isDeepStrictEqual(replay.valuation, result.valuation) ||
    !isDeepStrictEqual(replay.historical, historical) ||
    !isDeepStrictEqual(replay.manifest, result.manifest) ||
    !replay.candidates.length ||
    replay.candidates.length !== result.candidates.length ||
    !result.candidates.every(
      (c) =>
        c.sourceIds.every((id) => pins.some((pin) => pin.id === id)) &&
        replay.candidates.some(
          (candidate) =>
            candidate.id === c.id &&
            candidate.version === c.version &&
            candidate.claim === c.claim &&
            candidate.costMYR === c.costMYR,
        ),
    )
  )
    return;
  return account;
}

function actions(saved: Reviewed, request: Request) {
  const { result, previous, artifacts } = saved;
  const { library, repo, state, now } = request;
  const age = now - Date.parse(previous.finished_at!);
  const { synthetic } = result;
  const reference = synthetic ? referenceEvidence() : undefined;
  const basis = reference?.publication ?? liveReplay(saved, request);
  if (
    !basis ||
    (reference &&
      (repo.scope.mode !== 'fixture' ||
        !isDeepStrictEqual(result.evidence, reference) ||
        !verifyResearch(result, result.input.evidenceFingerprint)))
  )
    return;
  const context = {
    geography: basis.geography,
    population: basis.population,
    endpoint: result.input.category,
    synthetic,
  };
  const verified = result.candidates.flatMap((candidate) => {
    const action = library.reuse(
      repo.scope,
      previous.id + '/' + candidate.id,
      context,
      (entry) => ({
        permitted: artifacts.every(
          (a) => (a.evidence_origin === 'synthetic_fixture') === synthetic,
        ),
        fresh:
          age >= 0 && age < state.settings.cadence.reassessment.normal * 60000,
        methodCurrent:
          entry.episode === basis.period &&
          entry.unit === result.unit &&
          entry.baseline === result.baseline &&
          entry.caseCount === result.caseCount &&
          entry.target === result.targetPercent &&
          entry.objectiveRevision === previous.objective_revision,
        onHold:
          entry.status === 'held' ||
          result.objections.some(
            (o) => o.candidate === candidate.id && o.state !== 'resolved',
          ),
        reviewed:
          candidate.independentlyChecked &&
          !candidate.unresolved &&
          !candidate.gaps.length &&
          entry.version === candidate.version &&
          entry.mechanism === candidate.action &&
          entry.investigationId === previous.id &&
          entry.objectiveId === previous.objective_id,
        originals: artifacts.map(ref),
      }),
    );
    return action
      ? [
          {
            id: candidate.id,
            version: candidate.version,
            mechanism: candidate.action,
          },
        ]
      : [];
  });
  if (verified.length)
    return {
      investigationId: previous.id,
      kind: 'action' as const,
      synthetic,
      review: saved.review,
      sources: [],
      actions: verified,
    };
}

function freshAt(retrievedAt: string, { now, state }: ReviewAccess) {
  const age = now - Date.parse(retrievedAt);
  return age >= 0 && age < state.settings.cadence.literature.normal * 60000;
}

function currentDocument(
  artifact: Artifact,
  request: ReviewAccess,
  registered = false,
) {
  const document = original(artifact);
  const body = artifact.content;
  if (
    !document ||
    (registered || document.stage === 'validated'
      ? document.parser_version !==
        damageEvidenceSource(document.source_id).parser_version
      : !approvedDocumentUrl(document.source_url) ||
        document.parser_version !==
          discoveredDocumentParser(document.source_url)) ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  )
    return false;
  const capture = body.capture ?? body;
  if (
    !capture ||
    typeof capture !== 'object' ||
    Array.isArray(capture) ||
    typeof capture.capture_id !== 'string'
  )
    return false;
  const archive = damageEvidenceArchiveForIdentity(
    join(request.host.store.directory, 'damage-evidence'),
    artifact.identity,
  );
  const retained = archive.capture(capture.capture_id);
  // Immutable captures retain their first retrieval date. A later successful
  // check renews freshness only if it still points to these exact bytes.
  const latest = archive.latestSuccessfulAttempt(retained.request);
  return (
    isDeepStrictEqual(retained, capture) &&
    latest?.capture_id === retained.capture_id &&
    Date.parse(document.retrieved_at) <= Date.parse(latest.finished_at) &&
    freshAt(latest.finished_at, request) &&
    retained.raw_ref === 'sha256:' + document.raw_sha256 &&
    archive.readRaw(retained.raw_ref).length === retained.raw_bytes
  );
}

function retainedQuery(
  source: Artifact,
  search: { query: string; catalog?: 'europepmc' | undefined },
  request: ReviewAccess,
) {
  if (
    source.kind !== 'websearch.capture' ||
    source.producer.kind !== 'assignment' ||
    source.evidence_origin !== 'external_source'
  )
    return false;
  const capture = webSearchCaptureSchema.safeParse(source.content);
  if (!capture.success) return false;
  const data = capture.data;
  return (
    data.mode === 'live' &&
    data.provider === (search.catalog ?? 'tavily') &&
    data.evidence_origin === 'external_source' &&
    data.results.length > 0 &&
    data.result_count === data.results.length &&
    !!data.raw_response_base64 &&
    isDeepStrictEqual(data.request, search) &&
    data.query === search.query &&
    freshAt(data.retrieved_at, request) &&
    createHash('sha256')
      .update(Buffer.from(data.raw_response_base64, 'base64'))
      .digest('hex') === data.response_sha256
  );
}

/** A confirmed empty first page can save a repeated explicit lookup. It
 * cannot supply evidence for a different episode or defer a scheduled check. */
function recentEmptySearch(
  saved: Reviewed,
  request: Request,
  pinned: Artifact[],
) {
  const { objective, original, search, repo, now } = request;
  if (
    repo.scope.mode !== 'live' ||
    search.catalog !== 'europepmc' ||
    objective.origin !== 'user' ||
    objective.ongoing ||
    objective.regionalRetry ||
    original.context_refs.length ||
    original.constraints.length ||
    saved.rephrased ||
    saved.previous.owned ||
    saved.result.status !== 'gap' ||
    !discoveryEpisode(objective, now) ||
    search.query !== publicResearchQuery(objective.question, objective.category)
  )
    return;
  const source = pinned.find((a) => a.kind === 'websearch.capture');
  if (
    !source ||
    source.producer.kind !== 'assignment' ||
    source.evidence_origin !== 'external_source' ||
    source.dependencies.length ||
    source.task_id !== saved.task.id ||
    source.run_id !== saved.task.current_run_id ||
    !saved.task.assignments.some(
      (a) =>
        a.id === source.assignment_id &&
        a.revision === source.assignment_revision &&
        a.definition_id === 'research.literature' &&
        a.status === 'completed' &&
        a.outputs.some((output) => isDeepStrictEqual(output, ref(source))),
    ) ||
    contractHash(source.content) !== source.sha256
  )
    return;
  const data = webSearchCaptureSchema.safeParse(source.content).data;
  if (
    data?.request &&
    freshAt(data.retrieved_at, request) &&
    isDeepStrictEqual(data.request, search) &&
    originalResults(data, data.request)?.length === 0
  )
    return source;
}

function discovery(saved: Reviewed, request: Request) {
  if (saved.result.objections.some((o) => o.state !== 'resolved')) return;
  // Reuse only the original bytes. The new assignment repeats every scope,
  // chart, denominator and review check and produces a fresh assessment.
  if (saved.result.peatland) {
    const { review, paired, sourceIds } = saved.result.peatland;
    const supplied = [
      ...(review?.sourceIds ?? []),
      ...(paired?.sourceIds ?? []),
    ];
    const pins = request.objective.inputs;
    // Only the five publication records travel through discovery. The
    // current request must itself supply every exact submission again.
    if (
      (review &&
        (review.state !== 'recorded' ||
          !(Date.parse(review.expiresAt) > request.now))) ||
      (paired && paired.state !== 'reported') ||
      !isDeepStrictEqual(pins, request.original.context_refs) ||
      pins.length !== supplied.length ||
      !supplied.every((id) =>
        pins.some(
          (pin) =>
            pin.id === id &&
            saved.result.input.evidence?.some((r) => isDeepStrictEqual(r, pin)),
        ),
      )
    )
      return;
    const ids = new Set(Object.values(sourceIds));
    const originals = saved.artifacts.filter((a) => ids.has(a.id));
    if (
      originals.length === 5 &&
      originals.every((a) => currentDocument(a, request, true))
    )
      return {
        investigationId: saved.previous.id,
        kind: 'discovery' as const,
        synthetic: false,
        ...(saved.rephrased ? {} : { review: saved.review }),
        sources: originals.map(ref),
      };
    return;
  }
  const pinned = saved.artifacts.filter((a) =>
    saved.result.input.evidence?.some((r) => isDeepStrictEqual(r, ref(a))),
  );
  const source =
    pinned.find((a) => retainedQuery(a, request.search, request)) ??
    recentEmptySearch(saved, request, pinned);
  if (!source) return;
  // Follow the exact search -> document -> intervention search chain. Never
  // carry a separate query or an expired, superseded or unpinned original.
  const chain = new Set([source]);
  for (const parent of chain) {
    const children = pinned.filter(
      (a) =>
        !chain.has(a) &&
        a.dependencies.some((r) => isDeepStrictEqual(r, ref(parent))),
    );
    for (const child of children) {
      if (
        parent.kind === 'websearch.capture' &&
        child.kind === 'damage.evidence.capture'
      ) {
        if (!currentDocument(child, request)) return;
        chain.add(child);
      } else if (
        parent.kind === 'damage.evidence.capture' &&
        child.kind === 'websearch.capture'
      ) {
        const matches = saved.result.leads?.some(
          (lead) =>
            lead.sourceId === parent.id &&
            (lead.design || lead.searchTopic) &&
            retainedQuery(
              child,
              interventionQuery(
                { ...request.objective, catalog: request.search.catalog },
                lead.design?.topic ?? lead.searchTopic!,
              ),
              request,
            ),
        );
        if (matches) chain.add(child);
      }
    }
  }
  // A reviewed evidence gap can save a query. Its snippet remains a lead.
  // Acquisition and all quantitative and review stages still run afresh.
  const exploratory = saved.result.leads?.filter(
    (lead) => lead.design || lead.searchTopic,
  );
  const ids = new Set([...chain].map((a) => a.id));
  if (
    exploratory?.some(
      (lead) =>
        !ids.has(lead.sourceId) ||
        lead.checks?.some((check) => !ids.has(check.sourceId)),
    )
  )
    return;
  if (
    saved.rephrased &&
    ![...chain].some((a) => a.kind === 'damage.evidence.capture')
  )
    return;
  return {
    investigationId: saved.previous.id,
    kind: 'discovery' as const,
    synthetic: false,
    ...(exploratory?.length ? { exploratory: true } : {}),
    ...(saved.rephrased ? {} : { review: saved.review }),
    sources: [...chain].map(ref),
  };
}

/** Reopen originals for a new dated question. The earlier search is
 * provenance only. Its broad hit list and any assessment stay out of the
 * new investigation, which still runs a fresh search and review. */
export function episodeOriginals(request: Omit<Request, 'original'>) {
  const { objective, repo, now, state } = request;
  const discovery = objective.discovery;
  if (
    !discovery ||
    discovery.result_index !== undefined ||
    repo.scope.mode !== 'live' ||
    objective.origin !== 'autonomous' ||
    objective.inputs.length ||
    !hasResearchPermission(objective) ||
    peatlandQuestion(objective.question, objective.category) ||
    ambientEndpoint(objective.question, objective.category) ||
    phaseoutQuestion(objective.question, objective.category)
  )
    return;
  try {
    const parent = repo.objective(discovery.objective_id);
    if (
      parent.origin !== 'autonomous' ||
      parent.discovery ||
      parent.inputs.length ||
      parent.category !== objective.category ||
      !hasResearchPermission(parent) ||
      !isDeepStrictEqual(parent.grants, objective.grants)
    )
      return;
    const parentRequest: Request = {
      ...request,
      objective: parent,
      original: {
        schema_version: 'haze.task.request.v3',
        objective: parent.question,
        context_refs: [],
        constraints: [],
        desired_deliverables: [],
      },
    };
    const saved = reviewedOriginals(
      {
        investigationId: discovery.investigation_id,
        objectiveId: parent.id,
        synthetic: false,
      },
      parentRequest,
    );
    if (
      !saved ||
      !saved.previous.owned ||
      saved.previous.generation !== state.generation ||
      saved.result.status !== 'gap' ||
      saved.result.baseline !== null ||
      saved.result.ambient ||
      saved.result.peatland ||
      saved.result.historical ||
      saved.result.objections.length ||
      saved.result.input.dispute ||
      saved.result.candidates.length
    )
      return;
    const scope = saved.task.original_request.scope;
    if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return;
    const query = webSearchQuerySchema.safeParse(scope.search).data;
    if (!query || query.catalog !== request.search.catalog) return;
    const pins = saved.artifacts.filter((a) =>
      saved.result.input.evidence?.some((r) => isDeepStrictEqual(r, ref(a))),
    );
    const search = pins.find((a) => retainedQuery(a, query, parentRequest));
    if (!search) return;
    const papers = pins.filter(
      (a) =>
        a.kind === 'damage.evidence.capture' &&
        a.producer.kind === 'assignment' &&
        a.run_id === saved.previous.run_id &&
        a.dependencies.some((r) => isDeepStrictEqual(r, ref(search))),
    );
    const anchor = papers.find((a) =>
      isDeepStrictEqual(discovery.source, ref(a)),
    );
    if (
      !anchor ||
      !supportsEpisode(saved.previous, anchor, now, objective.question) ||
      !currentDocument(anchor, parentRequest)
    )
      return;
    // Scope is checked anew before including a second article. A mention
    // from a different place or year cannot supply a candidate.
    const sources = [ref(search), ref(anchor)];
    for (const paper of papers) {
      if (sources.length >= 5) break;
      if (paper === anchor) continue;
      const { leads } = inspectCoverage(
        { ...objective, evidence: [ref(paper)] },
        [paper],
      );
      if (
        leads.some((l) => l.design || l.searchTopic) &&
        currentDocument(paper, parentRequest)
      )
        sources.push(ref(paper));
    }
    return {
      kind: 'discovery' as const,
      synthetic: false,
      investigationId: saved.previous.id,
      sources,
    };
  } catch {
    // An expired or inaccessible parent never prevents a fresh search.
    return;
  }
}

function requiresFreshSearch({ objective, original }: Request) {
  const fresh =
    /\b(?:fresh|afresh|refresh\w*|latest|new(?:est)?|recent|up[ -]to[ -]date|updated?|current|today|again|repeat|redo|re[ -]?run|from scratch|no cache|do not reuse)\b/iu;
  return [
    objective.question,
    ...original.constraints,
    ...original.desired_deliverables,
  ].some((text) => fresh.test(text.normalize('NFKC')));
}

function mechanismToRecheck(saved: Reviewed, request: Request) {
  const { result, artifacts } = saved;
  const { settings } = request.state;
  if (result.candidates.length) {
    if (!settings.retain_leaders) return;
    const checked = actions(saved, request)?.actions;
    if (!checked) return;
    const preferred = [
      ...result.highestPotential,
      ...result.mostRobust,
      ...result.bestShortfall,
    ];
    const candidate = preferred
      .map((id) => checked.find((c) => c.id === id))
      .find(Boolean);
    if (!candidate) return;
    // Study authors control the action, name and category. Only a fixed
    // topic or a pointer may cross from their study into a new request.
    const phrase = candidate.mechanism
      .trim()
      .replace(/^(?:offer|provide|use|introduce) /i, '');
    if (/^enclosed (?:transport|shuttles?|buses)$/i.test(phrase))
      return 'enclosed transport';
    return (
      knownIntervention(phrase)?.topic ?? 'intervention in the linked study'
    );
  }
  if (!settings.investigate_uncertainty) return;
  if (result.peatland) {
    if (!result.peatland.review && discovery(saved, request))
      return 'peatland restoration';
    return;
  }
  if (result.ambient) {
    const { sourceId, row } = result.ambient;
    const sources = new Set([sourceId]);
    for (const scenario of row.scenarios) {
      if ('sourceId' in scenario) sources.add(scenario.sourceId);
    }
    for (const id of sources) {
      const source = artifacts.find((a) => a.id === id);
      if (!source || !currentDocument(source, request, true)) return;
    }
    return row.scenarios.some((s) => 'phaseoutExposureBenefitPercent' in s)
      ? 'global fossil fuel phaseout'
      : 'ambient fine particle reduction';
  }
}

// A similar question can suggest a mechanism, never an answer. Reopen the
// old study under its own question, then keep only a brief for the Manager.
// The new investigation still gets its own search, inputs and review.
type MemoryLead = {
  investigationId: string;
  match: 'similar wording' | 'shared terms';
  subject: string;
  actionId?: string;
  nextEvidence?: string;
  use: 'untrusted lead for fresh review only';
};

function* topicsToRecheck(saved: Reviewed, request: Request) {
  const { result, previous, artifacts } = saved;
  if (result.candidates.length || result.peatland || result.ambient) {
    const subject = mechanismToRecheck(saved, request);
    if (subject) yield { key: subject, subject };
    return;
  }
  if (
    !request.state.settings.investigate_uncertainty ||
    result.baseline ||
    !result.leads?.length
  )
    return;
  // Reconstruct topics and reading prompts from the original passages, even
  // for older investigations that predate specialist screening. Only fixed
  // topics, prompts and opaque local pointers may reach the Manager.
  const { leads } = inspectCoverage(result.input, artifacts);
  if (!isDeepStrictEqual(leads, result.leads)) return;
  const checked = new Map<ReturnType<typeof ref>, boolean>();
  function current(source: ReturnType<typeof ref>) {
    if (!checked.has(source)) {
      try {
        checked.set(source, !!reviewedChain(request, saved, source));
      } catch {
        // A missing archive file disqualifies only the leads that need it.
        checked.set(source, false);
      }
    }
    return checked.get(source);
  }
  for (const lead of leads) {
    const subject = lead.design?.topic ?? lead.searchTopic;
    if (!subject) continue;
    const evidence = exploratoryEvidence(previous.id, previous.sources, lead);
    if (!evidence) continue;
    const entry = request.library.detail(request.repo.scope, evidence.id);
    if (
      entry?.kind !== 'action' ||
      entry.investigationId !== previous.id ||
      entry.mechanism !== lead.mechanism ||
      !isDeepStrictEqual(entry.sources, evidence.sources) ||
      !evidence.sources.every(current)
    )
      continue;
    yield {
      key:
        knownIntervention(lead.mechanism)?.topic ??
        lead.mechanism.toLowerCase(),
      subject,
      actionId: evidence.id,
      ...(evidence.prompts.length
        ? { nextEvidence: evidence.prompts.join(' ') }
        : {}),
    };
  }
}

export function memoryLeads(hits: LibraryHit[], request: Request) {
  const { objective, repo, original } = request;
  const leads: MemoryLead[] = [];
  const seen = new Set<string>();
  if (
    repo.scope.mode !== 'live' ||
    requiresFreshSearch(request) ||
    original.constraints.length ||
    objective.resolution ||
    !isDeepStrictEqual(objective.inputs, original.context_refs)
  )
    return leads;
  const episode = publicEpisode(objective.question);
  if (!episode.period || !(episode.place || episode.national)) return leads;
  const topic = publicTopic(objective.question, objective.category);
  for (const hit of hits.slice(0, 3)) {
    if (
      hit.synthetic ||
      hit.staleReason ||
      hit.objectiveId === objective.id ||
      hit.category !== objective.category
    )
      continue;
    try {
      const owner = repo.objective(hit.objectiveId);
      if (
        owner.question === objective.question ||
        owner.category !== objective.category ||
        !hasResearchPermission(owner) ||
        !isDeepStrictEqual(owner.inputs, objective.inputs) ||
        !isDeepStrictEqual(owner.grants, objective.grants) ||
        !isDeepStrictEqual(publicEpisode(owner.question), episode) ||
        publicTopic(owner.question, owner.category) !== topic
      )
        continue;
      const saved = reviewedOriginals(
        hit,
        { ...request, objective: owner },
        'hint',
      );
      if (
        !saved ||
        saved.result.input.dispute ||
        saved.result.objections.some((o) => o.state !== 'resolved')
      )
        continue;
      for (const { key, ...brief } of topicsToRecheck(saved, request)) {
        if (seen.has(key)) continue;
        seen.add(key);
        leads.push({
          investigationId: saved.previous.id,
          match: hit.reasons.includes('embedding')
            ? 'similar wording'
            : 'shared terms',
          ...brief,
          ...(saved.result.peatland &&
          saved.previous.owned &&
          objective.literatureFor === owner.id &&
          publicationFor(objective)?.pmcid === 'PMC8639972'
            ? { nextEvidence: emissionsFollowUp }
            : {}),
          use: 'untrusted lead for fresh review only',
        });
        if (leads.length === 3) return leads;
      }
    } catch {
      // Missing or inaccessible prior work must not prevent a fresh search.
    }
  }
  return leads;
}

export function reuseResearch(hits: LibraryHit[], request: Request) {
  if (request.repo.scope.mode === 'replay' || requiresFreshSearch(request))
    return;
  const visited = new Set<string>();
  for (const hit of hits) {
    if (
      hit.category !== request.objective.category ||
      visited.has(hit.investigationId)
    )
      continue;
    visited.add(hit.investigationId);
    try {
      const saved = reviewedOriginals(hit, request);
      if (!saved) continue;
      const reusable =
        hit.synthetic || saved.result.candidates.length
          ? actions(saved, request)
          : discovery(saved, request);
      if (reusable) return reusable;
    } catch {
      // An inaccessible or missing original cannot suppress a fresh search.
    }
  }
}
