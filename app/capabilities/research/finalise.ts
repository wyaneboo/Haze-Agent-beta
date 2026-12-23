import { isDeepStrictEqual } from 'node:util';
import type { TaskRecord } from '../../contracts/tasks.js';
import {
  incompleteAssessment,
  researchFailure,
} from '../../contracts/research-failure.js';
import type { Artifact, ArtifactRef } from '../../contracts/artifacts.js';
import type { TaskRuntimeExtensionHost } from '../../orchestration/ports.js';
import { contractHash } from '../../contracts/json.js';
import { verifyResearch, type ResearchAssessment } from './assessment.js';
import { captureFingerprint, captureId } from './capture.js';
import type { ResearchLibrary, LibraryEntry } from './library.js';
import { exploratoryEvidence } from './library/exploratory.js';
import { planSummaries } from './library/plan-summary.js';
import { publishedScenarios } from './library/published.js';
import { emissionsFollowUp } from './publications.js';
import { hasResearchPermission, iso, publicResearchQuery } from './policy.js';
import { discoveredEpisodes } from './discovery.js';
import { episodeOriginals } from './library/reuse.js';
import { original } from './assessment/materials.js';
import { recordCataloguePage } from './catalogue-pages.js';
import { replayScreening } from './assessment/screening.js';
import { disciplines } from './assessment/panel.js';
import {
  regionalRetry,
  deferTopic,
  pendingTopic,
  deferredSearchResult,
  regionalCapture,
  emptyTopic,
} from './assessment/regional.js';
import {
  hasPublicationSupport,
  objectiveFor,
  scheduleNext,
  triggerCode,
} from './scheduler.js';
import {
  advanceResolution,
  expireResolution,
  participationFollowUp,
  preservesDissent,
  resolutionExpired,
} from './resolution.js';
import { matchesResearchInput } from './specialists.js';
import { sameEvidenceRef } from '../damage-evidence-review/science.js';
import { inspectOriginals, interventionQuery } from './assessment/retrieval.js';
import { webSearchCaptureSchema } from '../../contracts/web-search.js';
import type {
  Investigation,
  Objective,
  Researcher,
  ResearchRepository,
} from './repository.js';

const ref = ({ id, version, sha256 }: Artifact): ArtifactRef => ({
  id,
  version,
  sha256,
});
export function attemptsFor(host: TaskRuntimeExtensionHost, task: TaskRecord) {
  return host.store
    .attempts(task.id, task.identity)
    .filter((r) => r.run_id === task.current_run_id);
}
/** Keep the provider warning visible until an actual receipt arrives. */
export function refreshRemote(
  item: Investigation,
  attempts: ReturnType<typeof attemptsFor>,
  includeStarted: boolean,
) {
  const pending = attempts.filter(
    (a) => a.status === 'unknown' || (includeStarted && a.status === 'started'),
  );
  item.remote_pending = pending.length > 0;
  const recovery = item.remote_recovery;
  if (recovery)
    recovery.blocked = pending.some(
      (a) =>
        a.status === 'started' ||
        (recovery.replacement
          ? !recovery.replacement.attempt_ids.includes(a.id)
          : a.generation >= recovery.generation),
    );
}
export function refreshActivities(item: Investigation, task: TaskRecord) {
  const prefix = 'research.domain.';
  item.activities = task.assignments
    .filter((a) => a.run_id === item.run_id)
    .map(({ id, revision, role, status, definition_id }) => {
      const activity = { id, revision, role, status };
      if (role !== 'EvidenceCritic' || !definition_id.startsWith(prefix))
        return activity;
      const discipline = definition_id.slice(prefix.length);
      return Object.hasOwn(disciplines, discipline)
        ? { ...activity, discipline }
        : activity;
    });
  item.status = task.status;
}
function verified(
  task: TaskRecord,
  artifact: Artifact,
  originals: readonly Artifact[],
) {
  const producer = task.assignments.find(
    (a) => a.id === artifact.assignment_id,
  );
  if (
    artifact.kind !== 'research.assessment' ||
    artifact.producer.kind !== 'assignment' ||
    artifact.run_id !== task.current_run_id ||
    !producer ||
    producer.status !== 'completed' ||
    producer.definition_id !== 'research.review' ||
    producer.role !== 'EvidenceCritic' ||
    producer.revision !== artifact.assignment_revision ||
    !producer.outputs.some(
      (r) =>
        r.id === artifact.id &&
        r.sha256 === artifact.sha256 &&
        r.version === artifact.version,
    )
  )
    return null;
  const body = artifact.content;
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !('assessment' in body)
  )
    return null;
  // Only the registered deterministic review assignment can issue this product.
  const result = body.assessment as unknown as ResearchAssessment;
  if (
    !result ||
    result.version !== 1 ||
    !matchesResearchInput(task, result) ||
    (result.screening && !replayScreening(result, originals, task, artifact)) ||
    result.synthetic !== (task.mode === 'fixture') ||
    (!result.synthetic &&
      result.baseline &&
      !verifyResearch(result, result.input.evidenceFingerprint, originals)) ||
    ((result.ambient || result.peatland) &&
      !verifyResearch(result, result.input.evidenceFingerprint, originals)) ||
    result.scientificallyQualified !== false
  )
    return null;
  return result;
}
function storeSummary(
  library: ResearchLibrary,
  repo: ResearchRepository,
  item: Investigation,
  task: TaskRecord,
) {
  const objective = repo.objective(item.objective_id);
  const result = item.assessment;
  const summary: LibraryEntry = {
    objectiveId: objective.id,
    investigationId: item.id,
    objectiveRevision: item.objective_revision,
    ...(item.predecessor ? { parentId: item.predecessor } : {}),
    origin: objective.origin,
    status: item.status,
    summary: item.summary,
    category: objective.category,
    endpoint: objective.category,
    synthetic: task.mode === 'fixture',
    createdAt: item.finished_at!,
    ...(item.valid_until ? { validUntilMs: Date.parse(item.valid_until) } : {}),
    sources: item.sources.slice(0, 24),
    staleReason: item.current ? null : 'No current reviewed assessment',
    nextEvidence: [
      ...(item.current &&
      task.mode === 'live' &&
      result?.peatland &&
      !result.synthetic
        ? [emissionsFollowUp]
        : []),
      ...item.gaps,
    ]
      .slice(0, 6)
      .map((msg) => msg.slice(0, 240)),
    constraints: task.original_request.constraints.slice(0, 3),
    ...(result
      ? {
          caseCount: result.candidates.some((c) => c.cases.length)
            ? result.caseCount
            : 0,
          target: result.targetPercent,
          unit: result.unit,
          verification: [result.status],
          ...(result.baseline ? { baseline: result.baseline } : {}),
          objections: result.objections.map((o) => o.reason).slice(0, 6),
          ...(result.account && result.baseline
            ? {
                geography: result.account.geography,
                episode: result.account.period,
                population: result.account.population,
              }
            : {}),
        }
      : {}),
  };
  library.finalise(repo.scope, summary, item.sources);
  if (!result) return;
  for (const lead of result.leads ?? []) {
    if (!lead.question || !lead.needed) continue;
    const evidence = exploratoryEvidence(item.id, item.sources, lead);
    if (!evidence) continue;
    library.finalise(
      repo.scope,
      {
        ...summary,
        id: evidence.id,
        version: 1,
        kind: 'action',
        intervention: lead.mechanism,
        mechanism: lead.mechanism,
        status: 'gap',
        caseCount: 0,
        verification: ['exploratory'],
        sources: evidence.sources,
        nextEvidence: [...new Set([...evidence.prompts, ...lead.needed])],
        ...(lead.design
          ? {
              geography: lead.design.scope,
              episode: lead.design.start + ' to ' + lead.design.end,
            }
          : {}),
        summary:
          'Exploratory only. ' +
          lead.question +
          ' ' +
          (lead.design ? lead.design.action + ' ' : '') +
          lead.locator.slice(0, 200),
      },
      item.sources,
    );
  }
  for (const candidate of [...result.previousProposals, ...result.candidates]) {
    const objections = result.objections.filter(
      (o) => o.candidate === candidate.id && o.claim === candidate.claim,
    );
    const held =
      !candidate.independentlyChecked ||
      objections.some((o) => o.state !== 'resolved');
    const status = held
      ? 'held'
      : candidate.centralMet
        ? 'provisional'
        : 'shortfall';
    const entry = {
      ...summary,
      status,
      verification: [status],
      objections: objections.map((o) => o.reason),
      nextEvidence: candidate.gaps,
      staleReason: result.previousProposals.includes(candidate)
        ? 'Superseded proposal'
        : (summary.staleReason ?? null),
      id: item.id + '/' + candidate.id,
      version: candidate.version,
      kind: 'action' as const,
      intervention: candidate.name,
      mechanism: candidate.action,
      ...(candidate.avoided !== null
        ? {
            projectedResult: candidate.avoided + ' ' + result.unit + ' avoided',
          }
        : {}),
      passCount: candidate.passes,
      summary: (
        status +
        ' · ' +
        candidate.name +
        ' · ' +
        candidate.action +
        ' · ' +
        item.summary
      ).slice(0, 800),
    };
    library.finalise(repo.scope, entry, item.sources);
  }
  for (const row of [
    ...planSummaries(summary, item, task),
    ...publishedScenarios(summary, item),
  ])
    library.finalise(repo.scope, row, item.sources);
}

export function spent(
  item: Investigation,
  task: TaskRecord,
  attempts: ReturnType<typeof attemptsFor>,
) {
  const run = task.runs.find((r) => r.id === item.run_id)!;
  return {
    model_calls: run.usage.model_calls,
    tool_calls: run.usage.tool_calls,
    searches: attempts.filter(
      (a) =>
        a.kind === 'tool' &&
        a.details &&
        typeof a.details === 'object' &&
        !Array.isArray(a.details) &&
        a.details.tool === 'haze-web-search',
    ).length,
  };
}

export function withdrawCurrent(
  library: ResearchLibrary,
  repo: ResearchRepository,
  objectiveId: string,
  reason: string,
) {
  for (const item of repo.currentForObjective(objectiveId)) {
    library.withdraw(repo.scope, item.id, reason);
    item.current = false;
    item.gaps = [...new Set([...item.gaps, reason])];
    repo.saveAttempt(item);
  }
}

// Only remember actual searches from this run. A cached capture, draft
// proposal or search snippet cannot push another option out of the queue.
function searchedTopic(
  task: TaskRecord,
  artifacts: Artifact[],
  assessment: ResearchAssessment,
) {
  for (const record of artifacts) {
    if (
      record.kind !== 'websearch.capture' ||
      record.task_id !== task.id ||
      record.run_id !== task.current_run_id ||
      record.producer.kind !== 'assignment' ||
      record.evidence_origin !== 'external_source' ||
      record.dependencies.length !== 1 ||
      contractHash(record.content) !== record.sha256
    )
      continue;
    const saved = webSearchCaptureSchema.safeParse(record.content).data;
    if (
      !saved ||
      saved.mode !== 'live' ||
      saved.evidence_origin !== 'external_source'
    )
      continue;
    // A later evaluation may replace the tentative lead with a stronger
    // design. Reconstruct what the exact initiating paper supported then.
    const source = artifacts.find((a) =>
      sameEvidenceRef(a, record.dependencies[0]!),
    );
    if (
      !source ||
      source.kind !== 'damage.evidence.capture' ||
      source.producer.kind !== 'assignment'
    )
      continue;
    for (const lead of inspectOriginals(assessment.input, [source]).leads) {
      const topic = lead.design?.topic ?? lead.searchTopic;
      if (
        topic &&
        saved.query === interventionQuery(assessment.input, topic).query
      )
        return { topic: contractHash(topic), name: topic, saved };
    }
  }
}

function linkEpisodes(
  host: TaskRuntimeExtensionHost,
  library: ResearchLibrary,
  repo: ResearchRepository,
  state: Researcher,
  parent: Objective,
  item: Investigation,
  artifacts: Artifact[],
  now: number,
  literatureOnly: boolean,
) {
  const existing = new Map(
    repo
      .ongoing()
      .filter((o) => o.category === item.category)
      .map((o) => [o.question, o]),
  );
  let created = false;
  for (const { question, discovery, rawHash } of discoveredEpisodes(
    item,
    artifacts,
    now,
  )) {
    const child = existing.get(question);
    if (!child) {
      if (created) continue;
      repo.saveObjective({
        ...objectiveFor(question, item.category, now, 'autonomous'),
        grants: [...parent.grants],
        discovery,
        ...(rawHash ? { pendingEpisode: rawHash, episodeDigests: [] } : {}),
        trigger_code: 'literature',
        reason: 'Check a historical episode identified by a new source.',
      });
      created = true;
      continue;
    }
    // A new publication can address a gap without superseding any earlier
    // source. Preserve the existing investigation until a successor passes.
    if (
      !state.settings.auto_reassess ||
      !rawHash ||
      child.origin !== 'autonomous' ||
      child.discovery?.objective_id !== parent.id ||
      !child.next_due ||
      child.interrupted ||
      child.resolution ||
      !Object.hasOwn(state.settings.cadence, triggerCode(child))
    )
      continue;
    const previous =
      child.investigation_id && repo.attempt(child.investigation_id);
    if (
      previous &&
      (!previous.finished_at ||
        previous.remote_pending ||
        previous.objective_revision !== child.revision)
    )
      continue;
    let seen = child.episodeDigests ?? [];
    if (
      !child.episodeDigests &&
      previous &&
      previous.assessment?.input.evidence?.some((r) =>
        sameEvidenceRef(r, child.discovery!.source),
      )
    ) {
      // Older objectives only retained a source reference. Count it only
      // when a completed assessment actually pinned that paper.
      try {
        const old = original(
          host.readArtifact(child.discovery.source, {
            principal: repo.scope.principal,
            workspace: repo.scope.workspace,
          }),
        );
        seen = old ? [old.raw_sha256] : [];
      } catch {
        continue;
      }
    }
    const same = (child.pendingEpisode ?? seen[0]) === rawHash;
    const due = Date.parse(child.next_due) <= now;
    if (
      !same &&
      (child.pendingEpisode ||
        seen.includes(rawHash) ||
        (due && triggerCode(child) !== 'literature'))
    )
      continue;
    // Use the same scope, provenance, permission and freshness checks as
    // dispatch, which will check again even if the budget defers the task.
    const request = episodeOriginals({
      host,
      library,
      repo,
      state,
      now,
      objective: { ...child, discovery },
      search: {
        query: publicResearchQuery(question, item.category),
        ...(literatureOnly ? { catalog: 'europepmc' as const } : {}),
      },
    });
    if (!request) continue;
    child.discovery = discovery;
    // A rerun retires the old parent investigation. Repoint identical
    // bytes to the current source without waking or delaying the episode.
    child.episodeDigests = seen;
    if (!same) child.pendingEpisode = rawHash;
    if (!same && !due) {
      child.trigger_code = 'literature';
      child.reason = 'Review a new original for this historical episode.';
      child.schedule.literature = child.next_due = iso(now);
    }
    repo.saveObjective(child);
  }
}

export function finalise(
  host: TaskRuntimeExtensionHost,
  library: ResearchLibrary,
  repo: ResearchRepository,
  state: Researcher,
  item: Investigation,
  task: TaskRecord,
  now: number,
  literatureOnly = false,
) {
  if (item.finished_at) return;
  const objective = repo.objective(item.objective_id);
  refreshActivities(item, task);
  const expired = resolutionExpired(item.resolution, now);
  if (expired && item.resolution)
    item.resolution = expireResolution(item.resolution);
  const attempts = host.store
    .attempts(task.id, task.identity)
    .filter((a) => a.run_id === item.run_id);
  item.charged = spent(item, task, attempts);
  refreshRemote(item, attempts, true);
  item.finished_at = iso(now);
  const artifacts: Artifact[] = [];
  let complete = true;
  for (const entry of task.artifacts.filter(
    (a) => a.current && a.objective_revision === item.task_revision,
  )) {
    try {
      const artifact = host.readArtifact(entry.artifact, task.identity);
      if (artifact.kind === 'assignment.summary') continue;
      if (
        artifact.required_tools.some((t) => !task.permissions.tools.includes(t))
      )
        complete = false;
      artifacts.push(artifact);
    } catch {
      complete = false;
    }
  }
  item.sources = artifacts.map(ref);
  const assessment =
    artifacts
      .map((a) => verified(task, a, artifacts))
      .find((a) => a !== null) ?? null;
  item.assessment = assessment;
  if (assessment?.historical)
    item.valid_until = assessment.historical.expiresAt;
  if (assessment?.peatland?.review?.state === 'recorded')
    item.valid_until = assessment.peatland.review.expiresAt;
  if (assessment?.coverage?.articleComparison)
    item.valid_until = assessment.coverage.articleComparison.expiresAt;
  const scientificReviewCurrent =
    item.valid_until === undefined || Date.parse(item.valid_until) > now;
  const prior = item.resolution;
  const retained =
    !prior ||
    (!!assessment &&
      isDeepStrictEqual(assessment.input.dispute, prior.dispute) &&
      assessment.rounds <= prior.objectionRounds &&
      preservesDissent(prior.dispute, assessment, now));
  const eligible =
    scientificReviewCurrent &&
    !expired &&
    retained &&
    (!item.owned ||
      (item.generation === state.generation && state.state !== 'stopped')) &&
    task.current_run_id === item.run_id &&
    task.objective_revision === item.task_revision &&
    objective.revision === item.objective_revision &&
    objective.investigation_id === item.id &&
    hasPublicationSupport(repo, objective, now) &&
    complete &&
    task.result?.currency !== 'stale';
  item.current = eligible && task.status === 'completed' && !!assessment;
  if (item.current && assessment) {
    const focus =
      item.owned && !prior && assessment.panel && assessment.objections.length
        ? participationFollowUp(
            assessment,
            objective,
            repo.currentForObjective(objective.id)[0]?.assessment,
          )
        : undefined;
    const resolution = advanceResolution(
      item.id,
      assessment,
      prior,
      now,
      focus,
    );
    if (resolution) {
      if (
        resolution.status === 'pending' &&
        (!objective.ongoing ||
          !state.settings.investigate_uncertainty ||
          item.remote_pending)
      )
        resolution.status = 'no_progress';
      item.resolution = resolution;
    }
  } else if (prior && !expired && state.generation === item.generation)
    prior.status = 'no_progress';
  item.status =
    task.status === 'completed' ? (assessment?.status ?? 'gap') : task.status;
  const failure = researchFailure(task.status, task.error);
  if (failure) item.failure = failure;
  item.gaps = [
    ...new Set([
      ...(assessment?.gaps ?? []),
      ...(task.result?.next_requirements ?? []),
      ...(!scientificReviewCurrent
        ? ['The scientific review has expired. Renew it before reuse.']
        : []),
      ...(expired
        ? [
            'The shared objection deadline elapsed. Outstanding objections remain on hold.',
          ]
        : []),
      ...(!retained && assessment
        ? [
            'The review did not preserve the original objections and required checks.',
          ]
        : []),
      ...(!assessment && !failure ? [incompleteAssessment] : []),
      ...(!eligible
        ? [
            'An input, permission or objective revision changed. This result is historical.',
          ]
        : []),
    ]),
  ];
  const article = assessment?.coverage?.articleComparison;
  const explanation = article
    ? 'Submitted article review · ' +
      article.verdict +
      ' · ' +
      article.intervention +
      (article.avoided === undefined
        ? '. No difference calculated.'
        : '. Conditional difference ' +
          article.avoided +
          ' ' +
          article.measure.replaceAll('_', ' ') +
          ' (usual minus intervention).') +
      ' Reviewer identity unverified. No ranking.'
    : assessment?.peatland
      ? 'Malaysia · 2015 haze · prior peatland restoration · approximately USD ' +
        assessment.peatland.avoidedUSD / 1e6 +
        ' million avoided in modeled health losses. Health Facts ' +
        assessment.peatland.edition +
        ' · USD ' +
        assessment.peatland.perResidentUSD.avoided +
        ' per resident. ' +
        (assessment.peatland.review
          ? assessment.gaps[0]
          : 'Expert review pending.')
      : assessment?.ambient
        ? assessment.ambient.scope +
          ' · ' +
          assessment.ambient.row.scenarios.length +
          ' conditional exposure scenarios. No operational effect established.'
        : assessment?.baseline
          ? 'Baseline ' +
            assessment.baseline +
            ' ' +
            assessment.unit +
            (assessment.candidates.some((c) => c.cases.length)
              ? '. ' +
                assessment.caseCount +
                ' configured cases per comparison.'
              : '. No matched cases were simulated.')
          : (item.gaps[0] ?? 'No matched result.');
  item.summary = (
    (task.mode === 'fixture' ? 'Synthetic exercise · ' : '') +
    objective.question.slice(0, 340) +
    ' — ' +
    (item.skipped_by_operator
      ? 'Skipped by the operator while the Manager was waiting with no pending work.'
      : (failure?.message ?? explanation))
  ).slice(0, 900);
  if (!item.current && task.status === 'completed' && !eligible)
    item.status = 'superseded';
  storeSummary(library, repo, item, task);
  if (!library.isCurrent(repo.scope, item.id)) item.current = false;
  // Retire the previous result only once the successor and its support have
  // passed the checks above, in the same transaction as this publication.
  if (item.current)
    withdrawCurrent(
      library,
      repo,
      objective.id,
      'Replaced by a reviewed successor.',
    );
  repo.saveAttempt(item);
  if (item.current)
    for (const artifact of artifacts) {
      if (
        artifact.kind !== 'damage.evidence.capture' ||
        artifact.producer.kind === 'user'
      )
        continue;
      const id = captureId(artifact);
      if (id) repo.recordSupport(item.id, id, ref(artifact));
    }
  if (
    item.current &&
    item.owned &&
    !item.remote_pending &&
    state.state === 'running' &&
    repo.scope.mode === 'live' &&
    objective.origin === 'autonomous' &&
    !objective.discovery &&
    !objective.literatureFor &&
    hasResearchPermission(objective) &&
    state.settings.categories.some(
      (c) => c.id === item.category && c.enabled && c.weight > 0,
    )
  ) {
    linkEpisodes(
      host,
      library,
      repo,
      state,
      objective,
      item,
      artifacts,
      now,
      literatureOnly,
    );
  }
  if (objective.investigation_id === item.id) {
    // Reservation, queueing and dispatch do not establish that the paper
    // reached review. A stale handoff can fall back to a different lookup.
    const pending = objective.pendingEpisode;
    if (pending) {
      delete objective.pendingEpisode;
      if (
        item.current &&
        !item.remote_pending &&
        artifacts.some(
          (a) =>
            a.producer.kind === 'assignment' &&
            assessment?.input.evidence?.some((r) => sameEvidenceRef(r, a)) &&
            original(a)?.raw_sha256 === pending,
        )
      ) {
        objective.episodeDigests = [
          pending,
          ...(objective.episodeDigests ?? []).filter(
            (hash) => hash !== pending,
          ),
        ].slice(0, 24);
      }
    }
    const fingerprint = captureFingerprint(artifacts);
    const changed =
      item.current &&
      objective.fingerprint !== null &&
      objective.fingerprint !== fingerprint;
    objective.updated_at = item.finished_at;
    objective.status = item.status;
    if (
      objective.revision === item.objective_revision &&
      (!item.owned || state.generation === item.generation)
    ) {
      objective.unchanged = changed ? 0 : objective.unchanged + 1;
      if (item.current) objective.fingerprint = fingerprint;
      if (item.current && assessment && task.mode === 'live') {
        if (literatureOnly)
          recordCataloguePage(objective, item, task, artifacts);
        const retry = regionalRetry(objective, now);
        if (
          retry &&
          artifacts.some(
            (a) =>
              a.run_id === task.current_run_id &&
              a.task_id === task.id &&
              task.assignments.some(
                (assignment) =>
                  assignment.id === a.assignment_id &&
                  assignment.definition_id === 'research.literature' &&
                  assignment.status === 'completed' &&
                  assignment.outputs.some((ref) => sameEvidenceRef(ref, a)),
              ) &&
              regionalCapture(a, retry),
          )
        )
          delete objective.regionalRetry;
        const pending = pendingTopic(objective);
        let searched = searchedTopic(task, artifacts, assessment);
        if (pending && item.owned) {
          const query = interventionQuery(objective, pending).query;
          const receipt = artifacts.find(
            (a) =>
              a.kind === 'websearch.capture' &&
              a.task_id === task.id &&
              a.run_id === task.current_run_id &&
              a.evidence_origin === 'external_source' &&
              a.producer.kind === 'assignment' &&
              contractHash(a.content) === a.sha256 &&
              task.assignments.some(
                (step) =>
                  step.id === a.assignment_id &&
                  step.status === 'completed' &&
                  [
                    'research.literature',
                    'damage-evidence-research.discover',
                  ].includes(step.definition_id) &&
                  step.outputs.some((ref) => sameEvidenceRef(ref, a)),
              ) &&
              webSearchCaptureSchema.safeParse(a.content).data?.query === query,
          );
          if (receipt) {
            delete objective.deferredTopic;
            searched ??= {
              topic: contractHash(pending),
              name: pending,
              saved: webSearchCaptureSchema.parse(receipt.content),
            };
          }
        }
        // Only the controlled, reviewed acquisition can request a follow-up.
        // A previous query, document or numerical claim never grants a search.
        if (item.owned && !pending && item.reserved.searches === 1) {
          const skipped = assessment.history.find(
            (h) => h.result === deferredSearchResult,
          );
          const source =
            skipped &&
            artifacts.find(
              (a) =>
                a.id === skipped.sources[0] &&
                a.producer.kind === 'assignment' &&
                a.kind === 'damage.evidence.capture',
            );
          if (source)
            for (const lead of inspectOriginals(assessment.input, [source])
              .leads) {
              const name = lead.design?.topic ?? lead.searchTopic;
              if (
                !name ||
                skipped.action !== 'Look for independent evaluations of ' + name
              )
                continue;
              const hash = deferTopic(objective, name);
              if (hash) objective.deferredTopic = hash;
            }
        }
        if (searched) {
          const { topic, name, saved } = searched;
          const pending = emptyTopic(objective, name, saved, now);
          if (pending && !regionalRetry(objective, now))
            objective.regionalRetry = pending;
          objective.recentTopics = [
            topic,
            ...(objective.recentTopics ?? []).filter((t) => t !== topic),
          ].slice(0, 24);
        }
      }
      delete objective.resolution;
      if (objective.ongoing) {
        scheduleNext(
          objective,
          state.settings,
          now,
          changed,
          item.trigger_code,
          literatureOnly,
        );
        if (item.current && item.resolution?.status === 'pending') {
          objective.resolution = item.resolution;
          objective.trigger_code = 'resolution';
          objective.reason =
            'Resolve an outstanding objection through ' +
            item.resolution.activity;
          objective.next_due = iso(now);
        }
      } else
        objective.reason =
          failure?.message ?? item.gaps[0] ?? 'Investigation concluded';
    }
    repo.saveObjective(objective);
  }
  state.last_activity = item.finished_at;
}
