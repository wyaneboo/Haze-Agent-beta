import type { Artifact } from '../../../contracts/artifacts.js';
import type { ReportedQuantity } from '../../../contracts/research-preview.js';
import { europePmcId } from '../../damage-evidence/europe-pmc.js';
import { evidenceSha256 } from '../../damage-evidence/archive.js';
import { sameEvidenceRef } from '../../damage-evidence-review/science.js';
import type { AssessmentInput } from './evidence.js';
import { koplitzPeriod, koplitzReading } from './koplitz.js';
import { historicalPeriod, original, researchGeography } from './materials.js';

// Reference numbers are document-local. In these two verified XML editions of
// PMC6417846, reference 23 is DOI 10.1088/1748-9326/11/9/094023.
const citingEditions = new Set([
  '7ad50c7d915919891c3f6225b6041afe24d1efa3dabbc292d15d2be85c35b1b4',
  'f53e7a97eb2169285982c3776790cc018a0cf308b283f023b9313f10c9d63119',
]);
type Scope = Pick<AssessmentInput, 'category' | 'question'>;
export function mortalityCitation(
  { category, question }: Scope,
  readings: readonly ReportedQuantity[] | undefined,
  artifacts: readonly Artifact[],
) {
  const period = historicalPeriod(question);
  if (
    category !== 'mortality' ||
    !/\bhaze\b/i.test(question) ||
    researchGeography(question)?.name !== 'Malaysia' ||
    period?.start !== koplitzPeriod.start ||
    period.end !== koplitzPeriod.end
  )
    return;
  for (const r of readings ?? []) {
    if (
      r.state !== 'needs_review' ||
      r.measure !== 'deaths' ||
      r.scenario !== 'unspecified' ||
      !r.excess ||
      r.year !== 2015 ||
      r.mentionedMonth ||
      r.geography !== 'Malaysia' ||
      r.value !== 6500 ||
      r.citation !== '[23]' ||
      !citingEditions.has(r.rawSha256)
    )
      continue;
    const source = artifacts.find(
      (a) => a.id === r.sourceId && a.producer.kind === 'assignment',
    );
    const doc = source && original(source);
    if (
      doc &&
      doc.raw_sha256 === r.rawSha256 &&
      doc.source_id ===
        'discovered-' + evidenceSha256(doc.source_url).slice(0, 24) &&
      europePmcId(doc.source_url) === 'PMC6417846'
    )
      return source;
  }
}

export function referencedStudy(
  scope: Scope,
  readings: readonly ReportedQuantity[],
  pinned: readonly Artifact[],
) {
  const citation = mortalityCitation(scope, readings, pinned);
  if (!citation) return;
  const primary = koplitzReading(
    pinned.filter(
      (a) =>
        a.identity.workspace === citation.identity.workspace &&
        a.identity.principal === citation.identity.principal &&
        a.dependencies.some((ref) => sameEvidenceRef(citation, ref)),
    ),
  );
  if (primary)
    return {
      ...primary,
      state: 'needs_review' as const,
      citationSourceId: citation.id,
    };
}
