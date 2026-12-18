import { cataloguePage } from '../../adapters/haze-sources/europe-pmc.js';
import type { Artifact } from '../../contracts/artifacts.js';
import { contractHash } from '../../contracts/json.js';
import type { TaskRecord } from '../../contracts/tasks.js';
import {
  webSearchQuerySchema,
  type WebSearchQuery,
} from '../../contracts/web-search.js';
import type { TaskRuntimeExtensionHost } from '../../orchestration/ports.js';
import {
  exactEvidenceRef,
  sameEvidenceRef,
} from '../damage-evidence-review/science.js';
import { searchFocus } from './discovery.js';
import { publicResearchQuery } from './policy.js';
import { publicationSearch } from './publications.js';
import type {
  Investigation,
  Objective,
  ResearchRepository,
  Trigger,
} from './repository.js';

// Each pass stops at the initial result count, even if more papers appear.
// Refresh the first page between deeper pages. Retain only one exact search
// reference per selector and never a growing list of previous page results.
const maxSelectors = 12;

function selector(o: Objective, query: WebSearchQuery, trigger?: Trigger) {
  if (
    o.origin !== 'autonomous' ||
    !o.ongoing ||
    o.inputs.length ||
    o.discovery ||
    o.resolution ||
    (trigger !== 'discovery' && trigger !== 'literature') ||
    query.catalog !== 'europepmc' ||
    query.topic !== 'general' ||
    (o.literatureFor
      ? query.query !== publicationSearch(o)
      : !query.query.startsWith(
          publicResearchQuery(o.question, o.category) +
            ' ' +
            searchFocus(trigger),
        ))
  )
    return;
  return contractHash([
    o.id,
    o.revision,
    o.category,
    o.question,
    o.grants,
    { ...query, catalog_after: null },
  ]);
}

function assigned(task: TaskRecord, a: Artifact) {
  return (
    a.kind === 'websearch.capture' &&
    a.task_id === task.id &&
    a.run_id === task.current_run_id &&
    a.objective_revision === task.objective_revision &&
    task.assignments.some(
      (step) =>
        step.id === a.assignment_id &&
        step.revision === a.assignment_revision &&
        step.definition_id === 'research.literature' &&
        step.status === 'completed' &&
        step.outputs.some((ref) => sameEvidenceRef(ref, a)),
    )
  );
}

export function nextCataloguePage(
  host: TaskRuntimeExtensionHost,
  repo: ResearchRepository,
  objective: Objective,
  request: unknown,
  trigger: Trigger,
) {
  const query = webSearchQuerySchema.safeParse(request).data;
  if (!query || query.catalog_after) return;
  const key = selector(objective, query, trigger);
  const mark = objective.cataloguePages?.find((p) => p.key === key);
  if (!mark || mark.refresh || !(mark.depth * query.max_results < mark.total))
    return;
  try {
    // The previous assessment may have been superseded by a page-one
    // refresh. Reopen only its search receipt, checking current grants.
    const item = repo.attempt(mark.investigationId);
    const { principal, workspace } = repo.scope;
    const owner = host.readTask(item.task_id, { principal, workspace });
    const source = host.readArtifact(mark.source, { principal, workspace });
    if (
      !item.owned ||
      item.objective_id !== objective.id ||
      item.objective_revision !== objective.revision ||
      item.generation !== repo.state().generation ||
      owner.mode !== 'live' ||
      owner.status !== 'completed' ||
      !objective.grants.every((tool) =>
        owner.permissions.tools.includes(tool),
      ) ||
      owner.result?.currency === 'stale' ||
      owner.current_run_id !== item.run_id ||
      owner.objective_revision !== item.task_revision ||
      !assigned(owner, source) ||
      !owner.artifacts.some(
        (a) => a.current && sameEvidenceRef(a.artifact, source),
      ) ||
      !cataloguePage(source, query)
    )
      return;
    // Even a failed continuation must give the next head refresh a turn.
    mark.refresh = true;
    return {
      kind: 'discovery' as const,
      investigationId: item.id,
      sources: [mark.source],
    };
  } catch {
    // An inaccessible prior page cannot authorise a continuation.
    return;
  }
}

export function recordCataloguePage(
  objective: Objective,
  item: Investigation,
  task: TaskRecord,
  artifacts: Artifact[],
) {
  const scope = task.original_request.scope;
  if (
    !item.current ||
    !item.owned ||
    item.remote_pending ||
    !scope ||
    typeof scope !== 'object' ||
    Array.isArray(scope)
  )
    return;
  const query = webSearchQuerySchema.safeParse(scope.search).data;
  if (!query) return;
  const key = selector(objective, query, item.trigger_code);
  if (!key) return;
  const receipt = artifacts.find((a) => assigned(task, a));
  if (!receipt) return;
  const old = objective.cataloguePages?.find((p) => p.key === key);
  const prior = query.catalog_after;
  const page = cataloguePage(receipt, query);
  const depth = prior ? (old?.depth ?? 0) + 1 : 1;
  objective.cataloguePages = (objective.cataloguePages ?? []).filter(
    (p) => p.key !== key,
  );
  if (!page) return;
  const total =
    old && (prior || old.refresh)
      ? Math.min(old.total, page.total)
      : page.total;
  if (total <= depth * query.max_results) return;
  if (prior) {
    const parent = artifacts.find((a) => sameEvidenceRef(prior, a));
    if (
      !old ||
      !parent ||
      !sameEvidenceRef(old.source, parent) ||
      !task.original_request.context_refs.some((ref) =>
        sameEvidenceRef(ref, parent),
      ) ||
      cataloguePage(parent, query)?.next !== page.cursor
    )
      return;
  }
  objective.cataloguePages.unshift(
    !prior && old?.refresh && total > old.depth * query.max_results
      ? { ...old, total, refresh: false }
      : {
          key,
          investigationId: item.id,
          source: exactEvidenceRef(receipt),
          depth,
          total,
          refresh: !!prior,
        },
  );
  objective.cataloguePages.splice(maxSelectors);
}
