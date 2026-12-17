import type { TaskRecord } from '../../contracts/tasks.js';
import type { Artifact, ArtifactRef } from '../../contracts/artifacts.js';
import type { TaskRuntimeExtensionHost } from '../../orchestration/ports.js';
import { contractHash } from '../../contracts/json.js';
import type { ResearchAssessment } from './assessment.js';
import type { ResearchLibrary, LibraryEntry } from './library.js';
import { iso } from './policy.js';
import { scheduleNext } from './scheduler.js';
import { matchesResearchInput } from './specialists.js';
import type {
  Investigation,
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
export function refreshActivities(item: Investigation, task: TaskRecord) {
  item.activities = task.assignments
    .filter((a) => a.run_id === item.run_id)
    .map(({ id, revision, role, status }) => ({ id, revision, role, status }));
  item.status = task.status;
}
function verified(task: TaskRecord, artifact: Artifact) {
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
    result.synthetic !== (task.mode === 'fixture') ||
    (!result.synthetic && result.status !== 'gap') ||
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
    sources: item.sources.slice(0, 24),
    staleReason: item.current ? null : 'No current reviewed assessment',
    nextEvidence: item.gaps.slice(0, 6).map((msg) => msg.slice(0, 240)),
    constraints: task.original_request.constraints.slice(0, 3),
    ...(result
      ? {
          caseCount: result.caseCount,
          target: result.targetPercent,
          unit: result.unit,
          verification: [result.status],
          ...(result.baseline ? { baseline: result.baseline } : {}),
          objections: result.objections.map((o) => o.reason).slice(0, 6),
          ...(result.synthetic && result.baseline
            ? {
                geography: 'Klang',
                episode: '2019-09',
                population: 'working adults',
              }
            : {}),
        }
      : {}),
  };
  library.finalise(repo.scope, summary, item.sources);
  if (!result) return;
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
  if (result.manifest)
    library.finalise(
      repo.scope,
      { ...summary, id: item.id + '/simulation', kind: 'simulation' },
      item.sources,
    );
  if (result.highestPotential.length || result.mostRobust.length)
    library.finalise(
      repo.scope,
      { ...summary, id: item.id + '/plan', kind: 'plan' },
      item.sources,
    );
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

export function finalise(
  host: TaskRuntimeExtensionHost,
  library: ResearchLibrary,
  repo: ResearchRepository,
  state: Researcher,
  item: Investigation,
  task: TaskRecord,
  now: number,
) {
  if (item.finished_at) return;
  const objective = repo.objective(item.objective_id);
  refreshActivities(item, task);
  const attempts = host.store
    .attempts(task.id, task.identity)
    .filter((a) => a.run_id === item.run_id);
  item.charged = spent(item, task, attempts);
  item.remote_pending = attempts.some(
    (a) => a.status === 'unknown' || a.status === 'started',
  );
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
    artifacts.map((a) => verified(task, a)).find((a) => a !== null) ?? null;
  item.assessment = assessment;
  const eligible =
    (!item.owned ||
      (item.generation === state.generation && state.state !== 'stopped')) &&
    task.current_run_id === item.run_id &&
    task.objective_revision === item.task_revision &&
    objective.revision === item.objective_revision &&
    objective.investigation_id === item.id &&
    complete &&
    task.result?.currency !== 'stale';
  item.current = eligible && task.status === 'completed' && !!assessment;
  item.status =
    task.status === 'completed' ? (assessment?.status ?? 'gap') : task.status;
  item.gaps = [
    ...new Set([
      ...(assessment?.gaps ?? []),
      ...(task.result?.next_requirements ?? []),
      ...(task.error ? [task.error.message] : []),
      ...(!assessment
        ? [
            'The exact assessment and independent review were not both completed.',
          ]
        : []),
      ...(!eligible
        ? [
            'An input, permission or objective revision changed. This result is historical.',
          ]
        : []),
    ]),
  ];
  const explanation = assessment?.baseline
    ? 'Baseline ' +
      assessment.baseline +
      ' ' +
      assessment.unit +
      '. ' +
      assessment.caseCount +
      ' matched cases.'
    : (item.gaps[0] ?? 'No matched result.');
  item.summary = (
    (task.mode === 'fixture' ? 'Synthetic exercise · ' : '') +
    objective.question.slice(0, 340) +
    ' — ' +
    explanation
  ).slice(0, 900);
  if (!item.current && task.status === 'completed' && !eligible)
    item.status = 'superseded';
  storeSummary(library, repo, item, task);
  if (!library.isCurrent(repo.scope, item.id)) item.current = false;
  repo.saveAttempt(item);
  if (objective.investigation_id === item.id) {
    const fingerprint = contractHash(
      artifacts
        .filter((a) => a.kind === 'damage.evidence.capture')
        .map((a) => a.sha256)
        .sort(),
    );
    const changed =
      objective.fingerprint !== null && objective.fingerprint !== fingerprint;
    objective.unchanged = changed ? 0 : objective.unchanged + 1;
    objective.fingerprint = fingerprint;
    objective.updated_at = item.finished_at;
    objective.status = item.status;
    if (
      objective.revision === item.objective_revision &&
      (!item.owned || state.generation === item.generation)
    ) {
      if (objective.ongoing)
        scheduleNext(objective, state.settings, now, changed);
      else objective.reason = item.gaps[0] ?? 'Investigation concluded';
    }
    repo.saveObjective(objective);
  }
  state.last_activity = item.finished_at;
}
