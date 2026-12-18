import { peatlandFeasibilitySelector } from '../../../adapters/haze-sources/europe-pmc.js';
import type { Artifact } from '../../../contracts/artifacts.js';
import { contractHash } from '../../../contracts/json.js';
import { webSearchCaptureSchema } from '../../../contracts/web-search.js';
import { sameEvidenceRef } from '../../damage-evidence-review/science.js';
import { europePmcId } from '../../damage-evidence/europe-pmc.js';
import { publicationReviewQuery, reviewScope } from '../publications.js';
import { original } from './materials.js';
import { originalResults } from './regional.js';
import type { ResearchAssessment } from '../assessment.js';

const fieldRequest = {
  schema_version: 'haze.websearch.query.v1',
  catalog: 'europepmc',
  topic: 'general',
  query: peatlandFeasibilitySelector,
  max_results: 2,
} as const;

// The first call belongs to the registered literature assignment. A
// catalogue title, a note or a user-supplied document cannot grant a search.
function catalogue(a: Artifact) {
  if (
    a.kind !== 'websearch.capture' ||
    a.producer.kind !== 'assignment' ||
    a.producer.id !== a.assignment_id ||
    a.evidence_origin !== 'external_source' ||
    a.sha256 !== contractHash(a.content)
  )
    return;
  const c = webSearchCaptureSchema.safeParse(a.content).data;
  if (
    !c?.request ||
    c.request.catalog !== 'europepmc' ||
    c.request.topic !== 'general' ||
    c.attempts?.at(-1)?.outcome !== 'HTTP 200'
  )
    return;
  return c;
}
export function fieldStudySearch(
  scope: { question: string; category: string; catalog?: string | undefined },
  inputs: Artifact[],
) {
  if (scope.catalog !== 'europepmc') return;
  const review = reviewScope(scope);
  if (review?.pmcid !== 'PMC8639972') return;
  const primary = publicationReviewQuery(review);
  let source: Artifact | undefined;
  for (const a of inputs) {
    const c = catalogue(a);
    if (!c?.request) continue;
    if (c.query === fieldRequest.query) return;
    if (
      c.query === primary &&
      c.request.max_results === 5 &&
      originalResults(c, c.request)
    )
      source = a;
  }
  if (source) return { source, request: fieldRequest };
}

// Documents reached through the implementation search can suggest what
// to check in the field. A citation of a Malaysian monetary estimate in
// one of them must not enter the outcome calculation.
function fieldCaptures(inputs: readonly Artifact[]) {
  return inputs
    .filter(
      (a) =>
        a.kind === 'websearch.capture' &&
        a.content !== null &&
        typeof a.content === 'object' &&
        'query' in a.content &&
        a.content.query === fieldRequest.query,
    )
    .map((source) => {
      const capture = catalogue(source);
      return {
        source,
        rows: capture && originalResults(capture, fieldRequest),
      };
    });
}
export function fieldStudyExclusions(inputs: Artifact[]) {
  const searches = fieldCaptures(inputs);
  if (!searches.length) return [];
  return inputs.flatMap((a) => {
    if (a.kind !== 'damage.evidence.capture') return [];
    const linked = searches.filter(({ source }) =>
      a.dependencies.some((ref) => ref.id === source.id),
    );
    if (!linked.length) return [];
    const doc = original(a);
    if (!doc) return [];
    if (
      !linked.some(
        ({ source, rows }) =>
          a.dependencies.some((ref) => sameEvidenceRef(ref, source)) &&
          rows?.some((row) => row.url === doc.source_url),
      )
    )
      return [
        {
          sourceId: a.id,
          reason:
            'Could not verify the field study against its original catalogue response. Exclude it from the calculation and feasibility review.',
        },
      ];
    const text = doc.excerpt?.text ?? '';
    const places = ['Kalimantan', 'Sumatra'].filter((p) => text.includes(p));
    const mechanism =
      /\b(?:canal (?:blocks?|blocking)|blocking canals|dams in canals)\b/i.test(
        text,
      )
        ? 'canal blocks'
        : /\brewetting\b/i.test(text)
          ? 'peat rewetting'
          : 'restoration';
    const label = europePmcId(doc.source_url) ?? 'Field study';
    const followUp = /\bsmallholders?\b/i.test(text)
      ? ' Ask which landholders would participate and how to protect their livelihoods.'
      : /\bsubsidence\b/i.test(text)
        ? ' Check how long water levels take to recover and whether this affects fire risk.'
        : '';
    const reason =
      label +
      ' · ' +
      (places.length
        ? 'Mentions ' + places.join(' and ')
        : 'Indonesian source regions') +
      ' · Check the feasibility of ' +
      mechanism +
      '.' +
      followUp +
      ' This study cannot establish the change in Malaysian health losses in 2015.';
    return [{ sourceId: a.id, reason }];
  });
}

// Reopen only the references in this calculation. A paper can be excluded
// from a monetary outcome without supporting any implementation finding.
export function implementationCheck(
  area: 'operations' | 'behaviour',
  value: ResearchAssessment,
  artifacts: readonly Artifact[],
) {
  const evidence = artifacts.filter((a) =>
    value.input.evidence?.some((ref) => sameEvidenceRef(ref, a)),
  );
  const sources = new Set<string>();
  let access = false;
  for (const { source, rows } of fieldCaptures(evidence)) {
    if (!rows?.length || !source.run_id || !source.task_id) continue;
    const sameRun = (a: Artifact) =>
      a.task_id === source.task_id &&
      a.run_id === source.run_id &&
      a.objective_revision === source.objective_revision;
    const parents = evidence.filter(
      (a) =>
        sameRun(a) && source.dependencies.some((r) => sameEvidenceRef(r, a)),
    );
    if (!fieldStudySearch({ ...value.input, catalog: 'europepmc' }, parents))
      continue;
    for (const a of evidence) {
      if (
        !sameRun(a) ||
        a.producer.kind !== 'assignment' ||
        a.producer.id !== a.assignment_id ||
        a.assignment_id !== source.assignment_id ||
        !a.dependencies.some((ref) => sameEvidenceRef(ref, source))
      )
        continue;
      const doc = original(a);
      if (!doc?.excerpt || !rows.some((r) => r.url === doc.source_url))
        continue;
      const passage = doc.excerpt.text;
      if (
        !/\b(?:sumatra|kalimantan)\b/i.test(passage) ||
        !/\bcanals?\b/i.test(passage)
      )
        continue;
      if (area === 'operations') {
        if (
          /\bwater (?:levels?|tables?)\b/i.test(passage) &&
          /\bsubsidence\b/i.test(passage)
        )
          sources.add(a.id);
      } else if (
        /\bsmallholders?\b/i.test(passage) &&
        /\bwillingness\b/i.test(passage) &&
        /\b(?:surveys?|questionnaires?)\b/i.test(passage)
      ) {
        sources.add(a.id);
        if (/\baccess\b/i.test(passage) && /\byields?\b/i.test(passage))
          access = true;
      }
    }
  }
  const reason =
    area === 'operations'
      ? sources.size
        ? 'The field evidence discusses water levels and peat subsidence. Check whether canal works were feasible before the fires and how they would change fire risk and Malaysian smoke exposure.'
        : 'No verified field study linked canal works to water levels and subsidence. Check site access, timing and maintenance before assuming restoration was feasible.'
      : sources.size
        ? 'Surveyed willingness to accept canal blocks cannot establish actual uptake in 2015. ' +
          (access
            ? 'Check effects on farm access and yields with affected households.'
            : 'Verify participation and effects on livelihoods.')
        : 'No verified survey of smallholder willingness was identified. Seek evidence of actual participation and effects on livelihoods.';
  return { sources: [...sources], reason };
}
