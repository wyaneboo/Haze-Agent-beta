import { createHash } from 'node:crypto';
import {
  confirmsEmptyPage,
  europePmcResults,
  regionalSearchSuffix,
  regionalTopics,
} from '../../../adapters/haze-sources/europe-pmc.js';
import { contractHash } from '../../../contracts/json.js';
import type { Artifact } from '../../../contracts/artifacts.js';
import {
  webSearchCaptureSchema,
  type WebSearchCapture,
  type WebSearchQuery,
} from '../../../contracts/web-search.js';
import type { Objective } from '../repository.js';
import { categorySchema, publicResearchQuery } from '../policy.js';
import { researchGeography, historicalPeriod } from './materials.js';

type Scope = {
  question: string;
  category: string;
  catalog?: 'europepmc' | undefined;
};
export function interventionQuery(scope: Scope, topic: string) {
  const category = categorySchema.parse(scope.category);
  return {
    schema_version: 'haze.websearch.query.v1',
    ...(scope.catalog ? { catalog: scope.catalog } : {}),
    query:
      publicResearchQuery(scope.question, category) +
      ' ' +
      topic +
      ' effectiveness uptake costs adverse effects null results',
    max_results: 5,
    topic: 'general',
  } as const;
}

function eligible({ question, category }: Scope, now: number) {
  if (
    category !== 'mortality' ||
    researchGeography(question)?.name !== 'Malaysia'
  )
    return false;
  const period = historicalPeriod(question);
  const year = period?.start.slice(0, 4);
  return (
    !!year &&
    Number(year) < new Date(now).getUTCFullYear() &&
    period?.start === year + '-01-01' &&
    period.end === year + '-12-31' &&
    publicResearchQuery(question, category) ===
      'Malaysia ' + year + ' deaths attributable to haze interventions'
  );
}

// Only the scheduling intent survives a catalogue miss. All provider text is
// rebuilt from approved selectors. Never import earlier claims as evidence.
function key(o: Objective, topic: string) {
  return contractHash([o.id, o.question, o.category, o.grants, topic]);
}
export const deferredSearchResult =
  'The search allowance covers the initial lookup only. Follow-up evidence is still needed.';
export function deferTopic(o: Objective, topic: string) {
  if (!o.inputs.length && regionalTopics().includes(topic))
    return key(o, topic);
}
export function pendingTopic(o: Objective) {
  if (!o.deferredTopic || o.inputs.length) return;
  return regionalTopics().find((topic) => key(o, topic) === o.deferredTopic);
}
export function regionalRetry(o: Objective, now: number) {
  if (!o.regionalRetry || o.inputs.length || !eligible(o, now)) return;
  const topic = regionalTopics().find(
    (name) => key(o, name) === o.regionalRetry,
  );
  if (!topic) return;
  const request = interventionQuery({ ...o, catalog: 'europepmc' }, topic);
  return { ...request, query: request.query + regionalSearchSuffix };
}

export function originalResults(
  saved: WebSearchCapture,
  query: WebSearchQuery,
) {
  if (
    saved.mode !== 'live' ||
    saved.provider !== 'europepmc' ||
    saved.evidence_origin !== 'external_source' ||
    !saved.request ||
    saved.query !== query.query ||
    contractHash(saved.request) !== contractHash(query) ||
    !saved.raw_response_base64 ||
    saved.results.length !== saved.result_count
  )
    return;
  const bytes = Buffer.from(saved.raw_response_base64, 'base64');
  if (
    createHash('sha256').update(bytes).digest('hex') !== saved.response_sha256
  )
    return;
  try {
    const rows = europePmcResults(bytes);
    if (
      rows.length !== saved.results.length ||
      !rows.every((row, i) => row.url === saved.results[i]?.url)
    )
      return;
    if (
      !rows.length &&
      (saved.attempts?.at(-1)?.outcome !== 'HTTP 200' ||
        !confirmsEmptyPage(bytes, query))
    )
      return;
    return rows;
  } catch {
    return;
  }
}
export function emptyTopic(
  o: Objective,
  topic: string,
  record: WebSearchCapture,
  now: number,
) {
  if (o.inputs.length || !eligible(o, now) || !regionalTopics().includes(topic))
    return;
  if (
    originalResults(
      record,
      interventionQuery({ ...o, catalog: 'europepmc' }, topic),
    )?.length === 0
  )
    return key(o, topic);
}

export function regionalCapture(source: Artifact, expected?: WebSearchQuery) {
  if (
    source.kind !== 'websearch.capture' ||
    source.producer.kind !== 'assignment' ||
    source.evidence_origin !== 'external_source' ||
    contractHash(source.content) !== source.sha256
  )
    return;
  const saved = webSearchCaptureSchema.safeParse(source.content).data;
  if (
    !saved?.request ||
    saved.request.catalog !== 'europepmc' ||
    !saved.query.endsWith(regionalSearchSuffix)
  )
    return;
  if (originalResults(saved, expected ?? saved.request)) return saved;
}

export function regionalStep(sources: readonly Artifact[]) {
  for (const source of sources) {
    const receipt = regionalCapture(source);
    if (receipt)
      return {
        action: 'Search regional full texts for the intervention',
        rationale:
          'Check regional studies that mention Malaysia and the year only in the full text.',
        result:
          receipt.result_count +
          ' records. Check the original population, occurrence dates, comparator and outcome before using any estimate.',
        sources: [source.id],
      };
  }
}
